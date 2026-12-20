import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../server/app';
import { SESSION_COOKIE_NAME } from '../server/authz';
import { hashPassword, hashSessionToken, verifyPassword } from '../server/crypto';
import { createUserRecord, ensureSchema } from '../server/db';
import { canAccessAdminPanel, canAccessSpecialistDesk, hasPermission, isValidRole, ROUTES } from '../shared/rbac';
import { DELEGATION_CONSENT_VERSION } from '../shared/consent';
import { evaluateSurfaceAccess } from '../src/components/auth/ProtectedView';
import { pathToSurface } from '../src/context/JobbeesContext';

const PROJECT_ROOT = process.cwd();

interface TestSession {
  cookie: string;
  rawToken: string;
  csrfToken: string;
  userId: string;
}

function extractSessionCookie(setCookieHeader: string | null): {
  cookie: string;
  rawToken: string;
} {
  if (!setCookieHeader) return { cookie: '', rawToken: '' };
  const match = setCookieHeader.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  if (!match) return { cookie: '', rawToken: '' };
  const rawToken = decodeURIComponent(match[1]);
  return { cookie: `${SESSION_COOKIE_NAME}=${match[1]}`, rawToken };
}

async function apiCall(
  app: ReturnType<typeof createApp>,
  path: string,
  options: {
    method?: string;
    cookie?: string;
    csrfToken?: string;
    body?: unknown;
    origin?: string;
    proto?: string;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (options.cookie) headers['Cookie'] = options.cookie;
  if (options.csrfToken) headers['X-CSRF-Token'] = options.csrfToken;
  if (options.origin) headers['Origin'] = options.origin;
  if (options.proto) headers['X-Forwarded-Proto'] = options.proto;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const req = new Request(`http://localhost:8787${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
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
  password: string,
  extraHeaders?: { cookie?: string; origin?: string; proto?: string }
): Promise<{ status: number; setCookie: string | null; session: TestSession; json: Record<string, unknown> }> {
  const call = await apiCall(app, '/api/auth/login', {
    method: 'POST',
    body: { email, password },
    cookie: extraHeaders?.cookie,
    origin: extraHeaders?.origin,
    proto: extraHeaders?.proto,
  });
  const setCookie = call.res.headers.get('set-cookie');
  const parsed = extractSessionCookie(setCookie);
  const userObj = (call.json.user ?? {}) as Record<string, unknown>;
  return {
    status: call.status,
    setCookie,
    json: call.json,
    session: {
      cookie: parsed.cookie,
      rawToken: parsed.rawToken,
      csrfToken: String(call.json.csrfToken || ''),
      userId: String(userObj.id || ''),
    },
  };
}

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectSourceFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Jobbees Authentication, Sessions, RBAC & Specialist Desk Security', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;

  // Synthetic ephemeral test passwords created solely inside the isolated :memory: DB per test
  const CUST_A_PASS = 'CustA_Secure!2026';
  const CUST_B_PASS = 'CustB_Secure!2026';
  const SPEC_A_PASS = 'SpecA_Secure!2026';
  const SPEC_B_PASS = 'SpecB_Secure!2026';
  const ADMIN_PASS = 'Admin_Secure!2026';

  let custAId: string;
  let specAId: string;
  let adminId: string;

  beforeEach(async () => {
    db = new Database(':memory:');
    ensureSchema(db);
    app = createApp({ db });

    const custA = await createUserRecord(db, {
      fullName: 'Test Customer A',
      email: 'cust-a@example.test',
      password: CUST_A_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'concierge-30',
    });
    const custB = await createUserRecord(db, {
      fullName: 'Test Customer B',
      email: 'cust-b@example.test',
      password: CUST_B_PASS,
      role: 'customer',
      region: 'SG',
      plan: 'pro',
    });
    const specA = await createUserRecord(db, {
      fullName: 'Test Specialist A',
      email: 'spec-a@example.test',
      password: SPEC_A_PASS,
      role: 'specialist',
      region: 'IN',
      plan: 'concierge-60',
    });
    const specB = await createUserRecord(db, {
      fullName: 'Test Specialist B',
      email: 'spec-b@example.test',
      password: SPEC_B_PASS,
      role: 'specialist',
      region: 'AE',
      plan: 'concierge-60',
    });
    const admin = await createUserRecord(db, {
      fullName: 'Test Admin',
      email: 'admin@example.test',
      password: ADMIN_PASS,
      role: 'admin',
      region: 'GB',
      plan: 'concierge-60',
    });

    custAId = custA.id;
    specAId = specA.id;
    adminId = admin.id;
    void custB;
    void specB;
  });

  afterEach(() => {
    db.close();
  });

  test('Password hashing uses unique random scrypt salts and never stores plaintext', async () => {
    const h1 = await hashPassword('SameSecret#99');
    const h2 = await hashPassword('SameSecret#99');

    expect(h1).toMatch(/^scrypt\$16384\$8\$1\$[a-f0-9]+\$[a-f0-9]+$/);
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain('SameSecret#99');
    expect(await verifyPassword('SameSecret#99', h1)).toBe(true);
    expect(await verifyPassword('WrongSecret#99', h1)).toBe(false);

    const dbUser = db
      .query('SELECT password_hash FROM users WHERE id = ?')
      .get(custAId) as { password_hash: string };
    expect(dbUser.password_hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(dbUser.password_hash).not.toContain(CUST_A_PASS);
  });

  test('Scenario 1 & 2: Unauthenticated visitor opening Specialist Desk URL or calling Specialist APIs is denied', async () => {
    expect(pathToSurface(ROUTES.SPECIALIST)).toBe('specialist');
    expect(pathToSurface('/specialist-desk?role=admin&bypass=1')).toBe('specialist');
    expect(pathToSurface(ROUTES.ADMIN)).toBe('admin');

    const decision = evaluateSurfaceAccess('specialist', {
      authLoading: false,
      authenticated: false,
      userRole: null,
    });
    expect(decision).toEqual({
      status: 'unauthenticated',
      targetLabel: 'Human Specialist Desk',
    });

    const listRes = await apiCall(app, '/api/specialist/tasks');
    expect(listRes.status).toBe(401);

    const singleRes = await apiCall(app, '/api/specialist/tasks/task-nonexistent');
    expect(singleRes.status).toBe(401);

    const patchRes = await apiCall(app, '/api/specialist/tasks/task-nonexistent/checklist', {
      method: 'PATCH',
      body: { itemId: 'c1' },
    });
    expect(patchRes.status).toBe(401);

    const submitRes = await apiCall(app, '/api/specialist/tasks/task-nonexistent/submit', {
      method: 'POST',
      body: { portalReference: 'REF-1234', notes: 'test', hoursToAdd: 1 },
    });
    expect(submitRes.status).toBe(401);

    const adminUsersRes = await apiCall(app, '/api/admin/users');
    expect(adminUsersRes.status).toBe(401);
  });

  test('Scenario 3 & 4: Customer opening Specialist Desk URL or calling specialist/admin APIs directly receives 403 Forbidden', async () => {
    const decision = evaluateSurfaceAccess('specialist', {
      authLoading: false,
      authenticated: true,
      userRole: 'customer',
    });
    expect(decision).toEqual({
      status: 'forbidden',
      requiredRoles: ['specialist', 'admin'],
      actualRole: 'customer',
    });

    const adminDecision = evaluateSurfaceAccess('admin', {
      authLoading: false,
      authenticated: true,
      userRole: 'customer',
    });
    expect(adminDecision).toEqual({
      status: 'forbidden',
      requiredRoles: ['admin'],
      actualRole: 'customer',
    });

    const custLogin = await loginFixture(app, 'cust-a@example.test', CUST_A_PASS);
    expect(custLogin.status).toBe(200);

    // Seed a delegated task belonging to Customer A so target IDs exist
    const jobCreate = await apiCall(app, '/api/jobs', {
      method: 'POST',
      cookie: custLogin.session.cookie,
      csrfToken: custLogin.session.csrfToken,
      body: {
        title: 'Senior Backend Engineer',
        company: 'Acme Cloud',
        location: 'Bengaluru',
        description: 'Distributed Go, Kubernetes, Terraform and PostgreSQL platform architecture.',
      },
    });
    expect(jobCreate.status).toBe(201);
    const jobObj = jobCreate.json.job as Record<string, unknown>;
    const jobId = String(jobObj.id);

    await apiCall(app, `/api/jobs/${jobId}/approve`, {
      method: 'PATCH',
      cookie: custLogin.session.cookie,
      csrfToken: custLogin.session.csrfToken,
      body: { approved: true },
    });

    const delegateRes = await apiCall(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: custLogin.session.cookie,
      csrfToken: custLogin.session.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });
    expect(delegateRes.status).toBe(201);
    const taskRow = db
      .query('SELECT id FROM specialist_tasks WHERE job_id = ?')
      .get(jobId) as { id: string };
    const taskId = taskRow.id;

    // Customer cannot call Specialist Desk APIs even for tasks originating from their own job
    const specList = await apiCall(app, '/api/specialist/tasks', {
      cookie: custLogin.session.cookie,
    });
    expect(specList.status).toBe(403);

    const specOne = await apiCall(app, `/api/specialist/tasks/${taskId}`, {
      cookie: custLogin.session.cookie,
    });
    expect(specOne.status).toBe(403);

    const specCheck = await apiCall(app, `/api/specialist/tasks/${taskId}/checklist`, {
      method: 'PATCH',
      cookie: custLogin.session.cookie,
      csrfToken: custLogin.session.csrfToken,
      body: { itemId: 'c1' },
    });
    expect(specCheck.status).toBe(403);

    const specSubmit = await apiCall(app, `/api/specialist/tasks/${taskId}/submit`, {
      method: 'POST',
      cookie: custLogin.session.cookie,
      csrfToken: custLogin.session.csrfToken,
      body: { portalReference: 'FORGED-9999' },
    });
    expect(specSubmit.status).toBe(403);

    const adminList = await apiCall(app, '/api/admin/users', {
      cookie: custLogin.session.cookie,
    });
    expect(adminList.status).toBe(403);

    const auditCount = db
      .query("SELECT COUNT(*) as cnt FROM audit_logs WHERE actor_user_id = ? AND action = 'AUTHZ_DENIED'")
      .get(custAId) as { cnt: number };
    expect(auditCount.cnt).toBeGreaterThanOrEqual(5);
  });

  test('Scenario 5 & 6: Frontend uses zero localStorage/sessionStorage auth and client-forged tokens or headers cannot escalate', async () => {
    const srcFiles = collectSourceFiles(join(PROJECT_ROOT, 'src'));
    for (const filePath of srcFiles) {
      const source = readFileSync(filePath, 'utf8');
      expect(source).not.toMatch(/\blocalStorage\b/);
      expect(source).not.toMatch(/\bsessionStorage\b/);
    }

    // AuthModal has no quick demo / passwordless login bypass
    const authModalSource = readFileSync(
      join(PROJECT_ROOT, 'src', 'components', 'layout', 'AuthModal.tsx'),
      'utf8'
    );
    expect(authModalSource.toLowerCase()).not.toContain('quick demo');

    // Forged session token in cookie returns 401 and clears cookie
    const forgedRes = await apiCall(app, '/api/specialist/tasks', {
      cookie: `${SESSION_COOKIE_NAME}=forged-admin-session-token`,
    });
    expect(forgedRes.status).toBe(401);
    expect(forgedRes.res.headers.get('set-cookie')).toContain('Max-Age=0');

    // Fake URL query or forged auth cookie does not alter DB role or bypass server checks
    const custLogin = await loginFixture(app, 'cust-a@example.test', CUST_A_PASS);
    const spoofMe = await apiCall(app, '/api/auth/me?role=specialist&authenticated=true', {
      cookie: custLogin.session.cookie,
    });
    expect(spoofMe.status).toBe(200);
    const userPayload = spoofMe.json.user as Record<string, unknown>;
    expect(userPayload.role).toBe('customer');
  });

  test('Scenario 7: URL parameter tampering cannot bypass frontend surface guards or backend RBAC', async () => {
    const tamperedSurface = pathToSurface('/specialist-desk?role=specialist&admin=1&bypass=true');
    expect(tamperedSurface).toBe('specialist');

    expect(
      evaluateSurfaceAccess(tamperedSurface, {
        authLoading: false,
        authenticated: false,
        userRole: null,
      }).status
    ).toBe('unauthenticated');

    expect(
      evaluateSurfaceAccess(tamperedSurface, {
        authLoading: false,
        authenticated: true,
        userRole: 'customer',
      }).status
    ).toBe('forbidden');

    const custLogin = await loginFixture(app, 'cust-a@example.test', CUST_A_PASS);
    const apiTamper = await apiCall(app, '/api/specialist/tasks?role=admin&userId=' + adminId, {
      cookie: custLogin.session.cookie,
    });
    expect(apiTamper.status).toBe(403);

    // Passing another userId in URL query does not leak Customer A workspace to Customer B
    const custBLogin = await loginFixture(app, 'cust-b@example.test', CUST_B_PASS);
    const custBWorkspace = await apiCall(
      app,
      `/api/atelier/workspace?userId=${custAId}&owner=${custAId}`,
      { cookie: custBLogin.session.cookie }
    );
    expect(custBWorkspace.status).toBe(200);
    const profileB = custBWorkspace.json.profile as Record<string, unknown>;
    expect(profileB.fullName).toBe('Test Customer B');
    expect(profileB.fullName).not.toBe('Test Customer A');
  });

  test('Scenario 8: Guessing another customer record ID (IDOR) is blocked across all endpoints', async () => {
    const custALogin = await loginFixture(app, 'cust-a@example.test', CUST_A_PASS);
    const custBLogin = await loginFixture(app, 'cust-b@example.test', CUST_B_PASS);

    const jobCreate = await apiCall(app, '/api/jobs', {
      method: 'POST',
      cookie: custALogin.session.cookie,
      csrfToken: custALogin.session.csrfToken,
      body: {
        title: 'Staff Security Engineer',
        company: 'FinGuard',
        description: 'Build TypeScript, Go, Kubernetes security tooling and IAM governance.',
      },
    });
    expect(jobCreate.status).toBe(201);
    const jobAId = String((jobCreate.json.job as Record<string, unknown>).id);

    // Create interview & reminder belonging to Customer A
    const intCreate = await apiCall(app, '/api/interviews', {
      method: 'POST',
      cookie: custALogin.session.cookie,
      csrfToken: custALogin.session.csrfToken,
      body: { jobId: jobAId, questionType: 'STAR Behavioral' },
    });
    expect(intCreate.status).toBe(201);
    const intAId = String((intCreate.json.session as Record<string, unknown>).id);

    const remRow = db
      .query('SELECT id FROM reminders WHERE owner_user_id = ? LIMIT 1')
      .get(custAId) as { id: string };

    // Customer B attempts cross-tenant IDOR on Customer A resources
    expect(
      (await apiCall(app, `/api/jobs/${jobAId}`, { cookie: custBLogin.session.cookie })).status
    ).toBe(403);

    expect(
      (
        await apiCall(app, `/api/jobs/${jobAId}/stage`, {
          method: 'PATCH',
          cookie: custBLogin.session.cookie,
          csrfToken: custBLogin.session.csrfToken,
          body: { stage: 'Offer' },
        })
      ).status
    ).toBe(403);

    expect(
      (
        await apiCall(app, `/api/jobs/${jobAId}/approve`, {
          method: 'PATCH',
          cookie: custBLogin.session.cookie,
          csrfToken: custBLogin.session.csrfToken,
          body: { approved: true },
        })
      ).status
    ).toBe(403);

    expect(
      (
        await apiCall(app, `/api/jobs/${jobAId}/versions`, {
          method: 'POST',
          cookie: custBLogin.session.cookie,
          csrfToken: custBLogin.session.csrfToken,
          body: { coverLetter: 'IDOR attempt' },
        })
      ).status
    ).toBe(403);

    expect(
      (
        await apiCall(app, `/api/jobs/${jobAId}/delegate`, {
          method: 'POST',
          cookie: custBLogin.session.cookie,
          csrfToken: custBLogin.session.csrfToken,
        })
      ).status
    ).toBe(403);

    expect(
      (
        await apiCall(app, `/api/interviews/${intAId}/practice`, {
          method: 'POST',
          cookie: custBLogin.session.cookie,
          csrfToken: custBLogin.session.csrfToken,
          body: { answerDraft: 'IDOR answer', seconds: 60 },
        })
      ).status
    ).toBe(403);

    expect(
      (
        await apiCall(app, `/api/reminders/${remRow.id}`, {
          method: 'PATCH',
          cookie: custBLogin.session.cookie,
          csrfToken: custBLogin.session.csrfToken,
        })
      ).status
    ).toBe(403);
  });

  test('Scenario 9 & 10: Specialist and Administrator access Specialist Desk with least-privilege isolation', async () => {
    // Customer A creates and delegates a job
    const custALogin = await loginFixture(app, 'cust-a@example.test', CUST_A_PASS);
    const jobRes = await apiCall(app, '/api/jobs', {
      method: 'POST',
      cookie: custALogin.session.cookie,
      csrfToken: custALogin.session.csrfToken,
      body: {
        title: 'Principal SRE',
        company: 'CloudScale',
        description: 'Own AWS EKS, Terraform, Prometheus observability, and incident response.',
      },
    });
    const jobAId = String((jobRes.json.job as Record<string, unknown>).id);
    await apiCall(app, `/api/jobs/${jobAId}/approve`, {
      method: 'PATCH',
      cookie: custALogin.session.cookie,
      csrfToken: custALogin.session.csrfToken,
      body: { approved: true },
    });
    const delRes = await apiCall(app, `/api/jobs/${jobAId}/delegate`, {
      method: 'POST',
      cookie: custALogin.session.cookie,
      csrfToken: custALogin.session.csrfToken,
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobAId,
      },
    });
    expect(delRes.status).toBe(201);
    const taskRow = db
      .query('SELECT id FROM specialist_tasks WHERE job_id = ?')
      .get(jobAId) as { id: string };
    const taskId = taskRow.id;

    // Admin logs in and assigns task exclusively to Specialist A
    const adminLogin = await loginFixture(app, 'admin@example.test', ADMIN_PASS);
    expect(canAccessSpecialistDesk('admin')).toBe(true);
    expect(canAccessAdminPanel('admin')).toBe(true);
    expect(
      evaluateSurfaceAccess('specialist', {
        authLoading: false,
        authenticated: true,
        userRole: 'admin',
      }).status
    ).toBe('allow');

    const adminSpecRes = await apiCall(app, '/api/specialist/tasks', {
      cookie: adminLogin.session.cookie,
    });
    expect(adminSpecRes.status).toBe(200);

    const assignRes = await apiCall(app, `/api/admin/tasks/${taskId}/assign`, {
      method: 'PATCH',
      cookie: adminLogin.session.cookie,
      csrfToken: adminLogin.session.csrfToken,
      body: { specialistId: specAId },
    });
    expect(assignRes.status).toBe(200);

    // Specialist B cannot view or mutate a task explicitly assigned to Specialist A
    const specBLogin = await loginFixture(app, 'spec-b@example.test', SPEC_B_PASS);
    const specBList = await apiCall(app, '/api/specialist/tasks', {
      cookie: specBLogin.session.cookie,
    });
    expect(specBList.status).toBe(200);
    expect((specBList.json.tasks as unknown[]).length).toBe(0);

    const specBSingle = await apiCall(app, `/api/specialist/tasks/${taskId}`, {
      cookie: specBLogin.session.cookie,
    });
    expect(specBSingle.status).toBe(403);

    const specBAdmin = await apiCall(app, '/api/admin/users', {
      cookie: specBLogin.session.cookie,
    });
    expect(specBAdmin.status).toBe(403);

    // Specialist A logs in, accesses Specialist Desk, verifies least-privilege dossier, and submits
    const specALogin = await loginFixture(app, 'spec-a@example.test', SPEC_A_PASS);
    expect(canAccessSpecialistDesk('specialist')).toBe(true);
    expect(canAccessAdminPanel('specialist')).toBe(false);
    expect(
      evaluateSurfaceAccess('specialist', {
        authLoading: false,
        authenticated: true,
        userRole: 'specialist',
      }).status
    ).toBe('allow');

    const specAList = await apiCall(app, '/api/specialist/tasks', {
      cookie: specALogin.session.cookie,
    });
    expect(specAList.status).toBe(200);
    const tasks = specAList.json.tasks as Record<string, unknown>[];
    expect(tasks).toHaveLength(1);
    expect(tasks[0].id).toBe(taskId);
    // Scoped dossier exposes only job-level evidence, never customer raw resume/salary/account secrets
    const serializedTask = JSON.stringify(tasks[0]);
    expect(serializedTask).not.toContain('passwordHash');
    expect(serializedTask).not.toContain('password_hash');
    expect(serializedTask).not.toContain('resumeRawText');
    expect(serializedTask).not.toContain('compensationFloor');
    expect(serializedTask).not.toContain('tokenHash');

    const checklistItems = tasks[0].checklist as { id: string; done: boolean }[];
    const thirdChecklistId = checklistItems[checklistItems.length - 1].id;
    const checkRes = await apiCall(app, `/api/specialist/tasks/${taskId}/checklist`, {
      method: 'PATCH',
      cookie: specALogin.session.cookie,
      csrfToken: specALogin.session.csrfToken,
      body: { itemId: thirdChecklistId },
    });
    expect(checkRes.status).toBe(200);

    const submitRes = await apiCall(app, `/api/specialist/tasks/${taskId}/submit`, {
      method: 'POST',
      cookie: specALogin.session.cookie,
      csrfToken: specALogin.session.csrfToken,
      body: {
        portalReference: 'CS-PORTAL-2026-441',
        notes: 'Submitted with approved packet.',
        hoursToAdd: 0.75,
      },
    });
    expect(submitRes.status).toBe(200);

    // Verify customer's job synced to 'Applied' with evidence
    const updatedJob = await apiCall(app, `/api/jobs/${jobAId}`, {
      cookie: custALogin.session.cookie,
    });
    expect(updatedJob.status).toBe(200);
    const jobData = updatedJob.json.job as Record<string, unknown>;
    expect(jobData.status).toBe('Applied');
    expect((jobData.submissionEvidence as Record<string, unknown>).portalReference).toBe(
      'CS-PORTAL-2026-441'
    );
  });

  test('Scenario 11: Specialist logs out, session is revoked in DB, and revisiting protected endpoints fails', async () => {
    const specLogin = await loginFixture(app, 'spec-a@example.test', SPEC_A_PASS);
    expect(specLogin.status).toBe(200);

    const beforeLogout = await apiCall(app, '/api/specialist/tasks', {
      cookie: specLogin.session.cookie,
    });
    expect(beforeLogout.status).toBe(200);

    // Logout requires valid CSRF token
    const logoutNoCsrf = await apiCall(app, '/api/auth/logout', {
      method: 'POST',
      cookie: specLogin.session.cookie,
    });
    expect(logoutNoCsrf.status).toBe(403);

    const logoutRes = await apiCall(app, '/api/auth/logout', {
      method: 'POST',
      cookie: specLogin.session.cookie,
      csrfToken: specLogin.session.csrfToken,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.res.headers.get('set-cookie')).toContain('Max-Age=0');

    // Session row in DB has revoked_at set and raw token was hashed with SHA-256
    const sessRow = db
      .query('SELECT revoked_at FROM sessions WHERE token_hash = ?')
      .get(hashSessionToken(specLogin.session.rawToken)) as { revoked_at: number | null };
    expect(sessRow.revoked_at).not.toBeNull();

    // Old cookie can no longer authenticate or open Specialist Desk endpoints
    const afterLogoutMe = await apiCall(app, '/api/auth/me', {
      cookie: specLogin.session.cookie,
    });
    expect(afterLogoutMe.status).toBe(401);
    expect(afterLogoutMe.json.error).toBe('SESSION_EXPIRED');

    const afterLogoutSpec = await apiCall(app, '/api/specialist/tasks', {
      cookie: specLogin.session.cookie,
    });
    expect(afterLogoutSpec.status).toBe(401);

    expect(
      evaluateSurfaceAccess('specialist', {
        authLoading: false,
        authenticated: false,
        userRole: null,
      }).status
    ).toBe('unauthenticated');
  });

  test('Scenario 12: Session expiration (idle and absolute TTL) denies protected operations', async () => {
    const shortLivedApp = createApp({
      db,
      authConfig: { sessionTtlMs: 30, idleTimeoutMs: 25 },
    });

    const loginRes = await loginFixture(shortLivedApp, 'spec-a@example.test', SPEC_A_PASS);
    expect(loginRes.status).toBe(200);

    // Wait past expiration window
    await new Promise((r) => setTimeout(r, 45));

    const expiredSpec = await apiCall(shortLivedApp, '/api/specialist/tasks', {
      cookie: loginRes.session.cookie,
    });
    expect(expiredSpec.status).toBe(401);
    expect(expiredSpec.json.error).toBe('SESSION_EXPIRED');
    expect(expiredSpec.res.headers.get('set-cookie')).toContain('Max-Age=0');

    const expiredMe = await apiCall(shortLivedApp, '/api/auth/me', {
      cookie: loginRes.session.cookie,
    });
    expect(expiredMe.status).toBe(401);
    expect(expiredMe.json.error).toBe('SESSION_EXPIRED');
  });

  test('Scenario 13: Self-privilege escalation via register, profile/account updates, or non-admin role endpoint is blocked', async () => {
    // 1. Registering with role tampering returns 403 and creates zero accounts
    const regTamper = await apiCall(app, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'Attacker User',
        email: 'attacker@example.test',
        password: 'AttackerPass!2026',
        role: 'admin',
        region: 'IN',
      },
    });
    expect(regTamper.status).toBe(403);
    expect(
      db.query('SELECT id FROM users WHERE email = ?').get('attacker@example.test')
    ).toBeNull();

    // 2. Normal registration succeeds strictly with 'customer' role
    const cleanReg = await apiCall(app, '/api/auth/register', {
      method: 'POST',
      body: {
        fullName: 'New Customer',
        email: 'clean-cust@example.test',
        password: 'CleanCust!2026',
        region: 'IN',
      },
    });
    expect(cleanReg.status).toBe(201);
    expect((cleanReg.json.user as Record<string, unknown>).role).toBe('customer');
    const cleanCookie = extractSessionCookie(cleanReg.res.headers.get('set-cookie')).cookie;
    const cleanCsrf = String(cleanReg.json.csrfToken);
    const cleanUserId = String((cleanReg.json.user as Record<string, unknown>).id);

    // 3. Updating account or profile with role/isAdmin/permissions returns 403
    for (const payload of [
      { role: 'specialist' },
      { role: 'admin' },
      { isAdmin: true },
      { permissions: ['specialist:desk:access'] },
    ]) {
      const patchAcc = await apiCall(app, '/api/account', {
        method: 'PATCH',
        cookie: cleanCookie,
        csrfToken: cleanCsrf,
        body: payload,
      });
      expect(patchAcc.status).toBe(403);

      const putProf = await apiCall(app, '/api/profile', {
        method: 'PUT',
        cookie: cleanCookie,
        csrfToken: cleanCsrf,
        body: { ...payload, headline: 'Escalated' },
      });
      expect(putProf.status).toBe(403);
    }

    // 4. Customer & Specialist cannot hit admin role assignment endpoint
    const selfPromote = await apiCall(app, `/api/admin/users/${cleanUserId}/role`, {
      method: 'PATCH',
      cookie: cleanCookie,
      csrfToken: cleanCsrf,
      body: { role: 'admin' },
    });
    expect(selfPromote.status).toBe(403);

    const specLogin = await loginFixture(app, 'spec-a@example.test', SPEC_A_PASS);
    const specPromote = await apiCall(app, `/api/admin/users/${specAId}/role`, {
      method: 'PATCH',
      cookie: specLogin.session.cookie,
      csrfToken: specLogin.session.csrfToken,
      body: { role: 'admin' },
    });
    expect(specPromote.status).toBe(403);

    // 5. Legitimate Admin can promote customer to specialist, and sole remaining Admin cannot demote self
    const adminLogin = await loginFixture(app, 'admin@example.test', ADMIN_PASS);
    const soleAdminDemote = await apiCall(app, `/api/admin/users/${adminId}/role`, {
      method: 'PATCH',
      cookie: adminLogin.session.cookie,
      csrfToken: adminLogin.session.csrfToken,
      body: { role: 'customer' },
    });
    expect(soleAdminDemote.status).toBe(409);

    const legitimatePromote = await apiCall(app, `/api/admin/users/${cleanUserId}/role`, {
      method: 'PATCH',
      cookie: adminLogin.session.cookie,
      csrfToken: adminLogin.session.csrfToken,
      body: { role: 'specialist' },
    });
    expect(legitimatePromote.status).toBe(200);
    expect(legitimatePromote.json.role).toBe('specialist');

    // Newly promoted specialist immediately sees 'specialist' on next /api/auth/me check
    const promotedMe = await apiCall(app, '/api/auth/me', { cookie: cleanCookie });
    expect((promotedMe.json.user as Record<string, unknown>).role).toBe('specialist');
  });

  test('Session cookies enforce HttpOnly, SameSite=Lax, Secure on HTTPS, session fixation rotation, and CSRF', async () => {
    const firstLogin = await loginFixture(app, 'cust-a@example.test', CUST_A_PASS, {
      proto: 'https',
    });
    expect(firstLogin.setCookie).toContain('HttpOnly');
    expect(firstLogin.setCookie).toContain('SameSite=Lax');
    expect(firstLogin.setCookie).toContain('Secure');

    // Session fixation: logging in again while sending an existing session cookie revokes the old token and rotates
    const secondLogin = await loginFixture(app, 'cust-b@example.test', CUST_B_PASS, {
      cookie: firstLogin.session.cookie,
    });
    expect(secondLogin.session.rawToken).not.toBe(firstLogin.session.rawToken);

    const firstStillValid = await apiCall(app, '/api/auth/me', {
      cookie: firstLogin.session.cookie,
    });
    expect(firstStillValid.status).toBe(401);

    // Cross-origin CSRF & missing token rejection
    const crossOrigin = await apiCall(app, '/api/jobs', {
      method: 'POST',
      cookie: secondLogin.session.cookie,
      csrfToken: secondLogin.session.csrfToken,
      origin: 'https://evil.example',
      body: { title: 'X', company: 'Y', description: 'At least fifteen chars' },
    });
    expect(crossOrigin.status).toBe(403);

    const badCsrf = await apiCall(app, '/api/jobs', {
      method: 'POST',
      cookie: secondLogin.session.cookie,
      csrfToken: 'wrong-csrf-token',
      body: { title: 'X', company: 'Y', description: 'At least fifteen chars' },
    });
    expect(badCsrf.status).toBe(403);
  });

  test('Existing customer atelier features operate end-to-end under server sessions', async () => {
    const cust = await loginFixture(app, 'cust-a@example.test', CUST_A_PASS);

    const workspace = await apiCall(app, '/api/atelier/workspace', { cookie: cust.session.cookie });
    expect(workspace.status).toBe(200);
    expect((workspace.json.profile as Record<string, unknown>).fullName).toBe('Test Customer A');

    const profUpdate = await apiCall(app, '/api/profile', {
      method: 'PUT',
      cookie: cust.session.cookie,
      csrfToken: cust.session.csrfToken,
      body: { headline: 'Staff Cloud Architect', yearsExperience: 9 },
    });
    expect(profUpdate.status).toBe(200);
    expect((profUpdate.json.profile as Record<string, unknown>).headline).toBe('Staff Cloud Architect');

    const formData = new FormData();
    formData.append(
      'file',
      new File(
        [
          'Test Customer A\nEXPERIENCE\nStaff Cloud Architect, Horizon Systems (Jan 2020 - Present)\n- Built Go, Kubernetes, Terraform, AWS EKS distributed systems.',
        ],
        'resume.txt',
        { type: 'text/plain' }
      )
    );
    const resumeRes = await app.handleRequest(
      new Request('http://localhost:8787/api/profile/resume', {
        method: 'POST',
        headers: {
          Cookie: cust.session.cookie,
          'X-CSRF-Token': cust.session.csrfToken,
        },
        body: formData,
      })
    );
    expect(resumeRes.status).toBe(200);

    // Attempting direct upgrade to paid plan via /api/billing/plan without verified payment is blocked
    const unpaidUpgrade = await apiCall(app, '/api/billing/plan', {
      method: 'POST',
      cookie: cust.session.cookie,
      csrfToken: cust.session.csrfToken,
      body: { planId: 'concierge-60' },
    });
    expect(unpaidUpgrade.status).toBe(402);

    const availRes = await apiCall(app, '/api/consultations/availability', {
      cookie: cust.session.cookie,
    });
    expect(availRes.status).toBe(200);
    const openSlots = availRes.json.slots as Array<{ id: string }>;
    expect(openSlots.length).toBeGreaterThan(0);

    const consult = await apiCall(app, '/api/consultations', {
      method: 'POST',
      cookie: cust.session.cookie,
      csrfToken: cust.session.csrfToken,
      body: {
        serviceId: 'svc-mock',
        slotId: openSlots[0].id,
      },
    });
    expect(consult.status).toBe(201);
    expect((consult.json.consultation as Record<string, unknown>).status).toBe('Requested');

    const ticket = await apiCall(app, '/api/support/tickets', {
      method: 'POST',
      cookie: cust.session.cookie,
      csrfToken: cust.session.csrfToken,
      body: {
        topic: 'Billing receipt question',
        message: 'Confirm concierge retainer cycle dates please.',
        region: 'IN',
        category: 'billing',
        priority: 'normal',
      },
    });
    expect(ticket.status).toBe(201);
    expect((ticket.json.ticket as Record<string, unknown>).status).toBe('Open');

    const exportRes = await apiCall(app, '/api/account/export', { cookie: cust.session.cookie });
    expect(exportRes.status).toBe(200);
    expect((exportRes.json.account as Record<string, unknown>).plan).toBe('concierge-30');
  });

  test('Centralized RBAC helpers and public static assets contain no hardcoded secrets or unrestricted nav links', async () => {
    expect(isValidRole('customer')).toBe(true);
    expect(isValidRole('specialist')).toBe(true);
    expect(isValidRole('admin')).toBe(true);
    expect(isValidRole('superadmin')).toBe(false);

    expect(hasPermission('customer', 'atelier:access')).toBe(true);
    expect(hasPermission('customer', 'specialist:desk:access')).toBe(false);
    expect(hasPermission('specialist', 'specialist:tasks:fulfill')).toBe(true);
    expect(hasPermission('specialist', 'admin:roles:assign')).toBe(false);
    expect(hasPermission('admin', 'admin:roles:assign')).toBe(true);

    // Built dist SPA shell for direct protected URLs never leaks private/specialist records or secrets
    const distDir = join(PROJECT_ROOT, 'dist');
    expect(existsSync(distDir)).toBe(true);
    const staticApp = createApp({ db, serveStaticDir: distDir });
    for (const protectedRoute of [ROUTES.ATELIER, ROUTES.SPECIALIST, ROUTES.ADMIN]) {
      const htmlRes = await apiCall(staticApp, protectedRoute);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.text).toContain('<div id="root"></div>');
      expect(htmlRes.text).not.toContain('cust-a@example.test');
      expect(htmlRes.text).not.toContain('Delegated Client Queue');
      expect(htmlRes.res.headers.get('x-frame-options')).toBe('DENY');
      expect(htmlRes.res.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });
});
