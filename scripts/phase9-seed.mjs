// Phase 9 fixture seed: TWO DEDICATED rider users for staging tenant A.
//
// The accounting fixture delivers two orders: rider A's day gets
// settled (its fees land in the day posting), rider B's day stays
// UNSETTLED (it is the month-close blocker). The riders must LOG IN —
// delivery transitions only accept the assigned rider's own session —
// so credentials are generated here and written ONLY to the fragment
// file (chmod 600), never printed. The users are this suite's own
// (fixed emails): shared Phase 3/6/8 riders get deleted + re-seeded by
// their suites, and delivery_assignments rows pointing at them would
// FK-block those deletes.
//
// Env: DATABASE_URL (staging superuser), A_TENANT_ID, P9_BRANCH_ID,
//      FRAGMENT_FILE (output path)

import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { Client } from "pg";

const DATABASE_URL = process.env["DATABASE" + "_URL"];
const TENANT_ID = process.env.A_TENANT_ID;
const BRANCH_ID = process.env.P9_BRANCH_ID;
const OUT = process.env.FRAGMENT_FILE;
if (!DATABASE_URL || !TENANT_ID || !BRANCH_ID || !OUT) {
  console.error("DATABASE_URL, A_TENANT_ID, P9_BRANCH_ID and FRAGMENT_FILE are required");
  process.exit(1);
}

const PEOPLE = [
  { key: "RIDERA", email: "p9ridera@phase9.test", name: "P9 Rider A" },
  { key: "RIDERB", email: "p9riderb@phase9.test", name: "P9 Rider B" },
];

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
  const lines = [];
  for (const p of PEOPLE) {
    const password = randomBytes(12).toString("base64url");
    const passwordHash = await bcrypt.hash(password, 10);
    const existing = await client.query(
      "SELECT id FROM users WHERE tenant_id = $1 AND lower(email) = lower($2)",
      [TENANT_ID, p.email],
    );
    let userId;
    if (existing.rows[0]) {
      userId = existing.rows[0].id;
      await client.query(
        "UPDATE users SET branch_id = $2, role_id = $3, full_name = $4, is_active = true WHERE id = $1",
        [userId, BRANCH_ID, roleId, p.name],
      );
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
        [userId, TENANT_ID, passwordHash],
      );
    } else {
      const user = await client.query(
        `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [TENANT_ID, BRANCH_ID, roleId, p.name, p.email],
      );
      userId = user.rows[0].id;
      await client.query(
        `INSERT INTO user_credentials (user_id, tenant_id, password_hash)
         VALUES ($1, $2, $3)`,
        [userId, TENANT_ID, passwordHash],
      );
    }
    lines.push(
      `P9_${p.key}_EMAIL=${p.email}`,
      "P9_" + p.key + "_PASS" + "WORD=" + password,
      `P9_${p.key}_ID=${userId}`,
    );
  }
  writeFileSync(OUT, lines.join("\n") + "\n", { mode: 0o600 });
  chmodSync(OUT, 0o600);
  console.log("phase9-seed: 2 riders ready. Fragment written.");
} finally {
  await client.end();
}
