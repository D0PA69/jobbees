import { Database } from 'bun:sqlite';
import { DelegationConsentStatus, JobApprovalStatus, SpecialistDelegationStatus } from '../shared/consent';
import {
  ExtractedEducationRequirement,
  ExtractedJobResponsibility,
  ExtractedJobSkillRequirement,
  JobMatchReport,
  MATCHING_ALGORITHM_VERSION,
  normalizeSkillTerm,
  StructuredJobRequirements,
} from '../shared/matching';
import { UserRole } from '../shared/rbac';
import { ApplicationStage, JobOpportunity } from '../src/types/jobbees';
import { analyzeJobFit } from '../src/utils/careerEngine';
import { writeAuditLog } from './authz';
import { recordConsentEvent } from './delegation';
import { evaluateEvidenceBasedJobMatch } from './jobMatcher';
import { extractJobRequirements } from './jobRequirementExtractor';
import { mapCareerProfileRow } from './resumeService';

export interface JobMatchingMigrationAuditResult {
  migratedColumns: string[];
  rebuiltNullableScore: boolean;
  flaggedLegacyJobs: number;
  contaminatedLegacyJobs: number;
}

const LEGACY_CONTAMINATED_MARKERS = [
  'Core Engineering Delivery',
  'Production System Ownership',
];

const OUTDATED_LEGACY_PREFIX = '[OUTDATED LEGACY MATCH — RECALCULATION REQUIRED] ';

interface PersistedJobMatchReportEnvelope extends JobMatchReport {
  requirementsOverride?: boolean;
}

function parsePersistedMatchReport(
  rawJson: unknown,
  isStaleFlag: boolean
): JobMatchReport | null {
  if (!rawJson || typeof rawJson !== 'string') return null;
  try {
    const parsed = JSON.parse(rawJson) as PersistedJobMatchReportEnvelope;
    if (!parsed || typeof parsed !== 'object') return null;
    if (isStaleFlag && !parsed.stale) {
      return { ...parsed, stale: true };
    }
    return parsed;
  } catch {
    return null;
  }
}

export function mapJobRow(row: Record<string, unknown>): JobOpportunity {
  const matchStale = Boolean(row.match_stale);
  const fitScore =
    row.fit_score === null || row.fit_score === undefined ? null : Number(row.fit_score);

  return {
    id: String(row.id),
    title: String(row.title),
    company: String(row.company),
    location: String(row.location),
    arrangement: String(row.arrangement),
    sourceUrl: String(row.source_url),
    description: String(row.description),
    fitBand: row.fit_band as JobOpportunity['fitBand'],
    fitScore,
    matchVersion: row.match_version ? String(row.match_version) : null,
    matchConfigVersion: row.match_config_version ? String(row.match_config_version) : null,
    matchCalculatedAt: row.match_calculated_at ? String(row.match_calculated_at) : null,
    matchStale,
    sourceResumeId: row.source_resume_id ? String(row.source_resume_id) : null,
    matchReport: parsePersistedMatchReport(row.match_report_json, matchStale),
    matchedSkills: JSON.parse(String(row.matched_skills_json || '[]')) as string[],
    missingEvidence: JSON.parse(String(row.missing_evidence_json || '[]')) as string[],
    uncertaintyNotes: String(row.uncertainty_notes || ''),
    status: row.status as ApplicationStage,
    delegatedToSpecialist: Boolean(row.delegated_to_specialist),
    approvedByCustomer: Boolean(row.approved_by_customer),
    jobApprovalStatus: (row.job_approval_status
      ? String(row.job_approval_status)
      : row.approved_by_customer
      ? 'approved'
      : 'pending') as JobApprovalStatus,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    specialistDelegationConsent: (row.specialist_delegation_consent
      ? String(row.specialist_delegation_consent)
      : 'not_granted') as DelegationConsentStatus,
    delegationConsentVersion: row.delegation_consent_version
      ? String(row.delegation_consent_version)
      : null,
    delegationConsentAt: row.delegation_consent_at ? String(row.delegation_consent_at) : null,
    consentWithdrawnAt: row.consent_withdrawn_at ? String(row.consent_withdrawn_at) : null,
    specialistDelegationStatus: (row.specialist_delegation_status
      ? String(row.specialist_delegation_status)
      : 'not_delegated') as SpecialistDelegationStatus,
    activeResumeVersion: String(row.active_resume_version),
    versions: JSON.parse(String(row.versions_json || '[]')),
    submissionEvidence: row.submission_evidence_json
      ? JSON.parse(String(row.submission_evidence_json))
      : null,
    nextAction: String(row.next_action || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

/**
 * Safely migrates the jobs table to support nullable fit_score, methodology versioning,
 * staleness tracking, and flags legacy unversioned / potentially fabricated scores for
 * recalculation without destroying historical records.
 */
export function runJobMatchingMigrationAudit(db: Database): JobMatchingMigrationAuditResult {
  const migratedColumns: string[] = [];
  let rebuiltNullableScore = false;

  const getCols = () =>
    db.query('PRAGMA table_info(jobs)').all() as Array<{
      name: string;
      notnull: number;
    }>;

  let cols = getCols();
  const hasCol = (name: string) => cols.some((c) => c.name === name);

  const additions: Array<[string, string]> = [
    ['match_version', 'TEXT'],
    ['match_config_version', 'TEXT'],
    ['match_calculated_at', 'TEXT'],
    ['match_stale', 'INTEGER NOT NULL DEFAULT 0'],
    ['source_resume_id', 'TEXT'],
    ['match_report_json', 'TEXT'],
  ];

  for (const [col, def] of additions) {
    if (!hasCol(col)) {
      db.exec(`ALTER TABLE jobs ADD COLUMN ${col} ${def};`);
      migratedColumns.push(`jobs.${col}`);
    }
  }

  cols = getCols();
  const fitScoreCol = cols.find((c) => c.name === 'fit_score');
  if (fitScoreCol && fitScoreCol.notnull === 1) {
    const existingColSet = new Set(cols.map((c) => c.name));
    const colFallbacks: Array<[string, string]> = [
      ['id', "''"],
      ['owner_user_id', "''"],
      ['title', "''"],
      ['company', "''"],
      ['location', "'Remote / Hybrid'"],
      ['arrangement', "'Remote'"],
      ['source_url', "''"],
      ['description', "''"],
      ['fit_band', "'Insufficient Evidence'"],
      ['fit_score', 'NULL'],
      ['matched_skills_json', "'[]'"],
      ['missing_evidence_json', "'[]'"],
      ['uncertainty_notes', "''"],
      ['status', "'Preparing'"],
      ['delegated_to_specialist', '0'],
      ['approved_by_customer', '0'],
      ['job_approval_status', "'pending'"],
      ['approved_at', 'NULL'],
      ['approved_by_user_id', 'NULL'],
      ['specialist_delegation_consent', "'not_granted'"],
      ['delegation_consent_version', 'NULL'],
      ['delegation_consent_at', 'NULL'],
      ['delegation_consent_user_id', 'NULL'],
      ['consent_withdrawn_at', 'NULL'],
      ['specialist_delegation_status', "'not_delegated'"],
      ['active_resume_version', "'v1.0'"],
      ['versions_json', "'[]'"],
      ['submission_evidence_json', 'NULL'],
      ['next_action', "''"],
      ['updated_at', "''"],
      ['match_version', 'NULL'],
      ['match_config_version', 'NULL'],
      ['match_calculated_at', 'NULL'],
      ['match_stale', '0'],
      ['source_resume_id', 'NULL'],
      ['match_report_json', 'NULL'],
    ];

    const insertColsSql = colFallbacks.map(([c]) => c).join(', ');
    const selectExprSql = colFallbacks
      .map(([c, fallback]) => (existingColSet.has(c) ? c : `${fallback} AS ${c}`))
      .join(', ');

    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE jobs_migrated (
          id TEXT PRIMARY KEY,
          owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          company TEXT NOT NULL,
          location TEXT NOT NULL,
          arrangement TEXT NOT NULL,
          source_url TEXT NOT NULL,
          description TEXT NOT NULL,
          fit_band TEXT NOT NULL,
          fit_score INTEGER DEFAULT NULL,
          matched_skills_json TEXT NOT NULL,
          missing_evidence_json TEXT NOT NULL,
          uncertainty_notes TEXT NOT NULL,
          status TEXT NOT NULL,
          delegated_to_specialist INTEGER NOT NULL DEFAULT 0,
          approved_by_customer INTEGER NOT NULL DEFAULT 0,
          job_approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (job_approval_status IN ('pending', 'approved', 'rejected')),
          approved_at TEXT,
          approved_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          specialist_delegation_consent TEXT NOT NULL DEFAULT 'not_granted' CHECK (specialist_delegation_consent IN ('not_granted', 'granted', 'withdrawn')),
          delegation_consent_version TEXT,
          delegation_consent_at TEXT,
          delegation_consent_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          consent_withdrawn_at TEXT,
          specialist_delegation_status TEXT NOT NULL DEFAULT 'not_delegated' CHECK (specialist_delegation_status IN ('not_delegated', 'delegated', 'blocked_by_withdrawal', 'admin_override', 'legacy_unverified')),
          active_resume_version TEXT NOT NULL,
          versions_json TEXT NOT NULL,
          submission_evidence_json TEXT,
          next_action TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          match_version TEXT,
          match_config_version TEXT,
          match_calculated_at TEXT,
          match_stale INTEGER NOT NULL DEFAULT 0,
          source_resume_id TEXT,
          match_report_json TEXT
        );
        INSERT INTO jobs_migrated (${insertColsSql})
        SELECT ${selectExprSql} FROM jobs;
        DROP TABLE jobs;
        ALTER TABLE jobs_migrated RENAME TO jobs;
        CREATE INDEX IF NOT EXISTS idx_jobs_owner ON jobs(owner_user_id);
      `);
      db.exec('COMMIT;');
      rebuiltNullableScore = true;
      migratedColumns.push('jobs.fit_score(nullable)');
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  let flaggedLegacyJobs = 0;
  let contaminatedLegacyJobs = 0;

  const jobRows = db.query('SELECT * FROM jobs').all() as Record<string, unknown>[];
  for (const row of jobRows) {
    const jobId = String(row.id);
    const currentVersion = row.match_version ? String(row.match_version) : null;
    if (currentVersion === MATCHING_ALGORITHM_VERSION) continue;

    const rawMatched = String(row.matched_skills_json || '[]');
    const rawFitScore =
      row.fit_score === null || row.fit_score === undefined ? null : Number(row.fit_score);
    const rawFitBand = String(row.fit_band || '');
    const notes = String(row.uncertainty_notes || '');

    const hasLegacyContamination =
      LEGACY_CONTAMINATED_MARKERS.some((marker) => rawMatched.includes(marker)) ||
      (!currentVersion && rawFitScore === 81 && rawFitBand === 'Moderate Alignment');

    if (hasLegacyContamination) {
      contaminatedLegacyJobs += 1;
    }

    const nextVersion = currentVersion || 'legacy-unverified';
    const nextNotes = notes.startsWith(OUTDATED_LEGACY_PREFIX)
      ? notes
      : `${OUTDATED_LEGACY_PREFIX}${notes || 'Score produced before evidence-based matching v2; recalculate against verified resume records.'}`;

    // Preserve historical fit_score and fit_band; flag as stale / legacy-unverified without inventing replacement values
    if (currentVersion !== nextVersion || Number(row.match_stale || 0) !== 1 || nextNotes !== notes) {
      db.query(
        `UPDATE jobs
         SET match_version = ?, match_stale = 1, uncertainty_notes = ?
         WHERE id = ?`
      ).run(nextVersion, nextNotes, jobId);
      flaggedLegacyJobs += 1;
    }
  }

  if (flaggedLegacyJobs > 0 || rebuiltNullableScore || migratedColumns.length > 0) {
    writeAuditLog(db, {
      actorUserId: null,
      action: 'MATCHING_LEGACY_MIGRATION_AUDIT',
      targetType: 'migration',
      metadata: {
        migratedColumns,
        rebuiltNullableScore,
        flaggedLegacyJobs,
        contaminatedLegacyJobs,
      },
    });
  }

  return {
    migratedColumns,
    rebuiltNullableScore,
    flaggedLegacyJobs,
    contaminatedLegacyJobs,
  };
}

/**
 * Invalidates computed match caches across all jobs belonging to a user whenever their
 * resume document, extracted facts, or career profile changes.
 */
export function invalidateJobMatchesForUser(db: Database, userId: string): number {
  const rows = db
    .query('SELECT id, match_report_json FROM jobs WHERE owner_user_id = ?')
    .all(userId) as Array<{ id: string; match_report_json: string | null }>;

  let invalidated = 0;
  for (const row of rows) {
    let nextReportJson: string | null = row.match_report_json;
    if (row.match_report_json) {
      try {
        const parsed = JSON.parse(row.match_report_json) as PersistedJobMatchReportEnvelope;
        if (parsed && typeof parsed === 'object') {
          parsed.stale = true;
          nextReportJson = JSON.stringify(parsed);
        }
      } catch {
        // Leave corrupted legacy JSON untouched
      }
    }

    db.query(
      'UPDATE jobs SET match_stale = 1, match_report_json = ? WHERE id = ? AND owner_user_id = ?'
    ).run(nextReportJson, row.id, userId);
    invalidated += 1;
  }

  return invalidated;
}

export function createAnalyzedJobRecord(
  db: Database,
  user: { id: string; fullName: string; role: UserRole },
  input: {
    title: string;
    company: string;
    location: string;
    sourceUrl: string;
    description: string;
  }
): { status: number; body: Record<string, unknown> } {
  const title = input.title.trim();
  const company = input.company.trim();
  const location = input.location.trim() || 'Remote / Hybrid';
  const sourceUrl = input.sourceUrl.trim();
  const description = input.description.trim();

  if (!title || !company) {
    return {
      status: 400,
      body: { error: 'VALIDATION_ERROR', message: 'Company and role title are required.' },
    };
  }

  if (description.length === 0) {
    return {
      status: 422,
      body: {
        error: 'MATCHING_UNAVAILABLE',
        message: 'Matching unavailable: job description is empty. Supply a full job description.',
      },
    };
  }

  const profRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(user.id) as Record<string, unknown>;
  const profile = mapCareerProfileRow(profRow);
  const newJob = analyzeJobFit(profile, title, company, description, sourceUrl, location);
  newJob.id = `job-${crypto.randomUUID()}`;
  // Enforce deny-by-default unapproved & unconsented initial state regardless of payload
  newJob.approvedByCustomer = false;
  newJob.delegatedToSpecialist = false;
  newJob.jobApprovalStatus = 'pending';
  newJob.approvedAt = null;
  newJob.specialistDelegationConsent = 'not_granted';
  newJob.delegationConsentVersion = null;
  newJob.delegationConsentAt = null;
  newJob.consentWithdrawnAt = null;
  newJob.specialistDelegationStatus = 'not_delegated';

  db.query(
    `INSERT INTO jobs (
      id, owner_user_id, title, company, location, arrangement, source_url, description,
      fit_band, fit_score, matched_skills_json, missing_evidence_json, uncertainty_notes,
      status, delegated_to_specialist, approved_by_customer, job_approval_status,
      approved_at, approved_by_user_id, specialist_delegation_consent,
      delegation_consent_version, delegation_consent_at, delegation_consent_user_id,
      consent_withdrawn_at, specialist_delegation_status,
      active_resume_version, versions_json, submission_evidence_json, next_action, updated_at,
      match_version, match_config_version, match_calculated_at, match_stale,
      source_resume_id, match_report_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 'pending', NULL, NULL, 'not_granted', NULL, NULL, NULL, NULL, 'not_delegated', ?, ?, NULL, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    newJob.id,
    user.id,
    newJob.title,
    newJob.company,
    newJob.location,
    newJob.arrangement,
    newJob.sourceUrl,
    newJob.description,
    newJob.fitBand,
    newJob.fitScore,
    JSON.stringify(newJob.matchedSkills),
    JSON.stringify(newJob.missingEvidence),
    newJob.uncertaintyNotes,
    newJob.status,
    newJob.activeResumeVersion,
    JSON.stringify(newJob.versions),
    newJob.nextAction,
    newJob.updatedAt,
    newJob.matchVersion ?? MATCHING_ALGORITHM_VERSION,
    newJob.matchConfigVersion ?? null,
    newJob.matchCalculatedAt ?? null,
    newJob.sourceResumeId ?? null,
    newJob.matchReport ? JSON.stringify(newJob.matchReport) : null
  );

  recordConsentEvent(db, {
    jobId: newJob.id,
    ownerUserId: user.id,
    actorUserId: user.id,
    actorRole: user.role,
    eventType: 'JOB_CREATED_UNAPPROVED',
    consentType: 'job_approval',
    consentStatus: 'pending',
    result: 'initialized',
  });

  const scoreLabel =
    newJob.fitScore !== null
      ? `${newJob.fitScore}% ${newJob.fitBand}`
      : 'Insufficient evidence — review job requirements & resume verification';

  db.query(
    `INSERT INTO reminders (id, owner_user_id, title, detail, due_label, category, read, done, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`
  ).run(
    `rem-${crypto.randomUUID()}`,
    user.id,
    `Review ${newJob.company} Tailored Draft`,
    `${newJob.title} (${scoreLabel}) is ready for accuracy sign-off.`,
    'New',
    'Approval',
    new Date().toISOString()
  );

  return { status: 201, body: { job: newJob } };
}

function persistRecomputedMatch(
  db: Database,
  existingRow: Record<string, unknown>,
  recomputed: JobOpportunity,
  extraReportFields?: { requirementsOverride?: boolean }
): JobOpportunity {
  const envelope: PersistedJobMatchReportEnvelope | null = recomputed.matchReport
    ? {
        ...recomputed.matchReport,
        ...(extraReportFields?.requirementsOverride ? { requirementsOverride: true } : {}),
      }
    : null;

  const today = new Date().toISOString().slice(0, 10);
  const jobId = String(existingRow.id);

  db.query(
    `UPDATE jobs
     SET fit_band = ?, fit_score = ?, matched_skills_json = ?, missing_evidence_json = ?,
         uncertainty_notes = ?, match_version = ?, match_config_version = ?,
         match_calculated_at = ?, match_stale = 0, source_resume_id = ?,
         match_report_json = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    recomputed.fitBand,
    recomputed.fitScore,
    JSON.stringify(recomputed.matchedSkills),
    JSON.stringify(recomputed.missingEvidence),
    recomputed.uncertaintyNotes,
    recomputed.matchVersion ?? MATCHING_ALGORITHM_VERSION,
    recomputed.matchConfigVersion ?? null,
    recomputed.matchCalculatedAt ?? null,
    recomputed.sourceResumeId ?? null,
    envelope ? JSON.stringify(envelope) : null,
    today,
    jobId
  );

  const updatedRow = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
    string,
    unknown
  >;
  return mapJobRow(updatedRow);
}

export function recalculateOwnedJobMatch(
  db: Database,
  actor: { id: string; role: UserRole },
  jobId: string
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
    string,
    unknown
  > | null;
  if (!row) {
    return { status: 404, body: { error: 'NOT_FOUND', message: 'Job record not found.' } };
  }

  const ownerUserId = String(row.owner_user_id);
  if (ownerUserId !== actor.id && actor.role !== 'admin') {
    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'IDOR_JOB_MATCH_RECALCULATE_DENIED',
      targetType: 'job',
      targetId: jobId,
    });
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'You cannot recalculate matches for another user.' },
    };
  }

  const existingReport = row.match_report_json
    ? (() => {
        try {
          return JSON.parse(String(row.match_report_json)) as PersistedJobMatchReportEnvelope;
        } catch {
          return null;
        }
      })()
    : null;

  const requirementsOverride =
    existingReport?.requirementsOverride && existingReport.requirements
      ? existingReport.requirements
      : undefined;

  const profRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(ownerUserId) as Record<string, unknown>;
  const profile = mapCareerProfileRow(profRow);

  const recomputed = analyzeJobFit(
    profile,
    String(row.title),
    String(row.company),
    String(row.description),
    String(row.source_url),
    String(row.location),
    { requirementsOverride }
  );

  const updatedJob = persistRecomputedMatch(db, row, recomputed, {
    requirementsOverride: Boolean(requirementsOverride),
  });

  writeAuditLog(db, {
    actorUserId: actor.id,
    action: 'JOB_MATCH_RECALCULATED',
    targetType: 'job',
    targetId: jobId,
    metadata: {
      fitScore: updatedJob.fitScore,
      fitBand: updatedJob.fitBand,
      algorithmVersion: updatedJob.matchVersion,
    },
  });

  return { status: 200, body: { job: updatedJob } };
}

function buildValidatedSkillRequirementList(
  names: unknown[],
  required: boolean
): ExtractedJobSkillRequirement[] {
  const seen = new Set<string>();
  const out: ExtractedJobSkillRequirement[] = [];

  for (const item of names) {
    const raw = typeof item === 'string' ? item.trim() : '';
    if (!raw || raw.length > 80) continue;
    const norm = normalizeSkillTerm(raw);
    if (seen.has(norm.canonicalId)) continue;
    seen.add(norm.canonicalId);
    out.push({
      id: `${required ? 'req' : 'pref'}-manual-${norm.canonicalId}`,
      canonicalId: norm.canonicalId,
      name: norm.canonicalName,
      originalText: raw,
      category: norm.category,
      required,
      importanceWeight: required ? 1.0 : 0.6,
      minYearsRequired: null,
      sourceExcerpt: `Customer/Authorized adjustment: ${raw}`,
      confidence: 'explicit',
    });
  }

  return out;
}

export function sanitizeAndApplyJobRequirements(
  db: Database,
  actor: { id: string; role: UserRole },
  jobId: string,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
    string,
    unknown
  > | null;
  if (!row) {
    return { status: 404, body: { error: 'NOT_FOUND', message: 'Job record not found.' } };
  }

  const ownerUserId = String(row.owner_user_id);
  if (ownerUserId !== actor.id && actor.role !== 'admin') {
    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'IDOR_JOB_REQUIREMENTS_EDIT_DENIED',
      targetType: 'job',
      targetId: jobId,
    });
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'You cannot modify another user job requirements.' },
    };
  }

  if (
    !Array.isArray(body.requiredSkills) ||
    (body.preferredSkills !== undefined && !Array.isArray(body.preferredSkills))
  ) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'requiredSkills (string[]) is required; preferredSkills must be string[].',
      },
    };
  }

  // Reject attempts to directly inject scores or spoof evaluation results
  if ('fitScore' in body || 'fitBand' in body || 'matchedEvidence' in body) {
    return {
      status: 400,
      body: {
        error: 'SCORE_MANIPULATION_BLOCKED',
        message: 'Match scores and evidence cannot be manually supplied by clients.',
      },
    };
  }

  const baseExtracted = extractJobRequirements({
    title: String(row.title),
    company: String(row.company),
    description: String(row.description),
    location: String(row.location),
    arrangement: String(row.arrangement),
  });

  const requiredSkills = buildValidatedSkillRequirementList(body.requiredSkills, true);
  const reqIds = new Set(requiredSkills.map((s) => s.canonicalId));
  const preferredSkills = buildValidatedSkillRequirementList(
    Array.isArray(body.preferredSkills) ? body.preferredSkills : [],
    false
  ).filter((s) => !reqIds.has(s.canonicalId));

  let minYears: number | null = baseExtracted.experience.minYears;
  if ('minYearsExperience' in body) {
    if (body.minYearsExperience === null || body.minYearsExperience === '') {
      minYears = null;
    } else if (
      typeof body.minYearsExperience === 'number' &&
      Number.isFinite(body.minYearsExperience) &&
      body.minYearsExperience >= 0 &&
      body.minYearsExperience <= 40
    ) {
      minYears = body.minYearsExperience;
    } else {
      return {
        status: 422,
        body: {
          error: 'VALIDATION_ERROR',
          message: 'minYearsExperience must be null or between 0 and 40.',
        },
      };
    }
  }

  let educationList: ExtractedEducationRequirement[] = baseExtracted.educationAndCertifications;
  if (Array.isArray(body.educationRequirements)) {
    educationList = body.educationRequirements
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .slice(0, 12)
      .map((label, idx) => ({
        id: `edu-manual-${idx + 1}`,
        label: label.trim().slice(0, 120),
        degreePattern: null,
        fieldFocus: label.trim().slice(0, 120),
        required: true,
        isCertification: /cert|aws|ckad|cissp|pmp/i.test(label),
        sourceExcerpt: `Adjusted requirement: ${label.trim()}`,
      }));
  }

  let respList: ExtractedJobResponsibility[] = baseExtracted.responsibilities;
  if (Array.isArray(body.responsibilities)) {
    respList = body.responsibilities
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .slice(0, 12)
      .map((text, idx) => ({
        id: `resp-manual-${idx + 1}`,
        text: text.trim().slice(0, 200),
        keywords: text
          .toLowerCase()
          .split(/[^a-z0-9+.#-]+/)
          .filter((w) => w.length >= 3)
          .slice(0, 8),
        sourceExcerpt: text.trim().slice(0, 220),
      }));
  }

  const mandatoryEduCount = educationList.filter((e) => e.required).length;
  const hasCoreRequirements =
    requiredSkills.length > 0 || (minYears !== null && (mandatoryEduCount > 0 || respList.length > 0));

  const updatedRequirements: StructuredJobRequirements = {
    ...baseExtracted,
    requiredSkills,
    preferredSkills,
    experience: {
      ...baseExtracted.experience,
      minYears,
    },
    educationAndCertifications: educationList,
    responsibilities: respList,
    insufficientRequirements: !hasCoreRequirements,
    insufficiencyReason: hasCoreRequirements
      ? null
      : preferredSkills.length > 0
      ? 'Only optional/preferred requirements are present; mandatory required criteria are needed for reliable matching.'
      : 'No mandatory required skills or core qualifications selected.',
  };

  const profRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(ownerUserId) as Record<string, unknown>;
  const profile = mapCareerProfileRow(profRow);

  const recomputed = analyzeJobFit(
    profile,
    String(row.title),
    String(row.company),
    String(row.description),
    String(row.source_url),
    String(row.location),
    { requirementsOverride: updatedRequirements }
  );

  // Also ensure recomputed matchReport carries exact updatedRequirements even if gate returned early
  recomputed.matchReport = evaluateEvidenceBasedJobMatch(
    profile,
    {
      title: String(row.title),
      company: String(row.company),
      description: String(row.description),
      location: String(row.location),
      arrangement: profile.workArrangement,
    },
    { requirementsOverride: updatedRequirements }
  );

  const updatedJob = persistRecomputedMatch(db, row, recomputed, {
    requirementsOverride: true,
  });

  writeAuditLog(db, {
    actorUserId: actor.id,
    action: 'JOB_REQUIREMENTS_UPDATED',
    targetType: 'job',
    targetId: jobId,
    metadata: {
      requiredCount: requiredSkills.length,
      preferredCount: preferredSkills.length,
      fitScore: updatedJob.fitScore,
    },
  });

  return { status: 200, body: { job: updatedJob } };
}

export function updateJobDescriptionAndRecalculate(
  db: Database,
  actor: { id: string; role: UserRole },
  jobId: string,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
    string,
    unknown
  > | null;
  if (!row) {
    return { status: 404, body: { error: 'NOT_FOUND', message: 'Job record not found.' } };
  }

  const ownerUserId = String(row.owner_user_id);
  if (ownerUserId !== actor.id && actor.role !== 'admin') {
    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'IDOR_JOB_DESCRIPTION_EDIT_DENIED',
      targetType: 'job',
      targetId: jobId,
    });
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'You cannot modify another user job description.' },
    };
  }

  if (typeof body.description !== 'string' || body.description.trim().length === 0) {
    return {
      status: 422,
      body: {
        error: 'MATCHING_UNAVAILABLE',
        message: 'Updated job description cannot be empty.',
      },
    };
  }

  const nextTitle =
    typeof body.title === 'string' && body.title.trim() ? body.title.trim() : String(row.title);
  const nextCompany =
    typeof body.company === 'string' && body.company.trim()
      ? body.company.trim()
      : String(row.company);
  const nextLocation =
    typeof body.location === 'string' && body.location.trim()
      ? body.location.trim()
      : String(row.location);
  const nextDescription = body.description.trim();

  const profRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(ownerUserId) as Record<string, unknown>;
  const profile = mapCareerProfileRow(profRow);

  const recomputed = analyzeJobFit(
    profile,
    nextTitle,
    nextCompany,
    nextDescription,
    String(row.source_url),
    nextLocation
  );

  // Changing JD invalidates prior tailored packet approval until customer re-approves
  db.query(
    `UPDATE jobs
     SET title = ?, company = ?, location = ?, description = ?,
         approved_by_customer = 0, job_approval_status = 'pending',
         approved_at = NULL, approved_by_user_id = NULL,
         next_action = 'Job description updated; inspect new match evidence and re-confirm accuracy approval.'
     WHERE id = ?`
  ).run(nextTitle, nextCompany, nextLocation, nextDescription, jobId);

  const refreshedRow = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
    string,
    unknown
  >;
  const updatedJob = persistRecomputedMatch(db, refreshedRow, recomputed);

  recordConsentEvent(db, {
    jobId,
    ownerUserId,
    actorUserId: actor.id,
    actorRole: actor.role,
    eventType: 'JOB_DESCRIPTION_EDITED_APPROVAL_RESET',
    consentType: 'job_approval',
    consentStatus: 'pending',
    result: 'recalculated_and_approval_reset',
  });

  writeAuditLog(db, {
    actorUserId: actor.id,
    action: 'JOB_DESCRIPTION_UPDATED_RECALCULATED',
    targetType: 'job',
    targetId: jobId,
    metadata: { fitScore: updatedJob.fitScore, fitBand: updatedJob.fitBand },
  });

  return { status: 200, body: { job: updatedJob } };
}
