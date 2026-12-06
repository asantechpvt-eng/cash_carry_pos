// Phase 4 fixture seed: a SECOND cashier user for staging tenant A.
//
// Reports separate sales by cashier, so the fixture needs two people
// selling. There is no team-management API yet, so — like the Phase 3
// rider — the user is seeded directly. Credentials are freshly generated
// on every run and written ONLY to the fragment file (which the runner
// folds into its chmod-600 combined test-users file); they are never
// printed. The user row is REUSED across runs (past orders reference it
// as created_by, so it cannot be deleted) — only its credentials reset.
//
// Env: DATABASE_URL (staging superuser), A_TENANT_ID, P4_BRANCH_ID,
//      FRAGMENT_FILE (output path for C2_* lines)

import { randomBytes, randomInt } from "node:crypto";
import { writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { Client } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const TENANT_ID = process.env.A_TENANT_ID;
const BRANCH_ID = process.env.P4_BRANCH_ID;
const OUT = process.env.FRAGMENT_FILE;
if (!DATABASE_URL || !TENANT_ID || !BRANCH_ID || !OUT) {
  console.error("DATABASE_URL, A_TENANT_ID, P4_BRANCH_ID and FRAGMENT_FILE are required");
  process.exit(1);
}

const EMAIL = "cashier2-a@test.local";
const password = `${randomBytes(12).toString("base64").replace(/[^a-zA-Z0-9]/g, "").slice(0, 12)}!${randomInt(10, 99)}`;
const pin = String(randomInt(1000, 10000));
const passwordHash = await bcrypt.hash(password, 10);
const pinHash = await bcrypt.hash(pin, 10);

const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const role = await client.query(
    `INSERT INTO roles (tenant_id, name, permissions)
     VALUES ($1, 'cashier', '{}'::jsonb)
     ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [TENANT_ID],
  );
  const roleId = role.rows[0].id;

  const existing = await client.query(
    "SELECT id FROM users WHERE tenant_id = $1 AND email = $2",
    [TENANT_ID, EMAIL],
  );
  let userId;
  if (existing.rows.length > 0) {
    userId = existing.rows[0].id;
    await client.query(
      "UPDATE users SET branch_id = $2, role_id = $3, is_active = true WHERE id = $1",
      [userId, BRANCH_ID, roleId],
    );
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE
         SET password_hash = EXCLUDED.password_hash, pin_hash = EXCLUDED.pin_hash`,
      [userId, TENANT_ID, passwordHash, pinHash],
    );
  } else {
    const user = await client.query(
      `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
       VALUES ($1, $2, $3, 'P4 Cashier Two', $4) RETURNING id`,
      [TENANT_ID, BRANCH_ID, roleId, EMAIL],
    );
    userId = user.rows[0].id;
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, $3, $4)`,
      [userId, TENANT_ID, passwordHash, pinHash],
    );
  }

  writeFileSync(
    OUT,
    [
      `C2_USER_ID=${userId}`,
      `C2_EMAIL=${EMAIL}`,
      `C2_PASSWORD=${password}`,
      `C2_PIN=${pin}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  console.log(`cashier2 seeded for tenant A (${userId})`);
} finally {
  await client.end();
}
