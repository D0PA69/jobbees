import { Database } from 'bun:sqlite';
import { MarketRegionCode } from '../shared/business';
import { REGION_SUPPORT_META } from '../src/data/seedState';
import { writeAuditLog } from './authz';
import { generateOpaqueToken, hashPassword, hashSessionToken } from './crypto';
import { EmailProviderAdapter } from './notificationService';

export function ensurePublicSupportAndResetSchema(db: Database): void {
  const cols = (
    db.query('PRAGMA table_info(support_tickets)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  if (!cols.includes('requester_email')) {
    db.exec('ALTER TABLE support_tickets ADD COLUMN requester_email TEXT;');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pwd_reset_user ON password_reset_tokens(user_id, created_at DESC);
  `);
}

export function renderRobotsTxt(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /client-atelier',
    'Disallow: /specialist-desk',
    'Disallow: /admin',
    `Sitemap: ${cleanBase}/sitemap.xml`,
    '',
  ].join('\n');
}

export function renderSitemapXml(baseUrl: string): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const now = new Date().toISOString().slice(0, 10);
  const urls = [
    { loc: `${cleanBase}/`, priority: '1.0' },
    { loc: `${cleanBase}/login`, priority: '0.6' },
    { loc: `${cleanBase}/register`, priority: '0.7' },
  ];
  const entries = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${now}</lastmod>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`;
}

export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#17120F"/><circle cx="16" cy="16" r="9" fill="none" stroke="#C6A77B" stroke-width="1.5"/><path d="M16 5v22M7 16h18" stroke="#F5F0E5" stroke-width="1" stroke-opacity="0.6"/></svg>`;

export function createPublicSupportInquiry(
  db: Database,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  // Honeypot field: bots filling invisible field are blocked without persisting spam
  const honeypot = typeof body.website === 'string' ? body.website.trim() : '';
  if (honeypot.length > 0) {
    return {
      status: 400,
      body: { error: 'SPAM_REJECTED', message: 'Submission rejected by spam validation.' },
    };
  }

  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const rawRegion = typeof body.region === 'string' ? body.region.trim() : 'IN';

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Please provide a valid email address so our desk can reply.',
      },
    };
  }
  if (topic.length < 3 || message.length < 10 || message.length > 3000) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Inquiry subject (>= 3 chars) and message (10–3,000 chars) are required.',
      },
    };
  }

  const reg: MarketRegionCode = (['IN', 'AE', 'GB', 'SG'] as const).includes(
    rawRegion as MarketRegionCode
  )
    ? (rawRegion as MarketRegionCode)
    : 'IN';
  const meta = REGION_SUPPORT_META[reg];
  const ticketId = `pub-${crypto.randomUUID()}`;
  const ticketCode = `PUB-${new Date().getUTCFullYear()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const slaNote = `Expected response: ${meta.sla} (${meta.timezone})`;
  const now = new Date().toISOString();

  db.transaction(() => {
    db.query(
      `INSERT INTO support_tickets (
        id, ticket_code, owner_user_id, requester_email, region_label, category, priority, topic, message,
        sla_note, status, assigned_to_user_id, resolution_notes, created_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?, 'general', 'normal', ?, ?, ?, 'Open', NULL, NULL, ?, ?)`
    ).run(ticketId, ticketCode, email, meta.label, topic, message, slaNote, now, now);

    db.query(
      `INSERT INTO support_ticket_messages (
        id, ticket_id, author_user_id, author_name, author_role, body, is_internal, created_at
      ) VALUES (?, ?, NULL, ?, 'visitor', ?, 0, ?)`
    ).run(`tmsg-${crypto.randomUUID()}`, ticketId, email, message, now);

    db.query(
      `INSERT INTO support_ticket_events (
        id, ticket_id, actor_user_id, actor_role, event_type, previous_status, next_status, note, created_at
      ) VALUES (?, ?, NULL, 'visitor', 'PUBLIC_INQUIRY_CREATED', NULL, 'Open', ?, ?)`
    ).run(`tevt-${crypto.randomUUID()}`, ticketId, `Requester: ${email} · Region: ${reg}`, now);

    writeAuditLog(db, {
      actorUserId: null,
      action: 'PUBLIC_SUPPORT_INQUIRY_CREATED',
      targetType: 'support_ticket',
      targetId: ticketId,
      metadata: { ticketCode, requesterEmail: email, region: reg },
    });
  })();

  return {
    status: 201,
    body: {
      inquiry: {
        id: ticketId,
        ticketCode,
        regionLabel: meta.label,
        sla: meta.sla,
        status: 'Open',
      },
    },
  };
}

export async function requestPasswordReset(
  db: Database,
  body: Record<string, unknown>,
  baseUrl: string,
  emailAdapter: EmailProviderAdapter | null
): Promise<{ status: number; body: Record<string, unknown> }> {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'Enter a valid email address.' },
    };
  }

  const user = db
    .query('SELECT id, full_name, email FROM users WHERE email = ?')
    .get(email) as { id: string; full_name: string; email: string } | null;

  let dispatchedViaEmail = false;
  if (user) {
    const rawToken = generateOpaqueToken(32);
    const tokenHash = hashSessionToken(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();

    db.query('DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL').run(user.id);
    db.query(
      `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, used_at, created_at)
       VALUES (?, ?, ?, ?, NULL, ?)`
    ).run(`prst-${crypto.randomUUID()}`, user.id, tokenHash, expiresAt, now.toISOString());

    const resetLink = `${baseUrl.replace(/\/+$/, '')}/login?resetToken=${encodeURIComponent(rawToken)}`;
    if (emailAdapter) {
      const sendRes = await emailAdapter.sendEmail({
        to: user.email,
        subject: 'jobbees — Password Reset Verification',
        text: `Hello ${user.full_name},\n\nUse this single-use verification link (expires in 15 minutes) to reset your jobbees password:\n${resetLink}\n\nReset code: ${rawToken}\n\nIf you did not request this, you can safely ignore this message.`,
      });
      dispatchedViaEmail = sendRes.ok;
    }

    writeAuditLog(db, {
      actorUserId: user.id,
      action: 'PASSWORD_RESET_REQUESTED',
      targetType: 'user',
      targetId: user.id,
      metadata: { emailDispatched: dispatchedViaEmail },
    });
  }

  return {
    status: 200,
    body: {
      accepted: true,
      emailDelivered: dispatchedViaEmail,
      message: dispatchedViaEmail
        ? `If an account exists for ${email}, a single-use password reset link valid for 15 minutes has been sent.`
        : `Recovery request logged for ${email}. If you already hold a single-use reset token enter it below, or contact support@jobbees.in from your registered address for manual identity verification.`,
    },
  };
}

export async function confirmPasswordReset(
  db: Database,
  body: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';

  if (!token || token.length < 16) {
    return {
      status: 422,
      body: { error: 'INVALID_RESET_TOKEN', message: 'A valid password reset token is required.' },
    };
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'New password must be 8–128 characters.' },
    };
  }

  const tokenHash = hashSessionToken(token);
  const row = db
    .query('SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = ?')
    .get(tokenHash) as {
    id: string;
    user_id: string;
    expires_at: string;
    used_at: string | null;
  } | null;

  const nowIso = new Date().toISOString();
  if (!row || row.used_at || row.expires_at <= nowIso) {
    return {
      status: 400,
      body: {
        error: 'EXPIRED_OR_INVALID_TOKEN',
        message: 'This password reset token is invalid or has expired.',
      },
    };
  }

  const passwordHash = await hashPassword(newPassword);
  db.transaction(() => {
    db.query('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, row.user_id);
    db.query('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(nowIso, row.id);
    // Revoke all existing sessions cleanly upon password reset
    db.query('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);
    writeAuditLog(db, {
      actorUserId: row.user_id,
      action: 'PASSWORD_RESET_COMPLETED',
      targetType: 'user',
      targetId: row.user_id,
      metadata: { sessionsRevoked: true },
    });
  })();

  return {
    status: 200,
    body: {
      reset: true,
      message: 'Password updated. All previous sessions were revoked; please sign in with your new password.',
    },
  };
}
