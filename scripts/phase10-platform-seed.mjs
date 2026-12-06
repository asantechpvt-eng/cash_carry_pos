// Phase 10 platform seed: the FIRST platform admin (Phase 10, M16).
//
// platform_admins deliberately has NO tenant RLS and no pos_app
// grant — the app reaches it only through SECURITY DEFINER functions
// — so the first admin can only be created by a privileged
// server-side script like this one (exactly how a real deployment
// bootstraps its first back-office account). The password is random
// per run and written ONLY to the fragment file (chmod 600), never
// printed, never in the repo.
//
// Env: DATABASE_URL (staging superuser), FRAGMENT_FILE (appended)

import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync } from "node:fs";
import bcrypt from "bcryptjs";
import { Client } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const OUT = process.env.FRAGMENT_FILE;
if (!DATABASE_URL || !OUT) {
  console.error("DATABASE_URL and FRAGMENT_FILE are required");
  process.exit(1);
}

const EMAIL = "platform@phase10.test";

const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const password = randomBytes(14).toString("base64url");
  const passwordHash = await bcrypt.hash(password, 10);
  await client.query(`DELETE FROM platform_admins WHERE email = $1`, [EMAIL]);
  await client.query(
    `INSERT INTO platform_admins (email, password_hash, name)
     VALUES ($1, $2, 'Phase 10 Platform Admin')`,
    [EMAIL, passwordHash],
  );
  appendFileSync(
    OUT,
    [`PLATFORM_EMAIL=${EMAIL}`, `PLATFORM_PASSWORD=${password}`, ""].join("\n"),
  );
  chmodSync(OUT, 0o600);
  console.log(`phase10 platform seed: admin ready (${EMAIL})`);
} finally {
  await client.end();
}
