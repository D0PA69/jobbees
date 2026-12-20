import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  createEmptyStructuredResume,
  flattenCategorizedSkills,
  ResumeProcessingStatus,
  StructuredResumeData,
} from '../shared/resume';
import { CareerProfile, ExtractedFact } from '../src/types/jobbees';
import { writeAuditLog } from './authz';
import {
  defaultUnavailableOcrEngine,
  extractResumeDocumentContent,
  OcrEngine,
  validateUploadedResumeFile,
} from './pdfExtractor';
import { structureExtractedResume } from './resumeStructurer';

function sanitizeStorageSegment(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function resolveVaultFilePath(vaultDir: string, userId: string, docId: string): string {
  const root = resolve(vaultDir);
  const target = resolve(join(root, sanitizeStorageSegment(userId), `${sanitizeStorageSegment(docId)}.bin`));
  if (!target.startsWith(root)) {
    throw new Error('Invalid vault path resolution.');
  }
  return target;
}

function persistPrivateBytes(
  vaultDir: string | undefined,
  userId: string,
  docId: string,
  bytes: Uint8Array
): { storagePath: string | null; dbBlob: Uint8Array | null } {
  if (vaultDir) {
    const filePath = resolveVaultFilePath(vaultDir, userId, docId);
    mkdirSync(join(resolve(vaultDir), sanitizeStorageSegment(userId)), { recursive: true });
    writeFileSync(filePath, Buffer.from(bytes));
    return { storagePath: filePath, dbBlob: null };
  }
  return { storagePath: null, dbBlob: new Uint8Array(bytes) };
}

function loadPrivateBytes(
  vaultDir: string | undefined,
  userId: string,
  docId: string,
  row: Record<string, unknown>
): Uint8Array | null {
  if (row.file_bytes instanceof Uint8Array && row.file_bytes.byteLength > 0) {
    return row.file_bytes;
  }
  if (vaultDir) {
    const safePath = resolveVaultFilePath(vaultDir, userId, docId);
    if (existsSync(safePath)) {
      const buf = readFileSync(safePath) as unknown as Uint8Array;
      return new Uint8Array(buf);
    }
  }
  return null;
}

function removePrivateBytes(
  vaultDir: string | undefined,
  userId: string,
  docId: string
): void {
  if (!vaultDir) return;
  try {
    const filePath = resolveVaultFilePath(vaultDir, userId, docId);
    if (existsSync(filePath)) unlinkSync(filePath);
  } catch {
    // Ignore file unlink errors during deletion
  }
}

function computeSha256Hex(bytes: Uint8Array): string {
  return String(createHash('sha256').update(Buffer.from(bytes)).digest('hex'));
}

export interface ResumeMigrationAuditResult {
  migratedColumns: string[];
  cleanedDefaultProfiles: number;
  flaggedLegacyProfiles: number;
}

const LEGACY_PLACEHOLDER_PATTERNS = [
  'Core engineering & architecture skills detected from uploaded file.',
  'Extracted text snapshot from ',
  'Led architecture and reliability improvements across production platforms.',
];

/**
 * Safely migrates career_profiles + resume_documents without dropping customer files
 * or silently marking legacy/fabricated resume records as verified.
 */
export function runResumeMigrationAudit(db: Database): ResumeMigrationAuditResult {
  const migratedColumns: string[] = [];
  const profileCols = (
    db.query('PRAGMA table_info(career_profiles)').all() as { name: string }[]
  ).map((c) => c.name);

  const alterCols: Array<[string, string]> = [
    ['active_resume_id', 'TEXT'],
    ['resume_status', "TEXT NOT NULL DEFAULT 'not_uploaded'"],
    ['resume_error', 'TEXT'],
    ['resume_warnings_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['ocr_required', 'INTEGER NOT NULL DEFAULT 0'],
    ['structured_resume_json', 'TEXT'],
  ];

  for (const [col, def] of alterCols) {
    if (!profileCols.includes(col)) {
      db.exec(`ALTER TABLE career_profiles ADD COLUMN ${col} ${def};`);
      migratedColumns.push(`career_profiles.${col}`);
    }
  }

  // Safely relax legacy NOT NULL constraint on career_profiles.years_experience without data loss
  const profileTableInfo = db.query('PRAGMA table_info(career_profiles)').all() as Array<{
    name: string;
    notnull: number;
  }>;
  const yearsColInfo = profileTableInfo.find((c) => c.name === 'years_experience');
  if (yearsColInfo && yearsColInfo.notnull === 1) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE career_profiles_migrated (
          user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          full_name TEXT NOT NULL,
          headline TEXT NOT NULL DEFAULT '',
          years_experience REAL DEFAULT NULL,
          current_location TEXT NOT NULL,
          preferred_locations_json TEXT NOT NULL,
          target_roles_json TEXT NOT NULL,
          work_arrangement TEXT NOT NULL,
          compensation_floor TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          active_resume_id TEXT,
          resume_file_name TEXT,
          resume_uploaded_at TEXT,
          resume_size_label TEXT,
          resume_raw_text TEXT NOT NULL DEFAULT '',
          resume_status TEXT NOT NULL DEFAULT 'not_uploaded',
          resume_error TEXT,
          resume_warnings_json TEXT NOT NULL DEFAULT '[]',
          ocr_required INTEGER NOT NULL DEFAULT 0,
          structured_resume_json TEXT,
          extracted_facts_json TEXT NOT NULL,
          skill_gaps_json TEXT NOT NULL,
          roadmap_json TEXT NOT NULL,
          linkedin_recs_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO career_profiles_migrated (
          user_id, full_name, headline, years_experience, current_location,
          preferred_locations_json, target_roles_json, work_arrangement,
          compensation_floor, summary, active_resume_id, resume_file_name,
          resume_uploaded_at, resume_size_label, resume_raw_text, resume_status,
          resume_error, resume_warnings_json, ocr_required, structured_resume_json,
          extracted_facts_json, skill_gaps_json, roadmap_json, linkedin_recs_json, updated_at
        )
        SELECT
          user_id, full_name, headline, years_experience, current_location,
          preferred_locations_json, target_roles_json, work_arrangement,
          compensation_floor, summary, active_resume_id, resume_file_name,
          resume_uploaded_at, resume_size_label, resume_raw_text, resume_status,
          resume_error, resume_warnings_json, ocr_required, structured_resume_json,
          extracted_facts_json, skill_gaps_json, roadmap_json, linkedin_recs_json, updated_at
        FROM career_profiles;
        DROP TABLE career_profiles;
        ALTER TABLE career_profiles_migrated RENAME TO career_profiles;
      `);
      db.exec('COMMIT;');
      migratedColumns.push('career_profiles.years_experience(nullable)');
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

  let cleanedDefaultProfiles = 0;
  let flaggedLegacyProfiles = 0;

  const profiles = db.query('SELECT * FROM career_profiles').all() as Record<string, unknown>[];
  for (const p of profiles) {
    const userId = String(p.user_id);
    const resumeName = p.resume_file_name ? String(p.resume_file_name) : null;
    const rawText = String(p.resume_raw_text || '');
    const headline = String(p.headline || '');
    const years = p.years_experience === null || p.years_experience === undefined ? null : Number(p.years_experience);
    const facts = JSON.parse(String(p.extracted_facts_json || '[]')) as ExtractedFact[];

    // 1. Untouched old synthetic starter profile without uploaded resume
    if (
      !resumeName &&
      !rawText &&
      headline === 'Mid-Career Technology Professional' &&
      years === 4
    ) {
      db.query(
        `UPDATE career_profiles
         SET headline = '', years_experience = NULL, summary = '', target_roles_json = '[]',
             skill_gaps_json = '[]', linkedin_recs_json = '[]', resume_status = 'not_uploaded'
         WHERE user_id = ?`
      ).run(userId);
      cleanedDefaultProfiles += 1;
      continue;
    }

    // 2. Historical uploaded resumes lacking verified resume_documents provenance or matching legacy template phrases
    const activeResumeId = p.active_resume_id ? String(p.active_resume_id) : null;
    const hasDocRow = activeResumeId
      ? Boolean(db.query('SELECT id FROM resume_documents WHERE id = ?').get(activeResumeId))
      : false;

    const hasLegacySignature =
      LEGACY_PLACEHOLDER_PATTERNS.some((sig) => rawText.includes(sig)) ||
      facts.some((f) => LEGACY_PLACEHOLDER_PATTERNS.some((sig) => f.detail.includes(sig)));

    if (resumeName && (!hasDocRow || hasLegacySignature)) {
      const currentStatus = String(p.resume_status || 'not_uploaded');
      if (currentStatus !== 'awaiting_customer_review' && currentStatus !== 'customer_verified') {
        const sanitizedFacts = facts.map((f) => {
          const contaminated = LEGACY_PLACEHOLDER_PATTERNS.some((sig) => f.detail.includes(sig));
          if (f.source === 'confirmed' && f.verified && !contaminated) {
            return f;
          }
          return {
            ...f,
            verified: false,
            source: contaminated ? ('legacy-unverified' as const) : f.source,
            confidenceNote: contaminated
              ? 'Flagged during migration: historical placeholder text removed or unverified.'
              : f.confidenceNote,
          };
        });

        const existingWarnings = JSON.parse(String(p.resume_warnings_json || '[]')) as string[];
        const nextWarnings = Array.from(
          new Set([
            ...existingWarnings,
            'Historical resume data could not be verified against authentic document extraction and has been flagged for customer review. Re-upload your original PDF to verify.',
          ])
        );

        db.query(
          `UPDATE career_profiles
           SET resume_status = 'awaiting_customer_review',
               extracted_facts_json = ?,
               resume_warnings_json = ?
           WHERE user_id = ?`
        ).run(JSON.stringify(sanitizedFacts), JSON.stringify(nextWarnings), userId);

        writeAuditLog(db, {
          actorUserId: userId,
          action: 'HISTORICAL_RESUME_REVIEW_FLAGGED',
          targetType: 'career_profile',
          targetId: userId,
          metadata: { contaminatedByLegacyFallback: hasLegacySignature },
        });
        flaggedLegacyProfiles += 1;
      }
    }
  }

  return { migratedColumns, cleanedDefaultProfiles, flaggedLegacyProfiles };
}

export function mapCareerProfileRow(row: Record<string, unknown>): CareerProfile {
  const structuredRaw = row.structured_resume_json
    ? (JSON.parse(String(row.structured_resume_json)) as StructuredResumeData)
    : createEmptyStructuredResume(row.active_resume_id ? String(row.active_resume_id) : null);

  return {
    fullName: String(row.full_name),
    headline: String(row.headline || ''),
    yearsExperience:
      row.years_experience === null || row.years_experience === undefined
        ? null
        : Number(row.years_experience),
    currentLocation: String(row.current_location || ''),
    preferredLocations: JSON.parse(String(row.preferred_locations_json || '[]')) as string[],
    targetRoles: JSON.parse(String(row.target_roles_json || '[]')) as string[],
    workArrangement: row.work_arrangement as CareerProfile['workArrangement'],
    compensationFloor: String(row.compensation_floor || ''),
    summary: String(row.summary || ''),
    activeResumeId: row.active_resume_id ? String(row.active_resume_id) : null,
    resumeFileName: row.resume_file_name ? String(row.resume_file_name) : null,
    resumeUploadedAt: row.resume_uploaded_at ? String(row.resume_uploaded_at) : null,
    resumeSizeLabel: row.resume_size_label ? String(row.resume_size_label) : null,
    resumeRawText: String(row.resume_raw_text || ''),
    resumeStatus: (row.resume_status
      ? String(row.resume_status)
      : 'not_uploaded') as ResumeProcessingStatus,
    resumeError: row.resume_error ? String(row.resume_error) : null,
    resumeWarnings: JSON.parse(String(row.resume_warnings_json || '[]')) as string[],
    ocrRequired: Boolean(row.ocr_required),
    structuredResume: structuredRaw,
    extractedFacts: JSON.parse(String(row.extracted_facts_json || '[]')) as ExtractedFact[],
    skillGaps: JSON.parse(String(row.skill_gaps_json || '[]')),
    roadmap: JSON.parse(String(row.roadmap_json || '[]')),
    linkedinRecommendations: JSON.parse(String(row.linkedin_recs_json || '[]')),
  };
}

export interface ProcessResumeResponse {
  httpStatus: number;
  error?: string;
  message?: string;
  profile?: CareerProfile;
}

export async function processAndStoreUploadedResume(
  db: Database,
  params: {
    userId: string;
    fileName: string;
    mimeType: string;
    bytes: Uint8Array;
    vaultDir?: string;
    ocrEngine?: OcrEngine;
  }
): Promise<ProcessResumeResponse> {
  const { userId, fileName, mimeType, bytes, vaultDir, ocrEngine = defaultUnavailableOcrEngine } = params;

  const validation = validateUploadedResumeFile(fileName, mimeType, bytes);
  if (!validation.valid || !validation.kind) {
    writeAuditLog(db, {
      actorUserId: userId,
      action: 'RESUME_UPLOAD_REJECTED',
      targetType: 'resume',
      metadata: { errorCode: validation.errorCode, byteSize: bytes.byteLength },
    });
    return {
      httpStatus: validation.httpStatus ?? 422,
      error: validation.errorCode ?? 'INVALID_FILE',
      message: validation.message ?? 'Invalid resume upload.',
    };
  }

  const profileRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | null;
  if (!profileRow) {
    return { httpStatus: 404, error: 'NOT_FOUND', message: 'Career profile not found.' };
  }
  const currentProfile = mapCareerProfileRow(profileRow);
  const confirmedOnlyFacts = currentProfile.extractedFacts.filter(
    (f) => f.source === 'confirmed' && f.verified
  );

  // Check extraction before persisting? Persist original document first so retry is always possible,
  // EXCEPT reject page-limit overflows cleanly if desired. Still keeping failed doc record for legitimate retry.
  const docId = `doc-${crypto.randomUUID()}`;
  const sha256 = computeSha256Hex(bytes);
  const now = new Date().toISOString();
  const sizeKb = `${Math.max(1, Math.round(bytes.byteLength / 1024))} KB`;

  const stored = persistPrivateBytes(vaultDir, userId, docId, bytes);

  db.query(
    `INSERT INTO resume_documents (
      id, owner_user_id, original_filename, mime_type, byte_size, sha256,
      storage_path, file_bytes, document_type, page_count, processing_status,
      ocr_required, raw_extracted_text, structured_json, warnings_json,
      error_code, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown', 0, 'processing', 0, '', NULL, '[]', NULL, NULL, ?, ?)`
  ).run(
    docId,
    userId,
    fileName.trim(),
    mimeType || 'application/octet-stream',
    bytes.byteLength,
    sha256,
    stored.storagePath,
    stored.dbBlob,
    now,
    now
  );

  // Clean up any previously replaced private document file on disk
  if (currentProfile.activeResumeId && currentProfile.activeResumeId !== docId) {
    removePrivateBytes(vaultDir, userId, currentProfile.activeResumeId);
    db.query('DELETE FROM resume_documents WHERE id = ? AND owner_user_id = ?').run(
      currentProfile.activeResumeId,
      userId
    );
  }

  return await executeExtractionForDocument(db, {
    userId,
    docId,
    fileName: fileName.trim(),
    sizeKb,
    kind: validation.kind,
    bytes,
    confirmedOnlyFacts,
    ocrEngine,
  });
}

async function executeExtractionForDocument(
  db: Database,
  params: {
    userId: string;
    docId: string;
    fileName: string;
    sizeKb: string;
    kind: 'pdf' | 'plain_text';
    bytes: Uint8Array;
    confirmedOnlyFacts: ExtractedFact[];
    ocrEngine: OcrEngine;
  }
): Promise<ProcessResumeResponse> {
  const { userId, docId, fileName, sizeKb, kind, bytes, confirmedOnlyFacts, ocrEngine } = params;
  const now = new Date().toISOString();

  const extraction = await extractResumeDocumentContent(kind, bytes, ocrEngine);

  // Failure path (Encrypted, Corrupted, Excessive Pages, No Extractable Text)
  if (extraction.status === 'failed') {
    const emptyStructured = createEmptyStructuredResume(docId);
    emptyStructured.warnings = extraction.warnings;
    emptyStructured.diagnostics.documentType = extraction.documentType;
    emptyStructured.diagnostics.pageCount = extraction.pageCount;

    db.query(
      `UPDATE resume_documents
       SET document_type = ?, page_count = ?, processing_status = 'failed',
           ocr_required = 0, raw_extracted_text = '', structured_json = ?,
           warnings_json = ?, error_code = ?, error_message = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ?`
    ).run(
      extraction.documentType,
      extraction.pageCount,
      JSON.stringify(emptyStructured),
      JSON.stringify(extraction.warnings),
      extraction.errorCode ?? 'EXTRACTION_FAILED',
      extraction.errorMessage ?? 'Unable to extract text from document.',
      now,
      docId,
      userId
    );

    db.query(
      `UPDATE career_profiles
       SET active_resume_id = ?, resume_file_name = ?, resume_uploaded_at = ?,
           resume_size_label = ?, resume_raw_text = '', resume_status = 'failed',
           resume_error = ?, resume_warnings_json = ?, ocr_required = 0,
           structured_resume_json = ?, extracted_facts_json = ?, updated_at = ?
       WHERE user_id = ?`
    ).run(
      docId,
      fileName,
      now.slice(0, 10),
      `${sizeKb} · Private Encrypted Vault`,
      extraction.errorMessage ?? 'Unable to extract text from uploaded file.',
      JSON.stringify(extraction.warnings),
      JSON.stringify(emptyStructured),
      JSON.stringify(confirmedOnlyFacts),
      now,
      userId
    );

    writeAuditLog(db, {
      actorUserId: userId,
      action: 'RESUME_EXTRACTION_FAILED',
      targetType: 'resume',
      targetId: docId,
      metadata: { errorCode: extraction.errorCode },
    });

    const updated = db
      .query('SELECT * FROM career_profiles WHERE user_id = ?')
      .get(userId) as Record<string, unknown>;
    return {
      httpStatus: 422,
      error: extraction.errorCode ?? 'EXTRACTION_FAILED',
      message: extraction.errorMessage ?? 'Unable to extract text from resume.',
      profile: mapCareerProfileRow(updated),
    };
  }

  // Scanned PDF needing OCR path (zero fabricated content)
  if (extraction.status === 'ocr_required') {
    const emptyStructured = createEmptyStructuredResume(docId);
    emptyStructured.warnings = extraction.warnings;
    emptyStructured.diagnostics = {
      pageCount: extraction.pageCount,
      textBasedPages: extraction.textBasedPages,
      imageOnlyPages: extraction.imageOnlyPages,
      layoutNotes: extraction.layoutNotes,
      documentType: 'scanned_pdf',
    };

    db.query(
      `UPDATE resume_documents
       SET document_type = 'scanned_pdf', page_count = ?, processing_status = 'ocr_required',
           ocr_required = 1, raw_extracted_text = '', structured_json = ?,
           warnings_json = ?, error_code = 'OCR_REQUIRED', error_message = ?, updated_at = ?
       WHERE id = ? AND owner_user_id = ?`
    ).run(
      extraction.pageCount,
      JSON.stringify(emptyStructured),
      JSON.stringify(extraction.warnings),
      extraction.errorMessage ?? 'Document requires OCR.',
      now,
      docId,
      userId
    );

    db.query(
      `UPDATE career_profiles
       SET active_resume_id = ?, resume_file_name = ?, resume_uploaded_at = ?,
           resume_size_label = ?, resume_raw_text = '', resume_status = 'ocr_required',
           resume_error = ?, resume_warnings_json = ?, ocr_required = 1,
           structured_resume_json = ?, extracted_facts_json = ?, updated_at = ?
       WHERE user_id = ?`
    ).run(
      docId,
      fileName,
      now.slice(0, 10),
      `${sizeKb} · Private Encrypted Vault`,
      extraction.errorMessage ?? 'Document requires OCR.',
      JSON.stringify(extraction.warnings),
      JSON.stringify(emptyStructured),
      JSON.stringify(confirmedOnlyFacts),
      now,
      userId
    );

    writeAuditLog(db, {
      actorUserId: userId,
      action: 'RESUME_OCR_REQUIRED',
      targetType: 'resume',
      targetId: docId,
      metadata: { pageCount: extraction.pageCount, imageOnlyPages: extraction.imageOnlyPages },
    });

    const updated = db
      .query('SELECT * FROM career_profiles WHERE user_id = ?')
      .get(userId) as Record<string, unknown>;
    return {
      httpStatus: 200,
      profile: mapCareerProfileRow(updated),
    };
  }

  // Genuine extraction succeeded -> structure only supported fields
  const { structured, extractedFacts } = structureExtractedResume(docId, extraction);
  const nextStatus: ResumeProcessingStatus =
    structured.warnings.length > 0 ? 'completed_with_warnings' : 'awaiting_customer_review';

  const nextFacts = [...confirmedOnlyFacts, ...extractedFacts];

  db.query(
    `UPDATE resume_documents
     SET document_type = ?, page_count = ?, processing_status = ?, ocr_required = 0,
         raw_extracted_text = ?, structured_json = ?, warnings_json = ?,
         error_code = NULL, error_message = NULL, updated_at = ?
     WHERE id = ? AND owner_user_id = ?`
  ).run(
    extraction.documentType,
    extraction.pageCount,
    nextStatus,
    extraction.fullText.slice(0, 60000),
    JSON.stringify(structured),
    JSON.stringify(structured.warnings),
    now,
    docId,
    userId
  );

  // IMPORTANT: Never overwrite customer headline/summary/yearsExperience with guessed values
  db.query(
    `UPDATE career_profiles
     SET active_resume_id = ?, resume_file_name = ?, resume_uploaded_at = ?,
         resume_size_label = ?, resume_raw_text = ?, resume_status = ?,
         resume_error = NULL, resume_warnings_json = ?, ocr_required = 0,
         structured_resume_json = ?, extracted_facts_json = ?, updated_at = ?
     WHERE user_id = ?`
  ).run(
    docId,
    fileName,
    now.slice(0, 10),
    `${sizeKb} · Private Encrypted Vault`,
    extraction.fullText.slice(0, 60000),
    nextStatus,
    JSON.stringify(structured.warnings),
    JSON.stringify(structured),
    JSON.stringify(nextFacts),
    now,
    userId
  );

  writeAuditLog(db, {
    actorUserId: userId,
    action: 'RESUME_EXTRACTED',
    targetType: 'resume',
    targetId: docId,
    metadata: {
      pageCount: extraction.pageCount,
      documentType: extraction.documentType,
      status: nextStatus,
      skillsCount: flattenCategorizedSkills(structured.skills).length,
      employmentCount: structured.employment.length,
    },
  });

  const updated = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(userId) as Record<string, unknown>;
  return {
    httpStatus: 200,
    profile: mapCareerProfileRow(updated),
  };
}

export async function retryStoredResumeExtraction(
  db: Database,
  params: {
    userId: string;
    vaultDir?: string;
    ocrEngine?: OcrEngine;
  }
): Promise<ProcessResumeResponse> {
  const { userId, vaultDir, ocrEngine = defaultUnavailableOcrEngine } = params;
  const profileRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | null;
  if (!profileRow || !profileRow.active_resume_id) {
    return { httpStatus: 404, error: 'NOT_FOUND', message: 'No uploaded resume document found to retry.' };
  }

  const docId = String(profileRow.active_resume_id);
  const docRow = db
    .query('SELECT * FROM resume_documents WHERE id = ? AND owner_user_id = ?')
    .get(docId, userId) as Record<string, unknown> | null;
  if (!docRow) {
    return { httpStatus: 404, error: 'NOT_FOUND', message: 'Stored resume document not found.' };
  }

  if (String(docRow.processing_status) === 'processing') {
    return { httpStatus: 409, error: 'ALREADY_PROCESSING', message: 'Document extraction is already in progress.' };
  }

  const bytes = loadPrivateBytes(vaultDir, userId, docId, docRow);
  if (!bytes) {
    return {
      httpStatus: 404,
      error: 'DOCUMENT_BYTES_UNAVAILABLE',
      message: 'Original uploaded file bytes are unavailable for retry; please re-upload the document.',
    };
  }

  const fileName = String(docRow.original_filename);
  const mimeType = String(docRow.mime_type);
  const validation = validateUploadedResumeFile(fileName, mimeType, bytes);
  if (!validation.valid || !validation.kind) {
    return {
      httpStatus: validation.httpStatus ?? 422,
      error: validation.errorCode ?? 'INVALID_FILE',
      message: validation.message ?? 'Stored file failed validation.',
    };
  }

  const currentProfile = mapCareerProfileRow(profileRow);
  const confirmedOnlyFacts = currentProfile.extractedFacts.filter(
    (f) => f.source === 'confirmed' && f.verified
  );
  const sizeKb = `${Math.max(1, Math.round(bytes.byteLength / 1024))} KB`;

  db.query("UPDATE resume_documents SET processing_status = 'processing', updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), docId);

  return await executeExtractionForDocument(db, {
    userId,
    docId,
    fileName,
    sizeKb,
    kind: validation.kind,
    bytes,
    confirmedOnlyFacts,
    ocrEngine,
  });
}

export function saveCustomerStructuredResumeEdits(
  db: Database,
  params: {
    userId: string;
    structured: StructuredResumeData;
    markVerified: boolean;
  }
): ProcessResumeResponse {
  const { userId, structured, markVerified } = params;
  const profileRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | null;
  if (!profileRow) {
    return { httpStatus: 404, error: 'NOT_FOUND', message: 'Profile not found.' };
  }

  const current = mapCareerProfileRow(profileRow);
  const now = new Date().toISOString();

  // Preserve provenance documentId and sync verified items cleanly
  const nextStructured: StructuredResumeData = {
    ...structured,
    documentId: current.activeResumeId,
    employment: structured.employment.map((e) => ({
      ...e,
      verified: markVerified ? true : e.verified,
      customerEdited: true,
      method: 'customer_edited',
    })),
    education: structured.education.map((e) => ({
      ...e,
      verified: markVerified ? true : e.verified,
      customerEdited: true,
      method: 'customer_edited',
    })),
    projects: structured.projects.map((p) => ({
      ...p,
      verified: markVerified ? true : p.verified,
      customerEdited: true,
      method: 'customer_edited',
    })),
    certifications: structured.certifications.map((c) => ({
      ...c,
      verified: markVerified ? true : c.verified,
      customerEdited: true,
      method: 'customer_edited',
    })),
  };

  // Rebuild verified ExtractedFact records strictly from customer-reviewed structured resume
  const allSkills = flattenCategorizedSkills(nextStructured.skills);
  const syncedFacts: ExtractedFact[] = [];
  if (allSkills.length > 0) {
    syncedFacts.push({
      id: `fact-skills-verified-${userId.slice(-6)}`,
      category: 'Skill',
      label: `Verified Skills (${allSkills.length})`,
      detail: allSkills.join(', '),
      source: markVerified ? 'confirmed' : 'extracted',
      verified: markVerified,
      documentId: current.activeResumeId,
      method: 'customer_edited',
    });
  }
  nextStructured.employment.forEach((emp, i) => {
    const desc = [emp.title, emp.employer ? `at ${emp.employer}` : null, emp.startDate ? `(${emp.startDate} – ${emp.endDate ?? 'Present'})` : null, emp.description]
      .filter(Boolean)
      .join(' ');
    if (desc) {
      syncedFacts.push({
        id: emp.id || `emp-v-${i}`,
        category: 'Experience',
        label: `Employment ${i + 1}`,
        detail: desc,
        source: emp.verified ? 'confirmed' : 'extracted',
        verified: emp.verified,
        documentId: current.activeResumeId,
        pageNumber: emp.sourcePage,
        sourceSnippet: emp.sourceSnippet,
        method: 'customer_edited',
      });
    }
  });
  nextStructured.education.forEach((edu, i) => {
    const desc = edu.details || [edu.degree, edu.institution, edu.graduationYear].filter(Boolean).join(', ');
    if (desc) {
      syncedFacts.push({
        id: edu.id || `edu-v-${i}`,
        category: 'Education',
        label: `Education ${i + 1}`,
        detail: desc,
        source: edu.verified ? 'confirmed' : 'extracted',
        verified: edu.verified,
        documentId: current.activeResumeId,
        pageNumber: edu.sourcePage,
        sourceSnippet: edu.sourceSnippet,
        method: 'customer_edited',
      });
    }
  });

  const nextStatus: ResumeProcessingStatus = markVerified
    ? 'customer_verified'
    : current.resumeStatus === 'not_uploaded'
    ? 'awaiting_customer_review'
    : current.resumeStatus;

  const nextYears =
    typeof nextStructured.totalYearsIdentified === 'number' &&
    Number.isFinite(nextStructured.totalYearsIdentified)
      ? Math.max(0, Math.min(60, nextStructured.totalYearsIdentified))
      : current.yearsExperience;

  db.query(
    `UPDATE career_profiles
     SET structured_resume_json = ?,
         extracted_facts_json = ?,
         resume_status = ?,
         years_experience = ?,
         headline = COALESCE(NULLIF(?, ''), headline),
         summary = COALESCE(NULLIF(?, ''), summary),
         updated_at = ?
     WHERE user_id = ?`
  ).run(
    JSON.stringify(nextStructured),
    JSON.stringify(syncedFacts),
    nextStatus,
    nextYears,
    nextStructured.summary.explicitHeadline || '',
    nextStructured.summary.explicitSummary || '',
    now,
    userId
  );

  if (current.activeResumeId) {
    db.query(
      'UPDATE resume_documents SET structured_json = ?, processing_status = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?'
    ).run(JSON.stringify(nextStructured), nextStatus, now, current.activeResumeId, userId);
  }

  writeAuditLog(db, {
    actorUserId: userId,
    action: markVerified ? 'RESUME_CUSTOMER_VERIFIED' : 'RESUME_CUSTOMER_EDITED',
    targetType: 'career_profile',
    targetId: userId,
    metadata: { skillsCount: allSkills.length, employmentCount: nextStructured.employment.length },
  });

  const updated = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(userId) as Record<string, unknown>;
  return { httpStatus: 200, profile: mapCareerProfileRow(updated) };
}

export function deleteOwnedResumeDocument(
  db: Database,
  params: { userId: string; vaultDir?: string }
): ProcessResumeResponse {
  const { userId, vaultDir } = params;
  const profileRow = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(userId) as Record<string, unknown> | null;
  if (!profileRow) return { httpStatus: 404, error: 'NOT_FOUND', message: 'Profile not found.' };

  const current = mapCareerProfileRow(profileRow);
  const remaining = current.extractedFacts.filter((f) => f.source === 'confirmed' && f.verified);
  const now = new Date().toISOString();

  if (current.activeResumeId) {
    removePrivateBytes(vaultDir, userId, current.activeResumeId);
    db.query('DELETE FROM resume_documents WHERE id = ? AND owner_user_id = ?').run(
      current.activeResumeId,
      userId
    );
  }

  const emptyStructured = createEmptyStructuredResume(null);
  db.query(
    `UPDATE career_profiles
     SET active_resume_id = NULL, resume_file_name = NULL, resume_uploaded_at = NULL,
         resume_size_label = NULL, resume_raw_text = '', resume_status = 'not_uploaded',
         resume_error = NULL, resume_warnings_json = '[]', ocr_required = 0,
         structured_resume_json = ?, extracted_facts_json = ?, updated_at = ?
     WHERE user_id = ?`
  ).run(JSON.stringify(emptyStructured), JSON.stringify(remaining), now, userId);

  writeAuditLog(db, {
    actorUserId: userId,
    action: 'RESUME_DELETED',
    targetType: 'resume',
    targetId: current.activeResumeId,
  });

  const updated = db
    .query('SELECT * FROM career_profiles WHERE user_id = ?')
    .get(userId) as Record<string, unknown>;
  return { httpStatus: 200, profile: mapCareerProfileRow(updated) };
}

export function getOwnedResumeFileForDownload(
  db: Database,
  params: { userId: string; documentId?: string; vaultDir?: string }
):
  | { ok: true; fileName: string; mimeType: string; bytes: Uint8Array }
  | { ok: false; status: number; error: string; message: string } {
  const { userId, documentId, vaultDir } = params;
  const docRow = documentId
    ? (db.query('SELECT * FROM resume_documents WHERE id = ?').get(documentId) as Record<string, unknown> | null)
    : (db
        .query('SELECT * FROM resume_documents WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(userId) as Record<string, unknown> | null);

  if (!docRow) {
    return { ok: false, status: 404, error: 'NOT_FOUND', message: 'Resume document not found.' };
  }

  if (String(docRow.owner_user_id) !== userId) {
    writeAuditLog(db, {
      actorUserId: userId,
      action: 'IDOR_RESUME_DOWNLOAD_DENIED',
      targetType: 'resume',
      targetId: String(docRow.id),
    });
    return { ok: false, status: 403, error: 'FORBIDDEN', message: 'You do not have access to this resume.' };
  }

  const docId = String(docRow.id);
  const bytes = loadPrivateBytes(vaultDir, userId, docId, docRow);
  if (!bytes) {
    return { ok: false, status: 404, error: 'NOT_FOUND', message: 'Resume binary not found in vault.' };
  }

  return {
    ok: true,
    fileName: String(docRow.original_filename),
    mimeType: String(docRow.mime_type || 'application/octet-stream'),
    bytes,
  };
}
