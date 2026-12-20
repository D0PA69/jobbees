import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { flattenCategorizedSkills, StructuredResumeData } from '../shared/resume';
import { createApp } from '../server/app';
import { SESSION_COOKIE_NAME } from '../server/authz';
import { createUserRecord, ensureSchema } from '../server/db';
import { MAX_RESUME_BYTES, OcrEngine } from '../server/pdfExtractor';
import { groundLlmStructuredOutput } from '../server/resumeStructurer';
import { analyzeJobFit } from '../src/utils/careerEngine';
import { CareerProfile } from '../src/types/jobbees';
import { buildCorruptedPdfBytes, buildRealPdf } from './pdf-fixture-builder';

const PROJECT_ROOT = process.cwd();

async function loginFixture(
  app: ReturnType<typeof createApp>,
  email: string,
  password: string
) {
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

async function uploadMultipartResume(
  app: ReturnType<typeof createApp>,
  cookie: string,
  csrfToken: string,
  fileName: string,
  mimeType: string,
  bytes: Uint8Array
) {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(bytes)], fileName, { type: mimeType }));

  const res = await app.handleRequest(
    new Request('http://localhost:8787/api/profile/resume', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'X-CSRF-Token': csrfToken,
      },
      body: form,
    })
  );
  const json = (await res.json()) as Record<string, unknown>;
  return { res, status: res.status, json };
}

describe('Finding 3: Genuine PDF Parsing, Zero Fabrication, OCR & Secure Storage', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;
  let vaultDir: string;

  const CUST_A_PASS = 'ResumeCustA!2026';
  const CUST_B_PASS = 'ResumeCustB!2026';

  beforeEach(async () => {
    db = new Database(':memory:');
    ensureSchema(db);
    vaultDir = mkdtempSync(join(tmpdir(), 'jobbees-vault-'));
    app = createApp({ db, resumeVaultDir: vaultDir });

    await createUserRecord(db, {
      fullName: 'Resume Customer A',
      email: 'resume-a@example.test',
      password: CUST_A_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'pro',
    });
    await createUserRecord(db, {
      fullName: 'Resume Customer B',
      email: 'resume-b@example.test',
      password: CUST_B_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'free',
    });
  });

  afterEach(() => {
    db.close();
    try {
      rmSync(vaultDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  test('Valid text-based PDF extracts genuine personal info, summary, skills, employment, education, projects & certifications with page provenance', async () => {
    const cust = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);

    const pdfBytes = buildRealPdf([
      {
        lines: [
          { text: 'Nikhil Rao | Bengaluru, India | nikhil.rao@example.org | +91-9845011223' },
          { text: 'https://linkedin.com/in/nikhil-rao-data' },
          { text: 'SUMMARY' },
          { text: 'Data architect specializing in Python ETL workflows and Snowflake analytics.' },
          { text: 'SKILLS' },
          { text: 'Languages: Python, SQL' },
          { text: 'Databases: Snowflake, PostgreSQL' },
          { text: 'EXPERIENCE' },
          { text: 'Lead Data Architect, FinLedger Labs (Jan 2021 - Present)' },
          { text: '- Built real-time Python reconciliation pipelines reducing close latency by 35%.' },
          { text: 'EDUCATION' },
          { text: 'M.S. Data Science, IISc Bengaluru, 2019' },
          { text: 'PROJECTS' },
          { text: 'OpenLedger Schema Validator - https://github.com/nikhil/validator' },
          { text: 'CERTIFICATIONS' },
          { text: 'SnowPro Core Certification | Snowflake | 2023' },
        ],
      },
    ]);

    const upload = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'nikhil_resume.pdf',
      'application/pdf',
      pdfBytes
    );
    expect(upload.status).toBe(200);

    const profile = upload.json.profile as CareerProfile;
    expect(profile.resumeFileName).toBe('nikhil_resume.pdf');
    expect(profile.resumeStatus).toBe('awaiting_customer_review');
    expect(profile.ocrRequired).toBe(false);
    expect(profile.resumeRawText).toContain('Nikhil Rao');
    expect(profile.resumeRawText).toContain('Snowflake');

    const sr = profile.structuredResume;
    expect(sr.personal.fullName).toBe('Nikhil Rao');
    expect(sr.personal.email).toBe('nikhil.rao@example.org');
    expect(sr.personal.location).toBe('Bengaluru, India');
    expect(sr.personal.links).toContain('https://linkedin.com/in/nikhil-rao-data');
    expect(sr.summary.explicitSummary).toContain('Python ETL workflows');
    expect(sr.summary.aiSuggestedSummary).toBeNull();

    const flatSkills = flattenCategorizedSkills(sr.skills);
    expect(flatSkills).toContain('Python');
    expect(flatSkills).toContain('SQL');
    expect(flatSkills).toContain('Snowflake');
    expect(flatSkills).toContain('PostgreSQL');
    // Must NEVER inject unmentioned generic defaults like React, AWS, Terraform, Kubernetes
    expect(flatSkills).not.toContain('React');
    expect(flatSkills).not.toContain('AWS');
    expect(flatSkills).not.toContain('Terraform');
    expect(flatSkills).not.toContain('Kubernetes');

    expect(sr.employment.length).toBe(1);
    expect(sr.employment[0].employer).toBe('FinLedger Labs');
    expect(sr.employment[0].title).toBe('Lead Data Architect');
    expect(sr.employment[0].startDate).toBe('Jan 2021');
    expect(sr.employment[0].endDate).toBe('Present');
    expect(sr.employment[0].sourcePage).toBe(1);
    expect(sr.employment[0].method).toBe('pdf_text');

    expect(sr.education.length).toBe(1);
    expect(sr.education[0].degree).toBe('M.S.');
    expect(sr.education[0].graduationYear).toBe('2019');
    expect(sr.projects.length).toBe(1);
    expect(sr.certifications.length).toBe(1);
    expect(sr.provenance.some((p) => p.pageNumber === 1 && p.method === 'pdf_text')).toBe(true);
  });

  test('Multi-page PDF extracts authentic content across all pages with per-page provenance', async () => {
    const cust = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);

    const multiPagePdf = buildRealPdf([
      {
        lines: [
          { text: 'Mira Kulkarni | Pune | mira@kulkarni.dev' },
          { text: 'EXPERIENCE' },
          { text: 'Product Designer, CraftWorks (Mar 2020 - Dec 2022)' },
          { text: '- Led Figma design systems across mobile banking flows.' },
        ],
      },
      {
        lines: [
          { text: 'SKILLS' },
          { text: 'Design Systems, Figma, UX Research' },
        ],
      },
      {
        lines: [
          { text: 'EDUCATION' },
          { text: 'B.Des Industrial Design, NID Ahmedabad, 2019' },
        ],
      },
    ]);

    const res = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'mira_multipage.pdf',
      'application/pdf',
      multiPagePdf
    );
    expect(res.status).toBe(200);

    const profile = res.json.profile as CareerProfile;
    expect(profile.structuredResume.diagnostics.pageCount).toBe(3);
    expect(profile.structuredResume.diagnostics.textBasedPages).toEqual([1, 2, 3]);
    expect(profile.structuredResume.employment[0].sourcePage).toBe(1);
    expect(flattenCategorizedSkills(profile.structuredResume.skills)).toContain('Figma');
    expect(profile.structuredResume.education[0].sourcePage).toBe(3);
    expect(profile.structuredResume.education[0].graduationYear).toBe('2019');
  });

  test('Resume without skills, employment, education, or summary leaves missing sections unavailable (never fabricated)', async () => {
    const cust = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);

    const proseOnlyPdf = buildRealPdf([
      {
        lines: [
          { text: 'Aarav Sen' },
          { text: 'Community archivist curating regional folk music recordings in Kolkata.' },
          { text: 'LANGUAGES' },
          { text: 'Bengali, Hindi, English' },
        ],
      },
    ]);

    const res = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'minimal_bio.pdf',
      'application/pdf',
      proseOnlyPdf
    );
    expect(res.status).toBe(200);

    const profile = res.json.profile as CareerProfile;
    expect(profile.resumeStatus).toBe('completed_with_warnings');
    expect(profile.yearsExperience).toBeNull();
    expect(profile.structuredResume.totalYearsIdentified).toBeNull();
    expect(flattenCategorizedSkills(profile.structuredResume.skills)).toEqual([]);
    expect(profile.structuredResume.employment).toEqual([]);
    expect(profile.structuredResume.education).toEqual([]);
    expect(profile.structuredResume.summary.explicitSummary).toBeNull();
    expect(profile.structuredResume.additional.spokenLanguages).toEqual(['Bengali', 'Hindi', 'English']);
    expect(profile.resumeWarnings.some((w) => w.includes('No recognizable skills'))).toBe(true);
    expect(profile.extractedFacts).toEqual([]);

    // Resume with ONLY projects/education must NOT convert projects into employment or assume experience years
    const studentPdf = buildRealPdf([
      {
        lines: [
          { text: 'Diya Mehta' },
          { text: 'EDUCATION' },
          { text: 'B.S. Computer Science, Delhi University, 2026' },
          { text: 'PROJECTS' },
          { text: 'Campus Transit Tracker using TypeScript and SQLite' },
        ],
      },
    ]);

    const stuRes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'student_grad.pdf',
      'application/pdf',
      studentPdf
    );
    expect(stuRes.status).toBe(200);
    const stuProf = stuRes.json.profile as CareerProfile;
    expect(stuProf.structuredResume.employment).toEqual([]);
    expect(stuProf.structuredResume.projects.length).toBe(1);
    expect(stuProf.structuredResume.totalYearsIdentified).toBeNull();
    expect(stuProf.yearsExperience).toBeNull();
    expect(flattenCategorizedSkills(stuProf.structuredResume.skills)).toContain('TypeScript');
    expect(flattenCategorizedSkills(stuProf.structuredResume.skills)).not.toContain('Kubernetes');
  });

  test('PDF with Unicode accents and two-column layout preserves characters and emits layout review warning', async () => {
    const cust = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);

    const twoColUnicodePdf = buildRealPdf([
      {
        lines: [
          { text: 'Anaïs García | Zürich', x: 60, y: 760 },
          // Left column
          { text: 'EXPERIENCE', x: 60, y: 710 },
          { text: 'Operations Lead, Café Zurich (2022 - Present)', x: 60, y: 690 },
          { text: '- Led regional hospitality teams.', x: 60, y: 670 },
          { text: '- Audited supplier logistics.', x: 60, y: 650 },
          { text: '- Improved inventory cycles.', x: 60, y: 630 },
          // Right column overlapping Y positions
          { text: 'SKILLS', x: 350, y: 710 },
          { text: 'Supply Chain, GAAP Accounting', x: 350, y: 690 },
          { text: 'EDUCATION', x: 350, y: 665 },
          { text: 'M.B.A. Operations, ETH Zürich, 2021', x: 350, y: 645 },
          { text: 'LANGUAGES: French, Spanish, German', x: 350, y: 620 },
        ],
      },
    ]);

    const res = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'anais_two_col.pdf',
      'application/pdf',
      twoColUnicodePdf
    );
    expect(res.status).toBe(200);
    const profile = res.json.profile as CareerProfile;
    expect(profile.resumeRawText).toContain('Anaïs García');
    expect(profile.resumeRawText).toContain('Café');
    expect(profile.resumeRawText).toContain('Zürich');
    expect(profile.resumeStatus).toBe('completed_with_warnings');
    expect(profile.structuredResume.diagnostics.layoutNotes.length).toBeGreaterThanOrEqual(1);
    expect(flattenCategorizedSkills(profile.structuredResume.skills)).toContain('Supply Chain');
  });

  test('Empty PDF, Corrupted PDF, Encrypted PDF, and Excessive Page Count fail safely with zero fabricated data', async () => {
    const cust = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);

    // 1. Blank empty stream PDF
    const emptyPdf = buildRealPdf([{ lines: [] }]);
    const emptyRes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'empty.pdf',
      'application/pdf',
      emptyPdf
    );
    expect(emptyRes.status).toBe(422);
    expect(emptyRes.json.error).toBe('PDF_NO_EXTRACTABLE_TEXT');
    expect((emptyRes.json.profile as CareerProfile).extractedFacts).toEqual([]);

    // 2. Corrupted PDF
    const corruptRes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'corrupt.pdf',
      'application/pdf',
      buildCorruptedPdfBytes()
    );
    expect(corruptRes.status).toBe(422);
    expect(corruptRes.json.error).toBe('PDF_CORRUPTED');
    expect((corruptRes.json.profile as CareerProfile).resumeStatus).toBe('failed');

    // 3. Encrypted PDF
    const encPdf = buildRealPdf(
      [{ lines: [{ text: 'Protected resume text' }] }],
      { encrypted: true }
    );
    const encRes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'encrypted.pdf',
      'application/pdf',
      encPdf
    );
    expect(encRes.status).toBe(422);
    expect(encRes.json.error).toBe('PDF_ENCRYPTED');

    // 4. Excessive page count (> 15 pages)
    const manyPagesPdf = buildRealPdf(
      Array.from({ length: 17 }, (_, i) => ({
        lines: [{ text: `Page ${i + 1} content line with Python SQL` }],
      }))
    );
    const tooLongRes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'too_many_pages.pdf',
      'application/pdf',
      manyPagesPdf
    );
    expect(tooLongRes.status).toBe(422);
    expect(tooLongRes.json.error).toBe('PDF_TOO_MANY_PAGES');
    expect((tooLongRes.json.profile as CareerProfile).resumeRawText).toBe('');
  });

  test('Image-only scanned PDF triggers OCR_REQUIRED without fabrication, and supports explicit OCR retry once OCR becomes available', async () => {
    const cust = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);
    const scannedPdf = buildRealPdf([{ imageOnly: true }, { imageOnly: true }]);

    // Step 1: Host without OCR detects scanned PDF cleanly as ocr_required
    const scanRes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'scanned_resume.pdf',
      'application/pdf',
      scannedPdf
    );
    expect(scanRes.status).toBe(200);
    const scanProf = scanRes.json.profile as CareerProfile;
    expect(scanProf.resumeStatus).toBe('ocr_required');
    expect(scanProf.ocrRequired).toBe(true);
    expect(scanProf.structuredResume.diagnostics.documentType).toBe('scanned_pdf');
    expect(scanProf.structuredResume.diagnostics.imageOnlyPages).toEqual([1, 2]);
    expect(scanProf.resumeRawText).toBe('');
    expect(scanProf.extractedFacts).toEqual([]);
    expect(scanProf.resumeWarnings.some((w) => w.includes('OCR is unavailable'))).toBe(true);

    // Original binary is preserved on retry while OCR still unavailable -> zero fabrication
    const retryStillOff = await app.handleRequest(
      new Request('http://localhost:8787/api/profile/resume/retry', {
        method: 'POST',
        headers: {
          Cookie: cust.cookie,
          'X-CSRF-Token': cust.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      })
    );
    expect(retryStillOff.status).toBe(200);
    const afterRetryOff = ((await retryStillOff.json()) as Record<string, unknown>).profile as CareerProfile;
    expect(afterRetryOff.resumeStatus).toBe('ocr_required');
    expect(afterRetryOff.extractedFacts).toEqual([]);

    // Step 2: Retry same preserved PDF against app configured with genuine OCR engine
    const mockGenuineOcrEngine: OcrEngine = {
      isAvailable: () => true,
      async extractText() {
        return {
          available: true,
          pages: [
            {
              pageNumber: 1,
              text: 'Rohan Nair\nSKILLS\nAccounting, Financial Modeling\nEDUCATION\nB.Com Commerce, Mumbai University, 2020',
              confidenceNote: 'OCR stage completed; verify figures manually',
            },
          ],
        };
      },
    };
    const ocrApp = createApp({ db, resumeVaultDir: vaultDir, ocrEngine: mockGenuineOcrEngine });
    const retryWithOcr = await ocrApp.handleRequest(
      new Request('http://localhost:8787/api/profile/resume/retry', {
        method: 'POST',
        headers: {
          Cookie: cust.cookie,
          'X-CSRF-Token': cust.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      })
    );
    expect(retryWithOcr.status).toBe(200);
    const ocrProf = ((await retryWithOcr.json()) as Record<string, unknown>).profile as CareerProfile;
    expect(ocrProf.resumeStatus).toBe('completed_with_warnings');
    expect(ocrProf.ocrRequired).toBe(false);
    expect(ocrProf.resumeWarnings.some((w) => w.includes('OCR output may contain character misrecognition'))).toBe(true);
    expect(flattenCategorizedSkills(ocrProf.structuredResume.skills)).toContain('Financial Modeling');
    expect(ocrProf.structuredResume.education[0].method).toBe('ocr');
  });

  test('File upload validation blocks disguised PDFs, spoofed non-PDFs uploaded as .pdf, empty files, and oversized uploads', async () => {
    const cust = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);

    // 1. Real PDF disguised with .txt extension
    const validPdf = buildRealPdf([{ lines: [{ text: 'Real PDF Bytes' }] }]);
    const disguisedPdf = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'resume.txt',
      'text/plain',
      validPdf
    );
    expect(disguisedPdf.status).toBe(422);
    expect(disguisedPdf.json.error).toBe('EXTENSION_CONTENT_MISMATCH');

    // 2. Non-PDF (plain text / PNG header) uploaded as resume.pdf
    const fakePdfTxt = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'fake.pdf',
      'application/pdf',
      new TextEncoder().encode('Not really a PDF document')
    );
    expect(fakePdfTxt.status).toBe(422);
    expect(fakePdfTxt.json.error).toBe('INVALID_FILE_SIGNATURE');

    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const fakePdfPng = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'image.pdf',
      'application/pdf',
      pngHeader
    );
    expect(fakePdfPng.status).toBe(422);

    // 3. Unsupported format (.docx/.exe)
    const unsupported = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'script.exe',
      'application/octet-stream',
      new Uint8Array([0x4d, 0x5a, 0x90, 0x00])
    );
    expect(unsupported.status).toBe(415);

    // 4. Empty 0-byte upload
    const emptyBytes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'empty.pdf',
      'application/pdf',
      new Uint8Array(0)
    );
    expect(emptyBytes.status).toBe(422);
    expect(emptyBytes.json.error).toBe('EMPTY_FILE');

    // 5. Oversized upload (> 8 MB)
    const oversized = new Uint8Array(MAX_RESUME_BYTES + 1024);
    oversized.set([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
    const bigRes = await uploadMultipartResume(
      app,
      cust.cookie,
      cust.csrfToken,
      'huge.pdf',
      'application/pdf',
      oversized
    );
    expect(bigRes.status).toBe(413);
    expect(bigRes.json.error).toBe('FILE_TOO_LARGE');
  });

  test('AI grounding rejects hallucinated skills/employment/degrees/years and keeps unsupported fields null', () => {
    const pages = [
      {
        pageNumber: 1,
        text: 'Sara Ali\nSKILLS\nPython, SQL\nEDUCATION\nB.A. Economics, UCLA, 2020',
        charCount: 65,
        imageOpsCount: 0,
        method: 'pdf_text' as const,
        layoutNotes: [],
      },
    ];

    const aiHallucinated: Partial<StructuredResumeData> = {
      personal: {
        fullName: 'Sara Ali',
        email: 'sara@hallucinated.com',
        phone: null,
        location: null,
        links: [],
      },
      skills: {
        technical: ['Python', 'Kubernetes', 'Terraform'], // Kubernetes & Terraform fabricated
        languages: ['Python', 'SQL', 'Rust'], // Rust fabricated
        frameworks: ['React'], // Fabricated
        databases: [],
        tools: [],
        platforms: ['AWS'], // Fabricated
        domain: [],
        soft: [],
      },
      employment: [
        {
          id: 'ai-emp-1',
          employer: 'Fabricated Corp',
          title: 'Principal Engineer',
          startDate: '2018',
          endDate: '2025',
          description: 'Built AWS infra',
          responsibilities: [],
          achievements: [],
          technologies: ['AWS'],
          verified: false,
          customerEdited: false,
          sourcePage: 1,
          sourceSnippet: null,
          method: 'ai_assisted',
        },
      ],
      education: [
        {
          id: 'ai-edu-1',
          institution: 'UCLA',
          degree: 'B.A.',
          fieldOfStudy: 'Economics',
          graduationYear: '2020',
          details: 'B.A. Economics, UCLA, 2020',
          verified: false,
          customerEdited: false,
          sourcePage: 1,
          sourceSnippet: null,
          method: 'ai_assisted',
        },
        {
          id: 'ai-edu-2',
          institution: 'Stanford University',
          degree: 'Ph.D.',
          fieldOfStudy: 'CS',
          graduationYear: '2024',
          details: 'Ph.D. CS Stanford',
          verified: false,
          customerEdited: false,
          sourcePage: 1,
          sourceSnippet: null,
          method: 'ai_assisted',
        },
      ],
      summary: {
        explicitSummary: 'Invented 8 years executive summary',
        explicitHeadline: null,
        aiSuggestedSummary: 'Python & SQL analyst.',
      },
      totalYearsIdentified: 8,
    };

    const { structured, rejectedClaims } = groundLlmStructuredOutput('doc-ai-1', pages, aiHallucinated);
    expect(structured.personal.fullName).toBe('Sara Ali');
    expect(structured.personal.email).toBeNull();
    expect(flattenCategorizedSkills(structured.skills)).toEqual(['Python', 'SQL']);
    expect(structured.employment).toEqual([]);
    expect(structured.education.length).toBe(1);
    expect(structured.education[0].institution).toBe('UCLA');
    expect(structured.summary.explicitSummary).toBeNull();
    expect(structured.totalYearsIdentified).toBeNull();
    expect(rejectedClaims).toContain('skills.platforms:AWS');
    expect(rejectedClaims).toContain('employment:Fabricated Corp');
    expect(rejectedClaims).toContain('totalYearsIdentified:8');
  });

  test('Customer review/edits persist across reloads, cross-user resume downloads return 403, and downstream job matching uses strictly verified data', async () => {
    const custA = await loginFixture(app, 'resume-a@example.test', CUST_A_PASS);
    const custB = await loginFixture(app, 'resume-b@example.test', CUST_B_PASS);

    // 1. Before verifying any resume or facts, job matching MUST yield 0% and zero fake skills
    const unverifiedJobRes = await app.handleRequest(
      new Request('http://localhost:8787/api/jobs', {
        method: 'POST',
        headers: {
          Cookie: custA.cookie,
          'X-CSRF-Token': custA.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Backend Engineer',
          company: 'Acme',
          description: 'Need Go, Kubernetes, Terraform, AWS skills.',
        }),
      })
    );
    expect(unverifiedJobRes.status).toBe(201);
    const unverifiedJob = ((await unverifiedJobRes.json()) as Record<string, unknown>).job as Record<
      string,
      unknown
    >;
    expect(unverifiedJob.matchedSkills).toEqual([]);
    expect(unverifiedJob.fitScore).toBeNull();
    expect(unverifiedJob.fitBand).toBe('Insufficient Evidence');

    // 2. Upload real PDF
    const pdf = buildRealPdf([
      {
        lines: [
          { text: 'Resume Customer A' },
          { text: 'SKILLS' },
          { text: 'Go, PostgreSQL' },
        ],
      },
    ]);
    const upRes = await uploadMultipartResume(
      app,
      custA.cookie,
      custA.csrfToken,
      'cust_a.pdf',
      'application/pdf',
      pdf
    );
    expect(upRes.status).toBe(200);
    const profBeforeEdit = upRes.json.profile as CareerProfile;
    const docId = profBeforeEdit.activeResumeId!;

    // 3. Customer B cannot download Customer A's stored resume binary -> 403 IDOR
    const idorDownload = await app.handleRequest(
      new Request(`http://localhost:8787/api/profile/resume/document?id=${encodeURIComponent(docId)}`, {
        method: 'GET',
        headers: { Cookie: custB.cookie },
      })
    );
    expect(idorDownload.status).toBe(403);

    // Owner A can download exact stored original PDF bytes cleanly
    const ownerDownload = await app.handleRequest(
      new Request(`http://localhost:8787/api/profile/resume/document?id=${encodeURIComponent(docId)}`, {
        method: 'GET',
        headers: { Cookie: custA.cookie },
      })
    );
    expect(ownerDownload.status).toBe(200);
    expect(ownerDownload.headers.get('content-disposition')).toContain('cust_a.pdf');

    // 4. Customer edits structured resume (corrects skill list and marks Customer Verified)
    const edited: StructuredResumeData = {
      ...profBeforeEdit.structuredResume,
      skills: {
        ...profBeforeEdit.structuredResume.skills,
        languages: ['Go', 'TypeScript'],
      },
    };
    const saveRes = await app.handleRequest(
      new Request('http://localhost:8787/api/profile/resume/structured', {
        method: 'PUT',
        headers: {
          Cookie: custA.cookie,
          'X-CSRF-Token': custA.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ structured: edited, markVerified: true }),
      })
    );
    expect(saveRes.status).toBe(200);
    const savedProf = ((await saveRes.json()) as Record<string, unknown>).profile as CareerProfile;
    expect(savedProf.resumeStatus).toBe('customer_verified');
    expect(flattenCategorizedSkills(savedProf.structuredResume.skills)).toContain('TypeScript');

    // Retrieve persisted workspace & verify job matcher now sees strictly customer-verified 'Go'
    const wsRes = await app.handleRequest(
      new Request('http://localhost:8787/api/atelier/workspace', {
        headers: { Cookie: custA.cookie },
      })
    );
    const wsProf = ((await wsRes.json()) as Record<string, unknown>).profile as CareerProfile;
    expect(wsProf.resumeStatus).toBe('customer_verified');
    expect(wsProf.structuredResume.skills.languages).toContain('TypeScript');

    const verifiedJobRes = await app.handleRequest(
      new Request('http://localhost:8787/api/jobs', {
        method: 'POST',
        headers: {
          Cookie: custA.cookie,
          'X-CSRF-Token': custA.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Backend Engineer',
          company: 'Acme Verified',
          description: 'Need Go and PostgreSQL.',
        }),
      })
    );
    const verifiedJob = ((await verifiedJobRes.json()) as Record<string, unknown>).job as Record<
      string,
      unknown
    >;
    expect(verifiedJob.matchedSkills).toEqual(['Go', 'PostgreSQL']);
    expect(Number(verifiedJob.fitScore)).toBeGreaterThan(50);

    // Explicitly verify delete removes vault document cleanly
    const delRes = await app.handleRequest(
      new Request('http://localhost:8787/api/profile/resume', {
        method: 'DELETE',
        headers: { Cookie: custA.cookie, 'X-CSRF-Token': custA.csrfToken },
      })
    );
    expect(delRes.status).toBe(200);
    const afterDelDoc = await app.handleRequest(
      new Request(`http://localhost:8787/api/profile/resume/document?id=${encodeURIComponent(docId)}`, {
        method: 'GET',
        headers: { Cookie: custA.cookie },
      })
    );
    expect(afterDelDoc.status).toBe(404);
  });

  test('Legacy DB migration clears untouched fake defaults and flags contaminated historical resumes for customer review', () => {
    const legacyDb = new Database(':memory:');
    legacyDb.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer',
        region TEXT NOT NULL DEFAULT 'IN', plan TEXT NOT NULL DEFAULT 'free',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE career_profiles (
        user_id TEXT PRIMARY KEY, full_name TEXT NOT NULL, headline TEXT NOT NULL,
        years_experience REAL NOT NULL DEFAULT 3, current_location TEXT NOT NULL,
        preferred_locations_json TEXT NOT NULL, target_roles_json TEXT NOT NULL,
        work_arrangement TEXT NOT NULL, compensation_floor TEXT NOT NULL, summary TEXT NOT NULL,
        resume_file_name TEXT, resume_uploaded_at TEXT, resume_size_label TEXT,
        resume_raw_text TEXT NOT NULL DEFAULT '', extracted_facts_json TEXT NOT NULL,
        skill_gaps_json TEXT NOT NULL, roadmap_json TEXT NOT NULL, linkedin_recs_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);

    const now = new Date().toISOString();
    legacyDb.query('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'u1', 'User One', 'u1@example.test', 'h', 'customer', 'IN', 'free', now, now
    );
    legacyDb.query('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'u2', 'User Two', 'u2@example.test', 'h', 'customer', 'IN', 'free', now, now
    );

    // U1: Old untouched synthetic starter profile (years=4, Mid-Career Technology Professional)
    legacyDb
      .query('INSERT INTO career_profiles VALUES (?, ?, ?, 4, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)')
      .run('u1', 'User One', 'Mid-Career Technology Professional', 'Bengaluru', '["Bengaluru"]', '["Senior Software Engineer"]', 'Hybrid', 'TBD', 'Default summary', '', '[]', '[]', '[]', '[]', now);

    // U2: Contaminated historical PDF upload carrying old fabricated template text + 1 customer confirmed item
    const oldContaminatedFacts = [
      {
        id: 'f-confirmed',
        category: 'Experience',
        label: 'Verified line',
        detail: 'Owned accounting ledger audits',
        source: 'confirmed',
        verified: true,
      },
      {
        id: 'f-legacy-fake',
        category: 'Skill',
        label: 'Extracted Technical Stack (3 signals)',
        detail: 'Core engineering & architecture skills detected from uploaded file.',
        source: 'ai-suggestion',
        verified: false,
      },
    ];
    legacyDb
      .query('INSERT INTO career_profiles VALUES (?, ?, ?, 4.5, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        'u2',
        'User Two',
        'Accountant',
        'Mumbai',
        '["Mumbai"]',
        '[]',
        'Hybrid',
        '',
        'Old summary',
        'my_cv.pdf',
        '2026-12-01',
        '42 KB',
        'Extracted text snapshot from my_cv.pdf: 4.5 years experience in Go, TypeScript...',
        JSON.stringify(oldContaminatedFacts),
        '[]',
        '[]',
        '[]',
        now
      );

    ensureSchema(legacyDb);

    // U1 synthetic defaults cleaned cleanly without deleting user row
    const u1 = legacyDb.query('SELECT * FROM career_profiles WHERE user_id = ?').get('u1') as Record<string, unknown>;
    expect(u1.headline).toBe('');
    expect(u1.years_experience).toBeNull();
    expect(u1.resume_status).toBe('not_uploaded');

    // U2 flagged for customer review, confirmed fact preserved, fake item quarantined as legacy-unverified
    const u2 = legacyDb.query('SELECT * FROM career_profiles WHERE user_id = ?').get('u2') as Record<string, unknown>;
    expect(u2.resume_status).toBe('awaiting_customer_review');
    const u2Facts = JSON.parse(String(u2.extracted_facts_json)) as Array<Record<string, unknown>>;
    expect(u2Facts.find((f) => f.id === 'f-confirmed')?.verified).toBe(true);
    expect(u2Facts.find((f) => f.id === 'f-legacy-fake')?.verified).toBe(false);
    expect(u2Facts.find((f) => f.id === 'f-legacy-fake')?.source).toBe('legacy-unverified');

    legacyDb.close();
  });

  test('Regression guard: codebase contains zero fabricated resume fallbacks or sample engineering loaders', () => {
    const intTab = readFileSync(
      join(PROJECT_ROOT, 'src', 'components', 'atelier', 'IntelligenceTab.tsx'),
      'utf8'
    );
    const engine = readFileSync(
      join(PROJECT_ROOT, 'src', 'utils', 'careerEngine.ts'),
      'utf8'
    );
    expect(intTab).not.toContain('SAMPLE_RESUME_TEXT');
    expect(intTab).not.toContain('Load Sample DevOps Resume');
    expect(intTab).not.toContain("startsWith('%PDF')");
    expect(engine).not.toContain('extractResumeFacts');
    expect(engine).not.toContain('Core engineering & architecture skills detected');
    expect(engine).not.toContain('Core Engineering Delivery');
    expect(engine).not.toContain('4.5');

    // Verify analyzeJobFit on completely blank profile leaves matchedSkills empty
    const res = analyzeJobFit(
      {
        fullName: 'Empty User',
        headline: '',
        yearsExperience: null,
        currentLocation: 'IN',
        preferredLocations: [],
        targetRoles: [],
        workArrangement: 'Remote',
        compensationFloor: '',
        summary: '',
        activeResumeId: null,
        resumeFileName: null,
        resumeUploadedAt: null,
        resumeSizeLabel: null,
        resumeRawText: '',
        resumeStatus: 'not_uploaded',
        resumeError: null,
        resumeWarnings: [],
        ocrRequired: false,
        structuredResume: {
          documentId: null,
          personal: { fullName: null, email: null, phone: null, location: null, links: [] },
          summary: { explicitSummary: null, explicitHeadline: null, aiSuggestedSummary: null },
          skills: { technical: [], languages: [], frameworks: [], databases: [], tools: [], platforms: [], domain: [], soft: [] },
          employment: [],
          education: [],
          projects: [],
          certifications: [],
          additional: { spokenLanguages: [], awards: [], publications: [], volunteer: [], otherSections: [] },
          totalYearsIdentified: null,
          provenance: [],
          warnings: [],
          diagnostics: { pageCount: 0, textBasedPages: [], imageOnlyPages: [], layoutNotes: [], documentType: 'unknown' },
        },
        extractedFacts: [],
        skillGaps: [],
        roadmap: [],
        linkedinRecommendations: [],
      },
      'Staff Go Engineer',
      'DemoCo',
      'Go Kubernetes Terraform AWS',
      ''
    );
    expect(res.matchedSkills).toEqual([]);
    expect(res.fitScore).toBeNull();
    expect(res.fitBand).toBe('Insufficient Evidence');
    expect(res.versions[0].coverLetter).not.toContain('years of');
  });
});
