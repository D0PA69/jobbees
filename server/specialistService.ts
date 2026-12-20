import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  SpecialistSubmissionRecord,
  SpecialistSubmissionStatus,
  SpecialistTaskEventRecord,
  SpecialistTaskStatus,
} from '../shared/business';
import { UserRole } from '../shared/rbac';
import { writeAuditLog } from './authz';
import { enqueueDomainNotification } from './notificationService';

const ALLOWED_ATTACHMENT_EXTS = ['.pdf', '.txt', '.png', '.jpg', '.jpeg'];
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MB artifact limit

export function mapSubmissionRow(r: Record<string, unknown>): SpecialistSubmissionRecord {
  return {
    id: String(r.id),
    taskId: String(r.task_id),
    jobId: String(r.job_id),
    specialistUserId: String(r.specialist_user_id),
    specialistName: String(r.specialist_name),
    revisionNumber: Number(r.revision_number),
    portalReference: String(r.portal_reference),
    channel: String(r.channel),
    submittedContent: String(r.submitted_content),
    notes: String(r.notes),
    attachmentName: r.attachment_name ? String(r.attachment_name) : null,
    attachmentSha256: r.attachment_sha256 ? String(r.attachment_sha256) : null,
    attachmentBytes: r.attachment_bytes !== null && r.attachment_bytes !== undefined ? Number(r.attachment_bytes) : null,
    status: String(r.status) as SpecialistSubmissionStatus,
    hoursLogged: Number(r.hours_logged || 0),
    reviewNotes: r.review_notes ? String(r.review_notes) : null,
    reviewedByUserId: r.reviewed_by_user_id ? String(r.reviewed_by_user_id) : null,
    reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export function mapTaskEventRow(r: Record<string, unknown>): SpecialistTaskEventRecord {
  return {
    id: String(r.id),
    taskId: String(r.task_id),
    submissionId: r.submission_id ? String(r.submission_id) : null,
    actorUserId: String(r.actor_user_id),
    actorRole: String(r.actor_role),
    eventType: String(r.event_type),
    previousStatus: r.previous_status ? String(r.previous_status) : null,
    nextStatus: String(r.next_status),
    note: r.note ? String(r.note) : null,
    createdAt: String(r.created_at),
  };
}

export function mapSpecialistTaskWithHistory(db: Database, r: Record<string, unknown>) {
  const taskId = String(r.id);
  const submissions = (
    db
      .query('SELECT * FROM specialist_submissions WHERE task_id = ? ORDER BY revision_number DESC')
      .all(taskId) as Record<string, unknown>[]
  ).map(mapSubmissionRow);

  const events = (
    db
      .query('SELECT * FROM specialist_task_events WHERE task_id = ? ORDER BY created_at DESC')
      .all(taskId) as Record<string, unknown>[]
  ).map(mapTaskEventRow);

  return {
    id: taskId,
    jobId: String(r.job_id),
    assignedSpecialistId: r.assigned_specialist_id ? String(r.assigned_specialist_id) : null,
    clientName: String(r.client_name),
    roleTitle: String(r.role_title),
    company: String(r.company),
    taskType: String(r.task_type),
    slaWindow: String(r.sla_window),
    specialistName: String(r.specialist_name),
    hoursLogged: Number(r.hours_logged),
    revisionCount: Number(r.revision_count),
    maxRevisions: Number(r.max_revisions),
    status: String(r.status) as SpecialistTaskStatus,
    checklist: JSON.parse(String(r.checklist_json || '[]')),
    consentVerified: Boolean(r.consent_verified),
    authorizationMode: String(r.authorization_mode || 'customer_consent'),
    submissions,
    events,
    scopedDossier: {
      activeResumeVersion: String(r.active_resume_version),
      approvedByCustomer: Boolean(r.approved_by_customer),
      jobApprovalStatus: String(r.job_approval_status || 'pending'),
      specialistDelegationConsent: String(r.specialist_delegation_consent || 'not_granted'),
      specialistDelegationStatus: String(r.specialist_delegation_status || 'not_delegated'),
      matchedSkills: JSON.parse(String(r.matched_skills_json || '[]')) as string[],
      submissionEvidence: r.submission_evidence_json
        ? JSON.parse(String(r.submission_evidence_json))
        : null,
    },
  };
}

function validateOptionalSubmissionAttachment(body: Record<string, unknown>): {
  ok: true;
  name: string | null;
  sha256: string | null;
  bytesLen: number | null;
} | { ok: false; message: string } {
  const rawName = typeof body.attachmentName === 'string' ? body.attachmentName.trim() : '';
  const rawB64 = typeof body.attachmentBase64 === 'string' ? body.attachmentBase64.trim() : '';
  if (!rawName && !rawB64) {
    return { ok: true, name: null, sha256: null, bytesLen: null };
  }
  if (!rawName || !rawB64) {
    return {
      ok: false,
      message: 'Both attachmentName and attachmentBase64 are required when attaching deliverable files.',
    };
  }
  const cleanName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const lower = cleanName.toLowerCase();
  if (!ALLOWED_ATTACHMENT_EXTS.some((ext) => lower.endsWith(ext))) {
    return {
      ok: false,
      message: 'Deliverable attachment must be PDF, TXT, PNG, or JPG.',
    };
  }
  let buf: Buffer;
  try {
    buf = Buffer.from(rawB64, 'base64');
  } catch {
    return { ok: false, message: 'Malformed base64 deliverable attachment.' };
  }
  if (buf.byteLength === 0 || buf.byteLength > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      message: 'Deliverable attachment must be non-empty and at most 2 MB.',
    };
  }
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return { ok: true, name: cleanName, sha256, bytesLen: buf.byteLength };
}

export function submitSpecialistWorkRecord(
  db: Database,
  actor: { id: string; fullName: string; role: UserRole },
  taskRow: Record<string, unknown>,
  body: Record<string, unknown>,
  idempotencyKey?: string | null
): { status: number; body: Record<string, unknown> } {
  const taskId = String(taskRow.id);
  const jobId = String(taskRow.job_id);
  const cleanIdem = idempotencyKey?.trim() || null;

  if (cleanIdem) {
    const existingSub = db
      .query('SELECT * FROM specialist_submissions WHERE task_id = ? AND idempotency_key = ?')
      .get(taskId, cleanIdem) as Record<string, unknown> | null;
    if (existingSub) {
      const mapped = mapSubmissionRow(existingSub);
      const jobRow = db
        .query('SELECT submission_evidence_json FROM jobs WHERE id = ?')
        .get(jobId) as { submission_evidence_json: string | null } | null;
      return {
        status: 200,
        body: {
          ok: true,
          idempotentReplay: true,
          status: mapped.status,
          submission: mapped,
          submissionEvidence: jobRow?.submission_evidence_json
            ? JSON.parse(jobRow.submission_evidence_json)
            : null,
        },
      };
    }
  }

  const currentTaskStatus = String(taskRow.status);
  if (currentTaskStatus === 'Completed' || currentTaskStatus === 'Approved') {
    return {
      status: 409,
      body: {
        error: 'TASK_ALREADY_FINALIZED',
        message: 'Task delivery is already completed; further submissions require a Revision Request.',
      },
    };
  }

  const portalReference =
    typeof body.portalReference === 'string' ? body.portalReference.trim() : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim() : '';
  const submittedContent =
    typeof body.submittedContent === 'string' && body.submittedContent.trim()
      ? body.submittedContent.trim()
      : notes || `Tailored dossier submitted via Direct Employer Portal (${portalReference}).`;
  const hoursToAdd =
    typeof body.hoursToAdd === 'number' && Number.isFinite(body.hoursToAdd)
      ? Math.max(0.1, Math.min(20, body.hoursToAdd))
      : 0.5;

  if (portalReference.length < 4) {
    return {
      status: 400,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Portal confirmation reference (>= 4 chars) required.',
      },
    };
  }

  // Prevent duplicate submission with identical reference on active 'Submitted' task without revision request
  if (currentTaskStatus === 'Submitted') {
    const dupRef = db
      .query(
        'SELECT id FROM specialist_submissions WHERE task_id = ? AND portal_reference = ? AND status = ?'
      )
      .get(taskId, portalReference, 'Submitted');
    if (dupRef) {
      return {
        status: 409,
        body: {
          error: 'DUPLICATE_SUBMISSION',
          message: 'This portal reference has already been submitted cleanly for the active revision.',
        },
      };
    }
  }

  const attachCheck = validateOptionalSubmissionAttachment(body);
  if (!attachCheck.ok) {
    return { status: 422, body: { error: 'INVALID_ATTACHMENT', message: attachCheck.message } };
  }

  const assigneeId = taskRow.assigned_specialist_id
    ? String(taskRow.assigned_specialist_id)
    : actor.id;
  const specialistName = taskRow.assigned_specialist_id
    ? String(taskRow.specialist_name)
    : actor.fullName;

  const maxRevRow = db
    .query('SELECT COALESCE(MAX(revision_number), 0) as maxRev FROM specialist_submissions WHERE task_id = ?')
    .get(taskId) as { maxRev: number };
  const revisionNumber = maxRevRow.maxRev + 1;

  const nowIso = new Date().toISOString();
  const submissionId = `sub-${crypto.randomUUID()}`;
  const checklist = (
    JSON.parse(String(taskRow.checklist_json || '[]')) as { id: string; label: string; done: boolean }[]
  ).map((c) => ({ ...c, done: true }));
  const nextHours = Number((Number(taskRow.hours_logged || 0) + hoursToAdd).toFixed(2));
  const evidence = {
    submissionId,
    revisionNumber,
    portalReference,
    submittedAt: `${nowIso.slice(0, 10)} · Logged`,
    specialistName,
    channel: 'Direct Employer Portal (Customer Approved)',
    notes: notes || 'Tailored dossier & cover note submitted cleanly.',
    attachmentName: attachCheck.name ?? undefined,
    attachmentSha256: attachCheck.sha256 ?? undefined,
  };

  db.transaction(() => {
    db.query(
      `INSERT INTO specialist_submissions (
        id, task_id, job_id, specialist_user_id, specialist_name, revision_number,
        portal_reference, channel, submitted_content, notes, attachment_name,
        attachment_sha256, attachment_bytes, status, hours_logged, idempotency_key,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Submitted', ?, ?, ?, ?)`
    ).run(
      submissionId,
      taskId,
      jobId,
      actor.id,
      specialistName,
      revisionNumber,
      portalReference,
      evidence.channel,
      submittedContent,
      evidence.notes,
      attachCheck.name,
      attachCheck.sha256,
      attachCheck.bytesLen,
      hoursToAdd,
      cleanIdem,
      nowIso,
      nowIso
    );

    db.query(
      `UPDATE specialist_tasks
       SET assigned_specialist_id = ?, specialist_name = ?, status = 'Submitted',
           revision_count = ?, sla_window = 'Submitted — Awaiting Customer Review',
           hours_logged = ?, checklist_json = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      assigneeId,
      specialistName,
      revisionNumber,
      nextHours,
      JSON.stringify(checklist),
      nowIso,
      taskId
    );

    db.query(
      `UPDATE jobs
       SET status = 'Applied', submission_evidence_json = ?,
           next_action = 'Inspect specialist submission and confirm delivery or request revision.',
           updated_at = ?
       WHERE id = ?`
    ).run(JSON.stringify(evidence), nowIso.slice(0, 10), jobId);

    db.query(
      `INSERT INTO specialist_task_events (
        id, task_id, submission_id, actor_user_id, actor_role, event_type,
        previous_status, next_status, note, created_at
      ) VALUES (?, ?, ?, ?, ?, 'SPECIALIST_SUBMISSION_LOGGED', ?, 'Submitted', ?, ?)`
    ).run(
      `stevt-${crypto.randomUUID()}`,
      taskId,
      submissionId,
      actor.id,
      actor.role,
      currentTaskStatus,
      `Revision #${revisionNumber} · Portal Ref: ${portalReference}`,
      nowIso
    );

    enqueueDomainNotification(db, {
      ownerUserId: String(taskRow.owner_user_id),
      eventType: 'specialist.submitted',
      idempotencyKey: `notif-spec-sub-${submissionId}`,
      reminderCategory: 'Concierge',
      title: `Specialist Submitted (${String(taskRow.company)} · Rev #${revisionNumber})`,
      detail: `Portal Ref ${portalReference} logged by ${specialistName}. Inspect delivery in Opportunity Engine.`,
      dueLabel: 'Submitted',
      sendEmail: true,
    });

    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'SPECIALIST_SUBMISSION_LOGGED',
      targetType: 'specialist_submission',
      targetId: submissionId,
      metadata: { taskId, jobId, revisionNumber, portalReference },
    });
  })();

  const subRow = db.query('SELECT * FROM specialist_submissions WHERE id = ?').get(submissionId) as Record<
    string,
    unknown
  >;
  return {
    status: 200,
    body: {
      ok: true,
      status: 'Submitted',
      submission: mapSubmissionRow(subRow),
      submissionEvidence: evidence,
    },
  };
}

export function reviewJobSpecialistSubmission(
  db: Database,
  customerUser: { id: string; role: UserRole },
  jobId: string,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const jobRow = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
    string,
    unknown
  > | null;
  if (!jobRow) return { status: 404, body: { error: 'NOT_FOUND', message: 'Job record not found.' } };

  if (String(jobRow.owner_user_id) !== customerUser.id && customerUser.role !== 'admin') {
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'You can only review deliveries for your own jobs.' },
    };
  }

  const latestSub = db
    .query('SELECT * FROM specialist_submissions WHERE job_id = ? ORDER BY revision_number DESC LIMIT 1')
    .get(jobId) as Record<string, unknown> | null;
  if (!latestSub) {
    return {
      status: 404,
      body: { error: 'NOT_FOUND', message: 'No specialist submissions logged for this job yet.' },
    };
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';
  if (action !== 'approve' && action !== 'request_revision') {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'action must be "approve" or "request_revision".' },
    };
  }

  const reviewNotes = typeof body.reviewNotes === 'string' ? body.reviewNotes.trim() : '';
  if (action === 'request_revision' && reviewNotes.length < 4) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'Provide brief revision notes (>= 4 chars).' },
    };
  }

  const taskId = String(latestSub.task_id);
  const subId = String(latestSub.id);
  const taskRow = db.query('SELECT * FROM specialist_tasks WHERE id = ?').get(taskId) as Record<
    string,
    unknown
  >;

  if (action === 'request_revision') {
    const revNum = Number(latestSub.revision_number);
    const maxRev = Number(taskRow.max_revisions || 2);
    if (revNum >= maxRev) {
      return {
        status: 409,
        body: {
          error: 'REVISION_CAP_REACHED',
          message: `Revision limit (${maxRev}) reached for this task tier.`,
        },
      };
    }
  }

  const now = new Date().toISOString();
  const nextSubStatus: SpecialistSubmissionStatus =
    action === 'approve' ? 'Completed' : 'Revision Requested';
  const nextTaskStatus: SpecialistTaskStatus =
    action === 'approve' ? 'Completed' : 'Revision Requested';

  db.transaction(() => {
    db.query(
      `UPDATE specialist_submissions
       SET status = ?, review_notes = ?, reviewed_by_user_id = ?, reviewed_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextSubStatus, reviewNotes || null, customerUser.id, now, now, subId);

    db.query(
      `UPDATE specialist_tasks
       SET status = ?, sla_window = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextTaskStatus,
      action === 'approve' ? 'Completed & Approved' : 'Revision Requested by Customer',
      now,
      taskId
    );

    db.query('UPDATE jobs SET status = ?, next_action = ?, updated_at = ? WHERE id = ?').run(
      action === 'approve' ? 'Applied' : 'Preparing',
      action === 'approve'
        ? 'Delivery confirmed by customer; follow up in 7 business days.'
        : `Revision requested: ${reviewNotes.slice(0, 120)}`,
      now.slice(0, 10),
      jobId
    );

    db.query(
      `INSERT INTO specialist_task_events (
        id, task_id, submission_id, actor_user_id, actor_role, event_type,
        previous_status, next_status, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `stevt-${crypto.randomUUID()}`,
      taskId,
      subId,
      customerUser.id,
      customerUser.role,
      action === 'approve' ? 'CUSTOMER_APPROVED_DELIVERY' : 'CUSTOMER_REQUESTED_REVISION',
      String(latestSub.status),
      nextSubStatus,
      reviewNotes || 'Approved by customer',
      now
    );

    if (taskRow.assigned_specialist_id) {
      enqueueDomainNotification(db, {
        ownerUserId: String(taskRow.assigned_specialist_id),
        eventType: action === 'approve' ? 'specialist.delivered' : 'specialist.revision_requested',
        idempotencyKey: `notif-rev-${subId}-${nextSubStatus}-${now.slice(0, 19)}`,
        reminderCategory: 'Concierge',
        title:
          action === 'approve'
            ? `Delivery Approved: ${String(taskRow.company)}`
            : `Revision Requested: ${String(taskRow.company)}`,
        detail: reviewNotes || 'Customer confirmed submission delivery.',
        dueLabel: nextTaskStatus,
      });
    }

    writeAuditLog(db, {
      actorUserId: customerUser.id,
      action:
        action === 'approve'
          ? 'CUSTOMER_APPROVED_SPECIALIST_DELIVERY'
          : 'CUSTOMER_REQUESTED_SPECIALIST_REVISION',
      targetType: 'specialist_submission',
      targetId: subId,
      metadata: { taskId, jobId, reviewNotes },
    });
  })();

  const updatedSub = db
    .query('SELECT * FROM specialist_submissions WHERE id = ?')
    .get(subId) as Record<string, unknown>;
  return {
    status: 200,
    body: {
      submission: mapSubmissionRow(updatedSub),
      taskStatus: nextTaskStatus,
    },
  };
}

export function listSubmissionsForAuthorizedJob(
  db: Database,
  actor: { id: string; role: UserRole },
  jobId: string
): { status: number; body: Record<string, unknown> } {
  const jobRow = db.query('SELECT owner_user_id FROM jobs WHERE id = ?').get(jobId) as {
    owner_user_id: string;
  } | null;
  if (!jobRow) return { status: 404, body: { error: 'NOT_FOUND', message: 'Job record not found.' } };

  const taskRow = db
    .query('SELECT id, assigned_specialist_id FROM specialist_tasks WHERE job_id = ?')
    .get(jobId) as { id: string; assigned_specialist_id: string | null } | null;

  const isOwner = jobRow.owner_user_id === actor.id;
  const isAdmin = actor.role === 'admin';
  const isAssignedSpec =
    actor.role === 'specialist' &&
    taskRow !== null &&
    (!taskRow.assigned_specialist_id || taskRow.assigned_specialist_id === actor.id);

  if (!isOwner && !isAdmin && !isAssignedSpec) {
    return { status: 403, body: { error: 'FORBIDDEN', message: 'Access denied to job submissions.' } };
  }

  const submissions = (
    db
      .query('SELECT * FROM specialist_submissions WHERE job_id = ? ORDER BY revision_number DESC')
      .all(jobId) as Record<string, unknown>[]
  ).map(mapSubmissionRow);

  const events = taskRow
    ? (
        db
          .query('SELECT * FROM specialist_task_events WHERE task_id = ? ORDER BY created_at DESC')
          .all(taskRow.id) as Record<string, unknown>[]
      ).map(mapTaskEventRow)
    : [];

  return { status: 200, body: { submissions, events } };
}
