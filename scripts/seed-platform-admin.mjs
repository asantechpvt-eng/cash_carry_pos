// Production platform seed: the FIRST platform admin (Phase 10, M16).
//
// platform_admins deliberately has NO tenant RLS and no pos_app
// grant — the app reaches it only through SECURITY DEFINER functions
// — so the first admin can only be created by a privileged
// server-side script like this one (exactly how a real deployment
// bootstraps its first back-office account). The password is random
// per run and written ONLY to the fragment file (chmod 600), never
// printed, never in the repo.
//
// Safety: refuses to run if platform_admins already has ANY row —
// this script bootstraps the first admin and nothing else.
//
// Env: ADMIN_EMAIL, ADMIN_NAME, DATABASE_URL, FRAGMENT_FILE

import { randomBytes } from "node:crypto";
import { writeFileSync, chmodSync } from "node:fs";
import bcrypt from "bcryptjs";
import { Client } from "pg";

const { ADMIN_EMAIL, ADMIN_NAME, DATABASE_URL, FRAGMENT_FILE } = process.env;
if (!ADMIN_EMAIL || !ADMIN_NAME || !DATABASE_URL || !FRAGMENT_FILE) {
  console.error("ADMIN_EMAIL, ADMIN_NAME, DATABASE_URL and FRAGMENT_FILE are required");
  process.exit(1);
}

const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  const { rows } = await client.query(`SELECT count(*)::int AS n FROM platform_admins`);
  if (rows[0].n !== 0) {
    console.error(`refusing to run: platform_admins already has ${rows[0].n} row(s)`);
    process.exit(1);
  }
  const password = randomBytes(14).toString("base64url");
  const passwordHash = await bcrypt.hash(password, 10);
  await client.query(
    `INSERT INTO platform_admins (email, password_hash, name)
     VALUES ($1, $2, $3)`,
    [ADMIN_EMAIL, passwordHash, ADMIN_NAME],
  );
  writeFileSync(
    FRAGMENT_FILE,
    [`PLATFORM_EMAIL=${ADMIN_EMAIL}`, `PLATFORM_PASSWORD=${password}`, ""].join("\n"),
  );
  chmodSync(FRAGMENT_FILE, 0o600);
  console.log(`platform admin seed: admin ready (${ADMIN_EMAIL})`);
} finally {
  await client.end();
}
