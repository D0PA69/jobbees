import { Database } from 'bun:sqlite';
import { hasPermission, isValidRole, Permission, UserRole } from '../shared/rbac';
import { generateOpaqueToken, hashSessionToken, timingSafeStringEqual } from './crypto';
import { MarketRegion, PlanId } from '../src/types/jobbees';

export const SESSION_COOKIE_NAME = 'jobbees_sid';

export interface AuthenticatedUser {
  id: string;
  fullName: string;
  email: string;
  role: UserRole;
  region: MarketRegion;
  plan: PlanId;
  createdAt: string;
}

export interface SessionRecord {
  tokenHash: string;
  userId: string;
  csrfToken: string;
  expiresAt: number;
  lastActiveAt: number;
}

export interface AuthConfig {
  sessionTtlMs: number;
  idleTimeoutMs: number;
  forceSecureCookies?: boolean;
}

export interface AuthResolution {
  status: 'ok' | 'unauthenticated' | 'expired';
  user?: AuthenticatedUser;
  session?: SessionRecord;
  clearCookieHeader?: string;
}

export function shouldUseSecureCookie(req: Request, config?: Partial<AuthConfig>): boolean {
  if (config?.forceSecureCookies) return true;
  if (process.env.COOKIE_SECURE === 'true' || process.env.NODE_ENV === 'production') return true;
  const proto = req.headers.get('x-forwarded-proto');
  if (proto === 'https') return true;
  try {
    return new URL(req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookie(rawToken: string, maxAgeSec: number, secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function buildClearSessionCookie(secure: boolean): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export function writeAuditLog(
  db: Database,
  entry: {
    actorUserId: string | null;
    action: string;
    targetType: string;
    targetId?: string | null;
    metadata?: Record<string, unknown>;
  }
): void {
  db.query(
    `INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `aud-${crypto.randomUUID()}`,
    entry.actorUserId,
    entry.action,
    entry.targetType,
    entry.targetId ?? null,
    JSON.stringify(entry.metadata ?? {}),
    new Date().toISOString()
  );
}

export function createSession(
  db: Database,
  req: Request,
  userId: string,
  config: AuthConfig,
  previousRawToken?: string | null
): { rawToken: string; csrfToken: string; cookieHeader: string; expiresAt: number } {
  const now = Date.now();

  // Invalidate any pre-existing session token to prevent session fixation
  if (previousRawToken) {
    const prevHash = hashSessionToken(previousRawToken);
    db.query('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(
      now,
      prevHash
    );
  }

  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashSessionToken(rawToken);
  const csrfToken = generateOpaqueToken(24);
  const expiresAt = now + config.sessionTtlMs;
  const userAgent = (req.headers.get('user-agent') || '').slice(0, 200);

  db.query(
    `INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at, last_active_at, revoked_at, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`
  ).run(tokenHash, userId, csrfToken, expiresAt, now, userAgent, now);

  const secure = shouldUseSecureCookie(req, config);
  const cookieHeader = buildSessionCookie(rawToken, config.sessionTtlMs / 1000, secure);
  return { rawToken, csrfToken, cookieHeader, expiresAt };
}

export function revokeSessionByToken(db: Database, rawToken: string | null): void {
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  db.query('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').run(
    Date.now(),
    tokenHash
  );
}

export function resolveSession(
  db: Database,
  req: Request,
  config: AuthConfig
): AuthResolution {
  const rawToken = parseCookieValue(req.headers.get('cookie'), SESSION_COOKIE_NAME);
  if (!rawToken) {
    return { status: 'unauthenticated' };
  }

  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .query(
      `SELECT
         s.token_hash, s.user_id, s.csrf_token, s.expires_at, s.last_active_at, s.revoked_at,
         u.full_name, u.email, u.role, u.region, u.plan, u.created_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        token_hash: string;
        user_id: string;
        csrf_token: string;
        expires_at: number;
        last_active_at: number;
        revoked_at: number | null;
        full_name: string;
        email: string;
        role: string;
        region: string;
        plan: string;
        created_at: string;
      }
    | null;

  const secure = shouldUseSecureCookie(req, config);

  if (!row) {
    return {
      status: 'unauthenticated',
      clearCookieHeader: buildClearSessionCookie(secure),
    };
  }

  const now = Date.now();
  const isExpired =
    row.revoked_at !== null ||
    now > row.expires_at ||
    now - row.last_active_at > config.idleTimeoutMs;

  if (isExpired) {
    if (row.revoked_at === null) {
      db.query('UPDATE sessions SET revoked_at = ? WHERE token_hash = ?').run(now, tokenHash);
    }
    return {
      status: 'expired',
      clearCookieHeader: buildClearSessionCookie(secure),
    };
  }

  if (!isValidRole(row.role)) {
    return {
      status: 'unauthenticated',
      clearCookieHeader: buildClearSessionCookie(secure),
    };
  }

  db.query('UPDATE sessions SET last_active_at = ? WHERE token_hash = ?').run(now, tokenHash);

  return {
    status: 'ok',
    user: {
      id: row.user_id,
      fullName: row.full_name,
      email: row.email,
      role: row.role,
      region: row.region as MarketRegion,
      plan: row.plan as PlanId,
      createdAt: row.created_at,
    },
    session: {
      tokenHash: row.token_hash,
      userId: row.user_id,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
      lastActiveAt: now,
    },
  };
}

export function verifySameOriginIfPresent(req: Request): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  try {
    const reqUrl = new URL(req.url);
    const originUrl = new URL(origin);
    const hostHeader = req.headers.get('host');
    if (originUrl.host === reqUrl.host) return true;
    if (hostHeader && originUrl.host === hostHeader) return true;
    return false;
  } catch {
    return false;
  }
}

export function verifyCsrfToken(req: Request, session: SessionRecord): boolean {
  if (!verifySameOriginIfPresent(req)) return false;
  const headerToken = req.headers.get('x-csrf-token');
  if (!headerToken) return false;
  return timingSafeStringEqual(headerToken, session.csrfToken);
}

export function authorizePermission(
  db: Database,
  auth: AuthResolution,
  permission: Permission,
  resourceDesc: string
): Response | null {
  if (auth.status !== 'ok' || !auth.user) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (auth.clearCookieHeader) headers['Set-Cookie'] = auth.clearCookieHeader;
    return new Response(
      JSON.stringify({
        error: auth.status === 'expired' ? 'SESSION_EXPIRED' : 'UNAUTHENTICATED',
        message:
          auth.status === 'expired'
            ? 'Your session has expired. Please sign in again.'
            : 'Authentication is required to access this resource.',
      }),
      { status: 401, headers }
    );
  }

  if (!hasPermission(auth.user.role, permission)) {
    writeAuditLog(db, {
      actorUserId: auth.user.id,
      action: 'AUTHZ_DENIED',
      targetType: resourceDesc,
      metadata: { requiredPermission: permission, actualRole: auth.user.role },
    });
    return new Response(
      JSON.stringify({
        error: 'FORBIDDEN',
        message: `Access denied. Required permission (${permission}) is not granted for your role.`,
      }),
      { status: 403, headers: { 'Content-Type': 'application/json' } }
    );
  }

  return null;
}
