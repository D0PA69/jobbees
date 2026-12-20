import { Database } from 'bun:sqlite';
import { writeAuditLog } from './authz';

export interface BusinessMigrationAuditResult {
  migratedColumns: string[];
  rebuiltSpecialistTasksCheck: boolean;
  seededAvailabilitySlots: number;
  flaggedLegacyConsultations: number;
  migratedSupportTickets: number;
  flaggedLegacySubmissions: number;
}

const DEFAULT_AVAILABILITY_SEEDS = [
  {
    id: 'slot-in-meera-1',
    specialistName: 'Meera Krishnan',
    specialistTitle: 'Principal Career Specialist',
    region: 'IN',
    timezone: 'Asia/Kolkata',
    startsAt: '2026-12-22T13:30:00.000Z', // 19:00 IST
    endsAt: '2026-12-22T14:15:00.000Z',
    durationMinutes: 45,
    slotLabel: 'Dec 22, 2026 · 19:00 IST / 16:30 GST (45m)',
  },
  {
    id: 'slot-sg-rohan-1',
    specialistName: 'Rohan Deshmukh',
    specialistTitle: 'Staff Engineering Advisor',
    region: 'SG',
    timezone: 'Asia/Singapore',
    startsAt: '2026-12-23T05:00:00.000Z', // 10:30 IST / 13:00 SGT
    endsAt: '2026-12-23T06:00:00.000Z',
    durationMinutes: 60,
    slotLabel: 'Dec 23, 2026 · 10:30 IST / 13:00 SGT (60m)',
  },
  {
    id: 'slot-gb-ananya-1',
    specialistName: 'Ananya Sen',
    specialistTitle: 'Senior Product & Leadership Coach',
    region: 'GB',
    timezone: 'Europe/London',
    startsAt: '2026-12-24T14:30:00.000Z', // 20:00 IST / 14:30 GMT
    endsAt: '2026-12-24T15:15:00.000Z',
    durationMinutes: 45,
    slotLabel: 'Dec 24, 2026 · 20:00 IST / 14:30 GMT (45m)',
  },
  {
    id: 'slot-ae-vikram-1',
    specialistName: 'Vikram Nair',
    specialistTitle: 'Compensation & Career Strategist',
    region: 'AE',
    timezone: 'Asia/Dubai',
    startsAt: '2026-12-26T11:30:00.000Z', // 17:00 IST / 15:30 GST
    endsAt: '2026-12-26T12:15:00.000Z',
    durationMinutes: 45,
    slotLabel: 'Dec 26, 2026 · 17:00 IST / 15:30 GST (45m)',
  },
] as const;

export function runBusinessMigrationAudit(db: Database): BusinessMigrationAuditResult {
  const migratedColumns: string[] = [];
  let rebuiltSpecialistTasksCheck = false;

  // 1. Safely expand consultations columns on pre-existing databases
  const consultCols = (
    db.query('PRAGMA table_info(consultations)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  const consultAdditions: Array<[string, string]> = [
    ['service_id', 'TEXT'],
    ['slot_id', 'TEXT'],
    ['specialist_user_id', 'TEXT'],
    ['timezone', "TEXT NOT NULL DEFAULT 'Asia/Kolkata'"],
    ['starts_at', 'TEXT'],
    ['ends_at', 'TEXT'],
    ['duration_minutes', 'INTEGER NOT NULL DEFAULT 45'],
    ['currency', "TEXT NOT NULL DEFAULT 'INR'"],
    ['fee_minor', 'INTEGER NOT NULL DEFAULT 0'],
    ['payment_order_id', 'TEXT'],
    ['cancellation_reason', 'TEXT'],
    ['rescheduled_from_slot_id', 'TEXT'],
    ['notes', 'TEXT'],
    ['updated_at', 'TEXT'],
  ];
  for (const [col, def] of consultAdditions) {
    if (!consultCols.includes(col)) {
      db.exec(`ALTER TABLE consultations ADD COLUMN ${col} ${def};`);
      migratedColumns.push(`consultations.${col}`);
    }
  }

  // 2. Safely expand support_tickets columns on pre-existing databases
  const ticketCols = (
    db.query('PRAGMA table_info(support_tickets)').all() as Array<{ name: string }>
  ).map((c) => c.name);
  const ticketAdditions: Array<[string, string]> = [
    ['ticket_code', 'TEXT'],
    ['category', "TEXT NOT NULL DEFAULT 'general'"],
    ['priority', "TEXT NOT NULL DEFAULT 'normal'"],
    ['assigned_to_user_id', 'TEXT'],
    ['resolution_notes', 'TEXT'],
    ['updated_at', 'TEXT'],
  ];
  for (const [col, def] of ticketAdditions) {
    if (!ticketCols.includes(col)) {
      db.exec(`ALTER TABLE support_tickets ADD COLUMN ${col} ${def};`);
      migratedColumns.push(`support_tickets.${col}`);
    }
  }

  // 3. Upgrade specialist_tasks status CHECK constraint cleanly if using old narrow constraint
  const specSqlRow = db
    .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'specialist_tasks'")
    .get() as { sql: string } | null;

  if (specSqlRow && !specSqlRow.sql.includes("'Revision Requested'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        CREATE TABLE specialist_tasks_migrated (
          id TEXT PRIMARY KEY,
          job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
          owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          assigned_specialist_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          client_name TEXT NOT NULL,
          role_title TEXT NOT NULL,
          company TEXT NOT NULL,
          task_type TEXT NOT NULL,
          sla_window TEXT NOT NULL,
          specialist_name TEXT NOT NULL,
          hours_logged REAL NOT NULL DEFAULT 0,
          revision_count INTEGER NOT NULL DEFAULT 1,
          max_revisions INTEGER NOT NULL DEFAULT 2,
          status TEXT NOT NULL DEFAULT 'Queued' CHECK (status IN ('Queued', 'Assigned', 'In Review', 'In Progress', 'Submitted', 'Under Review', 'Revision Requested', 'Approved', 'Completed', 'Rejected')),
          checklist_json TEXT NOT NULL,
          delegation_request_id TEXT,
          consent_verified INTEGER NOT NULL DEFAULT 0,
          authorization_mode TEXT NOT NULL DEFAULT 'legacy_unverified' CHECK (authorization_mode IN ('customer_consent', 'admin_override', 'legacy_unverified')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO specialist_tasks_migrated
        SELECT id, job_id, owner_user_id, assigned_specialist_id, client_name, role_title,
               company, task_type, sla_window, specialist_name, hours_logged, revision_count,
               max_revisions, status, checklist_json, delegation_request_id, consent_verified,
               authorization_mode, created_at, updated_at
        FROM specialist_tasks;
        DROP TABLE specialist_tasks;
        ALTER TABLE specialist_tasks_migrated RENAME TO specialist_tasks;
        CREATE INDEX IF NOT EXISTS idx_specialist_tasks_owner ON specialist_tasks(owner_user_id);
        CREATE INDEX IF NOT EXISTS idx_specialist_tasks_assignee ON specialist_tasks(assigned_specialist_id);
      `);
      db.exec('COMMIT;');
      rebuiltSpecialistTasksCheck = true;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  // 4. Preserve historical consultations without fabricating payment_orders
  let flaggedLegacyConsultations = 0;
  const legacyConsults = db
    .query('SELECT id, fee_inr, created_at, updated_at, notes FROM consultations')
    .all() as Array<{
    id: string;
    fee_inr: number;
    created_at: string;
    updated_at: string | null;
    notes: string | null;
  }>;
  for (const c of legacyConsults) {
    if (!c.updated_at && !c.notes) {
      db.query(
        `UPDATE consultations
         SET fee_minor = ?, updated_at = ?, notes = '[LEGACY PRE-INTEGRATION BOOKING — NO GATEWAY RECEIPT]'
         WHERE id = ?`
      ).run(Math.max(0, Number(c.fee_inr || 0)) * 100, c.created_at, c.id);
      flaggedLegacyConsultations += 1;
    }
  }

  // 5. Backfill legacy support_tickets with codes + initial message thread + event without altering history
  let migratedSupportTickets = 0;
  const tickets = db
    .query('SELECT * FROM support_tickets')
    .all() as Array<Record<string, unknown>>;
  for (const t of tickets) {
    const id = String(t.id);
    if (!t.ticket_code) {
      const code = `SUP-LEG-${id.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase()}`;
      db.query(
        `UPDATE support_tickets
         SET ticket_code = ?, updated_at = COALESCE(updated_at, created_at)
         WHERE id = ?`
      ).run(code, id);

      const msgExists = db
        .query('SELECT COUNT(*) as cnt FROM support_ticket_messages WHERE ticket_id = ?')
        .get(id) as { cnt: number };
      if (msgExists.cnt === 0) {
        db.query(
          `INSERT INTO support_ticket_messages (id, ticket_id, author_user_id, author_name, author_role, body, is_internal, created_at)
           VALUES (?, ?, ?, 'Customer (Migrated)', 'customer', ?, 0, ?)`
        ).run(
          `tmsg-mig-${id.slice(-8)}`,
          id,
          t.owner_user_id ? String(t.owner_user_id) : null,
          String(t.message || ''),
          String(t.created_at)
        );
      }

      const evtExists = db
        .query('SELECT COUNT(*) as cnt FROM support_ticket_events WHERE ticket_id = ?')
        .get(id) as { cnt: number };
      if (evtExists.cnt === 0) {
        db.query(
          `INSERT INTO support_ticket_events (id, ticket_id, actor_user_id, actor_role, event_type, previous_status, next_status, note, created_at)
           VALUES (?, ?, NULL, 'system', 'LEGACY_TICKET_MIGRATED', NULL, ?, 'Historical ticket preserved during schema upgrade.', ?)`
        ).run(`tevt-mig-${id.slice(-8)}`, id, String(t.status || 'Open'), String(t.created_at));
      }

      migratedSupportTickets += 1;
    }
  }

  // 6. Flag completed legacy specialist tasks lacking persistent specialist_submissions rows
  let flaggedLegacySubmissions = 0;
  const legacySpecTasks = db
    .query(
      `SELECT st.id, st.job_id, st.updated_at
       FROM specialist_tasks st
       WHERE st.status = 'Completed'
         AND NOT EXISTS (SELECT 1 FROM specialist_submissions ss WHERE ss.task_id = st.id)`
    )
    .all() as Array<{ id: string; job_id: string; updated_at: string }>;
  for (const lst of legacySpecTasks) {
    const evtExists = db
      .query(
        `SELECT COUNT(*) as cnt FROM specialist_task_events
         WHERE task_id = ? AND event_type = 'LEGACY_SUBMISSION_PRESERVED'`
      )
      .get(lst.id) as { cnt: number };
    if (evtExists.cnt === 0) {
      db.query(
        `INSERT INTO specialist_task_events (
          id, task_id, submission_id, actor_user_id, actor_role, event_type,
          previous_status, next_status, note, created_at
        ) VALUES (?, ?, NULL, 'system', 'system', 'LEGACY_SUBMISSION_PRESERVED', 'Completed', 'Completed', 'Legacy completion preserved prior to persistent specialist_submissions tracking.', ?)`
      ).run(`stevt-mig-${lst.id.slice(-8)}`, lst.id, lst.updated_at);
      flaggedLegacySubmissions += 1;
    }
  }

  // 7. Seed genuine open consultation slots when empty so live booking reads DB slots
  let seededAvailabilitySlots = 0;
  const slotCount = (
    db.query('SELECT COUNT(*) as cnt FROM specialist_availability_slots').get() as { cnt: number }
  ).cnt;
  if (slotCount === 0) {
    const now = new Date().toISOString();
    for (const s of DEFAULT_AVAILABILITY_SEEDS) {
      db.query(
        `INSERT INTO specialist_availability_slots (
          id, specialist_user_id, specialist_name, specialist_title, region, timezone,
          starts_at, ends_at, duration_minutes, slot_label, status, reserved_by_booking_id, updated_at
        ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'available', NULL, ?)`
      ).run(
        s.id,
        s.specialistName,
        s.specialistTitle,
        s.region,
        s.timezone,
        s.startsAt,
        s.endsAt,
        s.durationMinutes,
        s.slotLabel,
        now
      );
      seededAvailabilitySlots += 1;
    }
  }

  if (
    migratedColumns.length > 0 ||
    rebuiltSpecialistTasksCheck ||
    flaggedLegacyConsultations > 0 ||
    migratedSupportTickets > 0 ||
    flaggedLegacySubmissions > 0
  ) {
    writeAuditLog(db, {
      actorUserId: null,
      action: 'BUSINESS_OPERATIONS_MIGRATION_AUDIT',
      targetType: 'migration',
      metadata: {
        migratedColumns,
        rebuiltSpecialistTasksCheck,
        flaggedLegacyConsultations,
        migratedSupportTickets,
        flaggedLegacySubmissions,
      },
    });
  }

  return {
    migratedColumns,
    rebuiltSpecialistTasksCheck,
    seededAvailabilitySlots,
    flaggedLegacyConsultations,
    migratedSupportTickets,
    flaggedLegacySubmissions,
  };
}
