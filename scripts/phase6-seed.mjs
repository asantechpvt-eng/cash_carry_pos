// Phase 6 staging fixtures (STAGING ONLY).
//
// Creates the staff the Phase 6 suite needs in staging tenant A:
//   - one WAITER user (tablet flow)
//   - two RIDER users (isolation: rider B must see none of rider A's work)
// Credentials are generated here and written ONLY to the fragment file
// (chmod 600), never printed. Fixed test PINs (same convention as the
// Phase 5 load seed's 4321) make the suite deterministic.
//
// Usage (on the server, from /opt/asantech-pos):
//   DATABASE_URL=postgres://postgres:...@db_staging:5432/asantech_pos_staging \
//   TENANT_ID=<tenant A uuid> node scripts/phase6-seed.mjs
// Emits: scripts/.phase6-users.txt

import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import pg from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const TENANT_ID = process.env.TENANT_ID;
if (!DATABASE_URL || !TENANT_ID) {
  console.error("DATABASE_URL and TENANT_ID are required");
  process.exit(2);
}

const PEOPLE = [
  { key: "WAITER", email: "p6waiter@phase6.test", name: "P6 Waiter", role: "waiter", pin: "2468" },
  { key: "RIDERA", email: "p6ridera@phase6.test", name: "P6 Rider A", role: "rider", pin: "1357" },
  { key: "RIDERB", email: "p6riderb@phase6.test", name: "P6 Rider B", role: "rider", pin: "9753" },
];

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const branch = await client.query(
    `SELECT id FROM branches WHERE tenant_id = $1 AND is_active = true ORDER BY created_at LIMIT 1`,
    [TENANT_ID],
  );
  const branchId = branch.rows[0]?.id;
  if (!branchId) throw new Error("no active branch for tenant A");

  const lines = [];
  for (const p of PEOPLE) {
    const role = await client.query(
      `INSERT INTO roles (tenant_id, name, permissions)
       VALUES ($1, $2, '{}'::jsonb)
       ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [TENANT_ID, p.role],
    );
    const password = randomBytes(12).toString("base64url");
    const passwordHash = await bcrypt.hash(password, 10);
    const pinHash = await bcrypt.hash(p.pin, 10);

    const existing = await client.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND lower(email) = lower($2)`,
      [TENANT_ID, p.email],
    );
    let userId;
    if (existing.rows[0]) {
      userId = existing.rows[0].id;
      await client.query(
        `UPDATE users SET is_active = true, branch_id = $2, role_id = $3, full_name = $4 WHERE id = $1`,
        [userId, branchId, role.rows[0].id, p.name],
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
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [TENANT_ID, branchId, role.rows[0].id, p.name, p.email],
      );
      userId = user.rows[0].id;
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
         VALUES ($1, $2, $3, $4)`,
        [userId, TENANT_ID, passwordHash, pinHash],
      );
    }
    lines.push(
      `P6_${p.key}_EMAIL=${p.email}`,
      `P6_${p.key}_PASSWORD=${password}`,
      `P6_${p.key}_PIN=${p.pin}`,
      `P6_${p.key}_ID=${userId}`,
    );
  }
  lines.push(`P6_BRANCH_ID=${branchId}`, `P6_TENANT_ID=${TENANT_ID}`, "");

  const OUT = process.env.FRAGMENT_FILE ||
    new URL("./.phase6-users.txt", import.meta.url).pathname;
  writeFileSync(OUT, lines.join("\n"), { mode: 0o600 });
  chmodSync(OUT, 0o600);
  console.log("phase6-seed: waiter + 2 riders ready. Fragment written.");
} finally {
  await client.end();
}
