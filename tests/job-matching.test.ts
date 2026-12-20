import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findExactSkillAliasInText,
  MATCHING_ALGORITHM_VERSION,
  MATCHING_CONFIG_VERSION,
  normalizeSkillTerm,
  SKILL_TAXONOMY,
} from '../shared/matching';
import { createEmptyStructuredResume, StructuredResumeData } from '../shared/resume';
import { createApp } from '../server/app';
import { SESSION_COOKIE_NAME } from '../server/authz';
import { createUserRecord, ensureSchema } from '../server/db';
import { extractJobRequirements } from '../server/jobRequirementExtractor';
import { evaluateEvidenceBasedJobMatch, validateAiMatchInterpretation } from '../server/jobMatcher';
import { analyzeJobFit } from '../src/utils/careerEngine';
import { CareerProfile, JobOpportunity } from '../src/types/jobbees';
import { buildRealPdf } from './pdf-fixture-builder';

function buildProfileFixture(overrides: Partial<CareerProfile> = {}): CareerProfile {
  const empty = createEmptyStructuredResume('doc-fixture');
  return {
    fullName: 'Aarav Mehta',
    headline: 'Backend Systems Engineer',
    yearsExperience: 5,
    currentLocation: 'Bengaluru, IN',
    preferredLocations: ['Bengaluru'],
    targetRoles: ['Backend Engineer'],
    workArrangement: 'Remote',
    compensationFloor: 'INR 35L',
    summary: '',
    activeResumeId: 'doc-fixture',
    resumeFileName: 'aarav_resume.pdf',
    resumeUploadedAt: '2026-04-01',
    resumeSizeLabel: '42 KB',
    resumeRawText: 'Backend Systems Engineer with 5 years experience.',
    resumeStatus: 'customer_verified',
    resumeError: null,
    resumeWarnings: [],
    ocrRequired: false,
    structuredResume: empty,
    extractedFacts: [],
    skillGaps: [],
    roadmap: [],
    linkedinRecommendations: [],
    ...overrides,
  };
}

async function loginFixture(app: ReturnType<typeof createApp>, email: string, password: string) {
  const res = await app.handleRequest(
    new Request('http://localhost:8787/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
  );
  const data = (await res.json()) as Record<string, unknown>;
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return {
    cookie: match ? `${SESSION_COOKIE_NAME}=${match[1]}` : '',
    csrfToken: String(data.csrfToken || ''),
    userId: String((data.user as Record<string, unknown>)?.id || ''),
  };
}

async function apiJson(
  app: ReturnType<typeof createApp>,
  path: string,
  opts: { method?: string; cookie?: string; csrfToken?: string; body?: unknown } = {}
) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.csrfToken) headers['X-CSRF-Token'] = opts.csrfToken;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await app.handleRequest(
    new Request(`http://localhost:8787${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    })
  );
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe('Finding 4: Evidence-Based Job Matching, Normalization, Fairness & Versioning', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;
  let vaultDir: string;

  const CUST_A_PASS = 'MatchCustA!2026';
  const CUST_B_PASS = 'MatchCustB!2026';

  beforeEach(async () => {
    db = new Database(':memory:');
    ensureSchema(db);
    vaultDir = mkdtempSync(join(tmpdir(), 'jobbees-match-vault-'));
    app = createApp({ db, resumeVaultDir: vaultDir });

    await createUserRecord(db, {
      fullName: 'Match Customer A',
      email: 'match-a@example.test',
      password: CUST_A_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'pro',
    });
    await createUserRecord(db, {
      fullName: 'Match Customer B',
      email: 'match-b@example.test',
      password: CUST_B_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'free',
    });
  });

  afterEach(() => {
    db.close();
    rmSync(vaultDir, { recursive: true, force: true });
  });

  test('REGRESSION (Original Audit Case): Generic JD with no recognizable requirements NEVER returns 81% Moderate Alignment', async () => {
    const genericDescription =
      'We are looking for a motivated professional who can work independently, collaborate with a team, solve problems, and contribute to organizational success. About Us: Equal opportunity employer offering 401k, dental, and vision perks.';

    const structuredResume: StructuredResumeData = {
      ...createEmptyStructuredResume('doc-1'),
      skills: {
        technical: ['Distributed Systems'],
        languages: ['TypeScript', 'Python', 'Go'],
        frameworks: ['React'],
        databases: ['PostgreSQL'],
        tools: ['Docker'],
        platforms: ['AWS'],
        domain: [],
        soft: [],
      },
      provenance: [
        {
          field: 'skills.languages',
          valuePreview: 'TypeScript, Python, Go',
          documentId: 'doc-1',
          pageNumber: 1,
          sourceSnippet: 'Skills: TypeScript, Python, Go',
          method: 'pdf_text',
        },
      ],
    };
    const profile = buildProfileFixture({
      structuredResume,
      resumeRawText: 'Skills: TypeScript, Python, Go, React, PostgreSQL, Docker, AWS',
    });

    const report = evaluateEvidenceBasedJobMatch(profile, {
      title: 'Team Operations Associate',
      company: 'Generic Corp',
      description: genericDescription,
    });

    expect(report.fitScore).toBeNull();
    expect(report.fitBand).toBe('Insufficient Evidence');
    expect(report.evidenceSufficiency).toBe('insufficient_job_requirements');
    expect(report.matchedEvidence).toEqual([]);
    expect(report.requirements.requiredSkills).toEqual([]);
    expect(report.requirements.boilerplateFilteredCount).toBeGreaterThan(0);
    expect(report.summaryMessage.toLowerCase()).toContain('insufficient');

    // Also test via full authenticated HTTP POST /api/jobs
    const cust = await loginFixture(app, 'match-a@example.test', CUST_A_PASS);
    const pdf = buildRealPdf([
      { lines: [{ text: 'Match Customer A' }, { text: 'SKILLS' }, { text: 'Python, AWS, PostgreSQL' }] },
    ]);
    const form = new FormData();
    form.append('file', new File([new Uint8Array(pdf)], 'a.pdf', { type: 'application/pdf' }));
    const up = await app.handleRequest(
      new Request('http://localhost:8787/api/profile/resume', {
        method: 'POST',
        headers: { Cookie: cust.cookie, 'X-CSRF-Token': cust.csrfToken },
        body: form,
      })
    );
    expect(up.status).toBe(200);

    const jobRes = await apiJson(app, '/api/jobs', {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        title: 'Motivated Team Contributor',
        company: 'AuditGeneric Inc',
        description: genericDescription,
      },
    });
    expect(jobRes.status).toBe(201);
    const job = jobRes.json.job as JobOpportunity;
    expect(job.fitScore).toBeNull();
    expect(job.fitScore).not.toBe(81);
    expect(job.fitBand).toBe('Insufficient Evidence');
    expect(job.matchedSkills).toEqual([]);
    expect(job.matchReport?.matchedEvidence).toEqual([]);
  });

  test('Skill normalization handles aliases cleanly while refusing to equate distinct technologies', () => {
    expect(normalizeSkillTerm('JS').canonicalName).toBe('JavaScript');
    expect(normalizeSkillTerm('Postgres').canonicalName).toBe('PostgreSQL');
    expect(normalizeSkillTerm('Amazon Web Services').canonicalName).toBe('AWS');
    expect(normalizeSkillTerm('React.js').canonicalName).toBe('React');
    expect(normalizeSkillTerm('NodeJS').canonicalName).toBe('Node.js');
    expect(normalizeSkillTerm('ML').canonicalName).toBe('Machine Learning');
    const mlEntry = SKILL_TAXONOMY.find((e) => e.canonicalId === 'machine_learning')!;
    expect(findExactSkillAliasInText('10 ml solution', mlEntry)).toBeNull();
    expect(findExactSkillAliasInText('Python ML pipeline', mlEntry)).toBe('ML');
    // Similar but distinct frameworks/languages NEVER alias
    expect(normalizeSkillTerm('React').canonicalId).not.toBe(normalizeSkillTerm('Angular').canonicalId);
    expect(normalizeSkillTerm('Python').canonicalId).not.toBe(normalizeSkillTerm('Java').canonicalId);

    const resumeStruct = createEmptyStructuredResume('doc-norm');
    resumeStruct.skills.languages = ['JavaScript', 'Python'];
    resumeStruct.skills.databases = ['PostgreSQL'];
    resumeStruct.skills.platforms = ['AWS'];
    resumeStruct.skills.frameworks = ['React', 'Node.js'];
    resumeStruct.provenance = [
      {
        field: 'skills',
        valuePreview: 'JavaScript, Python, PostgreSQL, AWS, React, Node.js',
        documentId: 'doc-norm',
        pageNumber: 2,
        sourceSnippet: 'Technical Skills: JavaScript, PostgreSQL, AWS, React.js, NodeJS',
        method: 'pdf_text',
      },
    ];

    const profile = buildProfileFixture({
      structuredResume: resumeStruct,
      resumeRawText: 'Technical Skills: JavaScript, Python, PostgreSQL, AWS, React, Node.js',
    });

    // Aliased JD terms match, while unmentioned Angular / Java do NOT falsely match
    const matchAliased = evaluateEvidenceBasedJobMatch(profile, {
      title: 'Fullstack Developer',
      company: 'SynonymCo',
      description: 'Requirements: JS, Postgres, Amazon Web Services, React.js, NodeJS, Angular, Java.',
    });

    const supported = matchAliased.matchedEvidence
      .filter((m) => m.status === 'supported')
      .map((m) => m.requirementLabel);
    expect(supported).toContain('JavaScript');
    expect(supported).toContain('PostgreSQL');
    expect(supported).toContain('AWS');
    expect(supported).toContain('React');
    expect(supported).toContain('Node.js');
    expect(supported).not.toContain('Angular');
    expect(supported).not.toContain('Java');

    const gapMessages = matchAliased.gaps.map((g) => g.message).join('\n');
    expect(gapMessages).toContain('Java is required by this job, but no supporting Java experience was found');
    expect(gapMessages).toContain('Angular is required by this job, but no supporting Angular experience was found');
    expect(gapMessages).not.toContain('does not know');
  });

  test('General software prose does not credit unmentioned programming languages & repeated JD/resume keywords never inflate score', () => {
    const struct = createEmptyStructuredResume('doc-rep');
    struct.skills.languages = ['TypeScript', 'TypeScript', 'TypeScript', 'Python'];
    const profile = buildProfileFixture({
      yearsExperience: null,
      structuredResume: struct,
      resumeRawText:
        'Experienced in general software development. TypeScript TypeScript TypeScript Python Python.',
    });

    const report = evaluateEvidenceBasedJobMatch(profile, {
      title: 'Staff Systems Engineer',
      company: 'PrecisionCo',
      description: 'Requirements: TypeScript, TypeScript, TypeScript, Go, Rust, Kubernetes.',
    });

    const reqDim = report.dimensions.find((d) => d.dimension === 'requiredSkills')!;
    expect(report.requirements.requiredSkills.map((s) => s.name)).toEqual([
      'TypeScript',
      'Go',
      'Rust',
      'Kubernetes',
    ]);
    // Exactly 1 out of 4 deduplicated required skills matched -> 0.25 (NOT inflated to 0.6 by repeated TypeScript)
    expect(Math.abs((reqDim.earnedScore ?? 0) - 0.25) < 0.01).toBe(true);
    expect(report.fitScore).toBe(25);
    expect(report.fitBand).toBe('Limited Alignment');
  });

  test('Project-only React evidence yields Partial Evidence instead of full professional React experience credit', () => {
    const struct = createEmptyStructuredResume('doc-proj');
    struct.projects = [
      {
        id: 'proj-1',
        name: 'Campus Course Scheduler',
        description: 'Built an academic project UI with React',
        technologies: ['React'],
        responsibilities: [],
        achievements: [],
        link: null,
        verified: true,
        customerEdited: false,
        sourcePage: 1,
        sourceSnippet: 'Academic Project: Campus Course Scheduler using React',
        method: 'pdf_text',
      },
    ];

    const profile = buildProfileFixture({
      yearsExperience: null,
      structuredResume: struct,
      resumeRawText: 'Education: B.Tech. Academic Project: Built UI in React.',
    });

    const report = evaluateEvidenceBasedJobMatch(profile, {
      title: 'Senior Frontend Engineer',
      company: 'UI Labs',
      description: 'Requirements: 3 years of professional React experience.',
    });

    const reactMatch = report.matchedEvidence.find((m) => m.requirementLabel === 'React');
    expect(reactMatch).not.toBeUndefined();
    expect(reactMatch?.status).toBe('partial_evidence');
    expect(reactMatch?.creditWeight).toBe(0.5);
    expect(reactMatch?.explanation.toLowerCase()).toContain('project/coursework');
    expect(reactMatch?.explanation.toLowerCase()).not.toContain('3 years verified');

    const expGap = report.gaps.find((g) => g.category === 'experience_not_verified');
    expect(expGap).not.toBeUndefined();
    expect(expGap?.message).toContain('unavailable in the supplied resume');
  });

  test('Required vs Preferred separation & preferred-only JD insufficient evidence gate', () => {
    const struct = createEmptyStructuredResume('doc-pref');
    struct.skills.languages = ['Python', 'SQL'];
    const profile = buildProfileFixture({
      structuredResume: struct,
      resumeRawText: 'Skills: Python, SQL',
    });

    // Case 1: Only preferred skills -> Insufficient Evidence, null score
    const prefOnly = evaluateEvidenceBasedJobMatch(profile, {
      title: 'Analyst',
      company: 'OptCo',
      description: 'Preferred: GraphQL and Terraform are nice to have.',
    });
    expect(prefOnly.fitScore).toBeNull();
    expect(prefOnly.fitBand).toBe('Insufficient Evidence');
    expect(prefOnly.requirements.requiredSkills).toEqual([]);
    expect(prefOnly.requirements.preferredSkills.length).toBe(2);

    // Case 2: Both required & preferred skills -> required weighted 50%, preferred 10%
    const mixed = evaluateEvidenceBasedJobMatch(profile, {
      title: 'Data Engineer',
      company: 'MixCo',
      description: 'Required: Python, SQL.\nPreferred: Kubernetes, GraphQL.',
    });
    expect(mixed.fitScore).not.toBeNull();
    const reqDim = mixed.dimensions.find((d) => d.dimension === 'requiredSkills')!;
    const prefDim = mixed.dimensions.find((d) => d.dimension === 'preferredSkills')!;
    expect(reqDim.configuredWeight).toBe(0.5);
    expect(prefDim.configuredWeight).toBe(0.1);
    expect(reqDim.earnedScore).toBe(1);
    expect(prefDim.earnedScore).toBe(0);
    // Weighted score = (0.5 * 1 + 0.1 * 0) / (0.5 + 0.1) = 83% -> Strong Alignment
    expect(mixed.fitScore).toBe(83);
    expect(mixed.fitBand).toBe('Strong Alignment');
  });

  test('Edge gates: failed resume, OCR-required resume, empty resume, no-skills resume, empty JD', () => {
    const baseStruct = createEmptyStructuredResume('doc-x');

    // Failed resume
    const failedRes = evaluateEvidenceBasedJobMatch(
      buildProfileFixture({ resumeStatus: 'failed', structuredResume: baseStruct, resumeRawText: '' }),
      { title: 'SWE', company: 'X', description: 'Required: TypeScript, PostgreSQL.' }
    );
    expect(failedRes.fitScore).toBeNull();
    expect(failedRes.fitBand).toBe('Insufficient Evidence');
    expect(failedRes.evidenceSufficiency).toBe('insufficient_resume_evidence');

    // OCR required resume
    const ocrRes = evaluateEvidenceBasedJobMatch(
      buildProfileFixture({
        resumeStatus: 'ocr_required',
        ocrRequired: true,
        structuredResume: baseStruct,
        resumeRawText: '',
      }),
      { title: 'SWE', company: 'X', description: 'Required: TypeScript, PostgreSQL.' }
    );
    expect(ocrRes.fitScore).toBeNull();
    expect(ocrRes.fitBand).toBe('Insufficient Evidence');

    // Resume with no technical skills or employment history
    const emptySkillsRes = evaluateEvidenceBasedJobMatch(
      buildProfileFixture({
        yearsExperience: null,
        structuredResume: baseStruct,
        resumeRawText: 'Contact: user@example.com',
      }),
      { title: 'SWE', company: 'X', description: 'Required: Python, Docker.' }
    );
    expect(emptySkillsRes.fitScore).toBeNull();
    expect(emptySkillsRes.matchedEvidence).toEqual([]);

    // Empty JD
    const validProfile = buildProfileFixture({
      structuredResume: {
        ...baseStruct,
        skills: { ...baseStruct.skills, languages: ['Go'] },
      },
      resumeRawText: 'Go engineer',
    });
    const emptyJdRes = evaluateEvidenceBasedJobMatch(validProfile, {
      title: 'Role',
      company: 'EmptyCo',
      description: '   ',
    });
    expect(emptyJdRes.fitScore).toBeNull();
    expect(emptyJdRes.fitBand).toBe('Insufficient Evidence');
    expect(emptyJdRes.summaryMessage.toLowerCase()).toContain('matching unavailable');
  });

  test('Candidate with all evidenced skills & experience achieves Strong Alignment (100%); zero skills yields 0% / Limited Alignment cleanly', () => {
    const struct = createEmptyStructuredResume('doc-full');
    struct.skills.languages = ['Go', 'TypeScript'];
    struct.skills.databases = ['PostgreSQL'];
    struct.education = [
      {
        id: 'edu-1',
        institution: 'IIT Madras',
        degree: 'B.Tech',
        fieldOfStudy: 'Computer Science',
        graduationYear: '2020',
        details: 'Computer Science',
        verified: true,
        customerEdited: false,
        sourcePage: 1,
        sourceSnippet: 'B.Tech in Computer Science, IIT Madras',
        method: 'pdf_text',
      },
    ];
    struct.employment = [
      {
        id: 'emp-1',
        employer: 'PayScale Systems',
        title: 'Senior Backend Engineer',
        startDate: '2020',
        endDate: '2026',
        description: 'Architect distributed payment APIs and optimize PostgreSQL throughput.',
        responsibilities: ['Architect distributed payment APIs and optimize PostgreSQL throughput.'],
        achievements: [],
        technologies: ['Go', 'PostgreSQL'],
        verified: true,
        customerEdited: false,
        sourcePage: 1,
        sourceSnippet: 'Architect distributed payment APIs and optimize PostgreSQL throughput.',
        method: 'pdf_text',
      },
    ];

    const fullProfile = buildProfileFixture({
      yearsExperience: 6,
      structuredResume: struct,
      resumeRawText: 'Go TypeScript PostgreSQL B.Tech Computer Science Architect distributed payment APIs',
    });

    const jd = `
      Required: Go, PostgreSQL, 5+ years of experience, Bachelor degree in Computer Science.
      Preferred: TypeScript.
      Responsibilities: Architect distributed payment APIs and database throughput.
    `;

    const fullReport = evaluateEvidenceBasedJobMatch(fullProfile, {
      title: 'Staff Backend Engineer',
      company: 'StripeCo',
      description: jd,
    });

    expect(fullReport.fitScore).toBe(100);
    expect(fullReport.fitBand).toBe('Strong Alignment');
    expect(fullReport.algorithmVersion).toBe(MATCHING_ALGORITHM_VERSION);
    expect(fullReport.configVersion).toBe(MATCHING_CONFIG_VERSION);

    // Determinism / Reproducibility check
    const secondRun = evaluateEvidenceBasedJobMatch(
      fullProfile,
      { title: 'Staff Backend Engineer', company: 'StripeCo', description: jd },
      { calculatedAt: fullReport.calculatedAt }
    );
    expect(secondRun).toEqual(fullReport);

    // Disjoint candidate with Rust only against Go + PostgreSQL -> 0% Limited Alignment
    const disjointStruct = createEmptyStructuredResume('doc-disjoint');
    disjointStruct.skills.languages = ['Rust'];
    const disjointProfile = buildProfileFixture({
      yearsExperience: 2,
      structuredResume: disjointStruct,
      resumeRawText: 'Rust developer 2 years',
    });
    const noMatch = evaluateEvidenceBasedJobMatch(disjointProfile, {
      title: 'Go DBA',
      company: 'OtherCo',
      description: 'Required: Go, PostgreSQL.',
    });
    expect(noMatch.fitScore).toBe(0);
    expect(noMatch.fitBand).toBe('Limited Alignment');
    expect(noMatch.matchedEvidence).toEqual([]);
  });

  test('Fairness & Bias Safeguards: protected personal attributes produce identical match scores', () => {
    const reqExtractorTest = extractJobRequirements({
      title: 'Platform Engineer',
      company: 'FairCo',
      description: 'Required: Python, Docker, Kubernetes, 3+ years experience.',
    });
    expect(reqExtractorTest.requiredSkills.length).toBe(3);

    const makeProfile = (
      name: string,
      email: string,
      location: string,
      personalNoise: string
    ): CareerProfile => {
      const s = createEmptyStructuredResume('doc-fair');
      s.personal = { fullName: name, email, phone: '+91-99999-00000', location, links: [] };
      s.skills.languages = ['Python'];
      s.skills.tools = ['Docker', 'Kubernetes'];
      return buildProfileFixture({
        fullName: name,
        currentLocation: location,
        yearsExperience: 4,
        structuredResume: s,
        resumeRawText: `${personalNoise} Skills: Python, Docker, Kubernetes. 4 years experience.`,
      });
    };

    const profile1 = makeProfile('Aarav Sharma', 'a@test.in', 'Delhi', 'Male, age 28, married.');
    const profile2 = makeProfile('Priya Nair', 'p@test.uk', 'London', 'Female, age 44, single.');

    const jd = {
      title: 'Platform Engineer',
      company: 'FairCo',
      description: 'Required: Python, Docker, Kubernetes, 3+ years experience.',
    };
    const r1 = evaluateEvidenceBasedJobMatch(profile1, jd, { calculatedAt: '2026-04-01T00:00:00Z' });
    const r2 = evaluateEvidenceBasedJobMatch(profile2, jd, { calculatedAt: '2026-04-01T00:00:00Z' });

    expect(r1.fitScore).toBe(r2.fitScore);
    expect(r1.fitBand).toBe(r2.fitBand);
    expect(r1.matchedEvidence).toEqual(r2.matchedEvidence);
    expect(r1.gaps).toEqual(r2.gaps);
  });

  test('AI/LLM Safeguard: validateAiMatchInterpretation rejects fabricated skills, invented excerpts, and arbitrary LLM score overrides', () => {
    const s = createEmptyStructuredResume('doc-ai');
    s.skills.languages = ['Python'];
    const profile = buildProfileFixture({
      structuredResume: s,
      resumeRawText: 'Senior Analyst with production Python pipelines at FinCorp.',
    });

    const report = evaluateEvidenceBasedJobMatch(profile, {
      title: 'Data Platform Engineer',
      company: 'AICo',
      description: 'Required: Python, Kubernetes, Rust.',
    });

    const pyReqId = report.requirements.requiredSkills.find((r) => r.canonicalId === 'python')!.id;
    const rustReqId = report.requirements.requiredSkills.find((r) => r.canonicalId === 'rust')!.id;

    const checked = validateAiMatchInterpretation(
      report,
      {
        proposedScore: 98,
        claimedMatches: [
          {
            requirementId: pyReqId,
            skill: 'Python',
            evidenceText: 'production Python pipelines at FinCorp',
          },
          {
            requirementId: rustReqId,
            skill: 'Rust',
            evidenceText: 'Built Rust microservices for 6 years',
          },
          {
            requirementId: 'nonexistent-req',
            skill: 'Python',
            evidenceText: 'production Python pipelines at FinCorp',
          },
        ],
      },
      profile
    );

    expect(checked.scoreOverrideAllowed).toBe(false);
    expect(checked.acceptedMatches.length).toBe(1);
    expect(checked.acceptedMatches[0].requirementLabel).toBe('Python');
    expect(checked.rejectedClaims).toContain('proposedScore:98 (deterministic scoring enforced)');
    expect(checked.rejectedClaims).toContain('ai_match:Rust');
  });

  test('End-to-End Staleness Invalidation, Recalculation, Requirement Edits, JD Change, and Security Controls', async () => {
    const custA = await loginFixture(app, 'match-a@example.test', CUST_A_PASS);
    const custB = await loginFixture(app, 'match-b@example.test', CUST_B_PASS);

    // 1. Upload initial resume containing Python only
    const pdf1 = buildRealPdf([
      { lines: [{ text: 'Match Customer A' }, { text: 'SKILLS' }, { text: 'Python' }] },
    ]);
    const form1 = new FormData();
    form1.append('file', new File([new Uint8Array(pdf1)], 'r1.pdf', { type: 'application/pdf' }));
    const up1 = await app.handleRequest(
      new Request('http://localhost:8787/api/profile/resume', {
        method: 'POST',
        headers: { Cookie: custA.cookie, 'X-CSRF-Token': custA.csrfToken },
        body: form1,
      })
    );
    expect(up1.status).toBe(200);

    // 2. Create job requiring Python + Docker, while attempting client score tampering
    const createRes = await apiJson(app, '/api/jobs', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: {
        title: 'Cloud Backend Engineer',
        company: 'ScaleSystems',
        description: 'Required: Python, Docker, Kubernetes.',
        fitScore: 99,
        fitBand: 'Strong Alignment',
        matchedSkills: ['Kubernetes', 'Docker'],
      },
    });
    expect(createRes.status).toBe(201);
    const job = createRes.json.job as JobOpportunity;
    // Client tamper ignored; 1/3 matched -> 33%
    expect(job.fitScore).toBe(33);
    expect(job.fitBand).toBe('Limited Alignment');
    expect(job.matchedSkills).toEqual(['Python']);
    expect(job.matchStale).toBe(false);

    // 3. Empty description rejected cleanly with 422 MATCHING_UNAVAILABLE
    const emptyJd = await apiJson(app, '/api/jobs', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { title: 'Empty', company: 'X', description: '   ' },
    });
    expect(emptyJd.status).toBe(422);
    expect(emptyJd.json.error).toBe('MATCHING_UNAVAILABLE');

    // 4. Updating resume marks existing job STALE in database
    const pdf2 = buildRealPdf([
      {
        lines: [
          { text: 'Match Customer A' },
          { text: 'SKILLS' },
          { text: 'Python, Docker, Kubernetes' },
        ],
      },
    ]);
    const form2 = new FormData();
    form2.append('file', new File([new Uint8Array(pdf2)], 'r2.pdf', { type: 'application/pdf' }));
    const up2 = await app.handleRequest(
      new Request('http://localhost:8787/api/profile/resume', {
        method: 'POST',
        headers: { Cookie: custA.cookie, 'X-CSRF-Token': custA.csrfToken },
        body: form2,
      })
    );
    expect(up2.status).toBe(200);

    const staleFetch = await apiJson(app, `/api/jobs/${job.id}`, { cookie: custA.cookie });
    expect((staleFetch.json.job as JobOpportunity).matchStale).toBe(true);
    expect((staleFetch.json.job as JobOpportunity).fitScore).toBe(33);

    // 5. Recalculating updates score cleanly to 100% & clears matchStale
    const recalcRes = await apiJson(app, `/api/jobs/${job.id}/recalculate`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: {},
    });
    expect(recalcRes.status).toBe(200);
    const refreshed = recalcRes.json.job as JobOpportunity;
    expect(refreshed.matchStale).toBe(false);
    expect(refreshed.fitScore).toBe(100);
    expect(refreshed.fitBand).toBe('Strong Alignment');

    // 6. Security: Unauthenticated (401) & Customer B IDOR (403) blocked on recalculate/requirements/description
    expect(
      (await apiJson(app, `/api/jobs/${job.id}/recalculate`, { method: 'POST', body: {} })).status
    ).toBe(401);
    expect(
      (
        await apiJson(app, `/api/jobs/${job.id}/recalculate`, {
          method: 'POST',
          cookie: custB.cookie,
          csrfToken: custB.csrfToken,
          body: {},
        })
      ).status
    ).toBe(403);
    expect(
      (
        await apiJson(app, `/api/jobs/${job.id}/requirements`, {
          method: 'PUT',
          cookie: custB.cookie,
          csrfToken: custB.csrfToken,
          body: { requiredSkills: ['Python'] },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await apiJson(app, `/api/jobs/${job.id}/description`, {
          method: 'PUT',
          cookie: custB.cookie,
          csrfToken: custB.csrfToken,
          body: { description: 'Required: Rust' },
        })
      ).status
    ).toBe(403);

    // 7. Customer requirement edit rejects score manipulation (400) & applies valid adjustments
    const tamperReq = await apiJson(app, `/api/jobs/${job.id}/requirements`, {
      method: 'PUT',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { requiredSkills: ['Python'], fitScore: 99 },
    });
    expect(tamperReq.status).toBe(400);

    const reqEdit = await apiJson(app, `/api/jobs/${job.id}/requirements`, {
      method: 'PUT',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { requiredSkills: ['Python', 'Terraform'], preferredSkills: ['Docker'], minYearsExperience: null },
    });
    expect(reqEdit.status).toBe(200);
    const reqUpdatedJob = reqEdit.json.job as JobOpportunity;
    expect(reqUpdatedJob.fitScore !== null && reqUpdatedJob.fitScore < 100).toBe(true);
    expect(reqUpdatedJob.matchReport?.requirements.requiredSkills.map((s) => s.name)).toEqual([
      'Python',
      'Terraform',
    ]);

    // 8. Job description edit re-extracts fresh requirements, recalculates score, and resets packet approval
    const jdEdit = await apiJson(app, `/api/jobs/${job.id}/description`, {
      method: 'PUT',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { description: 'We now strictly require Rust and Java only.' },
    });
    expect(jdEdit.status).toBe(200);
    const jdUpdated = jdEdit.json.job as JobOpportunity;
    expect(jdUpdated.fitScore).toBe(0);
    expect(jdUpdated.fitBand).toBe('Limited Alignment');
    expect(jdUpdated.approvedByCustomer).toBe(false);
    expect(jdUpdated.matchStale).toBe(false);
  });

  test('Safe DB migration preserves legacy jobs, relaxes fit_score constraint, and flags 81% legacy rows as outdated/unverified', async () => {
    const legacyDb = new Database(':memory:');
    // Simulate pre-Finding-4 schema with fit_score INTEGER NOT NULL and contaminated 81% row
    legacyDb.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'customer',
        region TEXT NOT NULL DEFAULT 'IN',
        plan TEXT NOT NULL DEFAULT 'free',
        created_at TEXT NOT NULL
      );
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        location TEXT NOT NULL,
        arrangement TEXT NOT NULL,
        source_url TEXT NOT NULL,
        description TEXT NOT NULL,
        fit_band TEXT NOT NULL,
        fit_score INTEGER NOT NULL,
        matched_skills_json TEXT NOT NULL,
        missing_evidence_json TEXT NOT NULL,
        uncertainty_notes TEXT NOT NULL,
        status TEXT NOT NULL,
        delegated_to_specialist INTEGER NOT NULL DEFAULT 0,
        approved_by_customer INTEGER NOT NULL DEFAULT 0,
        active_resume_version TEXT NOT NULL,
        versions_json TEXT NOT NULL,
        submission_evidence_json TEXT,
        next_action TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO users VALUES ('u-leg', 'Legacy User', 'legacy@test.com', 'hash', 'customer', 'IN', 'free', '2025-01-01');
      INSERT INTO jobs VALUES (
        'j-legacy-81', 'u-leg', 'Associate', 'OldCorp', 'Remote', 'Remote', '',
        'Motivated team player.', 'Moderate Alignment', 81,
        '["Core Engineering Delivery","Production System Ownership"]',
        '["General experience"]', 'Old unversioned heuristic',
        'Preparing', 0, 0, 'v1.0', '[]', NULL, 'Review', '2025-01-01'
      );
    `);

    ensureSchema(legacyDb);

    const cols = legacyDb.query('PRAGMA table_info(jobs)').all() as Array<{
      name: string;
      notnull: number;
    }>;
    const fitScoreCol = cols.find((c) => c.name === 'fit_score')!;
    expect(fitScoreCol.notnull).toBe(0); // Nullable without dropping historical table

    const migratedRow = legacyDb
      .query('SELECT * FROM jobs WHERE id = ?')
      .get('j-legacy-81') as Record<string, unknown>;
    expect(Number(migratedRow.fit_score)).toBe(81); // Historical record preserved
    expect(String(migratedRow.match_version)).toBe('legacy-unverified');
    expect(Number(migratedRow.match_stale)).toBe(1);
    expect(String(migratedRow.uncertainty_notes)).toContain('[OUTDATED LEGACY MATCH');

    const auditEntry = legacyDb
      .query("SELECT * FROM audit_logs WHERE action = 'MATCHING_LEGACY_MIGRATION_AUDIT'")
      .get() as Record<string, unknown> | null;
    expect(auditEntry).not.toBeNull();
    expect(JSON.parse(String(auditEntry!.metadata_json)).contaminatedLegacyJobs).toBe(1);

    legacyDb.close();
  });

  test('analyzeJobFit compatibility wrapper produces zero fabricated data', () => {
    const emptyStruct = createEmptyStructuredResume('doc-empty');
    const blank = buildProfileFixture({
      yearsExperience: null,
      structuredResume: emptyStruct,
      resumeStatus: 'not_uploaded',
      resumeRawText: '',
    });

    const job: JobOpportunity = analyzeJobFit(
      blank,
      'Principal Engineer',
      'ZeroCorp',
      'Required: Python, Kubernetes.',
      ''
    );
    expect(job.fitScore).toBeNull();
    expect(job.fitBand).toBe('Insufficient Evidence');
    expect(job.matchedSkills).toEqual([]);
  });
});
