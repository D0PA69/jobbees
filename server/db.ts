import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { UserRole } from '../shared/rbac';
import { createEmptyStructuredResume } from '../shared/resume';
import { ensurePublicSupportAndResetSchema } from './publicRoutes';
import { runBusinessMigrationAudit } from './businessMigration';
import { hashPassword } from './crypto';
import { runConsentAndMigrationAudit } from './delegation';
import { runJobMatchingMigrationAudit } from './matchingService';
import { runResumeMigrationAudit } from './resumeService';

export function openDatabase(dbPath: string): Database {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath, { create: true });
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  ensureSchema(db);
  return db;
}

export function ensureSchema(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'specialist', 'admin')),
      region TEXT NOT NULL DEFAULT 'IN' CHECK (region IN ('IN', 'AE', 'GB', 'SG')),
      plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'concierge-30', 'concierge-60')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      csrf_token TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      revoked_at INTEGER,
      user_agent TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

    CREATE TABLE IF NOT EXISTS career_profiles (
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

    CREATE TABLE IF NOT EXISTS resume_documents (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      original_filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      storage_path TEXT,
      file_bytes BLOB,
      document_type TEXT NOT NULL DEFAULT 'unknown',
      page_count INTEGER NOT NULL DEFAULT 0,
      processing_status TEXT NOT NULL DEFAULT 'uploaded',
      ocr_required INTEGER NOT NULL DEFAULT 0,
      raw_extracted_text TEXT NOT NULL DEFAULT '',
      structured_json TEXT,
      warnings_json TEXT NOT NULL DEFAULT '[]',
      error_code TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_resume_docs_owner ON resume_documents(owner_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS jobs (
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

    CREATE INDEX IF NOT EXISTS idx_jobs_owner ON jobs(owner_user_id);

    CREATE TABLE IF NOT EXISTS specialist_tasks (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      assigned_specialist_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      client_name TEXT NOT NULL,
      role_title TEXT NOT NULL,
      company TEXT NOT NULL,
      task_type TEXT NOT NULL,
      sla_window TEXT NOT NULL,
      specialist_name TEXT NOT NULL,
      hours_logged REAL NOT NULL DEFAULT 0,
      revision_count INTEGER NOT NULL DEFAULT 1,
      max_revisions INTEGER NOT NULL DEFAULT 2,
      status TEXT NOT NULL DEFAULT 'Queued' CHECK (status IN ('Queued', 'Assigned', 'In Review', 'In Progress', 'Submitted', 'Under Review', 'Revision Requested', 'Approved', 'Completed', 'Rejected')),
      checklist_json TEXT NOT NULL,
      delegation_request_id TEXT,
      consent_verified INTEGER NOT NULL DEFAULT 0,
      authorization_mode TEXT NOT NULL DEFAULT 'legacy_unverified' CHECK (authorization_mode IN ('customer_consent', 'admin_override', 'legacy_unverified')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_specialist_tasks_owner ON specialist_tasks(owner_user_id);
    CREATE INDEX IF NOT EXISTS idx_specialist_tasks_assignee ON specialist_tasks(assigned_specialist_id);

    CREATE TABLE IF NOT EXISTS delegation_requests (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idempotency_key TEXT,
      status TEXT NOT NULL,
      specialist_task_id TEXT REFERENCES specialist_tasks(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_delegation_requests_idem
      ON delegation_requests(owner_user_id, job_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS consent_events (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_user_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      event_type TEXT NOT NULL,
      consent_type TEXT NOT NULL,
      consent_status TEXT NOT NULL,
      consent_version TEXT,
      delegation_request_id TEXT,
      specialist_task_id TEXT,
      result TEXT NOT NULL,
      justification TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_consent_events_job ON consent_events(job_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS interview_sessions (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL,
      role_title TEXT NOT NULL,
      company TEXT NOT NULL,
      question_type TEXT NOT NULL,
      prompt TEXT NOT NULL,
      answer_draft TEXT NOT NULL DEFAULT '',
      practiced_seconds INTEGER NOT NULL DEFAULT 0,
      rubric_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_interviews_owner ON interview_sessions(owner_user_id);

    CREATE TABLE IF NOT EXISTS payment_orders (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idempotency_key TEXT,
      purpose_type TEXT NOT NULL CHECK (purpose_type IN ('plan_subscription', 'consultation_booking')),
      purpose_ref_id TEXT NOT NULL,
      purpose_label TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
      currency TEXT NOT NULL,
      fee_inr_equivalent INTEGER NOT NULL DEFAULT 0,
      provider TEXT NOT NULL DEFAULT 'razorpay',
      provider_order_id TEXT UNIQUE,
      provider_payment_id TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'pending', 'processing', 'paid', 'failed', 'cancelled', 'refunded', 'partially_refunded')),
      refunded_amount_minor INTEGER NOT NULL DEFAULT 0,
      method_summary TEXT,
      failure_reason TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      paid_at TEXT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_idem
      ON payment_orders(owner_user_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_payment_orders_owner
      ON payment_orders(owner_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS payment_events (
      id TEXT PRIMARY KEY,
      payment_order_id TEXT NOT NULL REFERENCES payment_orders(id) ON DELETE CASCADE,
      provider_event_id TEXT UNIQUE,
      event_type TEXT NOT NULL,
      status_before TEXT,
      status_after TEXT NOT NULL,
      signature_verified INTEGER NOT NULL DEFAULT 0,
      payload_hash TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_payment_events_order ON payment_events(payment_order_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS specialist_availability_slots (
      id TEXT PRIMARY KEY,
      specialist_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      specialist_name TEXT NOT NULL,
      specialist_title TEXT NOT NULL,
      region TEXT NOT NULL DEFAULT 'IN' CHECK (region IN ('IN', 'AE', 'GB', 'SG')),
      timezone TEXT NOT NULL,
      starts_at TEXT NOT NULL,
      ends_at TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0 AND duration_minutes <= 180),
      slot_label TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'reserved', 'booked', 'blocked')),
      reserved_by_booking_id TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_avail_slots_status ON specialist_availability_slots(status, starts_at ASC);

    CREATE TABLE IF NOT EXISTS consultations (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      service_id TEXT,
      slot_id TEXT REFERENCES specialist_availability_slots(id) ON DELETE SET NULL,
      specialist_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      service_name TEXT NOT NULL,
      specialist_name TEXT NOT NULL,
      slot_label TEXT NOT NULL,
      delivery_window TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      starts_at TEXT,
      ends_at TEXT,
      duration_minutes INTEGER NOT NULL DEFAULT 45,
      fee_inr INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      fee_minor INTEGER NOT NULL DEFAULT 0,
      payment_order_id TEXT REFERENCES payment_orders(id) ON DELETE SET NULL,
      cancellation_reason TEXT,
      rescheduled_from_slot_id TEXT,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'Requested',
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_consultations_owner ON consultations(owner_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      due_label TEXT NOT NULL,
      category TEXT NOT NULL,
      read INTEGER NOT NULL DEFAULT 0,
      done INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY,
      ticket_code TEXT,
      owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      region_label TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      priority TEXT NOT NULL DEFAULT 'normal',
      topic TEXT NOT NULL,
      message TEXT NOT NULL,
      sla_note TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open',
      assigned_to_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      resolution_notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_support_tickets_owner ON support_tickets(owner_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS support_ticket_messages (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      body TEXT NOT NULL,
      is_internal INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ticket_msgs_ticket ON support_ticket_messages(ticket_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS support_ticket_events (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
      actor_user_id TEXT,
      actor_role TEXT NOT NULL,
      event_type TEXT NOT NULL,
      previous_status TEXT,
      next_status TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ticket_events_ticket ON support_ticket_events(ticket_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS specialist_submissions (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES specialist_tasks(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      specialist_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      specialist_name TEXT NOT NULL,
      revision_number INTEGER NOT NULL CHECK (revision_number >= 1),
      portal_reference TEXT NOT NULL,
      channel TEXT NOT NULL,
      submitted_content TEXT NOT NULL,
      notes TEXT NOT NULL,
      attachment_name TEXT,
      attachment_sha256 TEXT,
      attachment_bytes INTEGER,
      status TEXT NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted', 'Under Review', 'Revision Requested', 'Approved', 'Completed', 'Rejected')),
      hours_logged REAL NOT NULL DEFAULT 0.5,
      review_notes TEXT,
      reviewed_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_spec_sub_idem
      ON specialist_submissions(task_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_spec_sub_task ON specialist_submissions(task_id, revision_number DESC);
    CREATE INDEX IF NOT EXISTS idx_spec_sub_job ON specialist_submissions(job_id, revision_number DESC);

    CREATE TABLE IF NOT EXISTS specialist_task_events (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES specialist_tasks(id) ON DELETE CASCADE,
      submission_id TEXT REFERENCES specialist_submissions(id) ON DELETE SET NULL,
      actor_user_id TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      event_type TEXT NOT NULL,
      previous_status TEXT,
      next_status TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_spec_task_events_task ON specialist_task_events(task_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS notification_outbox (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      channel TEXT NOT NULL CHECK (channel IN ('in_app', 'email')),
      subject TEXT NOT NULL,
      body_preview TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'delivered_in_app', 'awaiting_provider_config', 'sent', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      provider_message_id TEXT,
      next_retry_at TEXT,
      created_at TEXT NOT NULL,
      delivered_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_notif_outbox_owner ON notification_outbox(owner_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      metadata_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  runConsentAndMigrationAudit(db);
  runResumeMigrationAudit(db);
  runJobMatchingMigrationAudit(db);
  runBusinessMigrationAudit(db);
  ensurePublicSupportAndResetSchema(db);
}

export function initializeEmptyProfileForUser(
  db: Database,
  userId: string,
  fullName: string,
  region: string
): void {
  const now = new Date().toISOString();
  const defaultLocation =
    region === 'AE'
      ? 'Dubai, UAE'
      : region === 'GB'
      ? 'London, UK'
      : region === 'SG'
      ? 'Singapore'
      : 'Bengaluru, India';

  const starterRoadmap = [
    {
      id: `road-1-${userId.slice(-6)}`,
      horizon: 'Days 1–30',
      title: 'Resume Upload & Fact Verification',
      focus: 'Upload your actual resume document and review extracted information before matching jobs.',
      completed: false,
    },
    {
      id: `road-2-${userId.slice(-6)}`,
      horizon: 'Days 31–90',
      title: 'Targeted Applications & Review',
      focus: 'Tailor verified documents, approve packet claims, and grant explicit consent before delegating.',
      completed: false,
    },
    {
      id: `road-3-${userId.slice(-6)}`,
      horizon: 'Months 4–6',
      title: 'Interview & Offer Evaluation',
      focus: 'Conduct structured rehearsals and evaluate offers against your preferences.',
      completed: false,
    },
  ];

  db.query(
    `INSERT OR IGNORE INTO career_profiles (
      user_id, full_name, headline, years_experience, current_location,
      preferred_locations_json, target_roles_json, work_arrangement,
      compensation_floor, summary, active_resume_id, resume_file_name, resume_uploaded_at,
      resume_size_label, resume_raw_text, resume_status, resume_error, resume_warnings_json,
      ocr_required, structured_resume_json, extracted_facts_json,
      skill_gaps_json, roadmap_json, linkedin_recs_json, updated_at
    ) VALUES (?, ?, '', NULL, ?, ?, '[]', 'Remote / Hybrid', '', '', NULL, NULL, NULL, NULL, '', 'not_uploaded', NULL, '[]', 0, ?, '[]', '[]', ?, '[]', ?)`
  ).run(
    userId,
    fullName,
    defaultLocation,
    JSON.stringify([defaultLocation]),
    JSON.stringify(createEmptyStructuredResume(null)),
    JSON.stringify(starterRoadmap),
    now
  );

  db.query(
    `INSERT INTO reminders (id, owner_user_id, title, detail, due_label, category, read, done, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`
  ).run(
    `rem-init-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    userId,
    'Upload & verify your career dossier',
    'Add your resume in Profile, Resume & Roadmap and confirm your verified skills before applying.',
    'Onboarding',
    'Approval',
    now
  );
}

export async function createUserRecord(
  db: Database,
  params: {
    fullName: string;
    email: string;
    password: string;
    role?: UserRole;
    region?: 'IN' | 'AE' | 'GB' | 'SG';
    plan?: 'free' | 'pro' | 'concierge-30' | 'concierge-60';
  }
): Promise<{ id: string; fullName: string; email: string; role: UserRole }> {
  const email = params.email.trim().toLowerCase();
  const fullName = params.fullName.trim();
  const role: UserRole = params.role || 'customer';
  const region = params.region || 'IN';
  const plan = params.plan || 'free';
  const now = new Date().toISOString();
  const id = `usr-${crypto.randomUUID()}`;
  const passwordHash = await hashPassword(params.password);

  db.query(
    `INSERT INTO users (id, full_name, email, password_hash, role, region, plan, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, fullName, email, passwordHash, role, region, plan, now, now);

  initializeEmptyProfileForUser(db, id, fullName, region);

  return { id, fullName, email, role };
}

export async function bootstrapEnvAdminIfConfigured(db: Database): Promise<void> {
  const email = process.env.JOBBEES_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.JOBBEES_BOOTSTRAP_ADMIN_PASSWORD;
  const fullName = process.env.JOBBEES_BOOTSTRAP_ADMIN_NAME?.trim() || 'Platform Administrator';
  if (!email || !password) return;

  const existing = db.query('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) return;

  await createUserRecord(db, {
    fullName,
    email,
    password,
    role: 'admin',
    region: 'IN',
    plan: 'concierge-60',
  });
}
