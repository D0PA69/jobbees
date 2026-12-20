import { Database } from 'bun:sqlite';
import {
  calculateServerRegionAmount,
  ConsultationSlotRecord,
  ConsultationStatus,
  MarketRegionCode,
  SERVER_CONSULTATION_SERVICES,
  SERVER_PLAN_CATALOG,
  SubscriptionPlanId,
} from '../shared/business';
import { UserRole } from '../shared/rbac';
import { writeAuditLog } from './authz';
import { enqueueDomainNotification } from './notificationService';
import { createServerPricedPaymentOrder, PaymentGateway } from './paymentService';

export function mapSlotRow(r: Record<string, unknown>): ConsultationSlotRecord {
  return {
    id: String(r.id),
    specialistUserId: r.specialist_user_id ? String(r.specialist_user_id) : null,
    specialistName: String(r.specialist_name),
    specialistTitle: String(r.specialist_title),
    region: String(r.region) as MarketRegionCode,
    timezone: String(r.timezone),
    startsAt: String(r.starts_at),
    endsAt: String(r.ends_at),
    durationMinutes: Number(r.duration_minutes),
    slotLabel: String(r.slot_label),
    status: String(r.status) as ConsultationSlotRecord['status'],
  };
}

export function mapConsultationRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    ownerUserId: String(r.owner_user_id),
    serviceId: r.service_id ? String(r.service_id) : null,
    slotId: r.slot_id ? String(r.slot_id) : null,
    specialistUserId: r.specialist_user_id ? String(r.specialist_user_id) : null,
    serviceName: String(r.service_name),
    specialistName: String(r.specialist_name),
    slotLabel: String(r.slot_label),
    deliveryWindow: String(r.delivery_window),
    timezone: String(r.timezone || 'Asia/Kolkata'),
    startsAt: r.starts_at ? String(r.starts_at) : null,
    endsAt: r.ends_at ? String(r.ends_at) : null,
    durationMinutes: Number(r.duration_minutes || 45),
    feeInr: Number(r.fee_inr || 0),
    currency: String(r.currency || 'INR'),
    feeMinor: Number(r.fee_minor || 0),
    paymentOrderId: r.payment_order_id ? String(r.payment_order_id) : null,
    cancellationReason: r.cancellation_reason ? String(r.cancellation_reason) : null,
    rescheduledFromSlotId: r.rescheduled_from_slot_id ? String(r.rescheduled_from_slot_id) : null,
    notes: r.notes ? String(r.notes) : null,
    status: String(r.status) as ConsultationStatus,
    createdAt: String(r.created_at),
    updatedAt: r.updated_at ? String(r.updated_at) : String(r.created_at),
  };
}

export function listAvailableConsultationSlots(db: Database): ConsultationSlotRecord[] {
  const rows = db
    .query(
      "SELECT * FROM specialist_availability_slots WHERE status = 'available' ORDER BY starts_at ASC"
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapSlotRow);
}

export function createSpecialistSlot(
  db: Database,
  actor: { id: string; fullName: string; role: UserRole },
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const specialistName =
    typeof body.specialistName === 'string' && body.specialistName.trim()
      ? body.specialistName.trim()
      : actor.fullName;
  const specialistTitle =
    typeof body.specialistTitle === 'string' && body.specialistTitle.trim()
      ? body.specialistTitle.trim()
      : 'Career Specialist';
  const region =
    typeof body.region === 'string' && ['IN', 'AE', 'GB', 'SG'].includes(body.region)
      ? (body.region as MarketRegionCode)
      : 'IN';
  const timezone =
    typeof body.timezone === 'string' && body.timezone.trim()
      ? body.timezone.trim()
      : 'Asia/Kolkata';
  const startsAt = typeof body.startsAt === 'string' ? body.startsAt.trim() : '';
  const endsAt = typeof body.endsAt === 'string' ? body.endsAt.trim() : '';
  const slotLabel = typeof body.slotLabel === 'string' ? body.slotLabel.trim() : '';

  const startMs = Date.parse(startsAt);
  const endMs = Date.parse(endsAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || !slotLabel) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Valid ISO startsAt, endsAt (after startsAt), and slotLabel are required.',
      },
    };
  }

  const durationMinutes = Math.round((endMs - startMs) / 60000);
  if (durationMinutes < 15 || durationMinutes > 180) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Slot duration must be between 15 and 180 minutes.',
      },
    };
  }

  const overlap = db
    .query(
      `SELECT id FROM specialist_availability_slots
       WHERE specialist_name = ? AND status IN ('available', 'reserved', 'booked')
         AND NOT (ends_at <= ? OR starts_at >= ?)`
    )
    .get(specialistName, startsAt, endsAt);
  if (overlap) {
    return {
      status: 409,
      body: {
        error: 'SLOT_OVERLAP',
        message: 'Overlapping availability slot already exists for this specialist.',
      },
    };
  }

  const slotId = `slot-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  db.query(
    `INSERT INTO specialist_availability_slots (
      id, specialist_user_id, specialist_name, specialist_title, region, timezone,
      starts_at, ends_at, duration_minutes, slot_label, status, reserved_by_booking_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'available', NULL, ?)`
  ).run(
    slotId,
    actor.id,
    specialistName,
    specialistTitle,
    region,
    timezone,
    new Date(startMs).toISOString(),
    new Date(endMs).toISOString(),
    durationMinutes,
    slotLabel,
    now
  );

  const row = db
    .query('SELECT * FROM specialist_availability_slots WHERE id = ?')
    .get(slotId) as Record<string, unknown>;
  return { status: 201, body: { slot: mapSlotRow(row) } };
}

/**
 * Books a genuine server-verified consultation slot atomically inside a SQLite immediate
 * transaction, preventing double-booking under concurrent requests and enforcing server-computed fees.
 */
export async function bookConsultationAtomically(
  db: Database,
  gateway: PaymentGateway,
  user: { id: string; region: MarketRegionCode; plan: SubscriptionPlanId },
  body: Record<string, unknown>,
  idempotencyKey?: string | null
): Promise<{ status: number; body: Record<string, unknown> }> {
  const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
  const slotId = typeof body.slotId === 'string' ? body.slotId.trim() : '';

  const service = SERVER_CONSULTATION_SERVICES[serviceId];
  if (!service) {
    return {
      status: 422,
      body: { error: 'INVALID_SERVICE', message: 'Select a valid published consultation service.' },
    };
  }
  if (!slotId) {
    return {
      status: 422,
      body: { error: 'SLOT_REQUIRED', message: 'An available consultation slotId is required.' },
    };
  }

  // Server evaluates whether customer plan includes free concierge consultations
  const planMeta = SERVER_PLAN_CATALOG[user.plan] ?? SERVER_PLAN_CATALOG.free;
  const usedCoveredCount = (
    db
      .query(
        `SELECT COUNT(*) as cnt FROM consultations
         WHERE owner_user_id = ? AND fee_minor = 0 AND status NOT IN ('Cancelled', 'Payment Failed')`
      )
      .get(user.id) as { cnt: number }
  ).cnt;
  const coveredByPlan = usedCoveredCount < planMeta.includedConsultations;

  const effectiveInr = coveredByPlan ? 0 : service.baseInr;
  const priced = calculateServerRegionAmount(effectiveInr, user.region);
  const bookingId = `con-${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  let reservedSlot: Record<string, unknown>;
  let initialStatus: ConsultationStatus;

  db.exec('BEGIN IMMEDIATE;');
  try {
    const slotRow = db
      .query('SELECT * FROM specialist_availability_slots WHERE id = ?')
      .get(slotId) as Record<string, unknown> | null;

    if (!slotRow) {
      db.exec('ROLLBACK;');
      return {
        status: 404,
        body: { error: 'SLOT_NOT_FOUND', message: 'Requested availability slot does not exist.' },
      };
    }

    if (String(slotRow.status) !== 'available') {
      db.exec('ROLLBACK;');
      return {
        status: 409,
        body: {
          error: 'SLOT_UNAVAILABLE',
          message: 'This consultation slot is no longer available. Select another open slot.',
        },
      };
    }

    const nextSlotStatus = priced.amountMinor > 0 ? 'reserved' : 'booked';
    const claimResult = db
      .query(
        `UPDATE specialist_availability_slots
         SET status = ?, reserved_by_booking_id = ?, updated_at = ?
         WHERE id = ? AND status = 'available'`
      )
      .run(nextSlotStatus, bookingId, now, slotId);

    if (claimResult.changes !== 1) {
      db.exec('ROLLBACK;');
      return {
        status: 409,
        body: {
          error: 'SLOT_CONFLICT',
          message: 'Concurrent booking claimed this slot; choose another time window.',
        },
      };
    }

    initialStatus = priced.amountMinor > 0 ? 'Pending Payment' : 'Requested';

    db.query(
      `INSERT INTO consultations (
        id, owner_user_id, service_id, slot_id, specialist_user_id, service_name, specialist_name,
        slot_label, delivery_window, timezone, starts_at, ends_at, duration_minutes,
        fee_inr, currency, fee_minor, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      bookingId,
      user.id,
      service.id,
      slotId,
      slotRow.specialist_user_id ? String(slotRow.specialist_user_id) : null,
      service.name,
      String(slotRow.specialist_name),
      String(slotRow.slot_label),
      service.turnaround,
      String(slotRow.timezone),
      String(slotRow.starts_at),
      String(slotRow.ends_at),
      Number(slotRow.duration_minutes || service.durationMinutes),
      effectiveInr,
      priced.currency,
      priced.amountMinor,
      initialStatus,
      now,
      now
    );

    reservedSlot = slotRow;
    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors
    }
    throw err;
  }

  // If paid consultation, create server-priced payment order; roll back slot hold if gateway fails
  let paymentPayload: Record<string, unknown> | null = null;
  if (priced.amountMinor > 0) {
    const payRes = await createServerPricedPaymentOrder(db, gateway, {
      user,
      purposeType: 'consultation_booking',
      purposeRefId: bookingId,
      purposeLabel: `${service.name} (${String(reservedSlot.slot_label)})`,
      baseInr: effectiveInr,
      idempotencyKey: idempotencyKey ? `consult-pay-${idempotencyKey}` : null,
      metadata: { consultationId: bookingId, slotId },
    });

    if (payRes.status >= 400 || !payRes.order) {
      const failIso = new Date().toISOString();
      db.transaction(() => {
        db.query(
          "UPDATE consultations SET status = 'Payment Failed', payment_order_id = ?, updated_at = ? WHERE id = ?"
        ).run(payRes.order?.id ?? null, failIso, bookingId);
        db.query(
          "UPDATE specialist_availability_slots SET status = 'available', reserved_by_booking_id = NULL, updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
        ).run(failIso, slotId, bookingId);
        enqueueDomainNotification(db, {
          ownerUserId: user.id,
          eventType: 'consultation.payment_failed',
          idempotencyKey: `notif-con-fail-${bookingId}`,
          reminderCategory: 'Concierge',
          title: `Consultation Booking Payment Incomplete: ${service.name}`,
          detail: String(payRes.body.message || 'Payment initiation could not complete; slot released.'),
          dueLabel: 'Payment Required',
        });
      })();

      return {
        status: payRes.status,
        body: {
          ...payRes.body,
          consultation: mapConsultationRow(
            db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
              string,
              unknown
            >
          ),
        },
      };
    }

    db.query('UPDATE consultations SET payment_order_id = ?, updated_at = ? WHERE id = ?').run(
      payRes.order.id,
      new Date().toISOString(),
      bookingId
    );
    paymentPayload = payRes.body;
  }

  enqueueDomainNotification(db, {
    ownerUserId: user.id,
    eventType: priced.amountMinor > 0 ? 'consultation.pending_payment' : 'consultation.requested',
    idempotencyKey: `notif-con-req-${bookingId}`,
    reminderCategory: 'Concierge',
    title:
      priced.amountMinor > 0
        ? `Complete Payment to Confirm: ${service.name}`
        : `Consultation Requested: ${service.name}`,
    detail: `${String(reservedSlot.slot_label)} with ${String(reservedSlot.specialist_name)}.`,
    dueLabel: String(reservedSlot.slot_label),
    sendEmail: true,
  });

  writeAuditLog(db, {
    actorUserId: user.id,
    action: 'CONSULTATION_CREATED',
    targetType: 'consultation',
    targetId: bookingId,
    metadata: {
      serviceId,
      slotId,
      status: initialStatus,
      amountMinor: priced.amountMinor,
      currency: priced.currency,
    },
  });

  const savedBooking = db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
    string,
    unknown
  >;
  return {
    status: 201,
    body: {
      consultation: mapConsultationRow(savedBooking),
      ...(paymentPayload ? { payment: paymentPayload } : {}),
    },
  };
}

export function cancelConsultation(
  db: Database,
  actor: { id: string; role: UserRole },
  bookingId: string,
  reason?: string
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Booking not found.' } };

  const ownerId = String(row.owner_user_id);
  const specId = row.specialist_user_id ? String(row.specialist_user_id) : null;
  const isStaffAllowed =
    actor.role === 'admin' || (actor.role === 'specialist' && (!specId || specId === actor.id));
  if (ownerId !== actor.id && !isStaffAllowed) {
    return { status: 403, body: { error: 'FORBIDDEN', message: 'Cannot cancel another user booking.' } };
  }

  const curStatus = String(row.status);
  if (curStatus === 'Completed' || curStatus === 'Cancelled') {
    return {
      status: 409,
      body: { error: 'INVALID_TRANSITION', message: `Booking is already ${curStatus}.` },
    };
  }

  const now = new Date().toISOString();
  const cleanReason = reason?.trim() || 'Cancelled by request';

  db.transaction(() => {
    db.query(
      "UPDATE consultations SET status = 'Cancelled', cancellation_reason = ?, updated_at = ? WHERE id = ?"
    ).run(cleanReason, now, bookingId);

    if (row.slot_id) {
      db.query(
        "UPDATE specialist_availability_slots SET status = 'available', reserved_by_booking_id = NULL, updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
      ).run(now, String(row.slot_id), bookingId);
    }

    enqueueDomainNotification(db, {
      ownerUserId: ownerId,
      eventType: 'consultation.cancelled',
      idempotencyKey: `notif-con-cancel-${bookingId}-${now.slice(0, 19)}`,
      reminderCategory: 'Concierge',
      title: `Consultation Cancelled: ${String(row.service_name)}`,
      detail: `${String(row.slot_label)} cancelled (${cleanReason}).`,
      dueLabel: 'Cancelled',
      sendEmail: true,
    });

    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'CONSULTATION_CANCELLED',
      targetType: 'consultation',
      targetId: bookingId,
      metadata: { reason: cleanReason, previousStatus: curStatus },
    });
  })();

  const updated = db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
    string,
    unknown
  >;
  return { status: 200, body: { consultation: mapConsultationRow(updated) } };
}

export function rescheduleConsultation(
  db: Database,
  actor: { id: string; role: UserRole },
  bookingId: string,
  newSlotId: string
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Booking not found.' } };

  const ownerId = String(row.owner_user_id);
  const specId = row.specialist_user_id ? String(row.specialist_user_id) : null;
  const isStaffAllowed =
    actor.role === 'admin' || (actor.role === 'specialist' && (!specId || specId === actor.id));
  if (ownerId !== actor.id && !isStaffAllowed) {
    return { status: 403, body: { error: 'FORBIDDEN', message: 'Access denied.' } };
  }

  const curStatus = String(row.status);
  if (curStatus === 'Completed' || curStatus === 'Cancelled' || curStatus === 'No-show') {
    return {
      status: 409,
      body: { error: 'INVALID_TRANSITION', message: `Cannot reschedule booking in ${curStatus} state.` },
    };
  }

  const oldSlotId = row.slot_id ? String(row.slot_id) : null;
  if (!newSlotId || newSlotId === oldSlotId) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'Select a different open slotId to reschedule.' },
    };
  }

  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const newSlot = db
      .query('SELECT * FROM specialist_availability_slots WHERE id = ?')
      .get(newSlotId) as Record<string, unknown> | null;
    if (!newSlot) {
      db.exec('ROLLBACK;');
      return { status: 404, body: { error: 'SLOT_NOT_FOUND', message: 'New slot not found.' } };
    }
    if (String(newSlot.status) !== 'available') {
      db.exec('ROLLBACK;');
      return { status: 409, body: { error: 'SLOT_UNAVAILABLE', message: 'Selected new slot is unavailable.' } };
    }

    const nextSlotStatus = curStatus === 'Pending Payment' ? 'reserved' : 'booked';
    const claimed = db
      .query(
        "UPDATE specialist_availability_slots SET status = ?, reserved_by_booking_id = ?, updated_at = ? WHERE id = ? AND status = 'available'"
      )
      .run(nextSlotStatus, bookingId, now, newSlotId);
    if (claimed.changes !== 1) {
      db.exec('ROLLBACK;');
      return { status: 409, body: { error: 'SLOT_CONFLICT', message: 'Selected new slot was just booked.' } };
    }

    if (oldSlotId) {
      db.query(
        "UPDATE specialist_availability_slots SET status = 'available', reserved_by_booking_id = NULL, updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
      ).run(now, oldSlotId, bookingId);
    }

    const nextBookingStatus: ConsultationStatus =
      curStatus === 'Pending Payment' ? 'Pending Payment' : 'Rescheduled';

    db.query(
      `UPDATE consultations
       SET slot_id = ?, specialist_name = ?, slot_label = ?, timezone = ?, starts_at = ?, ends_at = ?,
           rescheduled_from_slot_id = ?, status = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      newSlotId,
      String(newSlot.specialist_name),
      String(newSlot.slot_label),
      String(newSlot.timezone),
      String(newSlot.starts_at),
      String(newSlot.ends_at),
      oldSlotId,
      nextBookingStatus,
      now,
      bookingId
    );

    enqueueDomainNotification(db, {
      ownerUserId: ownerId,
      eventType: 'consultation.rescheduled',
      idempotencyKey: `notif-con-resched-${bookingId}-${newSlotId}`,
      reminderCategory: 'Concierge',
      title: `Consultation Rescheduled: ${String(row.service_name)}`,
      detail: `New window: ${String(newSlot.slot_label)} with ${String(newSlot.specialist_name)}.`,
      dueLabel: String(newSlot.slot_label),
      sendEmail: true,
    });

    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'CONSULTATION_RESCHEDULED',
      targetType: 'consultation',
      targetId: bookingId,
      metadata: { oldSlotId, newSlotId, nextBookingStatus },
    });

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors
    }
    throw err;
  }

  const updated = db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
    string,
    unknown
  >;
  return { status: 200, body: { consultation: mapConsultationRow(updated) } };
}

export function specialistUpdateConsultation(
  db: Database,
  actor: { id: string; role: UserRole },
  bookingId: string,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Booking not found.' } };

  const targetStatus = typeof body.status === 'string' ? body.status : '';
  const allowed: ConsultationStatus[] = ['Confirmed', 'Completed', 'No-show', 'Cancelled'];
  if (!allowed.includes(targetStatus as ConsultationStatus)) {
    return {
      status: 422,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Staff status update must be Confirmed, Completed, No-show, or Cancelled.',
      },
    };
  }

  if (targetStatus === 'Confirmed' && Number(row.fee_minor || 0) > 0 && row.payment_order_id) {
    const pay = db
      .query('SELECT status FROM payment_orders WHERE id = ?')
      .get(String(row.payment_order_id)) as { status: string } | null;
    if (!pay || pay.status !== 'paid') {
      return {
        status: 409,
        body: {
          error: 'PAYMENT_REQUIRED',
          message: 'Paid consultation cannot be marked Confirmed until payment order settles.',
        },
      };
    }
  }

  const notes = typeof body.notes === 'string' ? body.notes.trim() : null;
  const now = new Date().toISOString();

  db.transaction(() => {
    db.query(
      'UPDATE consultations SET status = ?, notes = COALESCE(?, notes), updated_at = ? WHERE id = ?'
    ).run(targetStatus, notes, now, bookingId);

    if (targetStatus === 'Cancelled' && row.slot_id) {
      db.query(
        "UPDATE specialist_availability_slots SET status = 'available', reserved_by_booking_id = NULL, updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
      ).run(now, String(row.slot_id), bookingId);
    } else if (targetStatus === 'Confirmed' && row.slot_id) {
      db.query(
        "UPDATE specialist_availability_slots SET status = 'booked', updated_at = ? WHERE id = ? AND reserved_by_booking_id = ?"
      ).run(now, String(row.slot_id), bookingId);
    }

    enqueueDomainNotification(db, {
      ownerUserId: String(row.owner_user_id),
      eventType: `consultation.${targetStatus.toLowerCase()}`,
      idempotencyKey: `notif-con-status-${bookingId}-${targetStatus}-${now.slice(0, 19)}`,
      reminderCategory: 'Concierge',
      title: `Consultation ${targetStatus}: ${String(row.service_name)}`,
      detail: notes ? `${String(row.slot_label)} — ${notes}` : String(row.slot_label),
      dueLabel: targetStatus,
      sendEmail: true,
    });

    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'CONSULTATION_STATUS_UPDATED',
      targetType: 'consultation',
      targetId: bookingId,
      metadata: { targetStatus, notes },
    });
  })();

  const updated = db.query('SELECT * FROM consultations WHERE id = ?').get(bookingId) as Record<
    string,
    unknown
  >;
  return { status: 200, body: { consultation: mapConsultationRow(updated) } };
}
