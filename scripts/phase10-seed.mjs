// Phase 10 fixture seed: ONE DEDICATED employee user for staging
// tenant A — the payroll fixture (Rs 30,000 salary, attendance,
// leaves, adjustments, the salary sheet).
//
// The user is DELETED and re-created on every run: every payroll
// artifact hangs off the user id with ON DELETE CASCADE
// (employee_profiles, attendance_records, leave_requests,
// payroll_adjustments, salary_sheet_lines, and — staff pack 031 —
// staff_advances with their settlements), so a fresh user means a
// clean, deterministic fixture — no leftover attendance or
// adjustments from a previous run can leak into the sheet math.
// (The fresh INSERT also exercises the 031 staff-code trigger:
// the re-created employee lands as E001 again.)
// (Unlike the Phase 9 riders, this user creates no orders and holds
// no delivery assignments, so nothing blocks the delete; audit rows
// SET NULL.) The credentials are written ONLY to the fragment file
// (chmod 600), never printed.
//
// Env: DATABASE_URL (staging superuser), A_TENANT_ID, FRAGMENT_FILE

import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { Client } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const TENANT_ID = process.env.A_TENANT_ID;
const OUT = process.env.FRAGMENT_FILE;
if (!DATABASE_URL || !TENANT_ID || !OUT) {
  console.error("DATABASE_URL, A_TENANT_ID and FRAGMENT_FILE are required");
  process.exit(1);
}

const EMAIL = "p10emp@phase10.test";

const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const role = await client.query(
    `INSERT INTO roles (tenant_id, name, permissions)
     VALUES ($1, 'employee', '{}'::jsonb)
     ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [TENANT_ID],
  );
  const roleId = role.rows[0].id;

  await client.query(
    `DELETE FROM users WHERE tenant_id = $1 AND email = $2`,
    [TENANT_ID, EMAIL],
  );
  const password = randomBytes(12).toString("base64url");
  const passwordHash = await bcrypt.hash(password, 10);
  const ins = await client.query(
    `INSERT INTO users (tenant_id, role_id, full_name, email, is_active)
     VALUES ($1, $2, 'P10 Employee', $3, true)
     RETURNING id`,
    [TENANT_ID, roleId, EMAIL],
  );
  const userId = ins.rows[0].id;
  await client.query(
    `INSERT INTO user_credentials (user_id, tenant_id, password_hash)
     VALUES ($1, $2, $3)`,
    [userId, TENANT_ID, passwordHash],
  );

  writeFileSync(
    OUT,
    [
      `P10_EMP1_ID=${userId}`,
      `P10_EMP1_EMAIL=${EMAIL}`,
      `P10_EMP1_PASSWORD=${password}`,
      "",
    ].join("\n"),
  );
  chmodSync(OUT, 0o600);
  console.log(`phase10 seed: employee user ready (${EMAIL})`);
} finally {
  await client.end();
}
