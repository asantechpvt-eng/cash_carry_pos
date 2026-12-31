// Assemble offline/dist/win-stage/resources for the Windows .exe:
// Next standalone app + offline launcher/printer/seed + migrations +
// the pg/bcrypt modules the offline scripts import. The bundled
// PostgreSQL binaries (pgsql/) are added by the GitHub Actions
// workflow before electron-builder runs.
// Run from repo root after building apps/app:  node offline/stage-windows.mjs

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STAGE = join(ROOT, "offline", "dist", "win-stage", "resources");

const standalone = join(ROOT, "apps", "app", ".next", "standalone");
if (!existsSync(join(standalone, "apps", "app", "server.js"))) {
  console.error("Next standalone build not found. Build apps/app first.");
  process.exit(1);
}

rmSync(join(ROOT, "offline", "dist", "win-stage"), { recursive: true, force: true });
mkdirSync(join(STAGE, "offline", "sql"), { recursive: true });
mkdirSync(join(STAGE, "infra", "db"), { recursive: true });
mkdirSync(join(STAGE, "app", "apps", "app", ".next"), { recursive: true });
mkdirSync(join(STAGE, "node_modules"), { recursive: true });

cpSync(standalone, join(STAGE, "app"), { recursive: true });
cpSync(join(ROOT, "apps", "app", ".next", "static"), join(STAGE, "app", "apps", "app", ".next", "static"), { recursive: true });
cpSync(join(ROOT, "apps", "app", "public"), join(STAGE, "app", "apps", "app", "public"), { recursive: true });

for (const f of ["launcher.mjs", "backup.mjs", "printer.mjs", "seed.mjs", "sync.mjs", "sync-worker.mjs", "sync-history.mjs", "sync-compare.mjs", "sync-config.mjs", "live-import.mjs", "sale-payload.mjs", "money-queue.mjs", "money-payload.mjs", "branch-repair.mjs", "local-login-repair.mjs", "cash-extra-correction.mjs", "server-account.mjs", "user-name.mjs", "sync-merge.mjs", "sync-categories.mjs", "master-queue.mjs", "record-queue.mjs", "record-payload.mjs", "sync-settings-sync.mjs", "sync-tombstones.mjs", "README.md", "SYNC.md"]) {
  cpSync(join(ROOT, "offline", f), join(STAGE, "offline", f));
}
cpSync(join(ROOT, "offline", "sql"), join(STAGE, "offline", "sql"), { recursive: true });
cpSync(join(ROOT, "infra", "db", "init"), join(STAGE, "infra", "db", "init"), { recursive: true });

for (const mod of [
  "pg", "pg-pool", "pg-protocol", "pg-types", "pg-connection-string",
  "pgpass", "pg-cloudflare", "pg-int8", "postgres-array", "postgres-bytea",
  "postgres-date", "postgres-interval", "split2", "xtend", "bcryptjs",
]) {
  const from = join(ROOT, "node_modules", mod);
  if (existsSync(from)) cpSync(from, join(STAGE, "node_modules", mod), { recursive: true });
}

console.log(`Staged Windows resources at ${STAGE}`);
