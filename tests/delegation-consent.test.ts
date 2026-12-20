import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DELEGATION_CONSENT_VERSION } from '../shared/consent';
import { createApp } from '../server/app';
import { SESSION_COOKIE_NAME } from '../server/authz';
import { createUserRecord, ensureSchema } from '../server/db';
import { runConsentAndMigrationAudit } from '../server/delegation';
import { executeClientDelegationAttempt } from '../src/utils/delegationClient';

const PROJECT_ROOT = process.cwd();

async function apiCall(
  app: ReturnType<typeof createApp>,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    csrfToken?: string;
    idempotencyKey?: string;
    rawBody?: string;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (options.cookie) headers['Cookie'] = options.cookie;
  if (options.csrfToken) headers['X-CSRF-Token'] = options.csrfToken;
  if (options.idempotencyKey) headers['X-Idempotency-Key'] = options.idempotencyKey;

  let bodyStr: string | undefined;
  if (options.rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyStr = options.rawBody;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(options.body);
  }

  const req = new Request(`http://localhost:8787${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: bodyStr,
  });

  const res = await app.handleRequest(req);
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = {};
  }
  return { res, status: res.status, json, text };
}

async function loginFixture(
  app: ReturnType<typeof createApp>,
  email: string,
  password: string
) {
  const res = await apiCall(app, '/api/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  const setCookie = res.res.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return {
    cookie: match ? `${SESSION_COOKIE_NAME}=${match[1]}` : '',
    csrfToken: String(res.json.csrfToken || ''),
    userId: String((res.json.user as Record<string, unknown>)?.id || ''),
  };
}

describe('Finding 2: Customer Approval & Specialist Delegation Consent Enforcement', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;

  const CUST_A_PASS = 'ConsentCustA!2026';
  const CUST_B_PASS = 'ConsentCustB!2026';
  const SPEC_PASS = 'ConsentSpec!2026';
  const ADMIN_PASS = 'ConsentAdmin!2026';

  let custAId: string;
  let specId: string;
  let adminId: string;

  beforeEach(async () => {
    db = new Database(':memory:');
    ensureSchema(db);
    app = createApp({ db });

    const custA = await createUserRecord(db, {
      fullName: 'Consent Customer A',
      email: 'consent-a@example.test',
      password: CUST_A_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'concierge-30',
    });
    await createUserRecord(db, {
      fullName: 'Consent Customer B',
      email: 'consent-b@example.test',
      password: CUST_B_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'free',
    });
    const spec = await createUserRecord(db, {
      fullName: 'Consent Specialist',
      email: 'consent-spec@example.test',
      password: SPEC_PASS,
      role: 'specialist',
      region: 'IN',
      plan: 'concierge-60',
    });
    const admin = await createUserRecord(db, {
      fullName: 'Consent Admin',
      email: 'consent-admin@example.test',
      password: ADMIN_PASS,
      role: 'admin',
      region: 'IN',
      plan: 'concierge-60',
    });

    custAId = custA.id;
    specId = spec.id;
    adminId = admin.id;
    void custAId;
    void specId;
    void adminId;
  });

  afterEach(() => {
    db.close();
  });

  async function createJob(cookie: string, csrfToken: string, company = 'Razorpay') {
    const res = await apiCall(app, '/api/jobs', {
      method: 'POST',
      cookie,
      csrfToken,
      body: {
        title: 'Staff Backend Engineer',
        company,
        location: 'Bengaluru',
        description: 'Build distributed Go, Kafka, Kubernetes, PostgreSQL payment systems.',
        // Attempted client manipulation at job creation must be ignored
        approvedByCustomer: true,
        jobApprovalStatus: 'approved',
        delegatedToSpecialist: true,
      },
    });
    expect(res.status).toBe(201);
    return res.json.job as Record<string, unknown>;
  }

  test('New job defaults strictly to unapproved & unconsented with zero specialist tasks', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const job = await createJob(cust.cookie, cust.csrfToken);

    expect(job.approvedByCustomer).toBe(false);
    expect(job.jobApprovalStatus).toBe('pending');
    expect(job.specialistDelegationConsent).toBe('not_granted');
    expect(job.specialistDelegationStatus).toBe('not_delegated');
    expect(job.delegatedToSpecialist).toBe(false);

    const taskCount = (
      db.query('SELECT COUNT(*) as cnt FROM specialist_tasks').get() as { cnt: number }
    ).cnt;
    expect(taskCount).toBe(0);

    // Save New Version must NEVER silently mark an unapproved job as approved
    const verRes = await apiCall(app, `/api/jobs/${job.id}/versions`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { coverLetter: 'Custom tailored letter draft v2.', note: 'Draft revision' },
    });
    expect(verRes.status).toBe(200);
    const updatedJob = verRes.json.job as Record<string, unknown>;
    expect(updatedJob.approvedByCustomer).toBe(false);
    expect(updatedJob.jobApprovalStatus).toBe('pending');
  });

  test('Unchecked, missing, null, or malformed consent payloads are rejected with zero task creation or auto-approval', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const job = await createJob(cust.cookie, cust.csrfToken);
    const jobId = String(job.id);

    // First grant independent job packet approval so we isolate consent payload rejections too
    const approveRes = await apiCall(app, `/api/jobs/${jobId}/approve`, {
      method: 'PATCH',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { approved: true },
    });
    expect(approveRes.status).toBe(200);

    const invalidPayloads: Array<{ label: string; body?: unknown; rawBody?: string }> = [
      { label: 'empty object (missing consent)', body: {} },
      { label: 'unchecked consent boolean false', body: { delegationConsent: false, consentVersion: DELEGATION_CONSENT_VERSION } },
      { label: 'null consent', body: { delegationConsent: null, consentVersion: DELEGATION_CONSENT_VERSION } },
      { label: 'string "true" malformed consent', body: { delegationConsent: 'true', consentVersion: DELEGATION_CONSENT_VERSION } },
      { label: 'numeric 1 malformed consent', body: { delegationConsent: 1, consentVersion: DELEGATION_CONSENT_VERSION } },
      { label: 'missing consent version', body: { delegationConsent: true } },
      { label: 'null consent version', body: { delegationConsent: true, consentVersion: null } },
      { label: 'mismatched consent jobId', body: { delegationConsent: true, consentVersion: DELEGATION_CONSENT_VERSION, consentJobId: 'job-other' } },
      { label: 'malformed JSON body', rawBody: '{bad json' },
    ];

    for (const testCase of invalidPayloads) {
      const res = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
        method: 'POST',
        cookie: cust.cookie,
        csrfToken: cust.csrfToken,
        body: testCase.body,
        rawBody: testCase.rawBody,
      });
      expect(res.status).toBe(422);
    }

    const taskCount = (
      db.query('SELECT COUNT(*) as cnt FROM specialist_tasks').get() as { cnt: number }
    ).cnt;
    expect(taskCount).toBe(0);
  });

  test('Client-manipulated approved=true on unapproved job fails safely without granting approval or delegating', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const job = await createJob(cust.cookie, cust.csrfToken);
    const jobId = String(job.id);

    // 1. Send non-boolean approved values to /approve endpoint -> must reject cleanly
    for (const badApproved of [null, undefined, 'true', 'false', 1, 0, {}]) {
      const badApproveRes = await apiCall(app, `/api/jobs/${jobId}/approve`, {
        method: 'PATCH',
        cookie: cust.cookie,
        csrfToken: cust.csrfToken,
        body: badApproved === undefined ? {} : { approved: badApproved },
      });
      expect(badApproveRes.status).toBe(422);
    }

    // 2. Customer leaves packet approval UNCHECKED, tries to bypass by injecting approved=true inside /delegate
    const bypassAttempt = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        approved: true,
        approvedByCustomer: true,
        jobApprovalStatus: 'approved',
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(bypassAttempt.status).toBe(422);
    expect(bypassAttempt.json.error).toBe('JOB_APPROVAL_REQUIRED');

    // 3. Even WITHOUT approved:true in body, unapproved job with delegation consent cannot be delegated
    const unapprovedWithConsent = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(unapprovedWithConsent.status).toBe(422);
    expect(unapprovedWithConsent.json.error).toBe('JOB_APPROVAL_REQUIRED');

    // Verify DB job remains unapproved and untouched
    const dbJob = db
      .query(
        'SELECT approved_by_customer, job_approval_status, delegated_to_specialist FROM jobs WHERE id = ?'
      )
      .get(jobId) as Record<string, unknown>;
    expect(Number(dbJob.approved_by_customer)).toBe(0);
    expect(dbJob.job_approval_status).toBe('pending');
    expect(Number(dbJob.delegated_to_specialist)).toBe(0);

    // Audit log recorded manipulation block
    const auditHit = db
      .query("SELECT COUNT(*) as cnt FROM audit_logs WHERE action = 'DELEGATION_APPROVAL_MANIPULATION_BLOCKED'")
      .get() as { cnt: number };
    expect(auditHit.cnt).toBeGreaterThanOrEqual(1);
  });

  test('Job approval and delegation consent are strictly independent: neither silently changes the other', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const job = await createJob(cust.cookie, cust.csrfToken);
    const jobId = String(job.id);

    // A. Granting delegation consent alone must NOT mark the job approved
    const grantConsentRes = await apiCall(app, `/api/jobs/${jobId}/consent`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        action: 'grant',
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(grantConsentRes.status).toBe(200);
    const afterConsentJob = grantConsentRes.json.job as Record<string, unknown>;
    expect(afterConsentJob.specialistDelegationConsent).toBe('granted');
    expect(afterConsentJob.approvedByCustomer).toBe(false);
    expect(afterConsentJob.jobApprovalStatus).toBe('pending');

    // B. Approving another job alone must NOT automatically grant specialist delegation consent
    const job2 = await createJob(cust.cookie, cust.csrfToken, 'Postman');
    const approve2 = await apiCall(app, `/api/jobs/${job2.id}/approve`, {
      method: 'PATCH',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { approved: true },
    });
    expect(approve2.status).toBe(200);
    const approved2Job = approve2.json.job as Record<string, unknown>;
    expect(approved2Job.approvedByCustomer).toBe(true);
    expect(approved2Job.jobApprovalStatus).toBe('approved');
    expect(approved2Job.specialistDelegationConsent).toBe('not_granted');
    expect(approved2Job.specialistDelegationStatus).toBe('not_delegated');

    // Manual stage override to 'Delegated' is also blocked
    const fakeStageRes = await apiCall(app, `/api/jobs/${job2.id}/stage`, {
      method: 'PATCH',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { status: 'Delegated' },
    });
    expect(fakeStageRes.status).toBe(422);

    // Legitimate delegation on job2 preserves job approval status identically
    const del2 = await apiCall(app, `/api/jobs/${job2.id}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: job2.id,
      },
    });
    expect(del2.status).toBe(201);
    const delegated2 = del2.json.job as Record<string, unknown>;
    expect(delegated2.delegatedToSpecialist).toBe(true);
    expect(delegated2.specialistDelegationConsent).toBe('granted');
    expect(delegated2.specialistDelegationStatus).toBe('delegated');
    expect(delegated2.approvedByCustomer).toBe(true);
    expect(delegated2.jobApprovalStatus).toBe('approved');
  });

  test('Unauthenticated visitor (401) and another customer IDOR (403) cannot delegate', async () => {
    const custA = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const custB = await loginFixture(app, 'consent-b@example.test', CUST_B_PASS);
    const job = await createJob(custA.cookie, custA.csrfToken);
    const jobId = String(job.id);

    await apiCall(app, `/api/jobs/${jobId}/approve`, {
      method: 'PATCH',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { approved: true },
    });

    // Unauthenticated -> 401
    const unauth = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(unauth.status).toBe(401);

    // Customer B IDOR -> 403
    const idor = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: custB.cookie,
      csrfToken: custB.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(idor.status).toBe(403);

    const taskCount = (
      db.query('SELECT COUNT(*) as cnt FROM specialist_tasks WHERE job_id = ?').get(jobId) as { cnt: number }
    ).cnt;
    expect(taskCount).toBe(0);
  });

  test('Duplicate, multiple-click, concurrent requests, and idempotent retry create at most one task', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const job = await createJob(cust.cookie, cust.csrfToken);
    const jobId = String(job.id);

    await apiCall(app, `/api/jobs/${jobId}/approve`, {
      method: 'PATCH',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { approved: true },
    });

    // Concurrent 6 simultaneous delegation requests with distinct request keys
    const concurrent = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        apiCall(app, `/api/jobs/${jobId}/delegate`, {
          method: 'POST',
          cookie: cust.cookie,
          csrfToken: cust.csrfToken,
          idempotencyKey: `concurrent-attempt-${i}-key`,
          body: {
            delegationConsent: true,
            consentVersion: DELEGATION_CONSENT_VERSION,
            consentJobId: jobId,
          },
        })
      )
    );

    const createdCount = concurrent.filter((r) => r.status === 201).length;
    const conflictCount = concurrent.filter((r) => r.status === 409).length;
    expect(createdCount).toBe(1);
    expect(conflictCount).toBe(5);

    const taskCount = (
      db.query('SELECT COUNT(*) as cnt FROM specialist_tasks WHERE job_id = ?').get(jobId) as { cnt: number }
    ).cnt;
    expect(taskCount).toBe(1);

    // Repeating with same idempotencyKey recovers cleanly WITHOUT inserting a 2nd row
    const replay = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      idempotencyKey: 'concurrent-attempt-0-key',
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect([200, 409]).toContain(replay.status);
    expect(
      (db.query('SELECT COUNT(*) as cnt FROM specialist_tasks WHERE job_id = ?').get(jobId) as { cnt: number }).cnt
    ).toBe(1);

    // Subsequent fresh duplicate request is rejected with 409 CONFLICT
    const dupRes = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      idempotencyKey: 'brand-new-duplicate-click-key',
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(dupRes.status).toBe(409);
    expect(dupRes.json.error).toBe('DUPLICATE_DELEGATION');
  });

  test('Database failure mid-transaction rolls back completely without partial task or approval/consent state', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const job = await createJob(cust.cookie, cust.csrfToken);
    const jobId = String(job.id);

    await apiCall(app, `/api/jobs/${jobId}/approve`, {
      method: 'PATCH',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { approved: true },
    });

    // Simulate failure occurring midway AFTER specialist_tasks & jobs update inside the same transaction
    db.exec(`
      CREATE TEMP TRIGGER fail_on_reminder_insert
      BEFORE INSERT ON reminders
      BEGIN
        SELECT RAISE(ABORT, 'SIMULATED_MID_TX_DB_FAILURE');
      END;
    `);

    const failedRes = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(failedRes.status).toBe(500);
    // Must not expose internal SQL/trigger details
    expect(failedRes.text).not.toContain('SIMULATED_MID_TX_DB_FAILURE');

    // Verify full atomic rollback: zero specialist tasks, zero delegation_requests, job status clean
    expect(
      (db.query('SELECT COUNT(*) as cnt FROM specialist_tasks WHERE job_id = ?').get(jobId) as { cnt: number }).cnt
    ).toBe(0);
    expect(
      (db.query('SELECT COUNT(*) as cnt FROM delegation_requests WHERE job_id = ?').get(jobId) as { cnt: number }).cnt
    ).toBe(0);

    const dbJob = db
      .query(
        'SELECT delegated_to_specialist, specialist_delegation_consent, specialist_delegation_status, status FROM jobs WHERE id = ?'
      )
      .get(jobId) as Record<string, unknown>;
    expect(Number(dbJob.delegated_to_specialist)).toBe(0);
    expect(dbJob.specialist_delegation_consent).toBe('not_granted');
    expect(dbJob.specialist_delegation_status).toBe('not_delegated');
    expect(dbJob.status).toBe('Preparing');
  });

  test('Withdrawing delegation consent blocks new delegation attempts and halts open specialist execution', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const job1 = await createJob(cust.cookie, cust.csrfToken, 'Stripe');
    const job1Id = String(job1.id);

    await apiCall(app, `/api/jobs/${job1Id}/approve`, {
      method: 'PATCH',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { approved: true },
    });

    // Withdraw before delegating -> subsequent delegate attempt must be blocked (422)
    const withdrawRes = await apiCall(app, `/api/jobs/${job1Id}/consent`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { action: 'withdraw', reason: 'Decided to apply directly.' },
    });
    expect(withdrawRes.status).toBe(200);
    expect((withdrawRes.json.job as Record<string, unknown>).specialistDelegationConsent).toBe('withdrawn');
    expect((withdrawRes.json.job as Record<string, unknown>).jobApprovalStatus).toBe('approved');

    const blockedDelegate = await apiCall(app, `/api/jobs/${job1Id}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: job1Id,
      },
    });
    expect(blockedDelegate.status).toBe(422);
    expect(blockedDelegate.json.error).toBe('CONSENT_WITHDRAWN');
    expect(
      (db.query('SELECT COUNT(*) as cnt FROM specialist_tasks WHERE job_id = ?').get(job1Id) as { cnt: number }).cnt
    ).toBe(0);

    // If delegated first and then withdrawn while task is Queued, specialist cannot submit
    const job2 = await createJob(cust.cookie, cust.csrfToken, 'Grab');
    const job2Id = String(job2.id);
    await apiCall(app, `/api/jobs/${job2Id}/approve`, {
      method: 'PATCH',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { approved: true },
    });
    await apiCall(app, `/api/jobs/${job2Id}/delegate`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: job2Id,
      },
    });

    const taskRow = db
      .query('SELECT id FROM specialist_tasks WHERE job_id = ?')
      .get(job2Id) as { id: string };

    await apiCall(app, `/api/jobs/${job2Id}/consent`, {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { action: 'withdraw', reason: 'Pause submission immediately.' },
    });

    const spec = await loginFixture(app, 'consent-spec@example.test', SPEC_PASS);
    const specSubmitAfterWithdraw = await apiCall(app, `/api/specialist/tasks/${taskRow.id}/submit`, {
      method: 'POST',
      cookie: spec.cookie,
      csrfToken: spec.csrfToken,
      body: { portalReference: 'GRB-9910', notes: 'Attempt after withdraw', hoursToAdd: 0.5 },
    });
    expect(specSubmitAfterWithdraw.status).toBe(422);
    expect(specSubmitAfterWithdraw.json.error).toBe('CONSENT_VERIFICATION_REQUIRED');
  });

  test('Administrator override is RBAC-gated, audited separately, and never recorded as customer approval or consent', async () => {
    const cust = await loginFixture(app, 'consent-a@example.test', CUST_A_PASS);
    const spec = await loginFixture(app, 'consent-spec@example.test', SPEC_PASS);
    const admin = await loginFixture(app, 'consent-admin@example.test', ADMIN_PASS);

    const job = await createJob(cust.cookie, cust.csrfToken, 'Databricks');
    const jobId = String(job.id);

    // Non-admins get 403
    expect(
      (
        await apiCall(app, `/api/admin/jobs/${jobId}/override-delegate`, {
          method: 'POST',
          cookie: cust.cookie,
          csrfToken: cust.csrfToken,
          body: { justification: 'Trying to self-override as customer.' },
        })
      ).status
    ).toBe(403);

    expect(
      (
        await apiCall(app, `/api/admin/jobs/${jobId}/override-delegate`, {
          method: 'POST',
          cookie: spec.cookie,
          csrfToken: spec.csrfToken,
          body: { justification: 'Trying to override as specialist.' },
        })
      ).status
    ).toBe(403);

    // Admin without valid justification gets 422
    expect(
      (
        await apiCall(app, `/api/admin/jobs/${jobId}/override-delegate`, {
          method: 'POST',
          cookie: admin.cookie,
          csrfToken: admin.csrfToken,
          body: { justification: 'short' },
        })
      ).status
    ).toBe(422);

    // Legitimate Admin override creates task without falsifying customer approval or consent
    const overrideRes = await apiCall(app, `/api/admin/jobs/${jobId}/override-delegate`, {
      method: 'POST',
      cookie: admin.cookie,
      csrfToken: admin.csrfToken,
      body: { justification: 'Executive concierge pre-review authorized via support ticket #441.' },
    });
    expect(overrideRes.status).toBe(201);

    const dbJob = db
      .query(
        'SELECT approved_by_customer, job_approval_status, specialist_delegation_consent, specialist_delegation_status FROM jobs WHERE id = ?'
      )
      .get(jobId) as Record<string, unknown>;
    expect(Number(dbJob.approved_by_customer)).toBe(0);
    expect(dbJob.job_approval_status).toBe('pending');
    expect(dbJob.specialist_delegation_consent).toBe('not_granted');
    expect(dbJob.specialist_delegation_status).toBe('admin_override');

    const dbTask = db
      .query('SELECT consent_verified, authorization_mode FROM specialist_tasks WHERE job_id = ?')
      .get(jobId) as Record<string, unknown>;
    expect(Number(dbTask.consent_verified)).toBe(0);
    expect(dbTask.authorization_mode).toBe('admin_override');

    const historyRes = await apiCall(app, `/api/jobs/${jobId}/consent-history`, {
      cookie: cust.cookie,
    });
    expect(historyRes.status).toBe(200);
    const events = historyRes.json.events as Array<Record<string, unknown>>;
    expect(events.some((e) => e.eventType === 'ADMIN_DELEGATION_OVERRIDE' && e.consentType === 'admin_override')).toBe(
      true
    );
  });

  test('Legacy migration safely preserves existing jobs and flags suspicious unconsented historical tasks', async () => {
    const legacyDb = new Database(':memory:');
    // Simulate pre-Finding-2 SQLite schema without approval/consent columns or consent_events table
    legacyDb.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer',
        region TEXT NOT NULL DEFAULT 'IN', plan TEXT NOT NULL DEFAULT 'free',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE jobs (
        id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, title TEXT NOT NULL, company TEXT NOT NULL,
        location TEXT NOT NULL, arrangement TEXT NOT NULL, source_url TEXT NOT NULL, description TEXT NOT NULL,
        fit_band TEXT NOT NULL, fit_score INTEGER NOT NULL, matched_skills_json TEXT NOT NULL,
        missing_evidence_json TEXT NOT NULL, uncertainty_notes TEXT NOT NULL, status TEXT NOT NULL,
        delegated_to_specialist INTEGER NOT NULL DEFAULT 0, approved_by_customer INTEGER NOT NULL DEFAULT 0,
        active_resume_version TEXT NOT NULL, versions_json TEXT NOT NULL, submission_evidence_json TEXT,
        next_action TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE specialist_tasks (
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL, owner_user_id TEXT NOT NULL,
        assigned_specialist_id TEXT, client_name TEXT NOT NULL, role_title TEXT NOT NULL,
        company TEXT NOT NULL, task_type TEXT NOT NULL, sla_window TEXT NOT NULL,
        specialist_name TEXT NOT NULL, hours_logged REAL NOT NULL DEFAULT 0,
        revision_count INTEGER NOT NULL DEFAULT 1, max_revisions INTEGER NOT NULL DEFAULT 2,
        status TEXT NOT NULL DEFAULT 'Queued', checklist_json TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
    `);

    const now = new Date().toISOString();
    legacyDb
      .query('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('usr-legacy', 'Legacy Customer', 'legacy@example.test', 'scrypt$h', 'customer', 'IN', 'pro', now, now);

    // 1. Clean non-delegated unapproved job
    legacyDb
      .query('INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, NULL, ?, ?)')
      .run('job-leg-1', 'usr-legacy', 'Role 1', 'Co1', 'BLR', 'Hybrid', '', 'Desc 1', 'Strong Alignment', 80, '[]', '[]', '', 'Preparing', 'v1.0', '[]', 'Review', now);

    // 2. Legitimate approved but non-delegated job
    legacyDb
      .query('INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, NULL, ?, ?)')
      .run('job-leg-2', 'usr-legacy', 'Role 2', 'Co2', 'BLR', 'Hybrid', '', 'Desc 2', 'Strong Alignment', 82, '[]', '[]', '', 'Preparing', 'v1.0', '[]', 'Approved', now);

    // 3. Suspicious Finding-2 historical bypass: delegated_to_specialist=1, approved_by_customer=1 without consent
    legacyDb
      .query('INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, NULL, ?, ?)')
      .run('job-leg-3', 'usr-legacy', 'Role 3', 'Co3', 'BLR', 'Hybrid', '', 'Desc 3', 'Strong Alignment', 84, '[]', '[]', '', 'Delegated', 'v1.0', '[]', 'Queued', now);
    legacyDb
      .query('INSERT INTO specialist_tasks VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 0.25, 1, 2, ?, ?, ?, ?)')
      .run('tsk-leg-3', 'job-leg-3', 'usr-legacy', 'Legacy Customer', 'Role 3', 'Co3', 'Delegated Application', '48h SLA', 'Queue', 'Queued', '[]', now, now);

    // Execute full schema + migration audit
    ensureSchema(legacyDb);
    const report = runConsentAndMigrationAudit(legacyDb);

    // Every existing job is preserved cleanly
    expect((legacyDb.query('SELECT COUNT(*) as cnt FROM jobs').get() as { cnt: number }).cnt).toBe(3);

    // Non-delegated unapproved job stays pending & unconsented
    const j1 = legacyDb.query('SELECT * FROM jobs WHERE id = ?').get('job-leg-1') as Record<string, unknown>;
    expect(j1.job_approval_status).toBe('pending');
    expect(j1.specialist_delegation_consent).toBe('not_granted');

    // Non-delegated approved job keeps approved status, NOT auto-consented for delegation
    const j2 = legacyDb.query('SELECT * FROM jobs WHERE id = ?').get('job-leg-2') as Record<string, unknown>;
    expect(j2.job_approval_status).toBe('approved');
    expect(j2.specialist_delegation_consent).toBe('not_granted');
    expect(j2.specialist_delegation_status).toBe('not_delegated');

    // Suspicious historical task flagged cleanly, consent NOT fabricated, approval reset safely
    const j3 = legacyDb.query('SELECT * FROM jobs WHERE id = ?').get('job-leg-3') as Record<string, unknown>;
    expect(j3.specialist_delegation_consent).toBe('not_granted');
    expect(j3.specialist_delegation_status).toBe('legacy_unverified');
    expect(j3.job_approval_status).toBe('pending');

    expect(report.suspiciousLegacyTasks.some((t) => t.taskId === 'tsk-leg-3')).toBe(true);

    // Specialist cannot submit an unverified legacy task
    const legacyApp = createApp({ db: legacyDb });
    await createUserRecord(legacyDb, {
      fullName: 'Audit Specialist',
      email: 'audit-spec@example.test',
      password: SPEC_PASS,
      role: 'specialist',
    });
    const spec = await loginFixture(legacyApp, 'audit-spec@example.test', SPEC_PASS);
    const legacySubmit = await apiCall(legacyApp, '/api/specialist/tasks/tsk-leg-3/submit', {
      method: 'POST',
      cookie: spec.cookie,
      csrfToken: spec.csrfToken,
      body: { portalReference: 'LEG-1234', notes: 'test', hoursToAdd: 0.5 },
    });
    expect(legacySubmit.status).toBe(422);
    expect(legacySubmit.json.error).toBe('CONSENT_VERIFICATION_REQUIRED');

    legacyDb.close();
  });

  test('Client gate prevents unconsented submission and network failure shows error without misleading success state', async () => {
    let calls = 0;
    const unconsented = await executeClientDelegationAttempt({
      jobId: 'job-1',
      approvedByCustomer: true,
      jobApprovalStatus: 'approved',
      specialistDelegationConsent: 'not_granted',
      delegationConsentChecked: false,
      idempotencyKey: 'client-key-1',
      submitDelegate: async () => {
        calls += 1;
        return {};
      },
    });
    expect(unconsented.ok).toBe(false);
    expect(unconsented.apiCalled).toBe(false);
    expect(unconsented.successMessage).toBeNull();
    expect(calls).toBe(0);

    // Network rejection during submission must never display a misleading success message
    const netFailure = await executeClientDelegationAttempt({
      jobId: 'job-1',
      approvedByCustomer: true,
      jobApprovalStatus: 'approved',
      specialistDelegationConsent: 'not_granted',
      delegationConsentChecked: true,
      idempotencyKey: 'client-key-2',
      submitDelegate: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(netFailure.ok).toBe(false);
    expect(netFailure.apiCalled).toBe(true);
    expect(netFailure.successMessage).toBeNull();
    expect(netFailure.errorMessage).toContain('network or server error');

    // Valid response sets verified confirmation message
    const validOutcome = await executeClientDelegationAttempt({
      jobId: 'job-1',
      approvedByCustomer: true,
      jobApprovalStatus: 'approved',
      specialistDelegationConsent: 'not_granted',
      delegationConsentChecked: true,
      idempotencyKey: 'client-key-3',
      submitDelegate: async () => ({ idempotentReplay: false }),
    });
    expect(validOutcome.ok).toBe(true);
    expect(validOutcome.errorMessage).toBeNull();
    expect(validOutcome.successMessage).toContain('verified consent');
  });

  test('Frontend delegation UI never defaults consent checked, blocks invalid requests cleanly, and uses zero browser storage', () => {
    const oppTabSrc = readFileSync(
      join(PROJECT_ROOT, 'src', 'components', 'atelier', 'OpportunitiesTab.tsx'),
      'utf8'
    );
    expect(oppTabSrc).toContain('useState(false)');
    expect(oppTabSrc).toContain('setDelegationConsentChecked(false)');
    expect(oppTabSrc).toContain('delegatingRef.current');
    expect(oppTabSrc).not.toMatch(/\blocalStorage\b/);
    expect(oppTabSrc).not.toMatch(/\bsessionStorage\b/);
  });
});
