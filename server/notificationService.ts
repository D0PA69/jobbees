import { Database } from 'bun:sqlite';
import { NotificationDeliveryStatus, NotificationOutboxRecord } from '../shared/business';

export interface EmailProviderAdapter {
  sendEmail(params: {
    to: string;
    subject: string;
    text: string;
  }): Promise<{ ok: boolean; providerMessageId?: string; error?: string }>;
}

/**
 * Resend HTTPS email transport (official REST API v1).
 * Returns provider-verified message ID on 2xx response; fails loudly on errors.
 */
export function createResendEmailAdapter(
  apiKey: string,
  fromAddress: string
): EmailProviderAdapter {
  return {
    async sendEmail({ to, subject, text }) {
      try {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [to],
            subject,
            text,
          }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok) {
          return {
            ok: false,
            error: typeof data.message === 'string' ? data.message : `Resend HTTP ${res.status}`,
          };
        }
        return {
          ok: true,
          providerMessageId: typeof data.id === 'string' ? data.id : undefined,
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Network error calling email provider',
        };
      }
    },
  };
}

export function resolveConfiguredEmailAdapter(
  env: Record<string, string | undefined> = process.env
): EmailProviderAdapter | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const fromAddress = env.JOBBEES_EMAIL_FROM?.trim();
  if (!apiKey || !fromAddress) return null;
  return createResendEmailAdapter(apiKey, fromAddress);
}

/**
 * Records a deduplicated notification in notification_outbox + in-app reminders feed.
 * Never claims email delivery if no external email provider is configured or if delivery fails.
 */
export function enqueueDomainNotification(
  db: Database,
  params: {
    ownerUserId: string;
    eventType: string;
    idempotencyKey: string;
    reminderCategory: 'Follow-up' | 'Approval' | 'Concierge' | 'Interview';
    title: string;
    detail: string;
    dueLabel?: string;
    metadata?: Record<string, unknown>;
    sendEmail?: boolean;
  }
): { outboxId: string; deduplicated: boolean } {
  const existing = db
    .query('SELECT id FROM notification_outbox WHERE idempotency_key = ?')
    .get(params.idempotencyKey) as { id: string } | null;

  if (existing) {
    return { outboxId: existing.id, deduplicated: true };
  }

  const now = new Date().toISOString();
  const inAppId = `outbox-app-${crypto.randomUUID()}`;

  db.query(
    `INSERT INTO notification_outbox (
      id, owner_user_id, event_type, idempotency_key, channel, subject, body_preview,
      metadata_json, status, attempts, last_error, provider_message_id, next_retry_at, created_at, delivered_at
    ) VALUES (?, ?, ?, ?, 'in_app', ?, ?, ?, 'delivered_in_app', 1, NULL, NULL, NULL, ?, ?)`
  ).run(
    inAppId,
    params.ownerUserId,
    params.eventType,
    params.idempotencyKey,
    params.title,
    params.detail.slice(0, 220),
    JSON.stringify(params.metadata ?? {}),
    now,
    now
  );

  db.query(
    `INSERT INTO reminders (id, owner_user_id, title, detail, due_label, category, read, done, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?)`
  ).run(
    `rem-${crypto.randomUUID()}`,
    params.ownerUserId,
    params.title,
    params.detail,
    params.dueLabel ?? 'Update',
    params.reminderCategory,
    now
  );

  if (params.sendEmail) {
    const emailKey = `${params.idempotencyKey}:email`;
    db.query(
      `INSERT OR IGNORE INTO notification_outbox (
        id, owner_user_id, event_type, idempotency_key, channel, subject, body_preview,
        metadata_json, status, attempts, last_error, provider_message_id, next_retry_at, created_at, delivered_at
      ) VALUES (?, ?, ?, ?, 'email', ?, ?, ?, 'queued', 0, NULL, NULL, ?, ?, NULL)`
    ).run(
      `outbox-mail-${crypto.randomUUID()}`,
      params.ownerUserId,
      params.eventType,
      emailKey,
      params.title,
      params.detail.slice(0, 220),
      JSON.stringify(params.metadata ?? {}),
      now,
      now
    );
  }

  return { outboxId: inAppId, deduplicated: false };
}

/**
 * Attempts delivery of queued email outbox entries through an authenticated provider adapter.
 * When no provider is configured, transitions to 'awaiting_provider_config' cleanly without
 * pretending email delivery occurred.
 */
export async function flushEmailNotificationOutbox(
  db: Database,
  adapter: EmailProviderAdapter | null = resolveConfiguredEmailAdapter()
): Promise<{ sent: number; awaitingConfig: number; failed: number }> {
  const rows = db
    .query(
      `SELECT no.*, u.email as recipient_email
       FROM notification_outbox no
       JOIN users u ON u.id = no.owner_user_id
       WHERE no.channel = 'email' AND no.status IN ('queued', 'awaiting_provider_config')
       ORDER BY no.created_at ASC
       LIMIT 50`
    )
    .all() as Array<Record<string, unknown>>;

  let sent = 0;
  let awaitingConfig = 0;
  let failed = 0;
  const now = new Date().toISOString();

  if (!adapter) {
    for (const r of rows) {
      db.query(
        `UPDATE notification_outbox
         SET status = 'awaiting_provider_config',
             last_error = 'RESEND_API_KEY and JOBBEES_EMAIL_FROM not configured; stored in in-app Notification Feed only.'
         WHERE id = ?`
      ).run(String(r.id));
      awaitingConfig += 1;
    }
    return { sent, awaitingConfig, failed };
  }

  for (const r of rows) {
    const id = String(r.id);
    const attempts = Number(r.attempts || 0) + 1;
    const result = await adapter.sendEmail({
      to: String(r.recipient_email),
      subject: String(r.subject),
      text: String(r.body_preview),
    });

    if (result.ok) {
      db.query(
        `UPDATE notification_outbox
         SET status = 'sent', attempts = ?, last_error = NULL, provider_message_id = ?, delivered_at = ?
         WHERE id = ?`
      ).run(attempts, result.providerMessageId ?? null, now, id);
      sent += 1;
    } else {
      const nextStatus: NotificationDeliveryStatus = attempts >= 3 ? 'failed' : 'queued';
      db.query(
        `UPDATE notification_outbox
         SET status = ?, attempts = ?, last_error = ?
         WHERE id = ?`
      ).run(nextStatus, attempts, result.error ?? 'Unknown delivery error', id);
      failed += 1;
    }
  }

  return { sent, awaitingConfig, failed };
}

export function listUserOutboxNotifications(
  db: Database,
  userId: string
): NotificationOutboxRecord[] {
  const rows = db
    .query('SELECT * FROM notification_outbox WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 40')
    .all(userId) as Record<string, unknown>[];

  return rows.map((r) => ({
    id: String(r.id),
    eventType: String(r.event_type),
    channel: String(r.channel) as 'in_app' | 'email',
    subject: String(r.subject),
    status: String(r.status) as NotificationDeliveryStatus,
    attempts: Number(r.attempts || 0),
    lastError: r.last_error ? String(r.last_error) : null,
    providerMessageId: r.provider_message_id ? String(r.provider_message_id) : null,
    createdAt: String(r.created_at),
    deliveredAt: r.delivered_at ? String(r.delivered_at) : null,
  }));
}
