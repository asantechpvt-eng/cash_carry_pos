// Assemble offline/dist/linux-stage/resources for the Linux
// AppImage/.deb (owner Dec 17, 2026): Next standalone app + offline
// launcher/printer/seed + migrations + the pg/bcrypt modules the
// offline scripts import. The bundled Linux PostgreSQL binaries
// (pgsql/) are added by offline/bundle-pg-linux.mjs before
// electron-builder runs — same layout as the Windows stage, so
// main.cjs/launcher paths are identical on both platforms.
// Run from repo root after building apps/app:
//   node offline/stage-linux.mjs

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const STAGE = join(ROOT, "offline", "dist", "linux-stage", "resources");

const standalone = join(ROOT, "apps", "app", ".next", "standalone");
if (!existsSync(join(standalone, "apps", "app", "server.js"))) {
  console.error("Next standalone build not found. Build apps/app first.");
  process.exit(1);
}

rmSync(join(ROOT, "offline", "dist", "linux-stage"), { recursive: true, force: true });
mkdirSync(join(STAGE, "offline", "sql"), { recursive: true, verbatimSymlinks: true });
mkdirSync(join(STAGE, "infra", "db"), { recursive: true, verbatimSymlinks: true });
mkdirSync(join(STAGE, "app", "apps", "app", ".next"), { recursive: true, verbatimSymlinks: true });
mkdirSync(join(STAGE, "node_modules"), { recursive: true, verbatimSymlinks: true });

cpSync(standalone, join(STAGE, "app"), { recursive: true, verbatimSymlinks: true });
cpSync(join(ROOT, "apps", "app", ".next", "static"), join(STAGE, "app", "apps", "app", ".next", "static"), { recursive: true, verbatimSymlinks: true });
cpSync(join(ROOT, "apps", "app", "public"), join(STAGE, "app", "apps", "app", "public"), { recursive: true, verbatimSymlinks: true });

for (const f of ["launcher.mjs", "backup.mjs", "printer.mjs", "seed.mjs", "sync.mjs", "sync-worker.mjs", "sync-history.mjs", "sync-compare.mjs", "sync-config.mjs", "live-import.mjs", "sale-payload.mjs", "money-queue.mjs", "money-payload.mjs", "branch-repair.mjs", "local-login-repair.mjs", "cash-extra-correction.mjs", "server-account.mjs", "user-name.mjs", "sync-merge.mjs", "sync-categories.mjs", "master-queue.mjs", "record-queue.mjs", "record-payload.mjs", "sync-settings-sync.mjs", "sync-tombstones.mjs", "README.md", "SYNC.md"]) {
  cpSync(join(ROOT, "offline", f), join(STAGE, "offline", f));
}
cpSync(join(ROOT, "offline", "sql"), join(STAGE, "offline", "sql"), { recursive: true, verbatimSymlinks: true });
cpSync(join(ROOT, "infra", "db", "init"), join(STAGE, "infra", "db", "init"), { recursive: true, verbatimSymlinks: true });

for (const mod of [
  "pg", "pg-pool", "pg-protocol", "pg-types", "pg-connection-string",
  "pgpass", "pg-cloudflare", "pg-int8", "postgres-array", "postgres-bytea",
  "postgres-date", "postgres-interval", "split2", "xtend", "bcryptjs",
]) {
  const from = join(ROOT, "node_modules", mod);
  if (existsSync(from)) cpSync(from, join(STAGE, "node_modules", mod), { recursive: true, verbatimSymlinks: true });
}

console.log(`Staged Linux resources at ${STAGE}`);
