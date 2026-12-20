import { Database } from 'bun:sqlite';
import {
  MarketRegionCode,
  SupportTicketCategory,
  SupportTicketEventRecord,
  SupportTicketMessageRecord,
  SupportTicketPriority,
  SupportTicketStatus,
} from '../shared/business';
import { hasPermission, UserRole } from '../shared/rbac';
import { REGION_SUPPORT_META } from '../src/data/seedState';
import { writeAuditLog } from './authz';
import { enqueueDomainNotification } from './notificationService';

const VALID_CATEGORIES: readonly SupportTicketCategory[] = [
  'general',
  'billing',
  'consultation',
  'delegation',
  'resume',
  'technical',
];
const VALID_PRIORITIES: readonly SupportTicketPriority[] = ['low', 'normal', 'high', 'urgent'];
const VALID_STAFF_STATUSES: readonly SupportTicketStatus[] = [
  'Open',
  'Assigned',
  'In Progress',
  'Waiting for Customer',
  'Resolved',
  'Closed',
];

function mapTicketMessageRow(r: Record<string, unknown>): SupportTicketMessageRecord {
  return {
    id: String(r.id),
    ticketId: String(r.ticket_id),
    authorUserId: r.author_user_id ? String(r.author_user_id) : null,
    authorName: String(r.author_name),
    authorRole: String(r.author_role),
    body: String(r.body),
    isInternal: Boolean(r.is_internal),
    createdAt: String(r.created_at),
  };
}

function mapTicketEventRow(r: Record<string, unknown>): SupportTicketEventRecord {
  return {
    id: String(r.id),
    ticketId: String(r.ticket_id),
    actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
    actorRole: String(r.actor_role),
    eventType: String(r.event_type),
    previousStatus: r.previous_status ? String(r.previous_status) : null,
    nextStatus: String(r.next_status),
    note: r.note ? String(r.note) : null,
    createdAt: String(r.created_at),
  };
}

export function mapSupportTicketWithThread(
  db: Database,
  r: Record<string, unknown>,
  includeInternalMessages = false
) {
  const ticketId = String(r.id);
  const msgRows = (
    db
      .query(
        includeInternalMessages
          ? 'SELECT * FROM support_ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC'
          : 'SELECT * FROM support_ticket_messages WHERE ticket_id = ? AND is_internal = 0 ORDER BY created_at ASC'
      )
      .all(ticketId) as Record<string, unknown>[]
  ).map(mapTicketMessageRow);

  const eventRows = (
    db
      .query('SELECT * FROM support_ticket_events WHERE ticket_id = ? ORDER BY created_at DESC')
      .all(ticketId) as Record<string, unknown>[]
  ).map(mapTicketEventRow);

  return {
    id: ticketId,
    ticketCode: r.ticket_code ? String(r.ticket_code) : `SUP-${ticketId.slice(-6).toUpperCase()}`,
    ownerUserId: r.owner_user_id ? String(r.owner_user_id) : null,
    requesterEmail: r.requester_email ? String(r.requester_email) : null,
    regionLabel: String(r.region_label),
    category: (r.category ? String(r.category) : 'general') as SupportTicketCategory,
    priority: (r.priority ? String(r.priority) : 'normal') as SupportTicketPriority,
    topic: String(r.topic),
    message: String(r.message),
    slaNote: String(r.sla_note),
    status: String(r.status) as SupportTicketStatus,
    assignedToUserId: r.assigned_to_user_id ? String(r.assigned_to_user_id) : null,
    resolutionNotes: r.resolution_notes ? String(r.resolution_notes) : null,
    createdAt: String(r.created_at).slice(0, 10),
    updatedAt: r.updated_at ? String(r.updated_at) : String(r.created_at),
    messages: msgRows,
    events: eventRows,
  };
}

export function createSupportTicketRecord(
  db: Database,
  user: { id: string; fullName: string; role: UserRole },
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const rawCategory = typeof body.category === 'string' ? body.category.trim().toLowerCase() : 'general';
  const rawPriority = typeof body.priority === 'string' ? body.priority.trim().toLowerCase() : 'normal';
  const rawRegion = typeof body.region === 'string' ? body.region.trim() : 'IN';

  if (!topic || topic.length < 3 || message.length < 8) {
    return {
      status: 400,
      body: {
        error: 'VALIDATION_ERROR',
        message: 'Ticket subject (>= 3 chars) and message (>= 8 chars) are required.',
      },
    };
  }

  if (!VALID_CATEGORIES.includes(rawCategory as SupportTicketCategory)) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'Invalid support category specified.' },
    };
  }
  if (!VALID_PRIORITIES.includes(rawPriority as SupportTicketPriority)) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'Invalid support priority specified.' },
    };
  }

  const reg: MarketRegionCode = (['IN', 'AE', 'GB', 'SG'] as const).includes(
    rawRegion as MarketRegionCode
  )
    ? (rawRegion as MarketRegionCode)
    : 'IN';
  const meta = REGION_SUPPORT_META[reg];
  const ticketId = `sup-${crypto.randomUUID()}`;
  const ticketCode = `SUP-${new Date().getUTCFullYear()}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const slaNote = `Expected response: ${meta.sla} (${meta.timezone})`;
  const now = new Date().toISOString();

  db.transaction(() => {
    // Initial status forced strictly to 'Open' regardless of client fields
    db.query(
      `INSERT INTO support_tickets (
        id, ticket_code, owner_user_id, region_label, category, priority, topic, message,
        sla_note, status, assigned_to_user_id, resolution_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Open', NULL, NULL, ?, ?)`
    ).run(
      ticketId,
      ticketCode,
      user.id,
      meta.label,
      rawCategory,
      rawPriority,
      topic,
      message,
      slaNote,
      now,
      now
    );

    db.query(
      `INSERT INTO support_ticket_messages (
        id, ticket_id, author_user_id, author_name, author_role, body, is_internal, created_at
      ) VALUES (?, ?, ?, ?, 'customer', ?, 0, ?)`
    ).run(`tmsg-${crypto.randomUUID()}`, ticketId, user.id, user.fullName, message, now);

    db.query(
      `INSERT INTO support_ticket_events (
        id, ticket_id, actor_user_id, actor_role, event_type, previous_status, next_status, note, created_at
      ) VALUES (?, ?, ?, ?, 'TICKET_CREATED', NULL, 'Open', ?, ?)`
    ).run(
      `tevt-${crypto.randomUUID()}`,
      ticketId,
      user.id,
      user.role,
      `Priority: ${rawPriority} · Category: ${rawCategory}`,
      now
    );

    enqueueDomainNotification(db, {
      ownerUserId: user.id,
      eventType: 'ticket.created',
      idempotencyKey: `notif-ticket-created-${ticketId}`,
      reminderCategory: 'Concierge',
      title: `Support Ticket Opened (${ticketCode})`,
      detail: `${topic} routed to ${meta.label}.`,
      dueLabel: 'Open',
      sendEmail: true,
    });

    writeAuditLog(db, {
      actorUserId: user.id,
      action: 'SUPPORT_TICKET_CREATED',
      targetType: 'support_ticket',
      targetId: ticketId,
      metadata: { ticketCode, category: rawCategory, priority: rawPriority, region: reg },
    });
  })();

  const saved = db.query('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as Record<
    string,
    unknown
  >;
  return {
    status: 201,
    body: { ticket: mapSupportTicketWithThread(db, saved, false) },
  };
}

export function listSupportTicketsForUser(db: Database, userId: string) {
  const rows = db
    .query('SELECT * FROM support_tickets WHERE owner_user_id = ? ORDER BY updated_at DESC, created_at DESC')
    .all(userId) as Record<string, unknown>[];
  return rows.map((r) => mapSupportTicketWithThread(db, r, false));
}

export function getAuthorizedTicketById(
  db: Database,
  actor: { id: string; role: UserRole },
  ticketId: string
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Support ticket not found.' } };

  const isStaff = hasPermission(actor.role, 'support:tickets:manage');
  if (String(row.owner_user_id || '') !== actor.id && !isStaff) {
    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'IDOR_TICKET_ACCESS_DENIED',
      targetType: 'support_ticket',
      targetId: ticketId,
    });
    return { status: 403, body: { error: 'FORBIDDEN', message: 'You cannot view another customer ticket.' } };
  }

  return { status: 200, body: { ticket: mapSupportTicketWithThread(db, row, isStaff) } };
}

export function appendSupportTicketMessage(
  db: Database,
  actor: { id: string; fullName: string; role: UserRole },
  ticketId: string,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Support ticket not found.' } };

  const isStaff = hasPermission(actor.role, 'support:tickets:manage');
  const isOwner = String(row.owner_user_id || '') === actor.id;
  if (!isOwner && !isStaff) {
    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'IDOR_TICKET_REPLY_DENIED',
      targetType: 'support_ticket',
      targetId: ticketId,
    });
    return { status: 403, body: { error: 'FORBIDDEN', message: 'Access denied.' } };
  }

  // Reject client impersonation or unauthorized internal notes
  const requestedInternal = Boolean(body.isInternal);
  if (requestedInternal && !isStaff) {
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'Customers cannot post internal support notes.' },
    };
  }
  if (typeof body.authorRole === 'string' && !isStaff && body.authorRole !== 'customer') {
    return {
      status: 403,
      body: { error: 'FORBIDDEN', message: 'Cannot impersonate support staff roles.' },
    };
  }

  const msgBody = typeof body.body === 'string' ? body.body.trim() : '';
  if (msgBody.length < 2) {
    return {
      status: 422,
      body: { error: 'VALIDATION_ERROR', message: 'Reply message must be at least 2 characters.' },
    };
  }

  const curStatus = String(row.status);
  if (curStatus === 'Closed' && !isStaff) {
    return {
      status: 409,
      body: { error: 'TICKET_CLOSED', message: 'Ticket is closed; open a new ticket for follow-up.' },
    };
  }

  const now = new Date().toISOString();
  const effectiveAuthorRole = isStaff ? actor.role : 'customer';
  let nextStatus = curStatus;

  if (!requestedInternal) {
    if (isStaff && (curStatus === 'Open' || curStatus === 'Assigned' || curStatus === 'In Progress')) {
      nextStatus = 'Waiting for Customer';
    } else if (!isStaff && curStatus === 'Waiting for Customer') {
      nextStatus = 'In Progress';
    }
  }

  db.transaction(() => {
    db.query(
      `INSERT INTO support_ticket_messages (
        id, ticket_id, author_user_id, author_name, author_role, body, is_internal, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      `tmsg-${crypto.randomUUID()}`,
      ticketId,
      actor.id,
      actor.fullName,
      effectiveAuthorRole,
      msgBody,
      requestedInternal ? 1 : 0,
      now
    );

    if (nextStatus !== curStatus) {
      db.query('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run(
        nextStatus,
        now,
        ticketId
      );
      db.query(
        `INSERT INTO support_ticket_events (
          id, ticket_id, actor_user_id, actor_role, event_type, previous_status, next_status, note, created_at
        ) VALUES (?, ?, ?, ?, 'STATUS_UPDATED_ON_REPLY', ?, ?, ?, ?)`
      ).run(
        `tevt-${crypto.randomUUID()}`,
        ticketId,
        actor.id,
        actor.role,
        curStatus,
        nextStatus,
        requestedInternal ? 'Internal note added' : 'Reply added to thread',
        now
      );
    } else {
      db.query('UPDATE support_tickets SET updated_at = ? WHERE id = ?').run(now, ticketId);
    }

    if (isStaff && !requestedInternal && row.owner_user_id) {
      enqueueDomainNotification(db, {
        ownerUserId: String(row.owner_user_id),
        eventType: 'ticket.updated',
        idempotencyKey: `notif-ticket-reply-${ticketId}-${now}`,
        reminderCategory: 'Concierge',
        title: `Support Reply on ${String(row.ticket_code || ticketId)}`,
        detail: `${actor.fullName} responded: "${msgBody.slice(0, 120)}"`,
        dueLabel: nextStatus,
        sendEmail: true,
      });
    }

    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'SUPPORT_TICKET_MESSAGE_POSTED',
      targetType: 'support_ticket',
      targetId: ticketId,
      metadata: { authorRole: effectiveAuthorRole, isInternal: requestedInternal, nextStatus },
    });
  })();

  const updated = db.query('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as Record<
    string,
    unknown
  >;
  return { status: 201, body: { ticket: mapSupportTicketWithThread(db, updated, isStaff) } };
}

export function listAllSupportTicketsForStaff(db: Database) {
  const rows = db
    .query('SELECT * FROM support_tickets ORDER BY updated_at DESC, created_at DESC LIMIT 100')
    .all() as Record<string, unknown>[];
  return rows.map((r) => mapSupportTicketWithThread(db, r, true));
}

export function updateSupportTicketAdmin(
  db: Database,
  actor: { id: string; fullName: string; role: UserRole },
  ticketId: string,
  body: Record<string, unknown>
): { status: number; body: Record<string, unknown> } {
  const row = db.query('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as Record<
    string,
    unknown
  > | null;
  if (!row) return { status: 404, body: { error: 'NOT_FOUND', message: 'Support ticket not found.' } };

  const curStatus = String(row.status);
  const nextStatus =
    typeof body.status === 'string' && VALID_STAFF_STATUSES.includes(body.status as SupportTicketStatus)
      ? (body.status as SupportTicketStatus)
      : (curStatus as SupportTicketStatus);

  if (typeof body.status === 'string' && !VALID_STAFF_STATUSES.includes(body.status as SupportTicketStatus)) {
    return { status: 422, body: { error: 'VALIDATION_ERROR', message: 'Invalid support ticket status.' } };
  }

  let nextAssignee = row.assigned_to_user_id ? String(row.assigned_to_user_id) : null;
  if ('assignedToUserId' in body) {
    if (body.assignedToUserId === null || body.assignedToUserId === '') {
      nextAssignee = null;
    } else if (typeof body.assignedToUserId === 'string') {
      const targetUser = db
        .query("SELECT id FROM users WHERE id = ? AND role IN ('specialist', 'admin')")
        .get(body.assignedToUserId) as { id: string } | null;
      if (!targetUser) {
        return {
          status: 422,
          body: { error: 'VALIDATION_ERROR', message: 'Assignee must hold Specialist or Admin role.' },
        };
      }
      nextAssignee = targetUser.id;
    }
  }

  const nextResolution =
    typeof body.resolutionNotes === 'string'
      ? body.resolutionNotes.trim()
      : row.resolution_notes
      ? String(row.resolution_notes)
      : null;
  const now = new Date().toISOString();

  db.transaction(() => {
    db.query(
      `UPDATE support_tickets
       SET status = ?, assigned_to_user_id = ?, resolution_notes = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextStatus, nextAssignee, nextResolution, now, ticketId);

    db.query(
      `INSERT INTO support_ticket_events (
        id, ticket_id, actor_user_id, actor_role, event_type, previous_status, next_status, note, created_at
      ) VALUES (?, ?, ?, ?, 'STAFF_TICKET_UPDATED', ?, ?, ?, ?)`
    ).run(
      `tevt-${crypto.randomUUID()}`,
      ticketId,
      actor.id,
      actor.role,
      curStatus,
      nextStatus,
      nextResolution || `Updated by ${actor.fullName}`,
      now
    );

    if (row.owner_user_id && nextStatus !== curStatus) {
      enqueueDomainNotification(db, {
        ownerUserId: String(row.owner_user_id),
        eventType: 'ticket.status_changed',
        idempotencyKey: `notif-ticket-status-${ticketId}-${nextStatus}-${now.slice(0, 19)}`,
        reminderCategory: 'Concierge',
        title: `Ticket ${String(row.ticket_code || ticketId)} is now ${nextStatus}`,
        detail: nextResolution || String(row.topic),
        dueLabel: nextStatus,
        sendEmail: true,
      });
    }

    writeAuditLog(db, {
      actorUserId: actor.id,
      action: 'SUPPORT_TICKET_UPDATED_BY_STAFF',
      targetType: 'support_ticket',
      targetId: ticketId,
      metadata: { previousStatus: curStatus, nextStatus, assignedToUserId: nextAssignee },
    });
  })();

  const updated = db.query('SELECT * FROM support_tickets WHERE id = ?').get(ticketId) as Record<
    string,
    unknown
  >;
  return { status: 200, body: { ticket: mapSupportTicketWithThread(db, updated, true) } };
}
