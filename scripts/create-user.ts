import { resolve } from 'node:path';
import { isValidRole } from '../shared/rbac';
import { createUserRecord, openDatabase } from '../server/db';

const [, , emailArg, passwordArg, roleArg = 'customer', fullNameArg = 'Team Member'] = process.argv;

if (!emailArg || !passwordArg) {
  console.error(
    'Usage: bun run scripts/create-user.ts <email> <password> <customer|specialist|admin> [fullName]'
  );
  process.exit(1);
}

if (!isValidRole(roleArg)) {
  console.error(`Invalid role "${roleArg}". Must be customer, specialist, or admin.`);
  process.exit(1);
}

const dbPath = process.env.JOBBEES_DB_PATH || resolve(process.cwd(), 'data', 'jobbees.sqlite');
const db = openDatabase(dbPath);

const normalizedEmail = emailArg.trim().toLowerCase();
const existing = db.query('SELECT id FROM users WHERE email = ?').get(normalizedEmail) as {
  id: string;
} | null;

if (existing) {
  db.query('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(
    roleArg,
    new Date().toISOString(),
    existing.id
  );
  console.log(`Updated existing user ${normalizedEmail} to role=${roleArg}`);
} else {
  const created = await createUserRecord(db, {
    fullName: fullNameArg,
    email: normalizedEmail,
    password: passwordArg,
    role: roleArg,
    region: 'IN',
    plan: roleArg === 'customer' ? 'free' : 'concierge-60',
  });
  console.log(`Provisioned user ${created.email} (${created.id}) with role=${created.role}`);
}
