import { Database } from 'bun:sqlite';
import { existsSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { SERVER_CONSULTATION_SERVICES } from '../shared/business';
import { evaluateInterviewResponse } from '../src/utils/careerEngine';
import {
  ApplicationStage,
  InterviewSession,
  MarketRegion,
  PlanId,
} from '../src/types/jobbees';
import { StructuredResumeData } from '../shared/resume';
import { hasPermission, isValidRole, UserRole } from '../shared/rbac';
import {
  adminOverrideDelegateAtomically,
  delegateJobAtomically,
  getConsentEventsForJob,
  mapConsentEventRow,
  runConsentAndMigrationAudit,
  updateJobApprovalStrict,
  updateJobDelegationConsent,
  recordConsentEvent,
} from './delegation';
import {
  AuthConfig,
  AuthResolution,
  authorizePermission,
  createSession,
  parseCookieValue,
  resolveSession,
  revokeSessionByToken,
  SESSION_COOKIE_NAME,
  shouldUseSecureCookie,
  buildClearSessionCookie,
  verifyCsrfToken,
  verifySameOriginIfPresent,
  writeAuditLog,
} from './authz';
import { readAndValidateRuntimeConfig, RuntimeConfigValidation } from './config';
import {
  confirmPasswordReset,
  createPublicSupportInquiry,
  FAVICON_SVG,
  renderRobotsTxt,
  renderSitemapXml,
  requestPasswordReset,
} from './publicRoutes';
import {
  createStaticFileResponse,
  getClientIp,
  KNOWN_SPA_ROUTES,
  SlidingWindowRateLimiter,
  withSecurityHeaders,
} from './httpSecurity';
import {
  bookConsultationAtomically,
  cancelConsultation,
  createSpecialistSlot,
  listAvailableConsultationSlots,
  mapConsultationRow,
  rescheduleConsultation,
  specialistUpdateConsultation,
} from './consultationService';
import { DUMMY_PASSWORD_HASH, verifyPassword } from './crypto';
import { createUserRecord } from './db';
import {
  EmailProviderAdapter,
  flushEmailNotificationOutbox,
  listUserOutboxNotifications,
  resolveConfiguredEmailAdapter,
} from './notificationService';
import {
  adminIssueRefund,
  cancelUnpaidPaymentOrder,
  createRazorpayHttpGateway,
  handlePaymentWebhook,
  initiatePlanCheckout,
  listUserPaymentHistory,
  PaymentGateway,
  verifyCheckoutSignatureAndSettle,
} from './paymentService';
import { OcrEngine } from './pdfExtractor';
import {
  deleteOwnedResumeDocument,
  getOwnedResumeFileForDownload,
  mapCareerProfileRow,
  processAndStoreUploadedResume,
  retryStoredResumeExtraction,
  saveCustomerStructuredResumeEdits,
} from './resumeService';
import {
  createAnalyzedJobRecord,
  invalidateJobMatchesForUser,
  mapJobRow,
  recalculateOwnedJobMatch,
  sanitizeAndApplyJobRequirements,
  updateJobDescriptionAndRecalculate,
} from './matchingService';
import {
  listSubmissionsForAuthorizedJob,
  mapSpecialistTaskWithHistory,
  reviewJobSpecialistSubmission,
  submitSpecialistWorkRecord,
} from './specialistService';
import {
  appendSupportTicketMessage,
  createSupportTicketRecord,
  getAuthorizedTicketById,
  listAllSupportTicketsForStaff,
  listSupportTicketsForUser,
  updateSupportTicketAdmin,
} from './supportService';

export interface AppOptions {
  db: Database;
  authConfig?: Partial<AuthConfig>;
  serveStaticDir?: string;
  resumeVaultDir?: string;
  ocrEngine?: OcrEngine;
  runtimeConfig?: RuntimeConfigValidation;
  paymentGateway?: PaymentGateway;
  emailAdapter?: EmailProviderAdapter | null;
}

const DEFAULT_AUTH_CONFIG: AuthConfig = {
  sessionTtlMs: 8 * 60 * 60 * 1000, // 8 hours absolute session ceiling
  idleTimeoutMs: 2 * 60 * 60 * 1000, // 2 hours idle timeout
};

const VALID_REGIONS: MarketRegion[] = ['IN', 'AE', 'GB', 'SG'];
const VALID_PLANS: PlanId[] = ['free', 'pro', 'concierge-30', 'concierge-60'];
const VALID_STAGES: ApplicationStage[] = [
  'Saved',
  'Preparing',
  'Delegated',
  'Applied',
  'Assessment',
  'Interview',
  'Offer',
  'Closed',
];

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

async function readJsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed = await req.json();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function requireValidCsrf(req: Request, auth: AuthResolution): Response | null {
  if (!auth.session || !verifyCsrfToken(req, auth.session)) {
    return json(
      { error: 'CSRF_INVALID', message: 'Missing or invalid CSRF verification token.' },
      403
    );
  }
  return null;
}

function containsPrivilegeTampering(body: Record<string, unknown>): boolean {
  return (
    'role' in body ||
    'activeRole' in body ||
    'permissions' in body ||
    'isAdmin' in body ||
    'userRole' in body
  );
}

export function createApp(options: AppOptions) {
  const { db, serveStaticDir } = options;
  const authConfig: AuthConfig = {
    sessionTtlMs: options.authConfig?.sessionTtlMs ?? DEFAULT_AUTH_CONFIG.sessionTtlMs,
    idleTimeoutMs: options.authConfig?.idleTimeoutMs ?? DEFAULT_AUTH_CONFIG.idleTimeoutMs,
    forceSecureCookies: options.authConfig?.forceSecureCookies,
  };
  const runtimeCfg = options.runtimeConfig ?? readAndValidateRuntimeConfig();
  const paymentGateway = options.paymentGateway ?? createRazorpayHttpGateway(runtimeCfg);
  const emailAdapter =
    options.emailAdapter !== undefined
      ? options.emailAdapter
      : resolveConfiguredEmailAdapter();
  const rateLimiter = new SlidingWindowRateLimiter();
  const gzipCache = new Map<string, Uint8Array>();

  async function handleApi(req: Request, url: URL): Promise<Response> {
    const path = url.pathname;
    const method = req.method.toUpperCase();

    if (method === 'GET' && path === '/api/health') {
      return json({ ok: true });
    }

    // Verified provider webhook endpoint (authenticated strictly via HMAC-SHA256 signature)
    if (method === 'POST' && path === '/api/payments/webhook') {
      const rawBody = await req.text();
      const signature = req.headers.get('x-razorpay-signature');
      const eventId = req.headers.get('x-razorpay-event-id');
      const res = handlePaymentWebhook(db, paymentGateway, rawBody, signature, eventId);
      if (res.status === 200) {
        await flushEmailNotificationOutbox(db, emailAdapter);
      }
      return json(res.body, res.status);
    }

    // ------------------------------------------------------------------
    // PUBLIC INQUIRY & PASSWORD RECOVERY ENDPOINTS
    // ------------------------------------------------------------------
    if (method === 'POST' && path === '/api/public/support') {
      if (!verifySameOriginIfPresent(req)) {
        return json({ error: 'ORIGIN_MISMATCH', message: 'Cross-origin request blocked.' }, 403);
      }
      const ip = getClientIp(req);
      const limit = rateLimiter.consume(`pub-sup:${ip}`, 8, 15 * 60_000);
      if (!limit.allowed) {
        return json(
          {
            error: 'TOO_MANY_REQUESTS',
            message: 'Too many inquiries from this address. Please wait before retrying.',
          },
          429,
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }
      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);
      const res = createPublicSupportInquiry(db, body);
      return json(res.body, res.status);
    }

    if (method === 'POST' && path === '/api/auth/password-reset/request') {
      if (!verifySameOriginIfPresent(req)) {
        return json({ error: 'ORIGIN_MISMATCH', message: 'Cross-origin request blocked.' }, 403);
      }
      const ip = getClientIp(req);
      const limit = rateLimiter.consume(`pwd-rst:${ip}`, 8, 15 * 60_000);
      if (!limit.allowed) {
        return json(
          {
            error: 'TOO_MANY_REQUESTS',
            message: 'Too many password recovery attempts. Try again later.',
          },
          429,
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }
      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);
      const baseOrigin = runtimeCfg.appBaseUrl || url.origin;
      const res = await requestPasswordReset(db, body, baseOrigin, emailAdapter);
      return json(res.body, res.status);
    }

    if (method === 'POST' && path === '/api/auth/password-reset/confirm') {
      if (!verifySameOriginIfPresent(req)) {
        return json({ error: 'ORIGIN_MISMATCH', message: 'Cross-origin request blocked.' }, 403);
      }
      const ip = getClientIp(req);
      const limit = rateLimiter.consume(`pwd-cfm:${ip}`, 10, 15 * 60_000);
      if (!limit.allowed) {
        return json(
          {
            error: 'TOO_MANY_REQUESTS',
            message: 'Too many reset confirmation attempts. Try again later.',
          },
          429,
          { 'Retry-After': String(limit.retryAfterSec) }
        );
      }
      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);
      const res = await confirmPasswordReset(db, body);
      return json(res.body, res.status);
    }

    // ------------------------------------------------------------------
    // AUTHENTICATION ENDPOINTS
    // ------------------------------------------------------------------
    if (method === 'POST' && path === '/api/auth/register') {
      if (!verifySameOriginIfPresent(req)) {
        return json({ error: 'ORIGIN_MISMATCH', message: 'Cross-origin registration blocked.' }, 403);
      }
      const regIp = getClientIp(req);
      const regLimit = rateLimiter.consume(`reg:${regIp}`, 20, 15 * 60_000);
      if (!regLimit.allowed) {
        return json(
          {
            error: 'TOO_MANY_REQUESTS',
            message: 'Registration rate limit reached. Please retry later.',
          },
          429,
          { 'Retry-After': String(regLimit.retryAfterSec) }
        );
      }
      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      if (containsPrivilegeTampering(body)) {
        writeAuditLog(db, {
          actorUserId: null,
          action: 'SECURITY_REGISTER_ROLE_TAMPER',
          targetType: 'auth',
          metadata: { email: typeof body.email === 'string' ? body.email : null },
        });
        return json(
          { error: 'FORBIDDEN', message: 'Role assignment is not permitted during registration.' },
          403
        );
      }

      const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';
      const region = VALID_REGIONS.includes(body.region as MarketRegion)
        ? (body.region as MarketRegion)
        : 'IN';

      if (fullName.length < 2 || fullName.length > 100) {
        return json({ error: 'VALIDATION_ERROR', message: 'Full name must be 2–100 characters.' }, 400);
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ error: 'VALIDATION_ERROR', message: 'Enter a valid email address.' }, 400);
      }
      if (password.length < 8 || password.length > 128) {
        return json(
          { error: 'VALIDATION_ERROR', message: 'Password must be 8–128 characters.' },
          400
        );
      }

      const existing = db.query('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        return json(
          { error: 'EMAIL_EXISTS', message: 'An account with this email already exists.' },
          409
        );
      }

      const created = await createUserRecord(db, {
        fullName,
        email,
        password,
        role: 'customer',
        region,
        plan: 'free',
      });

      const prevToken = parseCookieValue(req.headers.get('cookie'), SESSION_COOKIE_NAME);
      const sess = createSession(db, req, created.id, authConfig, prevToken);

      writeAuditLog(db, {
        actorUserId: created.id,
        action: 'AUTH_REGISTER',
        targetType: 'user',
        targetId: created.id,
        metadata: { role: 'customer', region },
      });

      return json(
        {
          user: {
            id: created.id,
            fullName: created.fullName,
            email: created.email,
            role: 'customer',
            region,
            plan: 'free',
          },
          csrfToken: sess.csrfToken,
        },
        201,
        { 'Set-Cookie': sess.cookieHeader }
      );
    }

    if (method === 'POST' && path === '/api/auth/login') {
      if (!verifySameOriginIfPresent(req)) {
        return json({ error: 'ORIGIN_MISMATCH', message: 'Cross-origin login blocked.' }, 403);
      }
      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';

      if (!email || !password) {
        return json(
          { error: 'INVALID_CREDENTIALS', message: 'Email and password are required.' },
          400
        );
      }

      const loginIp = getClientIp(req);
      const loginEmailKey = `login-fail:${loginIp}:${email}`;
      const loginIpKey = `login-fail-ip:${loginIp}`;
      const emailCheck = rateLimiter.check(loginEmailKey, 5, 10 * 60_000);
      const ipCheck = rateLimiter.check(loginIpKey, 25, 10 * 60_000);
      if (!emailCheck.allowed || !ipCheck.allowed) {
        const retryAfter = Math.max(emailCheck.retryAfterSec, ipCheck.retryAfterSec);
        return json(
          {
            error: 'TOO_MANY_REQUESTS',
            message: 'Too many failed sign-in attempts. Wait before trying again or reset your password.',
          },
          429,
          { 'Retry-After': String(retryAfter) }
        );
      }

      const row = db
        .query(
          'SELECT id, full_name, email, password_hash, role, region, plan FROM users WHERE email = ?'
        )
        .get(email) as
        | {
            id: string;
            full_name: string;
            email: string;
            password_hash: string;
            role: UserRole;
            region: MarketRegion;
            plan: PlanId;
          }
        | null;

      const valid = await verifyPassword(password, row ? row.password_hash : DUMMY_PASSWORD_HASH);
      if (!row || !valid) {
        rateLimiter.record(loginEmailKey, 10 * 60_000);
        rateLimiter.record(loginIpKey, 10 * 60_000);
        writeAuditLog(db, {
          actorUserId: row?.id ?? null,
          action: 'AUTH_LOGIN_FAILED',
          targetType: 'auth',
          metadata: { email },
        });
        return json(
          { error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' },
          401
        );
      }

      rateLimiter.reset(loginEmailKey);

      const prevToken = parseCookieValue(req.headers.get('cookie'), SESSION_COOKIE_NAME);
      const sess = createSession(db, req, row.id, authConfig, prevToken);

      writeAuditLog(db, {
        actorUserId: row.id,
        action: 'AUTH_LOGIN_SUCCESS',
        targetType: 'user',
        targetId: row.id,
        metadata: { role: row.role },
      });

      return json(
        {
          user: {
            id: row.id,
            fullName: row.full_name,
            email: row.email,
            role: row.role,
            region: row.region,
            plan: row.plan,
          },
          csrfToken: sess.csrfToken,
        },
        200,
        { 'Set-Cookie': sess.cookieHeader }
      );
    }

    const auth = resolveSession(db, req, authConfig);

    // Non-error session inspection for initial SPA load (avoids 401 browser console noise)
    if (method === 'GET' && path === '/api/auth/session') {
      const headers: Record<string, string> = {};
      if (auth.status !== 'ok' || !auth.user || !auth.session) {
        if (auth.clearCookieHeader) headers['Set-Cookie'] = auth.clearCookieHeader;
        return json(
          {
            authenticated: false,
            expired: auth.status === 'expired',
            user: null,
            csrfToken: null,
          },
          200,
          headers
        );
      }
      return json({
        authenticated: true,
        expired: false,
        user: {
          id: auth.user.id,
          fullName: auth.user.fullName,
          email: auth.user.email,
          role: auth.user.role,
          region: auth.user.region,
          plan: auth.user.plan,
          joinedAt: auth.user.createdAt.slice(0, 10),
        },
        csrfToken: auth.session.csrfToken,
      });
    }

    if (method === 'GET' && path === '/api/auth/me') {
      if (auth.status !== 'ok' || !auth.user || !auth.session) {
        const headers: Record<string, string> = {};
        if (auth.clearCookieHeader) headers['Set-Cookie'] = auth.clearCookieHeader;
        return json(
          {
            error: auth.status === 'expired' ? 'SESSION_EXPIRED' : 'UNAUTHENTICATED',
            message:
              auth.status === 'expired'
                ? 'Your session has expired. Please sign in again.'
                : 'No active session.',
          },
          401,
          headers
        );
      }
      return json({
        user: {
          id: auth.user.id,
          fullName: auth.user.fullName,
          email: auth.user.email,
          role: auth.user.role,
          region: auth.user.region,
          plan: auth.user.plan,
          joinedAt: auth.user.createdAt.slice(0, 10),
        },
        csrfToken: auth.session.csrfToken,
      });
    }

    if (method === 'POST' && path === '/api/auth/logout') {
      if (!verifySameOriginIfPresent(req)) {
        return json({ error: 'ORIGIN_MISMATCH', message: 'Invalid origin.' }, 403);
      }
      if (auth.status === 'ok' && auth.session) {
        const csrfErr = requireValidCsrf(req, auth);
        if (csrfErr) return csrfErr;
        const rawToken = parseCookieValue(req.headers.get('cookie'), SESSION_COOKIE_NAME);
        revokeSessionByToken(db, rawToken);
        writeAuditLog(db, {
          actorUserId: auth.user?.id ?? null,
          action: 'AUTH_LOGOUT',
          targetType: 'session',
        });
      }
      const secure = shouldUseSecureCookie(req, authConfig);
      return json({ ok: true }, 200, { 'Set-Cookie': buildClearSessionCookie(secure) });
    }

    if ((method === 'PATCH' || method === 'PUT') && (path === '/api/account' || path === '/api/auth/me')) {
      const deny = authorizePermission(db, auth, 'atelier:access', 'account');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      if (containsPrivilegeTampering(body)) {
        writeAuditLog(db, {
          actorUserId: auth.user!.id,
          action: 'SECURITY_ROLE_TAMPER_ATTEMPT',
          targetType: 'user',
          targetId: auth.user!.id,
          metadata: { endpoint: path },
        });
        return json(
          { error: 'FORBIDDEN', message: 'Users cannot modify their own role or permissions.' },
          403
        );
      }

      if (body.region && VALID_REGIONS.includes(body.region as MarketRegion)) {
        db.query('UPDATE users SET region = ?, updated_at = ? WHERE id = ?').run(
          body.region as string,
          new Date().toISOString(),
          auth.user!.id
        );
      }

      const updated = db
        .query('SELECT id, full_name, email, role, region, plan, created_at FROM users WHERE id = ?')
        .get(auth.user!.id) as Record<string, unknown>;

      return json({
        user: {
          id: String(updated.id),
          fullName: String(updated.full_name),
          email: String(updated.email),
          role: updated.role,
          region: updated.region,
          plan: updated.plan,
          joinedAt: String(updated.created_at).slice(0, 10),
        },
      });
    }

    // ------------------------------------------------------------------
    // CUSTOMER WORKSPACE ENDPOINTS (Authenticated, Strictly Owner-Scoped)
    // ------------------------------------------------------------------
    if (method === 'GET' && path === '/api/atelier/workspace') {
      const deny = authorizePermission(db, auth, 'atelier:access', 'atelier_workspace');
      if (deny) return deny;

      const userId = auth.user!.id;
      const profileRow = db
        .query('SELECT * FROM career_profiles WHERE user_id = ?')
        .get(userId) as Record<string, unknown> | null;
      const jobRows = db
        .query('SELECT * FROM jobs WHERE owner_user_id = ? ORDER BY updated_at DESC')
        .all(userId) as Record<string, unknown>[];
      const interviewRows = db
        .query('SELECT * FROM interview_sessions WHERE owner_user_id = ? ORDER BY created_at DESC')
        .all(userId) as Record<string, unknown>[];
      const consultRows = db
        .query('SELECT * FROM consultations WHERE owner_user_id = ? ORDER BY created_at DESC')
        .all(userId) as Record<string, unknown>[];
      const reminderRows = db
        .query('SELECT * FROM reminders WHERE owner_user_id = ? ORDER BY created_at DESC')
        .all(userId) as Record<string, unknown>[];

      return json({
        profile: profileRow ? mapCareerProfileRow(profileRow) : null,
        jobs: jobRows.map(mapJobRow),
        interviews: interviewRows.map((r) => ({
          id: String(r.id),
          jobId: String(r.job_id),
          roleTitle: String(r.role_title),
          company: String(r.company),
          questionType: r.question_type,
          prompt: String(r.prompt),
          answerDraft: String(r.answer_draft),
          practicedSeconds: Number(r.practiced_seconds),
          rubric: r.rubric_json ? JSON.parse(String(r.rubric_json)) : null,
        })),
        consultations: consultRows.map(mapConsultationRow),
        availableSlots: listAvailableConsultationSlots(db),
        paymentOrders: listUserPaymentHistory(db, userId),
        reminders: reminderRows.map((r) => ({
          id: String(r.id),
          title: String(r.title),
          detail: String(r.detail),
          dueLabel: String(r.due_label),
          category: r.category,
          read: Boolean(r.read),
          done: Boolean(r.done),
        })),
        supportTickets: listSupportTicketsForUser(db, userId),
        notifications: listUserOutboxNotifications(db, userId),
        integrationStatus: {
          paymentProvider: 'razorpay',
          paymentConfigured: paymentGateway.isConfigured(),
          webhookConfigured: paymentGateway.isWebhookConfigured(),
          emailProvider: emailAdapter ? 'resend' : 'none',
          emailConfigured: Boolean(emailAdapter),
          appBaseUrl: runtimeCfg.appBaseUrl,
        },
      });
    }

    if (method === 'PUT' && path === '/api/profile') {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'profile');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      if (containsPrivilegeTampering(body)) {
        writeAuditLog(db, {
          actorUserId: auth.user!.id,
          action: 'SECURITY_ROLE_TAMPER_ATTEMPT',
          targetType: 'profile',
          targetId: auth.user!.id,
        });
        return json({ error: 'FORBIDDEN', message: 'Role modification is prohibited.' }, 403);
      }

      const currentRow = db
        .query('SELECT * FROM career_profiles WHERE user_id = ?')
        .get(auth.user!.id) as Record<string, unknown> | null;
      if (!currentRow) return json({ error: 'NOT_FOUND', message: 'Profile not found.' }, 404);

      const current = mapCareerProfileRow(currentRow);
      const nextHeadline = typeof body.headline === 'string' ? body.headline.trim() : current.headline;
      const nextYears =
        body.yearsExperience === null
          ? null
          : typeof body.yearsExperience === 'number' && Number.isFinite(body.yearsExperience)
          ? Math.max(0, Math.min(60, body.yearsExperience))
          : current.yearsExperience;
      const nextTargetRoles = Array.isArray(body.targetRoles)
        ? body.targetRoles.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        : current.targetRoles;
      const nextPrefLocs = Array.isArray(body.preferredLocations)
        ? body.preferredLocations.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        : current.preferredLocations;
      const nextComp =
        typeof body.compensationFloor === 'string'
          ? body.compensationFloor.trim()
          : current.compensationFloor;
      const nextSummary =
        typeof body.summary === 'string' ? body.summary.trim() : current.summary;

      const now = new Date().toISOString();
      db.query(
        `UPDATE career_profiles
         SET headline = ?, years_experience = ?, target_roles_json = ?, preferred_locations_json = ?,
             compensation_floor = ?, summary = ?, updated_at = ?
         WHERE user_id = ?`
      ).run(
        nextHeadline,
        nextYears,
        JSON.stringify(nextTargetRoles),
        JSON.stringify(nextPrefLocs),
        nextComp,
        nextSummary,
        now,
        auth.user!.id
      );

      invalidateJobMatchesForUser(db, auth.user!.id);

      const updatedRow = db
        .query('SELECT * FROM career_profiles WHERE user_id = ?')
        .get(auth.user!.id) as Record<string, unknown>;
      return json({ profile: mapCareerProfileRow(updatedRow) });
    }

    if (method === 'POST' && path === '/api/profile/resume') {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'resume');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const uploadLimit = rateLimiter.consume(`resume-up:${auth.user!.id}`, 15, 15 * 60_000);
      if (!uploadLimit.allowed) {
        return json(
          {
            error: 'TOO_MANY_REQUESTS',
            message: 'Resume upload rate limit reached. Please wait a few minutes.',
          },
          429,
          { 'Retry-After': String(uploadLimit.retryAfterSec) }
        );
      }

      const contentType = (req.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('multipart/form-data')) {
        return json(
          {
            error: 'MULTIPART_REQUIRED',
            message: 'Upload your actual resume document via multipart/form-data.',
          },
          415
        );
      }

      let form: FormData;
      try {
        form = await req.formData();
      } catch {
        return json({ error: 'INVALID_MULTIPART', message: 'Malformed multipart upload payload.' }, 400);
      }

      const uploaded = form.get('file');
      if (!(uploaded instanceof File)) {
        return json({ error: 'MISSING_FILE', message: 'Resume file field ("file") is required.' }, 422);
      }

      const bytes = new Uint8Array(await uploaded.arrayBuffer());
      const res = await processAndStoreUploadedResume(db, {
        userId: auth.user!.id,
        fileName: uploaded.name,
        mimeType: uploaded.type,
        bytes,
        vaultDir: options.resumeVaultDir,
        ocrEngine: options.ocrEngine,
      });

      invalidateJobMatchesForUser(db, auth.user!.id);
      if (res.httpStatus >= 400) {
        return json(
          { error: res.error, message: res.message, ...(res.profile ? { profile: res.profile } : {}) },
          res.httpStatus
        );
      }
      return json({ profile: res.profile });
    }

    if (method === 'GET' && path === '/api/profile/resume/document') {
      const deny = authorizePermission(db, auth, 'profile:own:read', 'resume_download');
      if (deny) return deny;

      const requestedId = url.searchParams.get('id') || undefined;
      const fileResult = getOwnedResumeFileForDownload(db, {
        userId: auth.user!.id,
        documentId: requestedId,
        vaultDir: options.resumeVaultDir,
      });

      if (!fileResult.ok) {
        return json({ error: fileResult.error, message: fileResult.message }, fileResult.status);
      }

      const safeFileName = fileResult.fileName.replace(/["\\\r\n]/g, '_');
      return new Response(new Uint8Array(fileResult.bytes), {
        status: 200,
        headers: {
          'Content-Type':
            fileResult.mimeType === 'application/pdf'
              ? 'application/pdf'
              : 'text/plain; charset=utf-8',
          'Content-Disposition': `attachment; filename="${safeFileName}"`,
          'Cache-Control': 'private, no-store',
        },
      });
    }

    if (method === 'POST' && path === '/api/profile/resume/retry') {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'resume_retry');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const res = await retryStoredResumeExtraction(db, {
        userId: auth.user!.id,
        vaultDir: options.resumeVaultDir,
        ocrEngine: options.ocrEngine,
      });
      invalidateJobMatchesForUser(db, auth.user!.id);
      if (res.httpStatus >= 400) {
        return json(
          { error: res.error, message: res.message, ...(res.profile ? { profile: res.profile } : {}) },
          res.httpStatus
        );
      }
      return json({ profile: res.profile });
    }

    if (method === 'PUT' && path === '/api/profile/resume/structured') {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'resume_structured');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body || !body.structured || typeof body.structured !== 'object') {
        return json(
          { error: 'VALIDATION_ERROR', message: 'Structured resume payload is required.' },
          422
        );
      }

      const markVerified = typeof body.markVerified === 'boolean' ? body.markVerified : true;
      const res = saveCustomerStructuredResumeEdits(db, {
        userId: auth.user!.id,
        structured: body.structured as StructuredResumeData,
        markVerified,
      });
      if (res.httpStatus >= 400) {
        return json({ error: res.error, message: res.message }, res.httpStatus);
      }
      invalidateJobMatchesForUser(db, auth.user!.id);
      return json({ profile: res.profile });
    }

    if (method === 'DELETE' && path === '/api/profile/resume') {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'resume');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const delRes = deleteOwnedResumeDocument(db, {
        userId: auth.user!.id,
        vaultDir: options.resumeVaultDir,
      });
      if (delRes.httpStatus >= 400) {
        return json({ error: delRes.error, message: delRes.message }, delRes.httpStatus);
      }
      invalidateJobMatchesForUser(db, auth.user!.id);
      return json({ profile: delRes.profile });
    }

    const factMatch = path.match(/^\/api\/profile\/facts\/([^/]+)$/);
    if (method === 'PATCH' && factMatch) {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'profile_fact');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const factId = decodeURIComponent(factMatch[1]);
      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON.' }, 400);

      const currentRow = db
        .query('SELECT * FROM career_profiles WHERE user_id = ?')
        .get(auth.user!.id) as Record<string, unknown>;
      const current = mapCareerProfileRow(currentRow);
      const nextFacts = current.extractedFacts.map((fact) => {
        if (fact.id !== factId) return fact;
        if (typeof body.detail === 'string') {
          return {
            ...fact,
            detail: body.detail.trim(),
            verified: true,
            source: 'confirmed' as const,
            method: 'customer_edited' as const,
          };
        }
        const verified = typeof body.verified === 'boolean' ? body.verified : !fact.verified;
        return {
          ...fact,
          verified,
          source: verified ? ('confirmed' as const) : ('extracted' as const),
        };
      });

      db.query(
        'UPDATE career_profiles SET extracted_facts_json = ?, updated_at = ? WHERE user_id = ?'
      ).run(JSON.stringify(nextFacts), new Date().toISOString(), auth.user!.id);

      invalidateJobMatchesForUser(db, auth.user!.id);
      return json({ extractedFacts: nextFacts });
    }

    const milestoneMatch = path.match(/^\/api\/profile\/milestones\/([^/]+)$/);
    if (method === 'PATCH' && milestoneMatch) {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'profile_milestone');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const milestoneId = decodeURIComponent(milestoneMatch[1]);
      const currentRow = db
        .query('SELECT * FROM career_profiles WHERE user_id = ?')
        .get(auth.user!.id) as Record<string, unknown>;
      const current = mapCareerProfileRow(currentRow);
      const nextRoadmap = current.roadmap.map((m) =>
        m.id === milestoneId ? { ...m, completed: !m.completed } : m
      );

      db.query('UPDATE career_profiles SET roadmap_json = ?, updated_at = ? WHERE user_id = ?').run(
        JSON.stringify(nextRoadmap),
        new Date().toISOString(),
        auth.user!.id
      );
      return json({ roadmap: nextRoadmap });
    }

    const linkedinMatch = path.match(/^\/api\/profile\/linkedin\/([^/]+)$/);
    if (method === 'PATCH' && linkedinMatch) {
      const deny = authorizePermission(db, auth, 'profile:own:write', 'profile_linkedin');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const recId = decodeURIComponent(linkedinMatch[1]);
      const currentRow = db
        .query('SELECT * FROM career_profiles WHERE user_id = ?')
        .get(auth.user!.id) as Record<string, unknown>;
      const current = mapCareerProfileRow(currentRow);
      const nextRecs = current.linkedinRecommendations.map((r) =>
        r.id === recId ? { ...r, applied: !r.applied } : r
      );

      db.query(
        'UPDATE career_profiles SET linkedin_recs_json = ?, updated_at = ? WHERE user_id = ?'
      ).run(JSON.stringify(nextRecs), new Date().toISOString(), auth.user!.id);
      return json({ linkedinRecommendations: nextRecs });
    }

    // ------------------------------------------------------------------
    // JOBS & OWNERSHIP-ENFORCED APPLICATION OPERATIONS
    // ------------------------------------------------------------------
    if (method === 'POST' && path === '/api/jobs') {
      const deny = authorizePermission(db, auth, 'jobs:own:write', 'job');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON.' }, 400);

      // Ignore any client-supplied score/fit/approval fields; compute deterministically server-side
      const result = createAnalyzedJobRecord(db, auth.user!, {
        title: typeof body.title === 'string' ? body.title : '',
        company: typeof body.company === 'string' ? body.company : '',
        location: typeof body.location === 'string' ? body.location : 'Remote / Hybrid',
        sourceUrl: typeof body.sourceUrl === 'string' ? body.sourceUrl : '',
        description: typeof body.description === 'string' ? body.description : '',
      });
      return json(result.body, result.status);
    }

    const jobSingleMatch = path.match(/^\/api\/jobs\/([^/]+)$/);
    if (method === 'GET' && jobSingleMatch) {
      const deny = authorizePermission(db, auth, 'jobs:own:read', 'job');
      if (deny) return deny;

      const jobId = decodeURIComponent(jobSingleMatch[1]);
      const row = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
        string,
        unknown
      > | null;
      if (!row) return json({ error: 'NOT_FOUND', message: 'Job record not found.' }, 404);

      if (String(row.owner_user_id) !== auth.user!.id && auth.user!.role !== 'admin') {
        writeAuditLog(db, {
          actorUserId: auth.user!.id,
          action: 'IDOR_JOB_ACCESS_DENIED',
          targetType: 'job',
          targetId: jobId,
        });
        return json({ error: 'FORBIDDEN', message: 'You do not have access to this record.' }, 403);
      }

      return json({ job: mapJobRow(row) });
    }

    const jobConsentHistoryMatch = path.match(/^\/api\/jobs\/([^/]+)\/consent-history$/);
    if (method === 'GET' && jobConsentHistoryMatch) {
      const deny = authorizePermission(db, auth, 'jobs:own:read', 'job_consent_history');
      if (deny) return deny;

      const jobId = decodeURIComponent(jobConsentHistoryMatch[1]);
      const row = db.query('SELECT owner_user_id FROM jobs WHERE id = ?').get(jobId) as {
        owner_user_id: string;
      } | null;
      if (!row) return json({ error: 'NOT_FOUND', message: 'Job record not found.' }, 404);

      if (row.owner_user_id !== auth.user!.id && auth.user!.role !== 'admin') {
        writeAuditLog(db, {
          actorUserId: auth.user!.id,
          action: 'IDOR_CONSENT_HISTORY_DENIED',
          targetType: 'job',
          targetId: jobId,
        });
        return json({ error: 'FORBIDDEN', message: 'You do not have access to this job history.' }, 403);
      }

      return json({ events: getConsentEventsForJob(db, jobId) });
    }

    const jobRecalcMatch = path.match(/^\/api\/jobs\/([^/]+)\/recalculate$/);
    if (method === 'POST' && jobRecalcMatch) {
      const deny = authorizePermission(db, auth, 'jobs:own:write', 'job_recalculate');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const jobId = decodeURIComponent(jobRecalcMatch[1]);
      const result = recalculateOwnedJobMatch(db, auth.user!, jobId);
      return json(result.body, result.status);
    }

    const jobReqMatch = path.match(/^\/api\/jobs\/([^/]+)\/requirements$/);
    if (method === 'PUT' && jobReqMatch) {
      const deny = authorizePermission(db, auth, 'jobs:own:write', 'job_requirements');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON.' }, 400);

      const jobId = decodeURIComponent(jobReqMatch[1]);
      const result = sanitizeAndApplyJobRequirements(db, auth.user!, jobId, body);
      return json(result.body, result.status);
    }

    const jobDescMatch = path.match(/^\/api\/jobs\/([^/]+)\/description$/);
    if (method === 'PUT' && jobDescMatch) {
      const deny = authorizePermission(db, auth, 'jobs:own:write', 'job_description');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON.' }, 400);

      const jobId = decodeURIComponent(jobDescMatch[1]);
      const result = updateJobDescriptionAndRecalculate(db, auth.user!, jobId, body);
      return json(result.body, result.status);
    }

    const jobSubsMatch = path.match(/^\/api\/jobs\/([^/]+)\/submissions$/);
    if (method === 'GET' && jobSubsMatch) {
      if (auth.status !== 'ok' || !auth.user) {
        return json({ error: 'UNAUTHENTICATED', message: 'Authentication required.' }, 401);
      }
      if (
        !hasPermission(auth.user.role, 'jobs:own:read') &&
        !hasPermission(auth.user.role, 'specialist:tasks:read')
      ) {
        return json({ error: 'FORBIDDEN', message: 'Access denied.' }, 403);
      }
      const jobId = decodeURIComponent(jobSubsMatch[1]);
      const result = listSubmissionsForAuthorizedJob(db, auth.user, jobId);
      return json(result.body, result.status);
    }

    const jobSubReviewMatch = path.match(/^\/api\/jobs\/([^/]+)\/submission\/review$/);
    if (method === 'POST' && jobSubReviewMatch) {
      const deny = authorizePermission(db, auth, 'jobs:own:write', 'job_submission_review');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON.' }, 400);

      const jobId = decodeURIComponent(jobSubReviewMatch[1]);
      const result = reviewJobSpecialistSubmission(db, auth.user!, jobId, body);
      if (result.status === 200) {
        await flushEmailNotificationOutbox(db, emailAdapter);
      }
      return json(result.body, result.status);
    }

    const jobActionMatch = path.match(/^\/api\/jobs\/([^/]+)\/(stage|approve|versions|consent|delegate)$/);
    if ((method === 'PATCH' || method === 'POST') && jobActionMatch) {
      const jobId = decodeURIComponent(jobActionMatch[1]);
      const action = jobActionMatch[2];
      const permission =
        action === 'delegate' || action === 'consent' ? 'jobs:delegate' : 'jobs:own:write';
      const deny = authorizePermission(db, auth, permission, `job_${action}`);
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const row = db.query('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<
        string,
        unknown
      > | null;
      if (!row) return json({ error: 'NOT_FOUND', message: 'Job record not found.' }, 404);

      if (String(row.owner_user_id) !== auth.user!.id) {
        writeAuditLog(db, {
          actorUserId: auth.user!.id,
          action: 'IDOR_JOB_MUTATION_DENIED',
          targetType: 'job',
          targetId: jobId,
          metadata: { action },
        });
        return json(
          { error: 'FORBIDDEN', message: 'You can only modify your own job applications.' },
          403
        );
      }

      const job = mapJobRow(row);
      const today = new Date().toISOString().slice(0, 10);

      if (action === 'stage' && method === 'PATCH') {
        const body = await readJsonBody(req);
        if (!body || !VALID_STAGES.includes(body.status as ApplicationStage)) {
          return json({ error: 'VALIDATION_ERROR', message: 'Valid application stage required.' }, 400);
        }
        if (body.status === 'Delegated' && !job.delegatedToSpecialist) {
          return json(
            {
              error: 'DELEGATION_CONSENT_REQUIRED',
              message: 'Jobs can only enter Delegated status through the consented delegation workflow.',
            },
            422
          );
        }
        db.query('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?').run(
          body.status as string,
          today,
          job.id
        );
      } else if (action === 'approve' && method === 'PATCH') {
        const body = await readJsonBody(req);
        const result = updateJobApprovalStrict(db, auth.user!.id, row, body);
        if (result.status !== 200) {
          return json(result.body, result.status);
        }
      } else if (action === 'versions' && method === 'POST') {
        const body = await readJsonBody(req);
        const coverLetter = typeof body?.coverLetter === 'string' ? body.coverLetter : '';
        const note = typeof body?.note === 'string' ? body.note.trim() : '';
        const nextVer = `v1.${job.versions.length} · Customer Edited`;
        const base = job.versions[0];
        const nextVersions = [
          {
            ...base,
            version: nextVer,
            createdAt: today,
            note: note || 'Refined cover note & confirmed resume alignment',
            approvedByCustomer: false,
            coverLetter,
          },
          ...job.versions,
        ];
        // Saving a draft version never silently grants approval; updated copy requires review
        db.query(
          `UPDATE jobs
           SET active_resume_version = ?, approved_by_customer = 0, job_approval_status = 'pending',
               approved_at = NULL, approved_by_user_id = NULL, versions_json = ?,
               next_action = 'Review updated draft copy before approving or delegating.', updated_at = ?
           WHERE id = ?`
        ).run(nextVer, JSON.stringify(nextVersions), today, job.id);

        recordConsentEvent(db, {
          jobId: job.id,
          ownerUserId: auth.user!.id,
          actorUserId: auth.user!.id,
          actorRole: auth.user!.role,
          eventType: 'DRAFT_VERSION_SAVED_APPROVAL_RESET',
          consentType: 'job_approval',
          consentStatus: 'pending',
          result: 'approval_reset_on_edit',
        });
      } else if (action === 'consent' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = updateJobDelegationConsent(db, auth.user!.id, row, body);
        if (result.status !== 200) {
          return json(result.body, result.status);
        }
      } else if (action === 'delegate' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = delegateJobAtomically(
          db,
          auth.user!.id,
          auth.user!.fullName,
          auth.user!.role,
          row,
          body,
          req.headers.get('x-idempotency-key')
        );
        const updatedRow = db.query('SELECT * FROM jobs WHERE id = ?').get(job.id) as Record<
          string,
          unknown
        >;
        if (result.status >= 400) {
          return json({ ...result.body, job: mapJobRow(updatedRow) }, result.status);
        }
        return json({ job: mapJobRow(updatedRow), ...result.body }, result.status);
      } else {
        return json({ error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, 405);
      }

      const updatedRow = db.query('SELECT * FROM jobs WHERE id = ?').get(job.id) as Record<
        string,
        unknown
      >;
      return json({ job: mapJobRow(updatedRow) });
    }

    // ------------------------------------------------------------------
    // INTERVIEW STUDIO, BILLING, CONSULTATIONS, REMINDERS, SUPPORT
    // ------------------------------------------------------------------
    if (method === 'POST' && path === '/api/interviews') {
      const deny = authorizePermission(db, auth, 'interviews:own', 'interview');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      const jobId = typeof body?.jobId === 'string' ? body.jobId : '';
      const questionType =
        body?.questionType === 'System & Technical' ? 'System & Technical' : 'STAR Behavioral';

      const jobRow = db
        .query('SELECT * FROM jobs WHERE id = ? AND owner_user_id = ?')
        .get(jobId, auth.user!.id) as Record<string, unknown> | null;
      if (!jobRow) {
        return json({ error: 'FORBIDDEN', message: 'Referenced job not owned by your account.' }, 403);
      }

      const job = mapJobRow(jobRow);
      const skillFocus = job.matchedSkills.length > 0 ? job.matchedSkills[0] : job.title;
      const scopeList =
        job.matchedSkills.length > 0 ? job.matchedSkills.slice(0, 3).join(', ') : job.title;
      const prompt =
        questionType === 'STAR Behavioral'
          ? `Walk through a challenging moment in your ${skillFocus} work where conflicting priorities forced a concrete trade-off relevant to ${job.company}.`
          : `Outline your approach to architecture, quality, and delivery for ${job.title} at ${job.company} focusing on ${scopeList}.`;

      const session: InterviewSession = {
        id: `int-${crypto.randomUUID()}`,
        jobId: job.id,
        roleTitle: job.title,
        company: job.company,
        questionType,
        prompt,
        answerDraft: '',
        practicedSeconds: 0,
        rubric: null,
      };

      db.query(
        `INSERT INTO interview_sessions (id, owner_user_id, job_id, role_title, company, question_type, prompt, answer_draft, practiced_seconds, rubric_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', 0, NULL, ?)`
      ).run(
        session.id,
        auth.user!.id,
        session.jobId,
        session.roleTitle,
        session.company,
        session.questionType,
        session.prompt,
        new Date().toISOString()
      );

      return json({ session }, 201);
    }

    const practiceMatch = path.match(/^\/api\/interviews\/([^/]+)\/practice$/);
    if (method === 'POST' && practiceMatch) {
      const deny = authorizePermission(db, auth, 'interviews:own', 'interview_practice');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const sessionId = decodeURIComponent(practiceMatch[1]);
      const row = db
        .query('SELECT * FROM interview_sessions WHERE id = ?')
        .get(sessionId) as Record<string, unknown> | null;
      if (!row) return json({ error: 'NOT_FOUND', message: 'Interview session not found.' }, 404);
      if (String(row.owner_user_id) !== auth.user!.id) {
        return json({ error: 'FORBIDDEN', message: 'Access denied.' }, 403);
      }

      const body = await readJsonBody(req);
      const answerDraft = typeof body?.answerDraft === 'string' ? body.answerDraft : '';
      const seconds = typeof body?.seconds === 'number' ? Math.max(0, Math.floor(body.seconds)) : 0;
      const qType =
        row.question_type === 'System & Technical' ? 'System & Technical' : 'STAR Behavioral';
      const jobRow = db
        .query('SELECT matched_skills_json FROM jobs WHERE id = ? AND owner_user_id = ?')
        .get(String(row.job_id), auth.user!.id) as { matched_skills_json?: string } | null;
      let reqSkills: string[] = [];
      try {
        if (jobRow?.matched_skills_json) reqSkills = JSON.parse(jobRow.matched_skills_json);
      } catch {
        reqSkills = [];
      }
      const rubric = evaluateInterviewResponse(qType, answerDraft, {
        roleTitle: String(row.role_title),
        company: String(row.company),
        prompt: String(row.prompt),
        requiredSkills: Array.isArray(reqSkills) ? reqSkills : [],
      });

      db.query(
        'UPDATE interview_sessions SET answer_draft = ?, practiced_seconds = ?, rubric_json = ? WHERE id = ?'
      ).run(answerDraft, seconds, JSON.stringify(rubric), sessionId);

      return json({
        session: {
          id: sessionId,
          jobId: String(row.job_id),
          roleTitle: String(row.role_title),
          company: String(row.company),
          questionType: qType,
          prompt: String(row.prompt),
          answerDraft,
          practicedSeconds: seconds,
          rubric,
        },
      });
    }

    if (method === 'POST' && path === '/api/billing/plan') {
      const deny = authorizePermission(db, auth, 'billing:own', 'billing_plan');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body || !VALID_PLANS.includes(body.planId as PlanId)) {
        return json({ error: 'VALIDATION_ERROR', message: 'Valid subscription plan required.' }, 400);
      }

      const planId = body.planId as PlanId;
      // Only zero-cost downgrade/free plan activates directly without a verified payment settlement
      if (planId !== 'free') {
        return json(
          {
            error: 'PAYMENT_REQUIRED',
            message:
              'Paid subscription tiers require verified payment settlement via POST /api/payments/orders before activation.',
          },
          402
        );
      }

      db.query('UPDATE users SET plan = ?, updated_at = ? WHERE id = ?').run(
        'free',
        new Date().toISOString(),
        auth.user!.id
      );

      writeAuditLog(db, {
        actorUserId: auth.user!.id,
        action: 'BILLING_PLAN_DOWNGRADED_FREE',
        targetType: 'user',
        targetId: auth.user!.id,
        metadata: { planId: 'free' },
      });

      return json({ plan: 'free' });
    }

    if (method === 'GET' && path === '/api/payments') {
      const deny = authorizePermission(db, auth, 'billing:own', 'payments_list');
      if (deny) return deny;
      return json({
        orders: listUserPaymentHistory(db, auth.user!.id),
        integrationStatus: {
          paymentProvider: 'razorpay',
          paymentConfigured: paymentGateway.isConfigured(),
          webhookConfigured: paymentGateway.isWebhookConfigured(),
        },
      });
    }

    if (method === 'POST' && path === '/api/payments/orders') {
      const deny = authorizePermission(db, auth, 'billing:own', 'payment_order_create');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const res = await initiatePlanCheckout(
        db,
        paymentGateway,
        auth.user!,
        body,
        req.headers.get('x-idempotency-key')
      );
      return json(res.body, res.status);
    }

    if (method === 'POST' && path === '/api/payments/verify') {
      const deny = authorizePermission(db, auth, 'billing:own', 'payment_verify');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const res = verifyCheckoutSignatureAndSettle(db, paymentGateway, auth.user!.id, body);
      if (res.status === 200) {
        await flushEmailNotificationOutbox(db, emailAdapter);
      }
      return json(res.body, res.status);
    }

    const payCancelMatch = path.match(/^\/api\/payments\/([^/]+)\/cancel$/);
    if (method === 'POST' && payCancelMatch) {
      const deny = authorizePermission(db, auth, 'billing:own', 'payment_cancel');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const orderId = decodeURIComponent(payCancelMatch[1]);
      const res = cancelUnpaidPaymentOrder(db, auth.user!.id, orderId);
      return json(res.body, res.status);
    }

    if (method === 'GET' && path === '/api/consultations/availability') {
      const deny = authorizePermission(db, auth, 'atelier:access', 'consultation_availability');
      if (deny) return deny;
      return json({
        slots: listAvailableConsultationSlots(db),
        services: Object.values(SERVER_CONSULTATION_SERVICES),
      });
    }

    if (method === 'POST' && path === '/api/consultations') {
      const deny = authorizePermission(db, auth, 'billing:own', 'consultation');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const res = await bookConsultationAtomically(
        db,
        paymentGateway,
        auth.user!,
        body,
        req.headers.get('x-idempotency-key')
      );
      await flushEmailNotificationOutbox(db, emailAdapter);
      return json(res.body, res.status);
    }

    const consultCancelMatch = path.match(/^\/api\/consultations\/([^/]+)\/cancel$/);
    if (method === 'POST' && consultCancelMatch) {
      const deny = authorizePermission(db, auth, 'billing:own', 'consultation_cancel');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      const bookingId = decodeURIComponent(consultCancelMatch[1]);
      const res = cancelConsultation(
        db,
        auth.user!,
        bookingId,
        typeof body?.reason === 'string' ? body.reason : undefined
      );
      await flushEmailNotificationOutbox(db, emailAdapter);
      return json(res.body, res.status);
    }

    const consultReschedMatch = path.match(/^\/api\/consultations\/([^/]+)\/reschedule$/);
    if (method === 'POST' && consultReschedMatch) {
      const deny = authorizePermission(db, auth, 'billing:own', 'consultation_reschedule');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      const newSlotId = typeof body?.newSlotId === 'string' ? body.newSlotId.trim() : '';
      const bookingId = decodeURIComponent(consultReschedMatch[1]);
      const res = rescheduleConsultation(db, auth.user!, bookingId, newSlotId);
      await flushEmailNotificationOutbox(db, emailAdapter);
      return json(res.body, res.status);
    }

    if (method === 'POST' && path === '/api/specialist/availability') {
      const deny = authorizePermission(db, auth, 'consultations:manage', 'specialist_availability');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);
      const res = createSpecialistSlot(db, auth.user!, body);
      return json(res.body, res.status);
    }

    const specConsultMatch = path.match(/^\/api\/specialist\/consultations\/([^/]+)$/);
    if (method === 'PATCH' && specConsultMatch) {
      const deny = authorizePermission(db, auth, 'consultations:manage', 'specialist_consultation');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const bookingId = decodeURIComponent(specConsultMatch[1]);
      const res = specialistUpdateConsultation(db, auth.user!, bookingId, body);
      await flushEmailNotificationOutbox(db, emailAdapter);
      return json(res.body, res.status);
    }

    const remMatch = path.match(/^\/api\/reminders\/([^/]+)$/);
    if (method === 'PATCH' && remMatch) {
      const deny = authorizePermission(db, auth, 'atelier:access', 'reminder');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const remId = decodeURIComponent(remMatch[1]);
      const row = db.query('SELECT * FROM reminders WHERE id = ?').get(remId) as Record<
        string,
        unknown
      > | null;
      if (!row) return json({ error: 'NOT_FOUND', message: 'Reminder not found.' }, 404);
      if (String(row.owner_user_id) !== auth.user!.id) {
        return json({ error: 'FORBIDDEN', message: 'Access denied.' }, 403);
      }

      const nextDone = row.done ? 0 : 1;
      db.query('UPDATE reminders SET done = ?, read = 1 WHERE id = ?').run(nextDone, remId);
      return json({ id: remId, done: Boolean(nextDone), read: true });
    }

    if (method === 'POST' && path === '/api/reminders/read-all') {
      const deny = authorizePermission(db, auth, 'atelier:access', 'reminders');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      db.query('UPDATE reminders SET read = 1 WHERE owner_user_id = ?').run(auth.user!.id);
      return json({ ok: true });
    }

    if (method === 'GET' && path === '/api/support/tickets') {
      const deny = authorizePermission(db, auth, 'atelier:access', 'support_tickets_list');
      if (deny) return deny;
      return json({ tickets: listSupportTicketsForUser(db, auth.user!.id) });
    }

    if (method === 'POST' && path === '/api/support/tickets') {
      const deny = authorizePermission(db, auth, 'atelier:access', 'support_ticket');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const res = createSupportTicketRecord(db, auth.user!, body);
      if (res.status === 201) {
        await flushEmailNotificationOutbox(db, emailAdapter);
      }
      return json(res.body, res.status);
    }

    const ticketSingleMatch = path.match(/^\/api\/support\/tickets\/([^/]+)$/);
    if (method === 'GET' && ticketSingleMatch) {
      const deny = authorizePermission(db, auth, 'atelier:access', 'support_ticket_read');
      if (deny) return deny;

      const ticketId = decodeURIComponent(ticketSingleMatch[1]);
      const res = getAuthorizedTicketById(db, auth.user!, ticketId);
      return json(res.body, res.status);
    }

    const ticketMsgMatch = path.match(/^\/api\/support\/tickets\/([^/]+)\/messages$/);
    if (method === 'POST' && ticketMsgMatch) {
      const deny = authorizePermission(db, auth, 'atelier:access', 'support_ticket_reply');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const ticketId = decodeURIComponent(ticketMsgMatch[1]);
      const res = appendSupportTicketMessage(db, auth.user!, ticketId, body);
      if (res.status === 201) {
        await flushEmailNotificationOutbox(db, emailAdapter);
      }
      return json(res.body, res.status);
    }

    if (method === 'GET' && path === '/api/account/export') {
      const deny = authorizePermission(db, auth, 'atelier:access', 'export');
      if (deny) return deny;

      const userId = auth.user!.id;
      const profile = db.query('SELECT * FROM career_profiles WHERE user_id = ?').get(userId);
      const jobs = db.query('SELECT * FROM jobs WHERE owner_user_id = ?').all(userId);
      const consultations = db
        .query('SELECT * FROM consultations WHERE owner_user_id = ?')
        .all(userId)
        .map((r) => mapConsultationRow(r as Record<string, unknown>));
      const paymentOrders = listUserPaymentHistory(db, userId);
      const supportTickets = listSupportTicketsForUser(db, userId);

      return json({
        exportedAt: new Date().toISOString(),
        account: auth.user,
        profile,
        jobs,
        consultations,
        paymentOrders,
        supportTickets,
      });
    }

    // ------------------------------------------------------------------
    // SPECIALIST DESK ENDPOINTS (RBAC: Specialist or Administrator ONLY)
    // ------------------------------------------------------------------
    if (method === 'GET' && path === '/api/specialist/tasks') {
      const deny = authorizePermission(db, auth, 'specialist:tasks:read', 'specialist_tasks');
      if (deny) return deny;

      const isAdmin = auth.user!.role === 'admin';
      const rows = (
        isAdmin
          ? db
              .query(
                `SELECT st.*, j.matched_skills_json, j.active_resume_version, j.approved_by_customer,
                        j.job_approval_status, j.specialist_delegation_consent, j.specialist_delegation_status,
                        j.submission_evidence_json
                 FROM specialist_tasks st
                 JOIN jobs j ON j.id = st.job_id
                 ORDER BY st.updated_at DESC`
              )
              .all()
          : db
              .query(
                `SELECT st.*, j.matched_skills_json, j.active_resume_version, j.approved_by_customer,
                        j.job_approval_status, j.specialist_delegation_consent, j.specialist_delegation_status,
                        j.submission_evidence_json
                 FROM specialist_tasks st
                 JOIN jobs j ON j.id = st.job_id
                 WHERE st.assigned_specialist_id IS NULL OR st.assigned_specialist_id = ?
                 ORDER BY st.updated_at DESC`
              )
              .all(auth.user!.id)
      ) as Record<string, unknown>[];

      const tasks = rows.map((r) => mapSpecialistTaskWithHistory(db, r));
      return json({ tasks });
    }

    const specTaskSingleMatch = path.match(/^\/api\/specialist\/tasks\/([^/]+)$/);
    if (method === 'GET' && specTaskSingleMatch) {
      const deny = authorizePermission(db, auth, 'specialist:tasks:read', 'specialist_task');
      if (deny) return deny;

      const taskId = decodeURIComponent(specTaskSingleMatch[1]);
      const row = db
        .query(
          `SELECT st.*, j.matched_skills_json, j.active_resume_version, j.approved_by_customer,
                  j.job_approval_status, j.specialist_delegation_consent, j.specialist_delegation_status,
                  j.submission_evidence_json
           FROM specialist_tasks st
           JOIN jobs j ON j.id = st.job_id
           WHERE st.id = ?`
        )
        .get(taskId) as Record<string, unknown> | null;
      if (!row) return json({ error: 'NOT_FOUND', message: 'Specialist task not found.' }, 404);

      if (
        auth.user!.role !== 'admin' &&
        row.assigned_specialist_id &&
        String(row.assigned_specialist_id) !== auth.user!.id
      ) {
        return json(
          { error: 'FORBIDDEN', message: 'Task is assigned exclusively to another specialist.' },
          403
        );
      }

      return json({ task: mapSpecialistTaskWithHistory(db, row) });
    }

    const specActionMatch = path.match(/^\/api\/specialist\/tasks\/([^/]+)\/(checklist|submit)$/);
    if ((method === 'PATCH' || method === 'POST') && specActionMatch) {
      const deny = authorizePermission(db, auth, 'specialist:tasks:fulfill', 'specialist_action');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const taskId = decodeURIComponent(specActionMatch[1]);
      const action = specActionMatch[2];
      const taskRow = db
        .query('SELECT * FROM specialist_tasks WHERE id = ?')
        .get(taskId) as Record<string, unknown> | null;
      if (!taskRow) return json({ error: 'NOT_FOUND', message: 'Specialist task not found.' }, 404);

      if (
        auth.user!.role !== 'admin' &&
        taskRow.assigned_specialist_id &&
        String(taskRow.assigned_specialist_id) !== auth.user!.id
      ) {
        return json(
          { error: 'FORBIDDEN', message: 'Cannot modify a task assigned to another specialist.' },
          403
        );
      }

      const taskJob = db
        .query('SELECT specialist_delegation_consent, specialist_delegation_status FROM jobs WHERE id = ?')
        .get(String(taskRow.job_id)) as {
        specialist_delegation_consent: string;
        specialist_delegation_status: string;
      } | null;

      if (
        !taskJob ||
        taskJob.specialist_delegation_consent === 'withdrawn' ||
        (Number(taskRow.consent_verified) !== 1 && String(taskRow.authorization_mode) !== 'admin_override')
      ) {
        return json(
          {
            error: 'CONSENT_VERIFICATION_REQUIRED',
            message:
              'Execution blocked: verified customer delegation consent is missing or has been withdrawn.',
          },
          422
        );
      }

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const nowIso = new Date().toISOString();
      const assigneeId = taskRow.assigned_specialist_id
        ? String(taskRow.assigned_specialist_id)
        : auth.user!.id;
      const specialistName = taskRow.assigned_specialist_id
        ? String(taskRow.specialist_name)
        : auth.user!.fullName;

      if (action === 'checklist' && method === 'PATCH') {
        const itemId = typeof body.itemId === 'string' ? body.itemId : '';
        const checklist = JSON.parse(String(taskRow.checklist_json)) as {
          id: string;
          label: string;
          done: boolean;
        }[];
        const nextChecklist = checklist.map((c) =>
          c.id === itemId ? { ...c, done: !c.done } : c
        );
        const curStatus = String(taskRow.status);
        const nextStatus =
          curStatus === 'Queued' || curStatus === 'Assigned' ? 'In Progress' : curStatus;

        db.query(
          `UPDATE specialist_tasks
           SET assigned_specialist_id = ?, specialist_name = ?, status = ?, checklist_json = ?, updated_at = ?
           WHERE id = ?`
        ).run(assigneeId, specialistName, nextStatus, JSON.stringify(nextChecklist), nowIso, taskId);

        db.query(
          `INSERT INTO specialist_task_events (
            id, task_id, submission_id, actor_user_id, actor_role, event_type,
            previous_status, next_status, note, created_at
          ) VALUES (?, ?, NULL, ?, ?, 'CHECKLIST_UPDATED', ?, ?, ?, ?)`
        ).run(
          `stevt-${crypto.randomUUID()}`,
          taskId,
          auth.user!.id,
          auth.user!.role,
          curStatus,
          nextStatus,
          `Checklist item ${itemId} toggled`,
          nowIso
        );

        return json({ status: nextStatus, checklist: nextChecklist });
      }

      if (action === 'submit' && method === 'POST') {
        const res = submitSpecialistWorkRecord(
          db,
          auth.user!,
          taskRow,
          body,
          req.headers.get('x-idempotency-key')
        );
        if (res.status === 200) {
          await flushEmailNotificationOutbox(db, emailAdapter);
        }
        return json(res.body, res.status);
      }
    }

    // ------------------------------------------------------------------
    // ADMINISTRATOR ENDPOINTS (RBAC: Administrator ONLY)
    // ------------------------------------------------------------------
    if (method === 'GET' && path === '/api/admin/users') {
      const deny = authorizePermission(db, auth, 'admin:users:read', 'admin_users');
      if (deny) return deny;

      const rows = db
        .query('SELECT id, full_name, email, role, region, plan, created_at FROM users ORDER BY created_at DESC')
        .all() as Record<string, unknown>[];

      return json({
        users: rows.map((r) => ({
          id: String(r.id),
          fullName: String(r.full_name),
          email: String(r.email),
          role: String(r.role),
          region: String(r.region),
          plan: String(r.plan),
          createdAt: String(r.created_at),
        })),
      });
    }

    const adminRoleMatch = path.match(/^\/api\/admin\/users\/([^/]+)\/role$/);
    if (method === 'PATCH' && adminRoleMatch) {
      const deny = authorizePermission(db, auth, 'admin:roles:assign', 'admin_role_assign');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const targetUserId = decodeURIComponent(adminRoleMatch[1]);
      const body = await readJsonBody(req);
      if (!body || !isValidRole(body.role)) {
        return json({ error: 'VALIDATION_ERROR', message: 'Valid role (customer, specialist, admin) required.' }, 400);
      }

      const targetUser = db
        .query('SELECT id, role, email FROM users WHERE id = ?')
        .get(targetUserId) as { id: string; role: UserRole; email: string } | null;
      if (!targetUser) {
        return json({ error: 'NOT_FOUND', message: 'Target user not found.' }, 404);
      }

      const nextRole = body.role;
      if (targetUser.role === 'admin' && nextRole !== 'admin') {
        const adminCountRow = db
          .query("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'")
          .get() as { cnt: number };
        if (adminCountRow.cnt <= 1) {
          return json(
            { error: 'CONFLICT', message: 'Cannot demote the sole remaining administrator.' },
            409
          );
        }
      }

      db.query('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(
        nextRole,
        new Date().toISOString(),
        targetUserId
      );

      writeAuditLog(db, {
        actorUserId: auth.user!.id,
        action: 'ADMIN_ROLE_CHANGED',
        targetType: 'user',
        targetId: targetUserId,
        metadata: { previousRole: targetUser.role, nextRole },
      });

      return json({ id: targetUserId, role: nextRole });
    }

    const adminAssignMatch = path.match(/^\/api\/admin\/tasks\/([^/]+)\/assign$/);
    if (method === 'PATCH' && adminAssignMatch) {
      const deny = authorizePermission(db, auth, 'admin:tasks:assign', 'admin_task_assign');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const taskId = decodeURIComponent(adminAssignMatch[1]);
      const body = await readJsonBody(req);
      const specialistId = typeof body?.specialistId === 'string' ? body.specialistId : '';

      const specialistUser = db
        .query("SELECT id, full_name, role FROM users WHERE id = ? AND role IN ('specialist', 'admin')")
        .get(specialistId) as { id: string; full_name: string; role: UserRole } | null;
      if (!specialistUser) {
        return json(
          { error: 'VALIDATION_ERROR', message: 'Target assignee must hold Specialist or Admin role.' },
          400
        );
      }

      const task = db.query('SELECT id FROM specialist_tasks WHERE id = ?').get(taskId);
      if (!task) return json({ error: 'NOT_FOUND', message: 'Task not found.' }, 404);

      db.query(
        'UPDATE specialist_tasks SET assigned_specialist_id = ?, specialist_name = ?, updated_at = ? WHERE id = ?'
      ).run(specialistUser.id, specialistUser.full_name, new Date().toISOString(), taskId);

      writeAuditLog(db, {
        actorUserId: auth.user!.id,
        action: 'ADMIN_TASK_ASSIGNED',
        targetType: 'specialist_task',
        targetId: taskId,
        metadata: { specialistId: specialistUser.id },
      });

      return json({ id: taskId, assignedSpecialistId: specialistUser.id, specialistName: specialistUser.full_name });
    }

    if (method === 'POST' && /^\/api\/admin\/jobs\/([^/]+)\/override-delegate$/.test(path)) {
      const deny = authorizePermission(db, auth, 'admin:jobs:override', 'admin_job_override');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const match = path.match(/^\/api\/admin\/jobs\/([^/]+)\/override-delegate$/)!;
      const jobId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req);
      const result = adminOverrideDelegateAtomically(db, auth.user!.id, jobId, body);
      return json(result.body, result.status);
    }

    if (method === 'GET' && path === '/api/admin/consent-audit') {
      const deny = authorizePermission(db, auth, 'admin:audit:read', 'admin_consent_audit');
      if (deny) return deny;

      const migrationReport = runConsentAndMigrationAudit(db);
      const recentConsentEvents = (
        db
          .query('SELECT * FROM consent_events ORDER BY created_at DESC LIMIT 50')
          .all() as Record<string, unknown>[]
      ).map(mapConsentEventRow);
      const suspiciousJobs = db
        .query(
          `SELECT id, owner_user_id, title, company, job_approval_status, approved_by_customer,
                  delegated_to_specialist, specialist_delegation_consent, specialist_delegation_status
           FROM jobs
           WHERE specialist_delegation_status IN ('legacy_unverified', 'admin_override', 'blocked_by_withdrawal')
           ORDER BY updated_at DESC`
        )
        .all();

      return json({
        migrationReport,
        recentConsentEvents,
        suspiciousJobs,
      });
    }

    if (method === 'GET' && path === '/api/admin/audit-logs') {
      const deny = authorizePermission(db, auth, 'admin:audit:read', 'admin_audit_logs');
      if (deny) return deny;

      const logs = db
        .query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50')
        .all() as Record<string, unknown>[];

      return json({
        logs: logs.map((l) => ({
          id: String(l.id),
          actorUserId: l.actor_user_id ? String(l.actor_user_id) : null,
          action: String(l.action),
          targetType: String(l.target_type),
          targetId: l.target_id ? String(l.target_id) : null,
          metadata: JSON.parse(String(l.metadata_json)),
          createdAt: String(l.created_at),
        })),
      });
    }

    if (method === 'GET' && path === '/api/admin/support/tickets') {
      const deny = authorizePermission(db, auth, 'support:tickets:manage', 'admin_support_queue');
      if (deny) return deny;
      return json({ tickets: listAllSupportTicketsForStaff(db) });
    }

    const adminTicketMatch = path.match(/^\/api\/admin\/support\/tickets\/([^/]+)$/);
    if (method === 'PATCH' && adminTicketMatch) {
      const deny = authorizePermission(db, auth, 'support:tickets:manage', 'admin_support_update');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const ticketId = decodeURIComponent(adminTicketMatch[1]);
      const res = updateSupportTicketAdmin(db, auth.user!, ticketId, body);
      if (res.status === 200) {
        await flushEmailNotificationOutbox(db, emailAdapter);
      }
      return json(res.body, res.status);
    }

    const adminRefundMatch = path.match(/^\/api\/admin\/payments\/([^/]+)\/refund$/);
    if (method === 'POST' && adminRefundMatch) {
      const deny = authorizePermission(db, auth, 'admin:payments:refund', 'admin_payment_refund');
      if (deny) return deny;
      const csrfErr = requireValidCsrf(req, auth);
      if (csrfErr) return csrfErr;

      const body = await readJsonBody(req);
      if (!body) return json({ error: 'BAD_REQUEST', message: 'Invalid JSON payload.' }, 400);

      const orderId = decodeURIComponent(adminRefundMatch[1]);
      const res = await adminIssueRefund(db, paymentGateway, auth.user!, orderId, body);
      return json(res.body, res.status);
    }

    return json({ error: 'NOT_FOUND', message: `Unknown API route ${method} ${path}` }, 404);
  }

  async function handleStatic(req: Request, url: URL): Promise<Response> {
    if (!serveStaticDir) {
      return new Response('Not Found', { status: 404 });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const rawPath = url.pathname;
    const baseOrigin = runtimeCfg.appBaseUrl || url.origin;

    if (rawPath === '/robots.txt') {
      return new Response(renderRobotsTxt(baseOrigin), {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    if (rawPath === '/sitemap.xml') {
      return new Response(renderSitemapXml(baseOrigin), {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
        },
      });
    }

    if (rawPath === '/favicon.ico') {
      return new Response(FAVICON_SVG, {
        status: 200,
        headers: {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'public, max-age=86400',
        },
      });
    }

    const cleanPath = rawPath === '/' ? '/index.html' : rawPath;
    const candidate = resolve(join(serveStaticDir, cleanPath.replace(/^\/+/, '')));
    const rootResolved = resolve(serveStaticDir);

    // Path traversal guard
    if (!candidate.startsWith(rootResolved)) {
      return new Response('Forbidden', { status: 403 });
    }

    if (existsSync(candidate) && !statSync(candidate).isDirectory()) {
      const ext = extname(candidate).toLowerCase();
      return createStaticFileResponse(req, candidate, rawPath, ext, 200, gzipCache);
    }

    // Never return 200 SPA fallback for missing files with extensions (.map, .png, .txt, etc.)
    if (/\.[a-z0-9]{1,8}$/i.test(rawPath)) {
      return new Response('Not Found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    const indexPath = join(rootResolved, 'index.html');
    if (!existsSync(indexPath)) {
      return new Response('Not Found', { status: 404 });
    }

    const normalizedRoute = rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '');
    const httpStatus = KNOWN_SPA_ROUTES.has(normalizedRoute) ? 200 : 404;
    return createStaticFileResponse(req, indexPath, rawPath, '.html', httpStatus, gzipCache);
  }

  return {
    async handleRequest(req: Request): Promise<Response> {
      const url = new URL(req.url);
      if (url.pathname.startsWith('/api/')) {
        try {
          const apiRes = await handleApi(req, url);
          return withSecurityHeaders(req, apiRes, true);
        } catch {
          return withSecurityHeaders(
            req,
            json(
              {
                error: 'INTERNAL_ERROR',
                message: 'Operation could not be completed and any pending database changes were rolled back.',
              },
              500
            ),
            true
          );
        }
      }
      const staticRes = await handleStatic(req, url);
      return withSecurityHeaders(req, staticRes, false);
    },
  };
}
