import { Database } from 'bun:sqlite';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  calculateServerRegionAmount,
  MarketRegionCode,
  PaymentOrderRecord,
  PaymentOrderStatus,
  PaymentPurposeType,
  SERVER_PLAN_CATALOG,
  SubscriptionPlanId,
} from '../shared/business';
import { UserRole } from '../shared/rbac';
import { writeAuditLog } from './authz';
import { RuntimeConfigValidation } from './config';
import { enqueueDomainNotification } from './notificationService';

export interface PaymentGateway {
  readonly providerName: 'razorpay';
  isConfigured(): boolean;
  isWebhookConfigured(): boolean;
  getPublicKeyId(): string | null;
  createOrder(params: {
    receiptId: string;
    amountMinor: number;
    currency: string;
    notes: Record<string, string>;
  }): Promise<{ ok: true; providerOrderId: string } | { ok: false; code: string; message: string }>;
  verifyCheckoutSignature(params: {
    providerOrderId: string;
    providerPaymentId: string;
    signature: string;
  }): boolean;
  verifyWebhookSignature(rawBody: string, signatureHeader: string | null): boolean;
  refundPayment(params: {
    providerPaymentId: string;
    amountMinor: number;
    reason: string;
  }): Promise<{ ok: true; refundId: string } | { ok: false; code: string; message: string }>;
}

function timingSafeHexEquals(expectedHex: string, actualHex: string): boolean {
  const cleanA = expectedHex.trim().toLowerCase();
  const cleanB = actualHex.trim().toLowerCase();
  if (!cleanA || cleanA.length !== cleanB.length) return false;
  try {
    return timingSafeEqual(Buffer.from(cleanA, 'utf8'), Buffer.from(cleanB, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Official Razorpay REST v1 adapter using server-side Basic Auth and HMAC-SHA256 verification.
 * Fails cleanly when credentials are unset — never fabricates paid transactions.
 */
export function createRazorpayHttpGateway(
  config: Pick<
    RuntimeConfigValidation,
    'razorpayKeyId' | 'razorpayKeySecret' | 'razorpayWebhookSecret'
  >
): PaymentGateway {
  const { razorpayKeyId, razorpayKeySecret, razorpayWebhookSecret } = config;
  const configured = Boolean(razorpayKeyId && razorpayKeySecret);
  const webhookConfigured = Boolean(razorpayWebhookSecret);

  return {
    providerName: 'razorpay',
    isConfigured: () => configured,
    isWebhookConfigured: () => webhookConfigured,
    getPublicKeyId: () => (configured ? razorpayKeyId : null),

    async createOrder({ receiptId, amountMinor, currency, notes }) {
      if (!configured || !razorpayKeyId || !razorpayKeySecret) {
        return {
          ok: false,
          code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          message:
            'Razorpay merchant credentials (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET) are not configured on this server.',
        };
      }

      try {
        const authHeader = `Basic ${Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64')}`;
        const res = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount: amountMinor,
            currency,
            receipt: receiptId.slice(0, 40),
            notes,
          }),
        });
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok || typeof data.id !== 'string') {
          const errObj = data.error as Record<string, unknown> | undefined;
          return {
            ok: false,
            code: 'PAYMENT_GATEWAY_ERROR',
            message:
              typeof errObj?.description === 'string'
                ? errObj.description
                : `Razorpay order creation failed (HTTP ${res.status}).`,
          };
        }
        return { ok: true, providerOrderId: data.id };
      } catch (err) {
        return {
          ok: false,
          code: 'PAYMENT_GATEWAY_UNREACHABLE',
          message:
            err instanceof Error
              ? `Payment gateway connection failed: ${err.message}`
              : 'Unable to reach Razorpay API.',
        };
      }
    },

    verifyCheckoutSignature({ providerOrderId, providerPaymentId, signature }) {
      if (!razorpayKeySecret || !providerOrderId || !providerPaymentId || !signature) return false;
      const expected = createHmac('sha256', razorpayKeySecret)
        .update(`${providerOrderId}|${providerPaymentId}`)
        .digest('hex');
      return timingSafeHexEquals(expected, signature);
    },

    verifyWebhookSignature(rawBody, signatureHeader) {
      if (!razorpayWebhookSecret || !signatureHeader) return false;
      const expected = createHmac('sha256', razorpayWebhookSecret)
        .update(rawBody)
        .digest('hex');
      return timingSafeHexEquals(expected, signatureHeader);
    },

    async refundPayment({ providerPaymentId, amountMinor, reason }) {
      if (!configured || !razorpayKeyId || !razorpayKeySecret) {
        return {
          ok: false,
          code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          message: 'Razorpay credentials required to process refunds.',
        };
      }

      try {
        const authHeader = `Basic ${Buffer.from(`${razorpayKeyId}:${razorpayKeySecret}`).toString('base64')}`;
        const res = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(providerPaymentId)}/refund`,
          {
            method: 'POST',
            headers: {
              Authorization: authHeader,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              amount: amountMinor,
              notes: { reason: reason.slice(0, 200) },
            }),
          }
        );
        const data = (await res.json()) as Record<string, unknown>;
        if (!res.ok || typeof data.id !== 'string') {
          return {
            ok: false,
            code: 'REFUND_GATEWAY_ERROR',
            message: `Razorpay refund failed (HTTP ${res.status}).`,
          };
        }
        return { ok: true, refundId: data.id };
      } catch (err) {
        return {
          ok: false,
          code: 'PAYMENT_GATEWAY_UNREACHABLE',
          message: err instanceof Error ? err.message : 'Refund gateway call failed.',
        };
      }
    },
  };
}

export function mapPaymentOrderRow(r: Record<string, unknown>): PaymentOrderRecord {
  return {
    id: String(r.id),
    purposeType: String(r.purpose_type) as PaymentPurposeType,
    purposeRefId: String(r.purpose_ref_id),
    purposeLabel: String(r.purpose_label),
    amountMinor: Number(r.amount_minor),
    currency: String(r.currency),
    feeInrEquivalent: Number(r.fee_inr_equivalent || 0),
    provider: 'razorpay',
    providerOrderId: r.provider_order_id ? String(r.provider_order_id) : null,
    providerPaymentId: r.provider_payment_id ? String(r.provider_payment_id) : null,
    status: String(r.status) as PaymentOrderStatus,
    refundedAmountMinor: Number(r.refunded_amount_minor || 0),
    methodSummary: r.method_summary ? String(r.method_summary) : null,
    failureReason: r.failure_reason ? String(r.failure_reason) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    paidAt: r.paid_at ? String(r.paid_at) : null,
  };
}

function recordPaymentEvent(
  db: Database,
  entry: {
    paymentOrderId: string;
    providerEventId?: string | null;
    eventType: string;
    statusBefore: string | null;
    statusAfter: string;
    signatureVerified: boolean;
    payloadHash?: string | null;
    metadata?: Record<string, unknown>;
  }
): void {
  db.query(
    `INSERT INTO payment_events (
      id, payment_order_id, provider_event_id, event_type, status_before, status_after,
      signature_verified, payload_hash, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `pevt-${crypto.randomUUID()}`,
    entry.paymentOrderId,
    entry.providerEventId ?? null,
    entry.eventType,
    entry.statusBefore,
    entry.statusAfter,
    entry.signatureVerified ? 1 : 0,
    entry.payloadHash ?? null,
    JSON.stringify(entry.metadata ?? {}),
    new Date().toISOString()
  );
}

/**
 * Transitions a paid order to settled state atomically and grants its underlying entitlement
 * (subscription tier upgrade OR paid consultation confirmation).
 */
function fulfillPaidOrderAtomically(
  db: Database,
  orderRow: Record<string, unknown>,
  params: {
    providerPaymentId: string;
    methodSummary?: string | null;
    sourceEventType: string;
    providerEventId?: string | null;
    payloadHash?: string | null;
    actorUserId: string;
  }
): PaymentOrderRecord {
  const orderId = String(orderRow.id);
  const ownerUserId = String(orderRow.owner_user_id);
  const now = new Date().toISOString();

  db.transaction(() => {
    const fresh = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
      string,
      unknown
    >;
    const currentStatus = String(fresh.status);
    if (currentStatus === 'paid' || currentStatus === 'refunded') {
      return;
    }

    db.query(
      `UPDATE payment_orders
       SET status = 'paid', provider_payment_id = ?, method_summary = COALESCE(?, method_summary),
           failure_reason = NULL, updated_at = ?, paid_at = ?
       WHERE id = ?`
    ).run(params.providerPaymentId, params.methodSummary ?? null, now, now, orderId);

    const purposeType = String(fresh.purpose_type) as PaymentPurposeType;
    const purposeRefId = String(fresh.purpose_ref_id);

    if (purposeType === 'plan_subscription') {
      db.query('UPDATE users SET plan = ?, updated_at = ? WHERE id = ?').run(
        purposeRefId,
        now,
        ownerUserId
      );
    } else if (purposeType === 'consultation_booking') {
      const consultRow = db
        .query('SELECT id, slot_id FROM consultations WHERE id = ? AND owner_user_id = ?')
        .get(purposeRefId, ownerUserId) as { id: string; slot_id: string | null } | null;

      if (consultRow) {
        db.query(
          "UPDATE consultations SET status = 'Confirmed', updated_at = ? WHERE id = ?"
        ).run(now, consultRow.id);
        if (consultRow.slot_id) {
          db.query(
            "UPDATE specialist_availability_slots SET status = 'booked', updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
          ).run(now, consultRow.slot_id, consultRow.id);
        }
      }
    }

    recordPaymentEvent(db, {
      paymentOrderId: orderId,
      providerEventId: params.providerEventId ?? null,
      eventType: params.sourceEventType,
      statusBefore: currentStatus,
      statusAfter: 'paid',
      signatureVerified: true,
      payloadHash: params.payloadHash ?? null,
      metadata: {
        providerPaymentId: params.providerPaymentId,
        purposeType,
        purposeRefId,
      },
    });

    enqueueDomainNotification(db, {
      ownerUserId,
      eventType: 'payment.paid',
      idempotencyKey: `notif-payment-paid-${orderId}`,
      reminderCategory: 'Concierge',
      title: `Payment Confirmed: ${String(fresh.purpose_label)}`,
      detail: `Receipt ${params.providerPaymentId} verified (${String(fresh.currency)} ${(
        Number(fresh.amount_minor) / 100
      ).toFixed(2)}).`,
      dueLabel: 'Paid',
      metadata: { orderId, purposeType, purposeRefId },
      sendEmail: true,
    });

    writeAuditLog(db, {
      actorUserId: params.actorUserId,
      action: 'PAYMENT_CONFIRMED',
      targetType: 'payment_order',
      targetId: orderId,
      metadata: {
        providerOrderId: fresh.provider_order_id,
        providerPaymentId: params.providerPaymentId,
        purposeType,
        purposeRefId,
      },
    });
  })();

  const updated = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
    string,
    unknown
  >;
  return mapPaymentOrderRow(updated);
}

export async function createServerPricedPaymentOrder(
  db: Database,
  gateway: PaymentGateway,
  params: {
    user: { id: string; region: MarketRegionCode };
    purposeType: PaymentPurposeType;
    purposeRefId: string;
    purposeLabel: string;
    baseInr: number;
    idempotencyKey?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<{
  status: number;
  body: Record<string, unknown>;
  order?: PaymentOrderRecord;
}> {
  const { user, purposeType, purposeRefId, purposeLabel, baseInr, idempotencyKey } = params;
  const cleanIdem = idempotencyKey?.trim() || null;

  if (cleanIdem) {
    const existing = db
      .query('SELECT * FROM payment_orders WHERE owner_user_id = ? AND idempotency_key = ?')
      .get(user.id, cleanIdem) as Record<string, unknown> | null;
    if (existing) {
      const order = mapPaymentOrderRow(existing);
      return {
        status: 200,
        order,
        body: {
          order,
          idempotentReplay: true,
          checkout: order.providerOrderId
            ? {
                provider: 'razorpay',
                keyId: gateway.getPublicKeyId(),
                providerOrderId: order.providerOrderId,
                amountMinor: order.amountMinor,
                currency: order.currency,
              }
            : null,
        },
      };
    }
  }

  // Strictly calculate billable currency and minor units on the server
  const priced = calculateServerRegionAmount(baseInr, user.region);
  if (priced.amountMinor <= 0) {
    return {
      status: 422,
      body: {
        error: 'ZERO_AMOUNT_ORDER',
        message: 'Zero-amount selections do not require checkout.',
      },
    };
  }

  const orderId = `pay-${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  db.query(
    `INSERT INTO payment_orders (
      id, owner_user_id, idempotency_key, purpose_type, purpose_ref_id, purpose_label,
      amount_minor, currency, fee_inr_equivalent, provider, status, metadata_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'razorpay', 'created', ?, ?, ?)`
  ).run(
    orderId,
    user.id,
    cleanIdem,
    purposeType,
    purposeRefId,
    purposeLabel,
    priced.amountMinor,
    priced.currency,
    Math.floor(baseInr),
    JSON.stringify(params.metadata ?? {}),
    now,
    now
  );

  const gwRes = await gateway.createOrder({
    receiptId: orderId,
    amountMinor: priced.amountMinor,
    currency: priced.currency,
    notes: {
      orderId,
      userId: user.id,
      purposeType,
      purposeRefId,
    },
  });

  if (!gwRes.ok) {
    const failIso = new Date().toISOString();
    db.query(
      "UPDATE payment_orders SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?"
    ).run(gwRes.message, failIso, orderId);

    recordPaymentEvent(db, {
      paymentOrderId: orderId,
      eventType: 'ORDER_CREATION_FAILED',
      statusBefore: 'created',
      statusAfter: 'failed',
      signatureVerified: false,
      metadata: { code: gwRes.code, message: gwRes.message },
    });

    writeAuditLog(db, {
      actorUserId: user.id,
      action: 'PAYMENT_INITIATION_FAILED',
      targetType: 'payment_order',
      targetId: orderId,
      metadata: { code: gwRes.code, purposeType, purposeRefId },
    });

    const httpStatus = gwRes.code === 'PAYMENT_PROVIDER_NOT_CONFIGURED' ? 503 : 502;
    const failedRow = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
      string,
      unknown
    >;
    return {
      status: httpStatus,
      order: mapPaymentOrderRow(failedRow),
      body: {
        error: gwRes.code,
        message: gwRes.message,
        order: mapPaymentOrderRow(failedRow),
      },
    };
  }

  const updIso = new Date().toISOString();
  db.query(
    "UPDATE payment_orders SET provider_order_id = ?, status = 'pending', updated_at = ? WHERE id = ?"
  ).run(gwRes.providerOrderId, updIso, orderId);

  recordPaymentEvent(db, {
    paymentOrderId: orderId,
    eventType: 'ORDER_CREATED_PENDING_PAYMENT',
    statusBefore: 'created',
    statusAfter: 'pending',
    signatureVerified: true,
    metadata: { providerOrderId: gwRes.providerOrderId, amountMinor: priced.amountMinor },
  });

  writeAuditLog(db, {
    actorUserId: user.id,
    action: 'PAYMENT_INITIATED',
    targetType: 'payment_order',
    targetId: orderId,
    metadata: {
      providerOrderId: gwRes.providerOrderId,
      amountMinor: priced.amountMinor,
      currency: priced.currency,
      purposeType,
      purposeRefId,
    },
  });

  const savedRow = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
    string,
    unknown
  >;
  const order = mapPaymentOrderRow(savedRow);

  return {
    status: 201,
    order,
    body: {
      order,
      checkout: {
        provider: 'razorpay',
        keyId: gateway.getPublicKeyId(),
        providerOrderId: order.providerOrderId,
        amountMinor: order.amountMinor,
        currency: order.currency,
        description: purposeLabel,
      },
    },
  };
}

export async function initiatePlanCheckout(
  db: Database,
  gateway: PaymentGateway,
  user: { id: string; region: MarketRegionCode },
  body: Record<string, unknown>,
  idempotencyKey?: string | null
): Promise<{ status: number; body: Record<string, unknown> }> {
  const planId = typeof body.planId === 'string' ? (body.planId as SubscriptionPlanId) : null;
  if (!planId || !(planId in SERVER_PLAN_CATALOG)) {
    return { status: 400, body: { error: 'VALIDATION_ERROR', message: 'Valid subscription plan required.' } };
  }

  const tier = SERVER_PLAN_CATALOG[planId];
  if (tier.baseInr <= 0) {
    return {
      status: 400,
      body: { error: 'FREE_PLAN_NO_PAYMENT', message: 'Free tier does not require payment.' },
    };
  }

  return await createServerPricedPaymentOrder(db, gateway, {
    user,
    purposeType: 'plan_subscription',
    purposeRefId: tier.id,
    purposeLabel: `${tier.name} Subscription`,
    baseInr: tier.baseInr,
    idempotencyKey,
  });
}

export function verifyCheckoutSignatureAndSettle(
  db: Database,
  gateway: PaymentGateway,
  userId: string,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
  const providerOrderId =
    typeof body.razorpayOrderId === 'string' ? body.razorpayOrderId.trim() : '';
  const providerPaymentId =
    typeof body.razorpayPaymentId === 'string' ? body.razorpayPaymentId.trim() : '';
  const signature =
    typeof body.razorpaySignature === 'string' ? body.razorpaySignature.trim() : '';

  if (!orderId || !providerOrderId || !providerPaymentId || !signature) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'orderId, razorpayOrderId, razorpayPaymentId, and razorpaySignature are required.',
      },
    };
  }

  const orderRow = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
    string,
    unknown
  > | null;
  if (!orderRow) {
    return { status: 404, body: { error: 'NOT_FOUND', message: 'Payment order not found.' } };
  }
  if (String(orderRow.owner_user_id) !== userId) {
    writeAuditLog(db, {
      actorUserId: userId,
      action: 'IDOR_PAYMENT_VERIFY_DENIED',
      targetType: 'payment_order',
      targetId: orderId,
    });
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'You cannot verify another customer payment order.' },
    };
  }

  if (String(orderRow.provider_order_id || '') !== providerOrderId) {
    return {
      status: 400,
      body: { error: 'ORDER_MISMATCH', message: 'Provider order reference mismatch.' },
    };
  }

  const curStatus = String(orderRow.status);
  if (curStatus === 'paid' && String(orderRow.provider_payment_id) === providerPaymentId) {
    return { status: 200, body: { order: mapPaymentOrderRow(orderRow), idempotentReplay: true } };
  }
  if (curStatus === 'cancelled' || curStatus === 'refunded') {
    return {
      status: 409,
      body: { error: 'ORDER_CLOSED', message: `Cannot settle order in ${curStatus} state.` },
    };
  }

  const sigValid = gateway.verifyCheckoutSignature({
    providerOrderId,
    providerPaymentId,
    signature,
  });

  if (!sigValid) {
    recordPaymentEvent(db, {
      paymentOrderId: orderId,
      eventType: 'CHECKOUT_SIGNATURE_INVALID',
      statusBefore: curStatus,
      statusAfter: curStatus,
      signatureVerified: false,
      metadata: { providerPaymentId },
    });
    writeAuditLog(db, {
      actorUserId: userId,
      action: 'PAYMENT_SIGNATURE_REJECTED',
      targetType: 'payment_order',
      targetId: orderId,
      metadata: { providerPaymentId },
    });
    return {
      status: 400,
      body: {
        error: 'INVALID_PAYMENT_SIGNATURE',
        message: 'Provider payment signature verification failed.',
      },
    };
  }

  const settled = fulfillPaidOrderAtomically(db, orderRow, {
    providerPaymentId,
    methodSummary: typeof body.methodSummary === 'string' ? body.methodSummary.slice(0, 60) : 'Razorpay Verified Checkout',
    sourceEventType: 'CHECKOUT_SIGNATURE_VERIFIED',
    actorUserId: userId,
  });

  return { status: 200, body: { order: settled } };
}

export function handlePaymentWebhook(
  db: Database,
  gateway: PaymentGateway,
  rawBody: string,
  signatureHeader: string | null,
  headerEventId?: string | null
): { status: number; body: Record<string, unknown> } {
  if (!gateway.isWebhookConfigured()) {
    return {
      status: 503,
      body: {
        error: 'WEBHOOK_NOT_CONFIGURED',
        message: 'RAZORPAY_WEBHOOK_SECRET is not configured on the server.',
      },
    };
  }

  if (!gateway.verifyWebhookSignature(rawBody, signatureHeader)) {
    writeAuditLog(db, {
      actorUserId: null,
      action: 'PAYMENT_WEBHOOK_SIGNATURE_REJECTED',
      targetType: 'payment_webhook',
    });
    return {
      status: 401,
      body: { error: 'INVALID_WEBHOOK_SIGNATURE', message: 'Invalid webhook signature.' },
    };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return { status: 400, body: { error: 'INVALID_JSON', message: 'Malformed webhook JSON.' } };
  }

  const payloadHash = createHash('sha256').update(rawBody).digest('hex');
  const eventType = typeof parsed.event === 'string' ? parsed.event : 'unknown';
  const providerEventId =
    headerEventId?.trim() ||
    (typeof parsed.id === 'string' && parsed.id.trim()) ||
    `${eventType}:${payloadHash.slice(0, 24)}`;

  const existingEvent = db
    .query('SELECT id, payment_order_id FROM payment_events WHERE provider_event_id = ?')
    .get(providerEventId) as { id: string; payment_order_id: string } | null;
  if (existingEvent) {
    return {
      status: 200,
      body: { ok: true, deduplicated: true, paymentOrderId: existingEvent.payment_order_id },
    };
  }

  const payload = (parsed.payload as Record<string, unknown> | undefined) ?? {};
  const payEntity = ((payload.payment as Record<string, unknown> | undefined)?.entity ?? {}) as Record<
    string,
    unknown
  >;
  const refundEntity = ((payload.refund as Record<string, unknown> | undefined)?.entity ?? {}) as Record<
    string,
    unknown
  >;

  const providerOrderId =
    typeof payEntity.order_id === 'string'
      ? payEntity.order_id
      : typeof refundEntity.order_id === 'string'
      ? refundEntity.order_id
      : null;
  const providerPaymentId =
    typeof payEntity.id === 'string'
      ? payEntity.id
      : typeof refundEntity.payment_id === 'string'
      ? refundEntity.payment_id
      : null;

  const orderRow = providerOrderId
    ? (db
        .query('SELECT * FROM payment_orders WHERE provider_order_id = ?')
        .get(providerOrderId) as Record<string, unknown> | null)
    : providerPaymentId
    ? (db
        .query('SELECT * FROM payment_orders WHERE provider_payment_id = ?')
        .get(providerPaymentId) as Record<string, unknown> | null)
    : null;

  if (!orderRow) {
    writeAuditLog(db, {
      actorUserId: null,
      action: 'PAYMENT_WEBHOOK_UNKNOWN_ORDER',
      targetType: 'payment_webhook',
      metadata: { eventType, providerOrderId, providerEventId },
    });
    return { status: 202, body: { ok: true, ignored: 'unknown_order' } };
  }

  const orderId = String(orderRow.id);
  const ownerUserId = String(orderRow.owner_user_id);

  if (eventType === 'payment.captured' || eventType === 'order.paid') {
    const payId = providerPaymentId || `rzp-pay-${orderId.slice(-10)}`;
    const methodStr =
      typeof payEntity.method === 'string' ? `Razorpay (${payEntity.method.toUpperCase()})` : 'Razorpay';
    const settled = fulfillPaidOrderAtomically(db, orderRow, {
      providerPaymentId: payId,
      methodSummary: methodStr,
      sourceEventType: eventType,
      providerEventId,
      payloadHash,
      actorUserId: 'webhook:razorpay',
    });
    return { status: 200, body: { ok: true, order: settled } };
  }

  if (eventType === 'payment.failed') {
    const reason =
      typeof payEntity.error_description === 'string'
        ? payEntity.error_description
        : 'Payment declined by issuing bank or provider.';
    const now = new Date().toISOString();

    db.transaction(() => {
      const fresh = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
        string,
        unknown
      >;
      if (String(fresh.status) === 'paid') return;

      db.query(
        "UPDATE payment_orders SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?"
      ).run(reason, now, orderId);

      if (String(fresh.purpose_type) === 'consultation_booking') {
        const bookingId = String(fresh.purpose_ref_id);
        const consultRow = db
          .query('SELECT slot_id FROM consultations WHERE id = ? AND status = ?')
          .get(bookingId, 'Pending Payment') as { slot_id: string | null } | null;
        if (consultRow) {
          db.query("UPDATE consultations SET status = 'Payment Failed', updated_at = ? WHERE id = ?").run(
            now,
            bookingId
          );
          if (consultRow.slot_id) {
            db.query(
              "UPDATE specialist_availability_slots SET status = 'available', reserved_by_booking_id = NULL, updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
            ).run(now, consultRow.slot_id, bookingId);
          }
        }
      }

      recordPaymentEvent(db, {
        paymentOrderId: orderId,
        providerEventId,
        eventType,
        statusBefore: String(fresh.status),
        statusAfter: 'failed',
        signatureVerified: true,
        payloadHash,
        metadata: { reason },
      });

      enqueueDomainNotification(db, {
        ownerUserId,
        eventType: 'payment.failed',
        idempotencyKey: `notif-payment-failed-${providerEventId}`,
        reminderCategory: 'Concierge',
        title: `Payment Failed: ${String(fresh.purpose_label)}`,
        detail: `${reason} No charge was finalized.`,
        dueLabel: 'Failed',
        sendEmail: true,
      });

      writeAuditLog(db, {
        actorUserId: 'webhook:razorpay',
        action: 'PAYMENT_FAILED_WEBHOOK',
        targetType: 'payment_order',
        targetId: orderId,
        metadata: { reason },
      });
    })();

    const updated = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
      string,
      unknown
    >;
    return { status: 200, body: { ok: true, order: mapPaymentOrderRow(updated) } };
  }

  if (eventType === 'refund.processed' || eventType === 'refund.created') {
    const refAmount =
      typeof refundEntity.amount === 'number'
        ? Math.max(0, Math.floor(refundEntity.amount))
        : Number(orderRow.amount_minor);
    const now = new Date().toISOString();

    db.transaction(() => {
      const fresh = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
        string,
        unknown
      >;
      const totalAmt = Number(fresh.amount_minor);
      const nextRefunded = Math.min(totalAmt, Number(fresh.refunded_amount_minor || 0) + refAmount);
      const nextStatus: PaymentOrderStatus =
        nextRefunded >= totalAmt ? 'refunded' : 'partially_refunded';

      db.query(
        'UPDATE payment_orders SET status = ?, refunded_amount_minor = ?, updated_at = ? WHERE id = ?'
      ).run(nextStatus, nextRefunded, now, orderId);

      recordPaymentEvent(db, {
        paymentOrderId: orderId,
        providerEventId,
        eventType,
        statusBefore: String(fresh.status),
        statusAfter: nextStatus,
        signatureVerified: true,
        payloadHash,
        metadata: { refAmount, nextRefunded },
      });

      writeAuditLog(db, {
        actorUserId: 'webhook:razorpay',
        action: 'PAYMENT_REFUND_WEBHOOK',
        targetType: 'payment_order',
        targetId: orderId,
        metadata: { nextStatus, nextRefunded },
      });
    })();

    const updated = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
      string,
      unknown
    >;
    return { status: 200, body: { ok: true, order: mapPaymentOrderRow(updated) } };
  }

  // Record unhandled verified event cleanly to prevent replay attempts
  recordPaymentEvent(db, {
    paymentOrderId: orderId,
    providerEventId,
    eventType,
    statusBefore: String(orderRow.status),
    statusAfter: String(orderRow.status),
    signatureVerified: true,
    payloadHash,
  });
  return { status: 200, body: { ok: true, eventType } };
}

export function cancelUnpaidPaymentOrder(
  db: Database,
  userId: string,
  orderId: string
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Order not found.' } };
  if (String(row.owner_user_id) !== userId) {
    return { status: 403, body: { error: 'FORBIDDEN', message: 'Access denied.' } };
  }

  const curStatus = String(row.status);
  if (curStatus === 'paid' || curStatus === 'refunded' || curStatus === 'partially_refunded') {
    return {
      status: 409,
      body: { error: 'ORDER_ALREADY_SETTLED', message: 'Paid orders cannot be cancelled; request a refund.' },
    };
  }
  if (curStatus === 'cancelled') {
    return { status: 200, body: { order: mapPaymentOrderRow(row) } };
  }

  const now = new Date().toISOString();
  db.transaction(() => {
    db.query("UPDATE payment_orders SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
      now,
      orderId
    );
    if (String(row.purpose_type) === 'consultation_booking') {
      const bookingId = String(row.purpose_ref_id);
      const consultRow = db
        .query('SELECT slot_id FROM consultations WHERE id = ? AND status = ?')
        .get(bookingId, 'Pending Payment') as { slot_id: string | null } | null;
      if (consultRow) {
        db.query("UPDATE consultations SET status = 'Cancelled', updated_at = ? WHERE id = ?").run(
          now,
          bookingId
        );
        if (consultRow.slot_id) {
          db.query(
            "UPDATE specialist_availability_slots SET status = 'available', reserved_by_booking_id = NULL, updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
          ).run(now, consultRow.slot_id, bookingId);
        }
      }
    }
    recordPaymentEvent(db, {
      paymentOrderId: orderId,
      eventType: 'ORDER_CANCELLED_BY_CUSTOMER',
      statusBefore: curStatus,
      statusAfter: 'cancelled',
      signatureVerified: false,
    });
    writeAuditLog(db, {
      actorUserId: userId,
      action: 'PAYMENT_ORDER_CANCELLED',
      targetType: 'payment_order',
      targetId: orderId,
    });
  })();

  const updated = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
    string,
    unknown
  >;
  return { status: 200, body: { order: mapPaymentOrderRow(updated) } };
}

export async function adminIssueRefund(
  db: Database,
  gateway: PaymentGateway,
  adminActor: { id: string; role: UserRole },
  orderId: string,
  body: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const row = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Order not found.' } };

  const curStatus = String(row.status);
  if (curStatus !== 'paid' && curStatus !== 'partially_refunded') {
    return {
      status: 409,
      body: { error: 'NOT_REFUNDABLE', message: 'Only paid orders can be refunded.' },
    };
  }

  const providerPaymentId = row.provider_payment_id ? String(row.provider_payment_id) : '';
  if (!providerPaymentId) {
    return { status: 409, body: { error: 'MISSING_PROVIDER_PAYMENT', message: 'Missing provider payment ID.' } };
  }

  const remaining = Number(row.amount_minor) - Number(row.refunded_amount_minor || 0);
  const requested =
    typeof body.amountMinor === 'number' && Number.isFinite(body.amountMinor)
      ? Math.floor(body.amountMinor)
      : remaining;
  if (requested <= 0 || requested > remaining) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'Refund amount must be positive and within remaining paid balance.' },
    };
  }

  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Customer refund approved';
  const refRes = await gateway.refundPayment({
    providerPaymentId,
    amountMinor: requested,
    reason,
  });

  if (!refRes.ok) {
    return {
      status: refRes.code === 'PAYMENT_PROVIDER_NOT_CONFIGURED' ? 503 : 502,
      body: { error: refRes.code, message: refRes.message },
    };
  }

  const now = new Date().toISOString();
  const nextRefunded = Number(row.refunded_amount_minor || 0) + requested;
  const nextStatus: PaymentOrderStatus =
    nextRefunded >= Number(row.amount_minor) ? 'refunded' : 'partially_refunded';

  db.transaction(() => {
    db.query(
      'UPDATE payment_orders SET status = ?, refunded_amount_minor = ?, updated_at = ? WHERE id = ?'
    ).run(nextStatus, nextRefunded, now, orderId);

    recordPaymentEvent(db, {
      paymentOrderId: orderId,
      eventType: 'ADMIN_REFUND_PROCESSED',
      statusBefore: curStatus,
      statusAfter: nextStatus,
      signatureVerified: true,
      metadata: { refundId: refRes.refundId, amountMinor: requested, reason },
    });

    writeAuditLog(db, {
      actorUserId: adminActor.id,
      action: 'ADMIN_PAYMENT_REFUNDED',
      targetType: 'payment_order',
      targetId: orderId,
      metadata: { refundId: refRes.refundId, amountMinor: requested, nextStatus, reason },
    });
  })();

  const updated = db.query('SELECT * FROM payment_orders WHERE id = ?').get(orderId) as Record<
    string,
    unknown
  >;
  return { status: 200, body: { order: mapPaymentOrderRow(updated) } };
}

export function listUserPaymentHistory(db: Database, userId: string): PaymentOrderRecord[] {
  const rows = db
    .query('SELECT * FROM payment_orders WHERE owner_user_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(userId) as Record<string, unknown>[];
  return rows.map(mapPaymentOrderRow);
}
