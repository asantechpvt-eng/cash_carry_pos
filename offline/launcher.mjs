// Offline POS launcher — ONE command starts everything on the
// counter PC: local PostgreSQL (data on this PC's disk), the
// embedded printer service (localhost:8080) and the POS app.
// Stopping the launcher stops all three. No internet is needed.
//
//   node offline/launcher.mjs          start (first run sets up)
//   node offline/launcher.mjs setup    database + demo seed only
//
// Settings (environment, all optional):
//   OFFLINE_DATA_DIR   data folder        (default offline/.data)
//   OFFLINE_APP_PORT   POS app port       (default 3100)
//   OFFLINE_PG_PORT    database port      (default 55432)
//   OFFLINE_PRINTER_PORT printer port     (default 8080)
//   OFFLINE_PG_BIN     PostgreSQL bin dir (auto-detected otherwise)

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, chmodSync,
} from "node:fs";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startPrinter } from "./printer.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const DATA = resolve(process.env.OFFLINE_DATA_DIR || join(HERE, ".data"));
const PGDATA = join(DATA, "pgdata");
const ENV_FILE = process.env.OFFLINE_ENV_FILE || join(HERE, ".env.local");
const IS_WINDOWS = process.platform === "win32";
const EXE = IS_WINDOWS ? ".exe" : "";
const APP_PORT = Number(process.env.OFFLINE_APP_PORT || 3100);
const PG_PORT = Number(process.env.OFFLINE_PG_PORT || 55432);
const PRINTER_PORT = Number(process.env.OFFLINE_PRINTER_PORT || 8080);
const DB_NAME = "cash_carry_offline";

function log(msg) { console.log(`[offline-pos] ${msg}`); }

function pgBinDir() {
  if (process.env.OFFLINE_PG_BIN) return process.env.OFFLINE_PG_BIN;
  if (IS_WINDOWS) return null;
  const base = "/usr/lib/postgresql";
  if (existsSync(base)) {
    const versions = readdirSync(base).sort().reverse();
    for (const v of versions) {
      if (existsSync(join(base, v, "bin", "initdb"))) return join(base, v, "bin");
    }
  }
  const which = spawnSync("which", ["initdb"], { encoding: "utf8" });
  if (which.status === 0) return dirname(which.stdout.trim());
  return null;
}

// PostgreSQL refuses to run as root; on a normal counter PC the
// launcher runs as the shop user and this is a plain direct run.
function pgCommand(bin, args) {
  if (process.getuid && process.getuid() === 0) {
    return { cmd: "runuser", args: ["-u", "postgres", "--", bin, ...args] };
  }
  return { cmd: bin, args };
}

function runPg(binDir, name, args, opts = {}) {
  const { cmd, args: full } = pgCommand(join(binDir, name + EXE), args);
  const { allowFail, ...spawnOpts } = opts;
  const r = spawnSync(cmd, full, {
    encoding: "utf8",
    timeout: 120_000,
    windowsHide: true,
    ...spawnOpts,
  });
  if (r.error && !allowFail) {
    throw new Error(`${name} failed to run (${r.error.code || r.error.message})`);
  }
  if (r.status !== 0 && !allowFail) {
    throw new Error(`${name} failed: ${(r.stderr || r.stdout || "").slice(-800)}`);
  }
  return r;
}

function waitForDatabase(timeoutMs = 60_000) {
  const started = Date.now();
  return new Promise((resolveWait, reject) => {
    const attempt = () => {
      const sock = connect({ host: "127.0.0.1", port: PG_PORT });
      sock.setTimeout(2000);
      sock.once("connect", () => { sock.destroy(); resolveWait(); });
      const retry = () => {
        sock.destroy();
        const waited = Date.now() - started;
        if (waited > timeoutMs) {
          let tail = "";
          try {
            tail = readFileSync(join(DATA, "postgres.log"), "utf8").slice(-1500);
          } catch { /* no log yet */ }
          reject(new Error(`Local database did not start within ${timeoutMs / 1000}s. postgres.log tail: ${tail}`));
          return;
        }
        if (waited > 0 && Math.round(waited / 1000) % 10 === 0) {
          log(`Waiting for local database... ${Math.round(waited / 1000)}s`);
        }
        setTimeout(attempt, 500);
      };
      sock.once("error", retry);
      sock.once("timeout", retry);
    };
    attempt();
  });
}

function loadOrCreateEnv() {
  if (existsSync(ENV_FILE)) {
    const env = {};
    for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) env[m[1]] = m[2];
    }
    if (env.OFFLINE_DB_PASSWORD && env.AUTH_SECRET) return env;
  }
  const env = {
    OFFLINE_DB_PASSWORD: randomBytes(24).toString("hex"),
    AUTH_SECRET: randomBytes(32).toString("hex"),
  };
  writeFileSync(
    ENV_FILE,
    Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n",
    { mode: 0o600 },
  );
  chmodSync(ENV_FILE, 0o600);
  log("Created local settings file offline/.env.local (this PC only).");
  return env;
}

function psql(binDir, env, args, db = DB_NAME) {
  const url = `postgres://postgres@127.0.0.1:${PG_PORT}/${db}`;
  const r = spawnSync(
    join(binDir, "psql" + EXE),
    // -d form: Windows psql treats a bare connection string as the
    // dbname positional and ignores every option after it (run 6:
    // "extra command-line argument ON_ERROR_STOP=1 ignored", the
    // CREATE DATABASE never ran).
    ["-d", url, "-v", "ON_ERROR_STOP=1", "-q", ...args],
    { encoding: "utf8", timeout: 60_000, windowsHide: true, env: { ...process.env, PGPASSWORD: "", PGCONNECT_TIMEOUT: "5" } },
  );
  if (r.status !== 0) {
    throw new Error(`psql failed: ${(r.stderr || "").slice(-1200)}`);
  }
  return r.stdout;
}

export async function setupDatabase() {
  const binDir = pgBinDir();
  if (!binDir) {
    throw new Error(
      "PostgreSQL was not found on this PC. Install it once with: " +
        "sudo apt install postgresql-16  (see offline/README.md)",
    );
  }
  const env = loadOrCreateEnv();
  mkdirSync(DATA, { recursive: true });
  if (process.getuid && process.getuid() === 0) {
    spawnSync("chown", ["-R", "postgres:postgres", DATA]);
  }
  if (!existsSync(join(PGDATA, "PG_VERSION"))) {
    log("First run: creating the local database folder...");
    runPg(binDir, "initdb", ["-D", PGDATA, "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
  }
  const status = runPg(binDir, "pg_ctl", ["-D", PGDATA, "status"], { allowFail: true, timeout: 15_000 });
  if (status.status !== 0) {
    log("Starting local database...");
    // Windows hang fix (Actions runs 1-4, cancelled at the 60-min job
    // timeout inside this step): spawnSync with piped stdout/stderr
    // waits for EOF on those pipes, and the long-lived postgres
    // server inherits the pipe handles on Windows, so EOF never
    // comes even though the database started. Start detached with
    // stdio ignored and no -w, then poll the TCP port ourselves
    // with a hard timeout and log tail on failure.
    runPg(binDir, "pg_ctl", [
      "-D", PGDATA, "-l", join(DATA, "postgres.log"),
      "-o", IS_WINDOWS
        ? `-p ${PG_PORT} -c listen_addresses=127.0.0.1`
        : `-p ${PG_PORT} -k ${DATA} -c listen_addresses=127.0.0.1`,
      "start",
    ], { stdio: "ignore", timeout: 30_000, allowFail: true });
    await waitForDatabase();
    log("Local database is ready.");
  }
  const dbs = psql(binDir, env, ["-tAc", "SELECT 1 FROM pg_database WHERE datname='" + DB_NAME + "'"], "postgres");
  if (!dbs.includes("1")) {
    psql(binDir, env, ["-c", `CREATE DATABASE ${DB_NAME}`], "postgres");
  }
  psql(binDir, env, ["-c",
    "CREATE TABLE IF NOT EXISTS _offline_applied (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"]);
  const applied = new Set(
    // Windows psql ends lines with \r\n; without trimming, applied
    // names never match and every restart re-applies all migrations
    // (run 8: second start died on "relation tenants already exists").
    psql(binDir, env, ["-tAc", "SELECT file FROM _offline_applied"])
      .split(/\r?\n/).map((f) => f.trim()).filter(Boolean),
  );
  const migDir = join(ROOT, "infra", "db", "init");
  const files = readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort();
  let count = 0;
  const pending = files.filter((f) => !applied.has(f));
  if (pending.length) log(`Applying ${pending.length} database files...`);
  for (const file of pending) {
    psql(binDir, env, ["-v", `pos_app_password=${env.OFFLINE_DB_PASSWORD}`, "-f", join(migDir, file)]);
    psql(binDir, env, ["-c", `INSERT INTO _offline_applied(file) VALUES ('${file}')`]);
    count++;
    if (count % 25 === 0 || count === pending.length) {
      log(`Database files: ${count}/${pending.length}`);
    }
  }
  if (count) log(`Applied ${count} database files (schema up to date).`);
  // Offline-only tables (sync outbox). Never applied to the live server.
  const offDir = join(HERE, "sql");
  for (const file of readdirSync(offDir).filter((f) => f.endsWith(".sql")).sort()) {
    const key = `offline/${file}`;
    if (applied.has(key)) continue;
    psql(binDir, env, ["-f", join(offDir, file)]);
    psql(binDir, env, ["-c", `INSERT INTO _offline_applied(file) VALUES ('${key}')`]);
    log(`Applied offline file ${file}.`);
  }
  return { binDir, env };
}

export function databaseUrls(env) {
  const app = `postgres://pos_app:${env.OFFLINE_DB_PASSWORD}@127.0.0.1:${PG_PORT}/${DB_NAME}`;
  const admin = `postgres://postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
  return { app, admin };
}

async function main() {
  const mode = process.argv[2] || "start";
  const { binDir, env } = await setupDatabase();
  const urls = databaseUrls(env);
  const { seedDemo } = await import("./seed.mjs");
  await seedDemo(urls.admin, process.env.OFFLINE_SEED_DIR || HERE);
  if (mode === "setup") {
    log("Setup complete. Database is running on this PC.");
    return;
  }

  // Printer port busy (e.g. an older printer service still running)
  // must never stop the POS from starting: log and continue, the
  // existing service on that port answers the same protocol.
  let printer = { close() {} };
  try {
    printer = await startPrinter({ port: PRINTER_PORT });
    log(`Printer service ready on http://127.0.0.1:${PRINTER_PORT} (inside this app).`);
  } catch (e) {
    log(`Printer service port ${PRINTER_PORT} is busy (${e.code || e.message}); continuing without starting a second one.`);
  }

  // Two layouts: the repo (apps/app + node_modules/next) and the
  // packaged folder (app/apps/app/server.js, Next standalone).
  const standaloneServer = process.env.OFFLINE_APP_SERVER || join(ROOT, "app", "apps", "app", "server.js");
  const appDir = join(ROOT, "apps", "app");
  const built = existsSync(join(appDir, ".next", "BUILD_ID"));
  const nextBin = join(ROOT, "node_modules", "next", "dist", "bin", "next");
  let appArgs;
  let appCwd = appDir;
  if (existsSync(standaloneServer)) {
    appArgs = [standaloneServer];
    appCwd = dirname(standaloneServer);
    log("Starting POS app (packaged version)...");
  } else if (built) {
    appArgs = [nextBin, "start", "-p", String(APP_PORT), "-H", "0.0.0.0"];
    log("Starting POS app (built version)...");
  } else {
    appArgs = [nextBin, "dev", "-p", String(APP_PORT), "-H", "0.0.0.0"];
    log("Starting POS app (dev version, first start is slower)...");
  }
  const app = spawn(process.env.OFFLINE_NODE || process.execPath, appArgs, {
    cwd: appCwd,
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL_APP: urls.app,
      DATABASE_URL: urls.app,
      AUTH_SECRET: env.AUTH_SECRET,
      COOKIE_SECURE: "false",
      OFFLINE_POS: "1",
      PORT: String(APP_PORT),
      HOSTNAME: "0.0.0.0", // main (owner) PC serves counters on shop LAN
      // The offline POS must never call the live server.
      NEXT_PUBLIC_OFFLINE_POS: "1",
      ELECTRON_RUN_AS_NODE: "1",
    },
  });
  log(`Open the POS in the browser: http://127.0.0.1:${APP_PORT}`);

  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    log("Stopping POS app, printer and database...");
    if (IS_WINDOWS) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"]);
    else app.kill("SIGTERM");
    printer.close();
    setTimeout(() => {
      runPg(binDir, "pg_ctl", ["-D", PGDATA, "-m", "fast", "stop"], { allowFail: true });
      process.exit(code);
    }, 800);
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));
  app.on("exit", (code) => { if (!stopping) stop(code ?? 1); });
}

import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`[offline-pos] ${e.message}`); process.exit(1); });
}
