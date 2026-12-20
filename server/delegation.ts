import { Database } from 'bun:sqlite';
import {
  DELEGATION_CONSENT_VERSION,
  validateExplicitDelegationConsent,
  ConsentEventRecord,
  JobApprovalStatus,
  DelegationConsentStatus,
  SpecialistDelegationStatus,
} from '../shared/consent';
import { UserRole } from '../shared/rbac';
import { writeAuditLog } from './authz';

export interface MigrationAuditReport {
  migratedColumns: string[];
  suspiciousLegacyTasks: Array<{
    taskId: string;
    jobId: string;
    ownerUserId: string;
    company: string;
    roleTitle: string;
    status: string;
  }>;
  inconsistentJobsFlagged: number;
}

export interface DelegationOperationResult {
  status: number;
  body: Record<string, unknown>;
}

function runImmediateTx<T>(db: Database, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if transaction already aborted
    }
    throw err;
  }
}

export function mapConsentEventRow(r: Record<string, unknown>): ConsentEventRecord {
  return {
    id: String(r.id),
    jobId: String(r.job_id),
    ownerUserId: String(r.owner_user_id),
    actorUserId: String(r.actor_user_id),
    actorRole: String(r.actor_role),
    eventType: String(r.event_type),
    consentType: String(r.consent_type),
    consentStatus: String(r.consent_status),
    consentVersion: r.consent_version ? String(r.consent_version) : null,
    delegationRequestId: r.delegation_request_id ? String(r.delegation_request_id) : null,
    specialistTaskId: r.specialist_task_id ? String(r.specialist_task_id) : null,
    result: String(r.result),
    justification: r.justification ? String(r.justification) : null,
    createdAt: String(r.created_at),
  };
}

export function getConsentEventsForJob(db: Database, jobId: string): ConsentEventRecord[] {
  const rows = db
    .query('SELECT * FROM consent_events WHERE job_id = ? ORDER BY created_at DESC')
    .all(jobId) as Record<string, unknown>[];
  return rows.map(mapConsentEventRow);
}

export function recordConsentEvent(
  db: Database,
  entry: {
    jobId: string;
    ownerUserId: string;
    actorUserId: string;
    actorRole: UserRole | 'system';
    eventType: string;
    consentType: 'job_approval' | 'specialist_delegation' | 'admin_override' | 'system_migration';
    consentStatus: string;
    consentVersion?: string | null;
    delegationRequestId?: string | null;
    specialistTaskId?: string | null;
    result: string;
    justification?: string | null;
  }
): string {
  const id = `cev-${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  db.query(
    `INSERT INTO consent_events (
      id, job_id, owner_user_id, actor_user_id, actor_role, event_type,
      consent_type, consent_status, consent_version, delegation_request_id,
      specialist_task_id, result, justification, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    entry.jobId,
    entry.ownerUserId,
    entry.actorUserId,
    entry.actorRole,
    entry.eventType,
    entry.consentType,
    entry.consentStatus,
    entry.consentVersion ?? null,
    entry.delegationRequestId ?? null,
    entry.specialistTaskId ?? null,
    entry.result,
    entry.justification ?? null,
    createdAt
  );
  return id;
}

/**
 * Safely migrates pre-Finding-2 SQLite databases without deleting rows or
 * fabricating customer approval/consent. Identifies historical tasks that lack
 * verifiable consent records.
 */
export function runConsentAndMigrationAudit(db: Database): MigrationAuditReport {
  const migratedColumns: string[] = [];

  const jobCols = (db.query('PRAGMA table_info(jobs)').all() as { name: string }[]).map(
    (c) => c.name
  );
  const jobAlterDefs: Array<[string, string]> = [
    ['job_approval_status', "TEXT NOT NULL DEFAULT 'pending'"],
    ['approved_at', 'TEXT'],
    ['approved_by_user_id', 'TEXT'],
    ['specialist_delegation_consent', "TEXT NOT NULL DEFAULT 'not_granted'"],
    ['delegation_consent_version', 'TEXT'],
    ['delegation_consent_at', 'TEXT'],
    ['delegation_consent_user_id', 'TEXT'],
    ['consent_withdrawn_at', 'TEXT'],
    ['specialist_delegation_status', "TEXT NOT NULL DEFAULT 'not_delegated'"],
  ];

  const addedJobApprovalCol = !jobCols.includes('job_approval_status');
  for (const [col, def] of jobAlterDefs) {
    if (!jobCols.includes(col)) {
      db.exec(`ALTER TABLE jobs ADD COLUMN ${col} ${def};`);
      migratedColumns.push(`jobs.${col}`);
    }
  }

  const taskCols = (
    db.query('PRAGMA table_info(specialist_tasks)').all() as { name: string }[]
  ).map((c) => c.name);
  const taskAlterDefs: Array<[string, string]> = [
    ['delegation_request_id', 'TEXT'],
    ['consent_verified', 'INTEGER NOT NULL DEFAULT 0'],
    ['authorization_mode', "TEXT NOT NULL DEFAULT 'legacy_unverified'"],
  ];
  for (const [col, def] of taskAlterDefs) {
    if (!taskCols.includes(col)) {
      db.exec(`ALTER TABLE specialist_tasks ADD COLUMN ${col} ${def};`);
      migratedColumns.push(`specialist_tasks.${col}`);
    }
  }

  // Create unique job_id constraint if no legacy duplicate job rows block it
  const dupRows = db
    .query(
      'SELECT job_id, COUNT(*) as cnt FROM specialist_tasks GROUP BY job_id HAVING cnt > 1'
    )
    .all() as { job_id: string; cnt: number }[];
  if (dupRows.length === 0) {
    db.exec(
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_specialist_tasks_job_unique ON specialist_tasks(job_id);'
    );
  }

  // Preserve legitimate non-delegated customer approvals from upgraded schemas;
  // NEVER auto-approve legacy rows that already have unconsented delegation.
  if (addedJobApprovalCol) {
    db.query(
      `UPDATE jobs
       SET job_approval_status = 'approved'
       WHERE approved_by_customer = 1
         AND delegated_to_specialist = 0
         AND job_approval_status = 'pending'`
    ).run();
  }

  // Detect any historical specialist tasks or delegated jobs without verified consent or admin override
  const suspiciousRows = db
    .query(
      `SELECT st.id as task_id, st.job_id, st.owner_user_id, st.company, st.role_title, st.status,
              j.delegated_to_specialist, j.specialist_delegation_consent, j.specialist_delegation_status,
              j.approved_by_customer, j.approved_at
       FROM specialist_tasks st
       JOIN jobs j ON j.id = st.job_id
       WHERE st.consent_verified = 0
         AND st.authorization_mode != 'admin_override'
         AND NOT EXISTS (
           SELECT 1 FROM consent_events ce
           WHERE ce.job_id = st.job_id
             AND ce.event_type IN ('DELEGATION_CONSENT_AND_TASK_CREATED', 'ADMIN_DELEGATION_OVERRIDE')
         )`
    )
    .all() as Array<Record<string, unknown>>;

  let inconsistentJobsFlagged = 0;
  const suspiciousLegacyTasks: MigrationAuditReport['suspiciousLegacyTasks'] = [];

  for (const row of suspiciousRows) {
    const taskId = String(row.task_id);
    const jobId = String(row.job_id);
    const ownerUserId = String(row.owner_user_id);

    suspiciousLegacyTasks.push({
      taskId,
      jobId,
      ownerUserId,
      company: String(row.company),
      roleTitle: String(row.role_title),
      status: String(row.status),
    });

    if (String(row.specialist_delegation_status) !== 'legacy_unverified') {
      db.query(
        `UPDATE jobs
         SET specialist_delegation_status = 'legacy_unverified',
             specialist_delegation_consent = CASE
               WHEN specialist_delegation_consent = 'withdrawn' THEN 'withdrawn'
               ELSE 'not_granted'
             END,
             job_approval_status = CASE
               WHEN approved_at IS NULL AND job_approval_status = 'approved' THEN 'pending'
               ELSE job_approval_status
             END
         WHERE id = ?`
      ).run(jobId);
      inconsistentJobsFlagged += 1;
    }

    const alreadyLogged = db
      .query(
        `SELECT id FROM consent_events
         WHERE job_id = ? AND specialist_task_id = ? AND event_type = 'LEGACY_UNVERIFIED_TASK_DETECTED'`
      )
      .get(jobId, taskId);
    if (!alreadyLogged) {
      recordConsentEvent(db, {
        jobId,
        ownerUserId,
        actorUserId: 'system-migration',
        actorRole: 'system',
        eventType: 'LEGACY_UNVERIFIED_TASK_DETECTED',
        consentType: 'system_migration',
        consentStatus: 'unverified',
        specialistTaskId: taskId,
        result: 'flagged_for_review',
        justification:
          'Historical specialist task lacked verified explicit customer delegation consent.',
      });
      writeAuditLog(db, {
        actorUserId: null,
        action: 'LEGACY_UNVERIFIED_DELEGATION_DETECTED',
        targetType: 'specialist_task',
        targetId: taskId,
        metadata: { jobId, ownerUserId },
      });
    }
  }

  // Flag orphaned delegated jobs where approved_by_customer = 1 without approval audit timestamp
  const orphanedDelegatedJobs = db
    .query(
      `SELECT id, owner_user_id FROM jobs
       WHERE delegated_to_specialist = 1
         AND specialist_delegation_consent = 'not_granted'
         AND specialist_delegation_status NOT IN ('admin_override', 'legacy_unverified')`
    )
    .all() as Array<{ id: string; owner_user_id: string }>;

  for (const oj of orphanedDelegatedJobs) {
    db.query(
      `UPDATE jobs SET specialist_delegation_status = 'legacy_unverified' WHERE id = ?`
    ).run(oj.id);
    inconsistentJobsFlagged += 1;
    writeAuditLog(db, {
      actorUserId: null,
      action: 'INCONSISTENT_JOB_DELEGATION_FLAGGED',
      targetType: 'job',
      targetId: oj.id,
      metadata: { ownerUserId: oj.owner_user_id },
    });
  }

  return {
    migratedColumns,
    suspiciousLegacyTasks,
    inconsistentJobsFlagged,
  };
}

export function updateJobApprovalStrict(
  db: Database,
  authUserId: string,
  jobRow: Record<string, unknown>,
  body: Record<string, unknown> | null
): DelegationOperationResult {
  if (!body || typeof body.approved !== 'boolean') {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'A strict boolean approved value (true or false) is required.',
      },
    };
  }

  const jobId = String(jobRow.id);
  const approved = body.approved;
  const versions = JSON.parse(String(jobRow.versions_json)) as Array<Record<string, unknown>>;
  const nextVersions = versions.map((v, idx) =>
    idx === 0 ? { ...v, approvedByCustomer: approved } : v
  );
  const nextApprovalStatus: JobApprovalStatus = approved ? 'approved' : 'pending';
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const nextAction = approved
    ? 'Dossier claims approved by customer. Explicit delegation consent is still required before human specialist assignment.'
    : 'Review tailored copy before approving.';

  runImmediateTx(db, () => {
    db.query(
      `UPDATE jobs
       SET approved_by_customer = ?,
           job_approval_status = ?,
           approved_at = ?,
           approved_by_user_id = ?,
           versions_json = ?,
           next_action = ?,
           updated_at = ?
       WHERE id = ? AND owner_user_id = ?`
    ).run(
      approved ? 1 : 0,
      nextApprovalStatus,
      approved ? nowIso : null,
      approved ? authUserId : null,
      JSON.stringify(nextVersions),
      nextAction,
      today,
      jobId,
      authUserId
    );

    recordConsentEvent(db, {
      jobId,
      ownerUserId: authUserId,
      actorUserId: authUserId,
      actorRole: 'customer',
      eventType: approved ? 'JOB_APPROVAL_GRANTED' : 'JOB_APPROVAL_WITHDRAWN',
      consentType: 'job_approval',
      consentStatus: nextApprovalStatus,
      result: 'recorded',
    });

    writeAuditLog(db, {
      actorUserId: authUserId,
      action: approved ? 'JOB_APPROVAL_CONFIRMED' : 'JOB_APPROVAL_UNCHECKED',
      targetType: 'job',
      targetId: jobId,
      metadata: { jobApprovalStatus: nextApprovalStatus },
    });
  });

  return { status: 200, body: { ok: true } };
}

export function updateJobDelegationConsent(
  db: Database,
  authUserId: string,
  jobRow: Record<string, unknown>,
  body: Record<string, unknown> | null
): DelegationOperationResult {
  const jobId = String(jobRow.id);
  const action = typeof body?.action === 'string' ? body.action : '';
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);

  if (action === 'withdraw') {
    const reason =
      typeof body?.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 300)
        : 'Customer withdrew specialist delegation consent.';

    runImmediateTx(db, () => {
      db.query(
        `UPDATE jobs
         SET specialist_delegation_consent = 'withdrawn',
             consent_withdrawn_at = ?,
             specialist_delegation_status = CASE
               WHEN delegated_to_specialist = 1 THEN specialist_delegation_status
               ELSE 'blocked_by_withdrawal'
             END,
             next_action = CASE
               WHEN delegated_to_specialist = 1 THEN next_action
               ELSE 'Delegation consent withdrawn by customer; new delegation requests blocked.'
             END,
             updated_at = ?
         WHERE id = ? AND owner_user_id = ?`
      ).run(nowIso, today, jobId, authUserId);

      // Prevent uncompleted queued specialist tasks from proceeding after withdrawal
      db.query(
        `UPDATE specialist_tasks
         SET consent_verified = 0, updated_at = ?
         WHERE job_id = ? AND status != 'Completed'`
      ).run(nowIso, jobId);

      recordConsentEvent(db, {
        jobId,
        ownerUserId: authUserId,
        actorUserId: authUserId,
        actorRole: 'customer',
        eventType: 'DELEGATION_CONSENT_WITHDRAWN',
        consentType: 'specialist_delegation',
        consentStatus: 'withdrawn',
        consentVersion: DELEGATION_CONSENT_VERSION,
        result: 'recorded',
        justification: reason,
      });

      writeAuditLog(db, {
        actorUserId: authUserId,
        action: 'DELEGATION_CONSENT_WITHDRAWN',
        targetType: 'job',
        targetId: jobId,
        metadata: { reason },
      });
    });

    return { status: 200, body: { ok: true, consentStatus: 'withdrawn' } };
  }

  if (action === 'grant') {
    const validation = validateExplicitDelegationConsent(
      {
        delegationConsent: body?.delegationConsent ?? true,
        consentVersion: body?.consentVersion,
        consentJobId: body?.consentJobId ?? jobId,
      },
      jobId
    );
    if (!validation.valid) {
      return {
        status: 422,
        body: { error: validation.reasonCode, message: validation.message },
      };
    }

    runImmediateTx(db, () => {
      db.query(
        `UPDATE jobs
         SET specialist_delegation_consent = 'granted',
             delegation_consent_version = ?,
             delegation_consent_at = ?,
             delegation_consent_user_id = ?,
             consent_withdrawn_at = NULL,
             specialist_delegation_status = CASE
               WHEN specialist_delegation_status = 'blocked_by_withdrawal' THEN 'not_delegated'
               ELSE specialist_delegation_status
             END,
             updated_at = ?
         WHERE id = ? AND owner_user_id = ?`
      ).run(validation.consentVersion!, nowIso, authUserId, today, jobId, authUserId);

      recordConsentEvent(db, {
        jobId,
        ownerUserId: authUserId,
        actorUserId: authUserId,
        actorRole: 'customer',
        eventType: 'DELEGATION_CONSENT_GRANTED',
        consentType: 'specialist_delegation',
        consentStatus: 'granted',
        consentVersion: validation.consentVersion!,
        result: 'recorded',
      });

      writeAuditLog(db, {
        actorUserId: authUserId,
        action: 'DELEGATION_CONSENT_GRANTED',
        targetType: 'job',
        targetId: jobId,
        metadata: { consentVersion: validation.consentVersion },
      });
    });

    return { status: 200, body: { ok: true, consentStatus: 'granted' } };
  }

  return {
    status: 422,
    body: {
      error: 'VALIDATION_ERROR',
      message: 'Valid consent action ("grant" or "withdraw") is required.',
    },
  };
}

export function delegateJobAtomically(
  db: Database,
  authUserId: string,
  authUserName: string,
  authUserRole: UserRole,
  jobRow: Record<string, unknown>,
  body: Record<string, unknown> | null,
  headerIdempotencyKey: string | null
): DelegationOperationResult {
  const jobId = String(jobRow.id);
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);

  // Guard against client attempting to spoof approval via request body
  if (
    body &&
    (body.approved === true ||
      body.approvedByCustomer === true ||
      body.jobApprovalStatus === 'approved') &&
    (String(jobRow.job_approval_status) !== 'approved' || Number(jobRow.approved_by_customer) !== 1)
  ) {
    writeAuditLog(db, {
      actorUserId: authUserId,
      action: 'DELEGATION_APPROVAL_MANIPULATION_BLOCKED',
      targetType: 'job',
      targetId: jobId,
      metadata: { attemptedKeys: Object.keys(body) },
    });
    recordConsentEvent(db, {
      jobId,
      ownerUserId: authUserId,
      actorUserId: authUserId,
      actorRole: authUserRole,
      eventType: 'DELEGATION_REJECTED_UNAPPROVED',
      consentType: 'specialist_delegation',
      consentStatus: 'rejected',
      result: 'blocked_client_approval_manipulation',
    });
    return {
      status: 422,
      body: {
        error: 'JOB_APPROVAL_REQUIRED',
        message:
          'Client-supplied approval fields cannot bypass verification. Confirm customer packet approval first.',
      },
    };
  }

  // Validate explicit delegation consent strictly before opening write lock
  const consentCheck = validateExplicitDelegationConsent(body, jobId);
  if (!consentCheck.valid) {
    recordConsentEvent(db, {
      jobId,
      ownerUserId: authUserId,
      actorUserId: authUserId,
      actorRole: authUserRole,
      eventType: 'DELEGATION_REJECTED_INVALID_CONSENT',
      consentType: 'specialist_delegation',
      consentStatus: 'rejected',
      result: consentCheck.reasonCode || 'rejected',
      justification: consentCheck.message,
    });
    writeAuditLog(db, {
      actorUserId: authUserId,
      action: 'DELEGATION_DENIED_CONSENT',
      targetType: 'job',
      targetId: jobId,
      metadata: { reasonCode: consentCheck.reasonCode },
    });
    return {
      status: 422,
      body: {
        error: consentCheck.reasonCode,
        message: consentCheck.message,
      },
    };
  }

  const rawKey =
    (typeof headerIdempotencyKey === 'string' && headerIdempotencyKey.trim()) ||
    (body && typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()) ||
    '';
  const idempotencyKey = rawKey.length >= 8 && rawKey.length <= 128 ? rawKey : null;

  let outcome: DelegationOperationResult = { status: 500, body: { error: 'INTERNAL_ERROR' } };

  runImmediateTx(db, () => {
    const freshJob = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
      string,
      unknown
    > | null;
    if (!freshJob) {
      outcome = { status: 404, body: { error: 'NOT_FOUND', message: 'Job record not found.' } };
      return;
    }

    // 1. Check idempotency key for network retries of the exact same request
    if (idempotencyKey) {
      const priorReq = db
        .query(
          `SELECT id, specialist_task_id, status FROM delegation_requests
           WHERE owner_user_id = ? AND job_id = ? AND idempotency_key = ?`
        )
        .get(authUserId, jobId, idempotencyKey) as {
        id: string;
        specialist_task_id: string | null;
        status: string;
      } | null;

      if (priorReq && priorReq.status === 'completed') {
        outcome = {
          status: 200,
          body: {
            idempotentReplay: true,
            delegationRequestId: priorReq.id,
            specialistTaskId: priorReq.specialist_task_id,
          },
        };
        return;
      }
    }

    // 2. Enforce consent withdrawal block
    if (
      String(freshJob.specialist_delegation_consent) === 'withdrawn' ||
      String(freshJob.specialist_delegation_status) === 'blocked_by_withdrawal'
    ) {
      outcome = {
        status: 422,
        body: {
          error: 'CONSENT_WITHDRAWN',
          message:
            'Delegation consent was withdrawn for this job. New delegation requests are blocked unless consent is explicitly re-authorized.',
        },
      };
      return;
    }

    // 3. Duplicate delegation / already-delegated guard
    const existingTask = db
      .query('SELECT id FROM specialist_tasks WHERE job_id = ?')
      .get(jobId) as { id: string } | null;

    const currentDelStatus = String(
      freshJob.specialist_delegation_status
    ) as SpecialistDelegationStatus;
    if (
      Number(freshJob.delegated_to_specialist) === 1 ||
      currentDelStatus === 'delegated' ||
      currentDelStatus === 'admin_override' ||
      currentDelStatus === 'legacy_unverified' ||
      String(freshJob.status) === 'Delegated' ||
      existingTask !== null
    ) {
      outcome = {
        status: 409,
        body: {
          error: 'DUPLICATE_DELEGATION',
          message: 'This job has already been delegated and cannot be submitted twice.',
        },
      };
      return;
    }

    // 4. Strict server-side Customer Job Approval verification (independent from delegation consent)
    const approvalStatus = String(freshJob.job_approval_status) as JobApprovalStatus;
    if (approvalStatus !== 'approved' || Number(freshJob.approved_by_customer) !== 1) {
      outcome = {
        status: 422,
        body: {
          error: 'JOB_APPROVAL_REQUIRED',
          message:
            'Customer job packet approval must be explicitly confirmed before specialist delegation.',
        },
      };
      return;
    }

    // 5. Job stage eligibility guard
    const stage = String(freshJob.status);
    if (stage === 'Closed' || stage === 'Applied' || stage === 'Offer') {
      outcome = {
        status: 422,
        body: {
          error: 'JOB_INELIGIBLE',
          message: `Jobs in "${stage}" stage cannot be delegated to a specialist.`,
        },
      };
      return;
    }

    // 6. All validations passed -> perform atomic task creation & audit logging
    const delegationRequestId = `dreq-${crypto.randomUUID()}`;
    const taskId = `tsk-${crypto.randomUUID()}`;
    const checklist = [
      {
        id: `chk-1-${crypto.randomUUID().slice(0, 6)}`,
        label: 'Verify confirmed career claims against approved dossier',
        done: true,
      },
      {
        id: `chk-2-${crypto.randomUUID().slice(0, 6)}`,
        label: 'Confirm explicit customer delegation consent & zero portal passwords stored',
        done: true,
      },
      {
        id: `chk-3-${crypto.randomUUID().slice(0, 6)}`,
        label: 'Complete employer portal submission & capture reference receipt',
        done: false,
      },
    ];

    db.query(
      `INSERT INTO delegation_requests (
        id, job_id, owner_user_id, idempotency_key, status, specialist_task_id, created_at
      ) VALUES (?, ?, ?, ?, 'completed', ?, ?)`
    ).run(delegationRequestId, jobId, authUserId, idempotencyKey, taskId, nowIso);

    db.query(
      `INSERT INTO specialist_tasks (
        id, job_id, owner_user_id, assigned_specialist_id, client_name,
        role_title, company, task_type, sla_window, specialist_name,
        hours_logged, revision_count, max_revisions, status, checklist_json,
        delegation_request_id, consent_verified, authorization_mode, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, ?, ?, ?, 'Delegated Application', '48h SLA · Active', 'Unassigned Queue', 0.25, 1, 2, 'Queued', ?, ?, 1, 'customer_consent', ?, ?)`
    ).run(
      taskId,
      jobId,
      authUserId,
      authUserName,
      String(freshJob.title),
      String(freshJob.company),
      JSON.stringify(checklist),
      delegationRequestId,
      nowIso,
      nowIso
    );

    // IMPORTANT: Preserve independent job approval columns untouched
    const jobUpdate = db
      .query(
        `UPDATE jobs
         SET delegated_to_specialist = 1,
             specialist_delegation_consent = 'granted',
             delegation_consent_version = ?,
             delegation_consent_at = ?,
             delegation_consent_user_id = ?,
             consent_withdrawn_at = NULL,
             specialist_delegation_status = 'delegated',
             status = 'Delegated',
             next_action = 'Queued on Human Career Specialist Desk (48h SLA).',
             updated_at = ?
         WHERE id = ? AND delegated_to_specialist = 0 AND approved_by_customer = 1`
      )
      .run(consentCheck.consentVersion!, nowIso, authUserId, today, jobId);

    if (jobUpdate.changes !== 1) {
      throw new Error('Concurrent job state conflict detected during delegation.');
    }

    recordConsentEvent(db, {
      jobId,
      ownerUserId: authUserId,
      actorUserId: authUserId,
      actorRole: authUserRole,
      eventType: 'DELEGATION_CONSENT_AND_TASK_CREATED',
      consentType: 'specialist_delegation',
      consentStatus: 'granted',
      consentVersion: consentCheck.consentVersion!,
      delegationRequestId,
      specialistTaskId: taskId,
      result: 'delegated',
    });

    writeAuditLog(db, {
      actorUserId: authUserId,
      action: 'SPECIALIST_DELEGATION_CREATED',
      targetType: 'specialist_task',
      targetId: taskId,
      metadata: {
        jobId,
        delegationRequestId,
        consentVersion: consentCheck.consentVersion,
        preservedApprovalStatus: approvalStatus,
      },
    });

    db.query(
      `INSERT INTO reminders (id, owner_user_id, title, detail, due_label, category, read, done, created_at)
       VALUES (?, ?, ?, ?, 'Active SLA', 'Concierge', 0, 0, ?)`
    ).run(
      `rem-${crypto.randomUUID()}`,
      authUserId,
      `Delegated ${String(freshJob.company)} to Specialist Desk`,
      'Your consented application packet is queued for a verified career specialist.',
      nowIso
    );

    outcome = {
      status: 201,
      body: {
        delegationRequestId,
        specialistTaskCreated: true,
        consentStatus: 'granted' satisfies DelegationConsentStatus,
        delegationStatus: 'delegated' satisfies SpecialistDelegationStatus,
      },
    };
  });

  if (outcome.status >= 400) {
    recordConsentEvent(db, {
      jobId,
      ownerUserId: authUserId,
      actorUserId: authUserId,
      actorRole: authUserRole,
      eventType: `DELEGATION_BLOCKED_${String(outcome.body.error || 'REJECTED')}`,
      consentType: 'specialist_delegation',
      consentStatus: 'rejected',
      result: String(outcome.body.error || 'rejected'),
      justification: String(outcome.body.message || ''),
    });
    writeAuditLog(db, {
      actorUserId: authUserId,
      action: `DELEGATION_BLOCKED_${String(outcome.body.error || 'REJECTED')}`,
      targetType: 'job',
      targetId: jobId,
      metadata: { status: outcome.status },
    });
  }

  return outcome;
}

export function adminOverrideDelegateAtomically(
  db: Database,
  adminUserId: string,
  jobId: string,
  body: Record<string, unknown> | null
): DelegationOperationResult {
  const justification =
    typeof body?.justification === 'string' ? body.justification.trim() : '';
  if (justification.length < 10) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Administrator override requires an explicit written justification (>= 10 chars).',
      },
    };
  }

  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  let outcome: DelegationOperationResult = { status: 500, body: { error: 'INTERNAL_ERROR' } };

  runImmediateTx(db, () => {
    const jobRow = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
      string,
      unknown
    > | null;
    if (!jobRow) {
      outcome = { status: 404, body: { error: 'NOT_FOUND', message: 'Job record not found.' } };
      return;
    }

    const ownerUserId = String(jobRow.owner_user_id);
    if (String(jobRow.specialist_delegation_consent) === 'withdrawn') {
      outcome = {
        status: 422,
        body: {
          error: 'CONSENT_WITHDRAWN',
          message: 'Cannot override delegation when customer has explicitly withdrawn consent.',
        },
      };
      return;
    }

    const existingTask = db
      .query('SELECT id FROM specialist_tasks WHERE job_id = ?')
      .get(jobId) as { id: string } | null;
    if (Number(jobRow.delegated_to_specialist) === 1 || existingTask !== null) {
      outcome = {
        status: 409,
        body: { error: 'DUPLICATE_DELEGATION', message: 'A specialist task already exists for this job.' },
      };
      return;
    }

    const ownerRow = db
      .query('SELECT full_name FROM users WHERE id = ?')
      .get(ownerUserId) as { full_name: string } | null;

    const delegationRequestId = `dreq-${crypto.randomUUID()}`;
    const taskId = `tsk-${crypto.randomUUID()}`;
    const checklist = [
      {
        id: `chk-1-${crypto.randomUUID().slice(0, 6)}`,
        label: 'Verify Administrator override ticket & written justification',
        done: true,
      },
      {
        id: `chk-2-${crypto.randomUUID().slice(0, 6)}`,
        label: 'Obtain customer confirmation before external employer submission if unapproved',
        done: false,
      },
      {
        id: `chk-3-${crypto.randomUUID().slice(0, 6)}`,
        label: 'Complete employer portal submission & capture reference receipt',
        done: false,
      },
    ];

    db.query(
      `INSERT INTO delegation_requests (
        id, job_id, owner_user_id, idempotency_key, status, specialist_task_id, created_at
      ) VALUES (?, ?, ?, NULL, 'admin_override', ?, ?)`
    ).run(delegationRequestId, jobId, ownerUserId, taskId, nowIso);

    // Note: authorization_mode = 'admin_override', consent_verified = 0 (never impersonates customer consent!)
    db.query(
      `INSERT INTO specialist_tasks (
        id, job_id, owner_user_id, assigned_specialist_id, client_name,
        role_title, company, task_type, sla_window, specialist_name,
        hours_logged, revision_count, max_revisions, status, checklist_json,
        delegation_request_id, consent_verified, authorization_mode, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, ?, ?, ?, 'Admin Authorized Override', '48h SLA · Override', 'Unassigned Queue', 0.25, 1, 2, 'Queued', ?, ?, 0, 'admin_override', ?, ?)`
    ).run(
      taskId,
      jobId,
      ownerUserId,
      ownerRow?.full_name || 'Customer',
      String(jobRow.title),
      String(jobRow.company),
      JSON.stringify(checklist),
      delegationRequestId,
      nowIso,
      nowIso
    );

    // CRITICAL: NEVER set approved_by_customer = 1, job_approval_status = 'approved', or specialist_delegation_consent = 'granted'!
    db.query(
      `UPDATE jobs
       SET delegated_to_specialist = 1,
           specialist_delegation_status = 'admin_override',
           status = 'Delegated',
           next_action = 'Admin-authorized delegation override logged; review justification.',
           updated_at = ?
       WHERE id = ? AND delegated_to_specialist = 0`
    ).run(today, jobId);

    recordConsentEvent(db, {
      jobId,
      ownerUserId,
      actorUserId: adminUserId,
      actorRole: 'admin',
      eventType: 'ADMIN_DELEGATION_OVERRIDE',
      consentType: 'admin_override',
      consentStatus: 'override_authorized',
      delegationRequestId,
      specialistTaskId: taskId,
      result: 'override_created',
      justification,
    });

    writeAuditLog(db, {
      actorUserId: adminUserId,
      action: 'ADMIN_DELEGATION_OVERRIDE',
      targetType: 'specialist_task',
      targetId: taskId,
      metadata: { jobId, ownerUserId, justification },
    });

    outcome = {
      status: 201,
      body: {
        delegationRequestId,
        specialistTaskId: taskId,
        overrideRecorded: true,
      },
    };
  });

  return outcome;
}
