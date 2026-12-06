// Seed STAGING with two test tenants (A and B), one branch + one owner
// user each, with freshly generated random passwords/PINs.
//
// Run it via scripts/seed-staging.sh (it provides DATABASE_URL for the
// staging DB superuser connection and TEST_USERS_FILE output path).
// Plaintext credentials are written ONLY to TEST_USERS_FILE on the server
// (chmod 600) — they are never committed and never printed in full here.

import { randomBytes, randomInt } from "node:crypto";
import { writeFileSync } from "node:fs";
import bcrypt from "bcryptjs";
import { Client } from "pg";

const DATABASE_URL = process.env.DATABASE_URL;
const OUT = process.env.TEST_USERS_FILE || "/out/STAGING_TEST_USERS.txt";
if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

function genPassword() {
  const core = randomBytes(12)
    .toString("base64")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 12);
  return `${core}!${randomInt(10, 99)}`;
}
function genPin() {
  return String(randomInt(1000, 10000)); // 4 digits, no leading-zero cases
}

const TENANTS = [
  { slug: "test-a", name: "Test Restaurant A", branch: "A Main Branch", branchCode: "A-MAIN" },
  { slug: "test-b", name: "Test Restaurant B", branch: "B Main Branch", branchCode: "B-MAIN" },
];

const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
const lines = [
  "# AsanTech POS — STAGING test users (server only, chmod 600, do not share)",
  `# Generated: ${new Date().toISOString()}`,
];
try {
  for (const t of TENANTS) {
    const tag = t.slug === "test-a" ? "A" : "B";
    const email = `owner-${tag.toLowerCase()}@test.local`;
    const password = genPassword();
    const pin = genPin();
    const passwordHash = await bcrypt.hash(password, 10);
    const pinHash = await bcrypt.hash(pin, 10);

    // Idempotent: drop any previous seed of the same slug (cascades).
    await client.query("DELETE FROM tenants WHERE slug = $1", [t.slug]);

    const tenant = await client.query(
      "INSERT INTO tenants (name, slug) VALUES ($1, $2) RETURNING id",
      [t.name, t.slug],
    );
    const tenantId = tenant.rows[0].id;
    const branch = await client.query(
      "INSERT INTO branches (tenant_id, name, code) VALUES ($1, $2, $3) RETURNING id",
      [tenantId, t.branch, t.branchCode],
    );
    const role = await client.query(
      "INSERT INTO roles (tenant_id, name, permissions) VALUES ($1, 'owner', '{\"all\": true}') RETURNING id",
      [tenantId],
    );
    const user = await client.query(
      `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, branch.rows[0].id, role.rows[0].id, `Owner ${tag}`, email],
    );
    await client.query(
      `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
       VALUES ($1, $2, $3, $4)`,
      [user.rows[0].id, tenantId, passwordHash, pinHash],
    );

    lines.push(
      `${tag}_TENANT_ID=${tenantId}`,
      `${tag}_TENANT_NAME=${t.name}`,
      `${tag}_BRANCH_NAME=${t.branch}`,
      `${tag}_EMAIL=${email}`,
      `${tag}_PASSWORD=${password}`,
      `${tag}_PIN=${pin}`,
    );
    console.log(`seeded tenant ${t.name} (${tenantId})`);
  }
} finally {
  await client.end();
}
writeFileSync(OUT, lines.join("\n") + "\n", { mode: 0o600 });
console.log(`test users written to ${OUT}`);
