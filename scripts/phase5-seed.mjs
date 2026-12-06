// Phase 5 load-test seeder (STAGING ONLY).
//
// Creates 50 cashier users for tenant A (load01..load50) so the load
// test can run 50 concurrent tills against DIFFERENT accounts — the
// way a real restaurant chain's tills behave (one session per
// cashier+branch). All 50 share ONE generated password; it is written
// ONLY to the fragment file (chmod 600), never printed.
//
// Usage (on the server, from /opt/asantech-pos):
//   DATABASE_URL=postgres://postgres:...@db_staging:5432/asantech_pos_staging \
//     node scripts/phase5-seed.mjs
// Emits: scripts/.phase5-load-users.txt (LOAD_PASSWORD, LOAD_PREFIX,
// LOAD_COUNT, LOAD_BRANCH_ID).

import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import pg from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}
const COUNT = 50;
const PREFIX = "load";

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const tenant = await client.query(`SELECT id FROM tenants LIMIT 1`);
  const tenantId = tenant.rows[0]?.id;
  if (!tenantId) throw new Error("no tenant in staging DB (run seed-staging first)");
  const role = await client.query(
    `INSERT INTO roles (tenant_id, name, permissions)
     VALUES ($1, 'cashier', '{}'::jsonb)
     ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [tenantId],
  );
  const roleId = role.rows[0].id;
  const branch = await client.query(
    `SELECT id FROM branches WHERE tenant_id = $1 AND is_active = true ORDER BY created_at LIMIT 1`,
    [tenantId],
  );
  const branchId = branch.rows[0]?.id;
  if (!branchId) throw new Error("no active branch for tenant A");

  const password = randomBytes(12).toString("base64url");
  const passwordHash = await bcrypt.hash(password, 10);
  const pinHash = await bcrypt.hash("4321", 10);

  let created = 0;
  for (let i = 1; i <= COUNT; i++) {
    const n = String(i).padStart(2, "0");
    const email = `${PREFIX}${n}@phase5.test`;
    const fullName = `Load Cashier ${n}`;
    const existing = await client.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND lower(email) = lower($2)`,
      [tenantId, email],
    );
    let userId;
    if (existing.rows[0]) {
      userId = existing.rows[0].id;
      await client.query(
        `UPDATE users SET is_active = true, branch_id = $2, role_id = $3, full_name = $4
          WHERE id = $1`,
        [userId, branchId, roleId, fullName],
      );
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id) DO UPDATE
           SET password_hash = EXCLUDED.password_hash, pin_hash = EXCLUDED.pin_hash`,
        [userId, tenantId, passwordHash, pinHash],
      );
    } else {
      const user = await client.query(
        `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [tenantId, branchId, roleId, fullName, email],
      );
      userId = user.rows[0].id;
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
         VALUES ($1, $2, $3, $4)`,
        [userId, tenantId, passwordHash, pinHash],
      );
      created++;
    }
  }

  const OUT = process.env.FRAGMENT_FILE ||
    new URL("./.phase5-load-users.txt", import.meta.url).pathname;
  writeFileSync(
    OUT,
    [
      `LOAD_PASSWORD=${password}`,
      `LOAD_PREFIX=${PREFIX}`,
      `LOAD_COUNT=${COUNT}`,
      `LOAD_BRANCH_ID=${branchId}`,
      `LOAD_TENANT_ID=${tenantId}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  chmodSync(OUT, 0o600);
  console.log(`phase5-seed: ${COUNT} load cashiers ready (${created} newly created). Fragment written.`);
} finally {
  await client.end();
}
