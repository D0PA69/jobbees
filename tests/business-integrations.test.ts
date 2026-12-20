import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHmac } from 'node:crypto';
import { DELEGATION_CONSENT_VERSION } from '../shared/consent';
import { createApp } from '../server/app';
import { SESSION_COOKIE_NAME } from '../server/authz';
import { readAndValidateRuntimeConfig } from '../server/config';
import { createUserRecord, ensureSchema } from '../server/db';
import { EmailProviderAdapter, listUserOutboxNotifications } from '../server/notificationService';
import { PaymentGateway } from '../server/paymentService';

const TEST_KEY_ID = 'rzp_test_jobbees_unit';
const TEST_KEY_SECRET = 'rzp_secret_unit_9f3c7e1a2b';
const TEST_WEBHOOK_SECRET = 'rzp_webhook_secret_4d8a1e';

function createSignedTestGateway(opts: { forceOrderFailure?: boolean } = {}): PaymentGateway {
  let seq = 0;
  return {
    providerName: 'razorpay',
    isConfigured: () => true,
    isWebhookConfigured: () => true,
    getPublicKeyId: () => TEST_KEY_ID,
    async createOrder({ receiptId }) {
      if (opts.forceOrderFailure) {
        return {
          ok: false,
          code: 'PAYMENT_GATEWAY_ERROR',
          message: 'Upstream payment gateway timeout.',
        };
      }
      seq += 1;
      return { ok: true, providerOrderId: `order_rzp_${seq}_${receiptId.slice(-6)}` };
    },
    verifyCheckoutSignature({ providerOrderId, providerPaymentId, signature }) {
      const expected = createHmac('sha256', TEST_KEY_SECRET)
        .update(`${providerOrderId}|${providerPaymentId}`)
        .digest('hex');
      return expected === signature.trim().toLowerCase();
    },
    verifyWebhookSignature(rawBody, signatureHeader) {
      if (!signatureHeader) return false;
      const expected = createHmac('sha256', TEST_WEBHOOK_SECRET).update(rawBody).digest('hex');
      return expected === signatureHeader.trim().toLowerCase();
    },
    async refundPayment({ providerPaymentId }) {
      seq += 1;
      return { ok: true, refundId: `rfnd_${seq}_${providerPaymentId.slice(-6)}` };
    },
  };
}

function signCheckout(providerOrderId: string, providerPaymentId: string): string {
  return createHmac('sha256', TEST_KEY_SECRET)
    .update(`${providerOrderId}|${providerPaymentId}`)
    .digest('hex');
}

function signWebhook(rawBody: string): string {
  return createHmac('sha256', TEST_WEBHOOK_SECRET).update(rawBody).digest('hex');
}

async function loginFixture(app: ReturnType<typeof createApp>, email: string, password: string) {
  const res = await app.handleRequest(
    new Request('http://localhost:8787/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
  );
  const json = (await res.json()) as Record<string, unknown>;
  const setCookie = res.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
  return {
    cookie: match ? `${SESSION_COOKIE_NAME}=${match[1]}` : '',
    csrfToken: String(json.csrfToken || ''),
    userId: String((json.user as Record<string, unknown>)?.id || ''),
  };
}

async function apiJson(
  app: ReturnType<typeof createApp>,
  path: string,
  opts: {
    method?: string;
    cookie?: string;
    csrfToken?: string;
    idempotencyKey?: string;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.csrfToken) headers['X-CSRF-Token'] = opts.csrfToken;
  if (opts.idempotencyKey) headers['X-Idempotency-Key'] = opts.idempotencyKey;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await app.handleRequest(
    new Request(`http://localhost:8787${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    })
  );
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

describe('Finding 5: Persistent Payments, Consultations, Support Tickets & Specialist Submissions', () => {
  let db: Database;
  let app: ReturnType<typeof createApp>;
  let sentEmails: Array<{ to: string; subject: string }>;

  const CUST_A_PASS = 'BizCustA!2026';
  const CUST_B_PASS = 'BizCustB!2026';
  const SPEC_PASS = 'BizSpec!2026';
  const ADMIN_PASS = 'BizAdmin!2026';

  let specId: string;

  beforeEach(async () => {
    db = new Database(':memory:');
    ensureSchema(db);
    sentEmails = [];

    const mockEmailAdapter: EmailProviderAdapter = {
      async sendEmail({ to, subject }) {
        sentEmails.push({ to, subject });
        return { ok: true, providerMessageId: `em_${sentEmails.length}` };
      },
    };

    app = createApp({
      db,
      paymentGateway: createSignedTestGateway(),
      emailAdapter: mockEmailAdapter,
    });

    await createUserRecord(db, {
      fullName: 'Biz Customer A',
      email: 'biz-a@example.test',
      password: CUST_A_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'free',
    });
    await createUserRecord(db, {
      fullName: 'Biz Customer B',
      email: 'biz-b@example.test',
      password: CUST_B_PASS,
      role: 'customer',
      region: 'IN',
      plan: 'concierge-30',
    });
    const spec = await createUserRecord(db, {
      fullName: 'Biz Specialist',
      email: 'biz-spec@example.test',
      password: SPEC_PASS,
      role: 'specialist',
      region: 'IN',
      plan: 'pro',
    });
    specId = spec.id;
    await createUserRecord(db, {
      fullName: 'Biz Admin',
      email: 'biz-admin@example.test',
      password: ADMIN_PASS,
      role: 'admin',
      region: 'IN',
      plan: 'pro',
    });
  });

  afterEach(() => {
    db.close();
  });

  test('Unconfigured payment gateway fails safely with 503 and NEVER simulates paid checkout', async () => {
    const unconfiguredApp = createApp({
      db,
      runtimeConfig: readAndValidateRuntimeConfig({}),
      emailAdapter: null,
    });
    const cust = await loginFixture(unconfiguredApp, 'biz-a@example.test', CUST_A_PASS);

    const paidBypass = await apiJson(unconfiguredApp, '/api/billing/plan', {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { planId: 'concierge-60' },
    });
    expect(paidBypass.status).toBe(402);

    const init = await apiJson(unconfiguredApp, '/api/payments/orders', {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { planId: 'pro' },
    });
    expect(init.status).toBe(503);
    expect(init.json.error).toBe('PAYMENT_PROVIDER_NOT_CONFIGURED');

    const failedOrder = init.json.order as Record<string, unknown>;
    expect(failedOrder.status).toBe('failed');

    const userRow = db.query('SELECT plan FROM users WHERE id = ?').get(cust.userId) as {
      plan: string;
    };
    expect(userRow.plan).toBe('free');

    // Notifications when unconfigured email adapter stay in-app & awaiting_provider_config cleanly
    await apiJson(unconfiguredApp, '/api/support/tickets', {
      method: 'POST',
      cookie: cust.cookie,
      csrfToken: cust.csrfToken,
      body: { topic: 'Gateway setup check', message: 'Testing offline outbox delivery state cleanly.' },
    });
    const outbox = listUserOutboxNotifications(db, cust.userId);
    const emailEntry = outbox.find((o) => o.channel === 'email');
    expect(emailEntry?.status).toBe('awaiting_provider_config');
  });

  test('Payments: server-calculated pricing, signature verification, webhook idempotency, failure handling, refunds, and IDOR protection', async () => {
    const custA = await loginFixture(app, 'biz-a@example.test', CUST_A_PASS);
    const custB = await loginFixture(app, 'biz-b@example.test', CUST_B_PASS);
    const admin = await loginFixture(app, 'biz-admin@example.test', ADMIN_PASS);

    // 1. Initiate order attempting to tamper client amountMinor -> server strictly charges 799 INR (79900 paise)
    const init = await apiJson(app, '/api/payments/orders', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      idempotencyKey: 'idem-pay-1',
      body: { planId: 'pro', amountMinor: 100, feeInr: 1, currency: 'USD' },
    });
    expect(init.status).toBe(201);
    const order = init.json.order as Record<string, unknown>;
    expect(order.amountMinor).toBe(79900);
    expect(order.currency).toBe('INR');
    expect(order.status).toBe('pending');
    const providerOrderId = String(order.providerOrderId);

    // Idempotent retry returns exact existing order
    const initReplay = await apiJson(app, '/api/payments/orders', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      idempotencyKey: 'idem-pay-1',
      body: { planId: 'pro' },
    });
    expect(initReplay.status).toBe(200);
    expect((initReplay.json.order as Record<string, unknown>).id).toBe(order.id);

    // 2. Customer B cannot verify or cancel Customer A's payment order (403 IDOR)
    const idorVerify = await apiJson(app, '/api/payments/verify', {
      method: 'POST',
      cookie: custB.cookie,
      csrfToken: custB.csrfToken,
      body: {
        orderId: order.id,
        razorpayOrderId: providerOrderId,
        razorpayPaymentId: 'pay_forged',
        razorpaySignature: signCheckout(providerOrderId, 'pay_forged'),
      },
    });
    expect(idorVerify.status).toBe(403);

    // 3. Invalid checkout signature rejected cleanly -> plan stays 'free'
    const badSig = await apiJson(app, '/api/payments/verify', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: {
        orderId: order.id,
        razorpayOrderId: providerOrderId,
        razorpayPaymentId: 'pay_fake_1',
        razorpaySignature: 'deadbeef0000',
      },
    });
    expect(badSig.status).toBe(400);
    expect(badSig.json.error).toBe('INVALID_PAYMENT_SIGNATURE');

    // 4. Webhook with forged/invalid signature is rejected (401)
    const capPayload = JSON.stringify({
      id: 'evt_cap_001',
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_live_001',
            order_id: providerOrderId,
            method: 'upi',
          },
        },
      },
    });
    const badWebhook = await app.handleRequest(
      new Request('http://localhost:8787/api/payments/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': 'forged_sig',
        },
        body: capPayload,
      })
    );
    expect(badWebhook.status).toBe(401);

    // 5. Valid webhook settles order idempotently and upgrades Customer A to 'pro'
    const goodWebhook = await app.handleRequest(
      new Request('http://localhost:8787/api/payments/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(capPayload),
          'X-Razorpay-Event-Id': 'evt_cap_001',
        },
        body: capPayload,
      })
    );
    expect(goodWebhook.status).toBe(200);

    // Duplicate webhook event replays safely without duplicate side effects
    const dupWebhook = await app.handleRequest(
      new Request('http://localhost:8787/api/payments/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(capPayload),
          'X-Razorpay-Event-Id': 'evt_cap_001',
        },
        body: capPayload,
      })
    );
    expect(dupWebhook.status).toBe(200);
    expect((await dupWebhook.json() as Record<string, unknown>).deduplicated).toBe(true);

    // Verify persistence across workspace reload + outbox email dispatch
    const ws = await apiJson(app, '/api/atelier/workspace', { cookie: custA.cookie });
    const history = ws.json.paymentOrders as Array<Record<string, unknown>>;
    expect(history.length).toBe(1);
    expect(history[0].status).toBe('paid');
    expect(history[0].methodSummary).toBe('Razorpay (UPI)');
    expect(sentEmails.some((e) => e.to === 'biz-a@example.test' && e.subject.includes('Payment Confirmed'))).toBe(true);

    const meRes = await apiJson(app, '/api/auth/me', { cookie: custA.cookie });
    expect((meRes.json.user as Record<string, unknown>).plan).toBe('pro');

    // Customer cannot access Customer A's payment list via Customer B session
    const histB = await apiJson(app, '/api/payments', { cookie: custB.cookie });
    expect((histB.json.orders as unknown[]).length).toBe(0);

    // Customer cannot issue admin refund (403); Admin issues partial refund cleanly
    const custRefund = await apiJson(app, `/api/admin/payments/${order.id}/refund`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { amountMinor: 20000, reason: 'Unauthorized refund attempt' },
    });
    expect(custRefund.status).toBe(403);

    const adminRefund = await apiJson(app, `/api/admin/payments/${order.id}/refund`, {
      method: 'POST',
      cookie: admin.cookie,
      csrfToken: admin.csrfToken,
      body: { amountMinor: 20000, reason: 'Partial credit approved' },
    });
    expect(adminRefund.status).toBe(200);
    expect((adminRefund.json.order as Record<string, unknown>).status).toBe('partially_refunded');

    // 6. Test failed payment webhook cleanly prevents activation
    const order2Res = await apiJson(app, '/api/payments/orders', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { planId: 'concierge-30' },
    });
    const order2 = order2Res.json.order as Record<string, unknown>;
    const failPayload = JSON.stringify({
      id: 'evt_fail_002',
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_fail_002',
            order_id: order2.providerOrderId,
            error_description: 'Insufficient funds in card.',
          },
        },
      },
    });
    const failHook = await app.handleRequest(
      new Request('http://localhost:8787/api/payments/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Razorpay-Signature': signWebhook(failPayload),
          'X-Razorpay-Event-Id': 'evt_fail_002',
        },
        body: failPayload,
      })
    );
    expect(failHook.status).toBe(200);
    expect(((await failHook.json()) as { order: { status: string } }).order.status).toBe('failed');
    const meAfterFail = await apiJson(app, '/api/auth/me', { cookie: custA.cookie });
    expect((meAfterFail.json.user as Record<string, unknown>).plan).toBe('pro');
  });

  test('Consultations: real availability slots, concurrency double-booking guard, paid vs concierge lifecycle, reschedule & cancel', async () => {
    const custA = await loginFixture(app, 'biz-a@example.test', CUST_A_PASS); // 'free' -> paid booking
    const custB = await loginFixture(app, 'biz-b@example.test', CUST_B_PASS); // 'concierge-30' -> covered first booking
    const spec = await loginFixture(app, 'biz-spec@example.test', SPEC_PASS);

    const avail = await apiJson(app, '/api/consultations/availability', { cookie: custB.cookie });
    expect(avail.status).toBe(200);
    const slots = avail.json.slots as Array<{ id: string; status: string }>;
    expect(slots.length).toBeGreaterThanOrEqual(3);

    // 1. Concurrent booking collision on identical slotId: only ONE customer wins, other gets 409 SLOT_UNAVAILABLE / SLOT_CONFLICT
    const targetSlotId = slots[0].id;
    const [raceB, raceA] = await Promise.all([
      apiJson(app, '/api/consultations', {
        method: 'POST',
        cookie: custB.cookie,
        csrfToken: custB.csrfToken,
        body: { serviceId: 'svc-mock', slotId: targetSlotId, feeInr: 0 },
      }),
      apiJson(app, '/api/consultations', {
        method: 'POST',
        cookie: custB.cookie, // same user or concurrent request attempting double claim
        csrfToken: custB.csrfToken,
        body: { serviceId: 'svc-resume', slotId: targetSlotId, feeInr: 0 },
      }),
    ]);

    const statuses = [raceA.status, raceB.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winner = raceA.status === 201 ? raceA.json : raceB.json;
    const bookingB = winner.consultation as Record<string, unknown>;
    expect(bookingB.status).toBe('Requested'); // Never blindly auto-Confirmed

    // 2. Paid consultation booking by Free user (Customer A) starts 'Pending Payment' and settles on HMAC verify
    const paidSlotId = slots[1].id;
    const paidBook = await apiJson(app, '/api/consultations', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { serviceId: 'svc-resume', slotId: paidSlotId, feeInr: 0 }, // Browser feeInr=0 tamper ignored!
    });
    expect(paidBook.status).toBe(201);
    const bookingA = paidBook.json.consultation as Record<string, unknown>;
    const payOrderA = (paidBook.json.payment as Record<string, unknown>).order as Record<
      string,
      unknown
    >;
    expect(bookingA.status).toBe('Pending Payment');
    expect(bookingA.feeInr).toBe(1499); // Server-enforced INR 1499
    expect(payOrderA.amountMinor).toBe(149900);

    // Slot held while Pending Payment -> unavailable to Customer B
    const blockedHold = await apiJson(app, '/api/consultations', {
      method: 'POST',
      cookie: custB.cookie,
      csrfToken: custB.csrfToken,
      body: { serviceId: 'svc-mock', slotId: paidSlotId },
    });
    expect(blockedHold.status).toBe(409);

    // Verify checkout payment -> atomically promotes bookingA to 'Confirmed'
    const pOrdId = String(payOrderA.providerOrderId);
    const pPayId = 'pay_consult_001';
    const verConsultPay = await apiJson(app, '/api/payments/verify', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: {
        orderId: payOrderA.id,
        razorpayOrderId: pOrdId,
        razorpayPaymentId: pPayId,
        razorpaySignature: signCheckout(pOrdId, pPayId),
      },
    });
    expect(verConsultPay.status).toBe(200);

    const wsA = await apiJson(app, '/api/atelier/workspace', { cookie: custA.cookie });
    const consultsA = wsA.json.consultations as Array<Record<string, unknown>>;
    expect(consultsA[0].status).toBe('Confirmed');

    // 3. Reschedule Customer A booking to slot 3 -> frees slot 2 cleanly, moves status to 'Rescheduled'
    const resched = await apiJson(app, `/api/consultations/${bookingA.id}/reschedule`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { newSlotId: slots[2].id },
    });
    expect(resched.status).toBe(200);
    expect((resched.json.consultation as Record<string, unknown>).status).toBe('Rescheduled');
    expect((resched.json.consultation as Record<string, unknown>).slotId).toBe(slots[2].id);

    // 4. Customer B cannot cancel Customer A's consultation (403); Customer A cancels and releases slot 3
    const idorCancel = await apiJson(app, `/api/consultations/${bookingA.id}/cancel`, {
      method: 'POST',
      cookie: custB.cookie,
      csrfToken: custB.csrfToken,
      body: { reason: 'IDOR attempt' },
    });
    expect(idorCancel.status).toBe(403);

    const custCancel = await apiJson(app, `/api/consultations/${bookingA.id}/cancel`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { reason: 'Schedule conflict' },
    });
    expect(custCancel.status).toBe(200);
    expect((custCancel.json.consultation as Record<string, unknown>).status).toBe('Cancelled');

    // Cancelled slot is available again in live availability query
    const availAfter = await apiJson(app, '/api/consultations/availability', { cookie: custA.cookie });
    expect(
      (availAfter.json.slots as Array<{ id: string }>).some((s) => s.id === slots[2].id)
    ).toBe(true);

    // Specialist confirms & completes bookingB
    const specComplete = await apiJson(app, `/api/specialist/consultations/${bookingB.id}`, {
      method: 'PATCH',
      cookie: spec.cookie,
      csrfToken: spec.csrfToken,
      body: { status: 'Completed', notes: 'Delivered mock architecture rubric.' },
    });
    expect(specComplete.status).toBe(200);
    expect((specComplete.json.consultation as Record<string, unknown>).status).toBe('Completed');

    // Customer cannot access Specialist slot creation (403)
    const custCreateSlot = await apiJson(app, '/api/specialist/availability', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: {
        region: 'IN',
        timezone: 'Asia/Kolkata',
        startsAt: '2026-12-28T10:00:00Z',
        endsAt: '2026-12-28T11:00:00Z',
        slotLabel: 'Dec 28 · 15:30 IST',
      },
    });
    expect(custCreateSlot.status).toBe(403);
  });

  test('Support tickets: persistent threads, IDOR isolation, anti-impersonation, internal note confidentiality, and staff resolution', async () => {
    const custA = await loginFixture(app, 'biz-a@example.test', CUST_A_PASS);
    const custB = await loginFixture(app, 'biz-b@example.test', CUST_B_PASS);
    const admin = await loginFixture(app, 'biz-admin@example.test', ADMIN_PASS);

    // 1. Unauthenticated creation rejected (401)
    expect(
      (
        await apiJson(app, '/api/support/tickets', {
          method: 'POST',
          body: { topic: 'Anon', message: 'Unauthenticated check.' },
        })
      ).status
    ).toBe(401);

    // 2. Customer A creates ticket (client tries to spoof status: 'Resolved' -> ignored, forced 'Open')
    const createRes = await apiJson(app, '/api/support/tickets', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: {
        topic: 'Refund timeline query',
        message: 'Need invoice clarification for INR 799 charge.',
        category: 'billing',
        priority: 'high',
        region: 'IN',
        status: 'Resolved',
      },
    });
    expect(createRes.status).toBe(201);
    const ticket = createRes.json.ticket as Record<string, unknown>;
    expect(ticket.status).toBe('Open');
    expect(String(ticket.ticketCode)).toMatch(/^SUP-/);
    expect((ticket.messages as unknown[]).length).toBe(1);

    // 3. Customer B cannot read, reply to, or mutate Customer A's ticket (403)
    expect((await apiJson(app, `/api/support/tickets/${ticket.id}`, { cookie: custB.cookie })).status).toBe(403);
    expect(
      (
        await apiJson(app, `/api/support/tickets/${ticket.id}/messages`, {
          method: 'POST',
          cookie: custB.cookie,
          csrfToken: custB.csrfToken,
          body: { body: 'IDOR reply' },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await apiJson(app, `/api/admin/support/tickets/${ticket.id}`, {
          method: 'PATCH',
          cookie: custA.cookie,
          csrfToken: custA.csrfToken,
          body: { status: 'Closed' },
        })
      ).status
    ).toBe(403);

    // 4. Customer A cannot spoof staff authorRole or post internal staff note (403)
    expect(
      (
        await apiJson(app, `/api/support/tickets/${ticket.id}/messages`, {
          method: 'POST',
          cookie: custA.cookie,
          csrfToken: custA.csrfToken,
          body: { body: 'Spoof note', isInternal: true },
        })
      ).status
    ).toBe(403);
    expect(
      (
        await apiJson(app, `/api/support/tickets/${ticket.id}/messages`, {
          method: 'POST',
          cookie: custA.cookie,
          csrfToken: custA.csrfToken,
          body: { body: 'Impersonate staff', authorRole: 'admin' },
        })
      ).status
    ).toBe(403);

    // 5. Admin posts internal note AND public reply, customer sees ONLY public reply; internal note hidden
    await apiJson(app, `/api/support/tickets/${ticket.id}/messages`, {
      method: 'POST',
      cookie: admin.cookie,
      csrfToken: admin.csrfToken,
      body: { body: 'INTERNAL AUDIT: checked Razorpay settlement logs.', isInternal: true },
    });
    const publicReply = await apiJson(app, `/api/support/tickets/${ticket.id}/messages`, {
      method: 'POST',
      cookie: admin.cookie,
      csrfToken: admin.csrfToken,
      body: { body: 'We have verified your receipt and shared invoice details.' },
    });
    expect(publicReply.status).toBe(201);
    expect((publicReply.json.ticket as { status: string }).status).toBe('Waiting for Customer');

    const custView = await apiJson(app, `/api/support/tickets/${ticket.id}`, { cookie: custA.cookie });
    const custMsgs = (custView.json.ticket as { messages: Array<{ body: string }> }).messages;
    expect(custMsgs.length).toBe(2);
    expect(JSON.stringify(custMsgs)).not.toContain('INTERNAL AUDIT');

    // Customer replies -> ticket automatically flips from 'Waiting for Customer' to 'In Progress'
    const custFollowUp = await apiJson(app, `/api/support/tickets/${ticket.id}/messages`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { body: 'Thank you, confirmed!' },
    });
    expect(custFollowUp.status).toBe(201);
    expect((custFollowUp.json.ticket as { status: string }).status).toBe('In Progress');

    // Admin marks Resolved
    const resolveRes = await apiJson(app, `/api/admin/support/tickets/${ticket.id}`, {
      method: 'PATCH',
      cookie: admin.cookie,
      csrfToken: admin.csrfToken,
      body: { status: 'Resolved', assignedToUserId: specId, resolutionNotes: 'Invoice clarified cleanly.' },
    });
    expect(resolveRes.status).toBe(200);
    expect((resolveRes.json.ticket as { status: string; events: unknown[] }).status).toBe('Resolved');
    expect((resolveRes.json.ticket as { events: unknown[] }).events.length).toBeGreaterThanOrEqual(4);
  });

  test('Specialist submissions: immutable multi-revision persistence, idempotency, attachments, customer delivery approval & revision workflow', async () => {
    const custA = await loginFixture(app, 'biz-a@example.test', CUST_A_PASS);
    const custB = await loginFixture(app, 'biz-b@example.test', CUST_B_PASS);
    const spec = await loginFixture(app, 'biz-spec@example.test', SPEC_PASS);
    const admin = await loginFixture(app, 'biz-admin@example.test', ADMIN_PASS);

    // 1. Customer A creates job, approves accuracy, delegates with explicit consent
    const jobRes = await apiJson(app, '/api/jobs', {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: {
        title: 'Principal Go Engineer',
        company: 'SettlementFlow',
        description: 'Requires Go, Kafka, Kubernetes, PostgreSQL.',
      },
    });
    const jobId = String((jobRes.json.job as { id: string }).id);
    await apiJson(app, `/api/jobs/${jobId}/approve`, {
      method: 'PATCH',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { approved: true },
    });
    await apiJson(app, `/api/jobs/${jobId}/delegate`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      idempotencyKey: 'del-biz-1',
      body: {
        delegationConsent: true,
        consentVersion: DELEGATION_CONSENT_VERSION,
        consentJobId: jobId,
      },
    });

    const taskRow = db.query('SELECT id FROM specialist_tasks WHERE job_id = ?').get(jobId) as {
      id: string;
    };
    await apiJson(app, `/api/admin/tasks/${taskRow.id}/assign`, {
      method: 'PATCH',
      cookie: admin.cookie,
      csrfToken: admin.csrfToken,
      body: { specialistId: specId },
    });

    // 2. Specialist submits Revision #1 with deliverable attachment & idempotency key
    const samplePdfB64 = Buffer.from('%PDF-1.4\nSubmission Proof').toString('base64');
    const sub1 = await apiJson(app, `/api/specialist/tasks/${taskRow.id}/submit`, {
      method: 'POST',
      cookie: spec.cookie,
      csrfToken: spec.csrfToken,
      idempotencyKey: 'sub-idem-1',
      body: {
        portalReference: 'SF-PORTAL-1001',
        submittedContent: 'Tailored resume & cover packet submitted on SettlementFlow careers portal.',
        notes: 'Verified Go & PostgreSQL bullets.',
        hoursToAdd: 1.0,
        attachmentName: 'confirmation_receipt.pdf',
        attachmentBase64: samplePdfB64,
      },
    });
    expect(sub1.status).toBe(200);
    expect((sub1.json.submission as { revisionNumber: number; status: string; attachmentSha256: string }).revisionNumber).toBe(1);
    expect((sub1.json.submission as { attachmentSha256: string }).attachmentSha256.length).toBe(64);

    // Idempotent retry does not create duplicate row or inflate hoursLogged
    const sub1Replay = await apiJson(app, `/api/specialist/tasks/${taskRow.id}/submit`, {
      method: 'POST',
      cookie: spec.cookie,
      csrfToken: spec.csrfToken,
      idempotencyKey: 'sub-idem-1',
      body: {
        portalReference: 'SF-PORTAL-1001',
        hoursToAdd: 1.0,
      },
    });
    expect(sub1Replay.status).toBe(200);
    expect(sub1Replay.json.idempotentReplay).toBe(true);
    const afterReplayCheck = await apiJson(app, `/api/specialist/tasks/${taskRow.id}`, { cookie: spec.cookie });
    // Initial 0.25 prep + 1.0 submission = 1.25 (idempotent replay did not double-add hours)
    expect((afterReplayCheck.json.task as { hoursLogged: number }).hoursLogged).toBe(1.25);

    // Unrelated Customer B cannot inspect or review Customer A's submissions (403)
    expect((await apiJson(app, `/api/jobs/${jobId}/submissions`, { cookie: custB.cookie })).status).toBe(403);
    expect(
      (
        await apiJson(app, `/api/jobs/${jobId}/submission/review`, {
          method: 'POST',
          cookie: custB.cookie,
          csrfToken: custB.csrfToken,
          body: { action: 'approve' },
        })
      ).status
    ).toBe(403);

    // 3. Customer A inspects submissions and requests Revision #2 -> Revision #1 MUST stay in DB history!
    const revReq = await apiJson(app, `/api/jobs/${jobId}/submission/review`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { action: 'request_revision', reviewNotes: 'Please emphasize Kafka partition tuning.' },
    });
    expect(revReq.status).toBe(200);
    expect(revReq.json.taskStatus).toBe('Revision Requested');

    // Specialist submits Revision #2 cleanly
    const sub2 = await apiJson(app, `/api/specialist/tasks/${taskRow.id}/submit`, {
      method: 'POST',
      cookie: spec.cookie,
      csrfToken: spec.csrfToken,
      idempotencyKey: 'sub-idem-2',
      body: {
        portalReference: 'SF-PORTAL-1002-REV2',
        submittedContent: 'Updated cover packet emphasizing Kafka throughput.',
        hoursToAdd: 0.5,
      },
    });
    expect(sub2.status).toBe(200);
    expect((sub2.json.submission as { revisionNumber: number }).revisionNumber).toBe(2);

    // Verify BOTH revisions persist cleanly in customer & specialist history (zero overwrites)
    const historyA = await apiJson(app, `/api/jobs/${jobId}/submissions`, { cookie: custA.cookie });
    const subs = historyA.json.submissions as Array<{ revisionNumber: number; portalReference: string; status: string }>;
    expect(subs.length).toBe(2);
    expect(subs[0].revisionNumber).toBe(2);
    expect(subs[1].revisionNumber).toBe(1);
    expect(subs[1].status).toBe('Revision Requested');

    // Customer approves finalized delivery -> task transitions to Completed
    const approveDel = await apiJson(app, `/api/jobs/${jobId}/submission/review`, {
      method: 'POST',
      cookie: custA.cookie,
      csrfToken: custA.csrfToken,
      body: { action: 'approve', reviewNotes: 'Looks accurate.' },
    });
    expect(approveDel.status).toBe(200);
    expect(approveDel.json.taskStatus).toBe('Completed');

    const specCheck = await apiJson(app, `/api/specialist/tasks/${taskRow.id}`, { cookie: spec.cookie });
    expect((specCheck.json.task as { status: string; hoursLogged: number }).status).toBe('Completed');
    // 0.25 initial + 1.0 Rev 1 + 0.5 Rev 2 = 1.75
    expect((specCheck.json.task as { hoursLogged: number }).hoursLogged).toBe(1.75);
  });

  test('Safe migration preserves legacy consultations, support tickets, and specialist tasks without fabricating payments', () => {
    const legacyDb = new Database(':memory:');
    legacyDb.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer',
        region TEXT NOT NULL DEFAULT 'IN', plan TEXT NOT NULL DEFAULT 'free', created_at TEXT NOT NULL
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
        id TEXT PRIMARY KEY, job_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, assigned_specialist_id TEXT,
        client_name TEXT NOT NULL, role_title TEXT NOT NULL, company TEXT NOT NULL, task_type TEXT NOT NULL,
        sla_window TEXT NOT NULL, specialist_name TEXT NOT NULL, hours_logged REAL NOT NULL DEFAULT 0,
        revision_count INTEGER NOT NULL DEFAULT 1, max_revisions INTEGER NOT NULL DEFAULT 2,
        status TEXT NOT NULL DEFAULT 'Queued' CHECK (status IN ('Queued', 'In Review', 'Completed')),
        checklist_json TEXT NOT NULL, delegation_request_id TEXT, consent_verified INTEGER NOT NULL DEFAULT 0,
        authorization_mode TEXT NOT NULL DEFAULT 'legacy_unverified', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE consultations (
        id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, service_name TEXT NOT NULL,
        specialist_name TEXT NOT NULL, slot_label TEXT NOT NULL, delivery_window TEXT NOT NULL,
        fee_inr INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'Confirmed', created_at TEXT NOT NULL
      );
      CREATE TABLE support_tickets (
        id TEXT PRIMARY KEY, owner_user_id TEXT, region_label TEXT NOT NULL, topic TEXT NOT NULL,
        message TEXT NOT NULL, sla_note TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Submitted', created_at TEXT NOT NULL
      );
      INSERT INTO users VALUES ('u1', 'Old Client', 'old@test.com', 'h', 'customer', 'IN', 'pro', '2025-01-01');
      INSERT INTO jobs VALUES ('j1', 'u1', 'Role', 'Co', 'IN', 'Remote', '', 'Go backend engineer', 'Limited Alignment', 50, '[]', '[]', '', 'Applied', 1, 1, 'v1', '[]', NULL, '', '2025-01-01');
      INSERT INTO specialist_tasks VALUES ('st1', 'j1', 'u1', NULL, 'Old Client', 'Role', 'Co', 'Delegated Application', 'Done', 'Spec', 1, 1, 2, 'Completed', '[]', NULL, 0, 'legacy_unverified', '2025-01-01', '2025-01-02');
      INSERT INTO consultations VALUES ('con1', 'u1', 'Resume Audit', 'Meera', 'Dec 21', '48h', 1499, 'Confirmed', '2025-01-01');
      INSERT INTO support_tickets VALUES ('sup1', 'u1', 'India', 'Legacy Ticket', 'Old body text here.', '4h SLA', 'Submitted', '2025-01-01');
    `);

    ensureSchema(legacyDb);

    // Zero fake payments fabricated for historical consultations
    const payCnt = (legacyDb.query('SELECT COUNT(*) as cnt FROM payment_orders').get() as { cnt: number }).cnt;
    expect(payCnt).toBe(0);

    // Legacy consultation flagged accurately without dropping record
    const conRow = legacyDb.query('SELECT * FROM consultations WHERE id = ?').get('con1') as Record<
      string,
      unknown
    >;
    expect(String(conRow.notes)).toContain('LEGACY PRE-INTEGRATION');
    expect(Number(conRow.fee_minor)).toBe(149900);

    // Legacy support ticket backfilled with ticket_code & thread message
    const ticRow = legacyDb.query('SELECT * FROM support_tickets WHERE id = ?').get('sup1') as Record<
      string,
      unknown
    >;
    expect(String(ticRow.ticket_code)).toMatch(/^SUP-LEG-/);
    const msgs = legacyDb.query('SELECT COUNT(*) as cnt FROM support_ticket_messages WHERE ticket_id = ?').get('sup1') as { cnt: number };
    expect(msgs.cnt).toBe(1);

    // specialist_tasks upgraded to accept new statuses without breaking FK or losing task st1
    const stCheck = legacyDb.query("SELECT sql FROM sqlite_master WHERE type='table' AND name='specialist_tasks'").get() as { sql: string };
    expect(stCheck.sql).toContain('Revision Requested');

    legacyDb.close();
  });
});
