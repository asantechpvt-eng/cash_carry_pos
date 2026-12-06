// Phase 8 fixture seed: a DEDICATED rider user for staging tenant A.
//
// The storefront test assigns a rider to the accepted online order
// (Phase 6 flow). It must NOT use the shared Phase 3/6 rider users:
// those suites delete + re-seed their riders, and a delivery_assignments
// row pointing at one of them would FK-block that delete (this exact
// interaction broke a Phase 3 re-run during Phase 8 regression — the
// rider seeded here is owned by this suite and referenced only by this
// suite's fixture orders). The rider never logs in (assignment is a
// merchant action), so no credentials are generated.
//
// The user row is REUSED across runs — only its branch is refreshed.
//
// Env: DATABASE_URL (staging superuser), A_TENANT_ID, P8_BRANCH_ID,
//      FRAGMENT_FILE (output path for the P8_RIDER_ID line)

import { writeFileSync } from "node:fs";
import { Client } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const TENANT_ID = process.env.A_TENANT_ID;
const BRANCH_ID = process.env.P8_BRANCH_ID;
const OUT = process.env.FRAGMENT_FILE;
if (!DATABASE_URL || !TENANT_ID || !BRANCH_ID || !OUT) {
  console.error("DATABASE_URL, A_TENANT_ID, P8_BRANCH_ID and FRAGMENT_FILE are required");
  process.exit(1);
}

const EMAIL = "p8rider@phase8.test";
const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const role = await client.query(
    `INSERT INTO roles (tenant_id, name, permissions)
     VALUES ($1, 'rider', '{}'::jsonb)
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
  } else {
    const user = await client.query(
      `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
       VALUES ($1, $2, $3, 'P8 Rider', $4) RETURNING id`,
      [TENANT_ID, BRANCH_ID, roleId, EMAIL],
    );
    userId = user.rows[0].id;
  }

  writeFileSync(OUT, `P8_RIDER_ID=${userId}\n`, { mode: 0o600 });
  console.log(`p8 rider seeded for tenant A (${userId})`);
} finally {
  await client.end();
}
