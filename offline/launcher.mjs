// Offline POS launcher — ONE command starts everything on the
// counter PC: local PostgreSQL (data on this PC's disk), the
// embedded printer service (localhost:8080) and the POS app.
// Stopping the launcher stops all three. No internet is needed.
//
//   node offline/launcher.mjs          start (first run sets up)
//   node offline/launcher.mjs setup    database + shop seed only
//
// Settings (environment, all optional):
//   OFFLINE_DATA_DIR   data folder        (default offline/.data)
//   OFFLINE_APP_PORT   POS app port       (default 3100)
//   OFFLINE_PG_PORT    database port      (default 55432)
//   OFFLINE_PRINTER_PORT printer port     (default 8080)
//   OFFLINE_PG_BIN     PostgreSQL bin dir (auto-detected otherwise)

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync,
  rmSync, statSync, writeFileSync, chmodSync,
} from "node:fs";
import { connect } from "node:net";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { hostname } from "node:os";
import { fileURLToPath } from "node:url";
import { startPrinter } from "./printer.mjs";
import {
  backupRoot, backupStatusFile, countersRoot, ensureSystemFolders,
  MAIN_SYSTEM, recordMainStatus, runDailyBackup,
} from "./backup.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const DATA = resolve(process.env.OFFLINE_DATA_DIR || join(HERE, ".data"));
const PGDATA = join(DATA, "pgdata");
const ENV_FILE = process.env.OFFLINE_ENV_FILE || join(HERE, ".env.local");
const IS_WINDOWS = process.platform === "win32";
const EXE = IS_WINDOWS ? ".exe" : "";
const APP_PORT = Number(process.env.OFFLINE_APP_PORT || 3100);
// The desktop app sets OFFLINE_APP_HOST=127.0.0.1 and puts the
// counter gate in front on the LAN port, so an owner-disconnected
// counter is refused by the main computer itself. A standalone
// launcher run keeps serving the shop network directly.
const APP_HOST = process.env.OFFLINE_APP_HOST || "0.0.0.0";
let PG_PORT = Number(process.env.OFFLINE_PG_PORT || 55432);
const PRINTER_PORT = Number(process.env.OFFLINE_PRINTER_PORT || 8080);
const DB_NAME = "cash_carry_offline";
// Per-system folders live beside the database folder on the main
// computer: Backup/<system>/Daily/... and Counters/<system>/...
const HOME_DIR = resolve(process.env.OFFLINE_HOME_DIR || dirname(DATA));
// Agar pichli dafa default port busy tha aur database agle free
// port par chali thi, wohi port yaad rakho. Warna har start par
// launcher purane (kisi aur program ke) port ko probe kar ke
// heal/restart loop mein 5 minute laga deta tha.
try {
  const savedPort = Number(readFileSync(join(HOME_DIR, "pg-port.txt"), "utf8").trim());
  if (Number.isInteger(savedPort) && savedPort > 0) PG_PORT = savedPort;
} catch { /* first run: default port */ }
const PG_LIMITS =
  "-c shared_buffers=128MB -c work_mem=4MB -c maintenance_work_mem=64MB " +
  "-c effective_cache_size=512MB -c max_connections=30 " +
  // Permanent fast cold open (owner Dec 22: database load 5-10
  // minute): checkpoint every minute and keep WAL small, so a
  // power cut / Windows shutdown replays at most about a minute
  // of WAL instead of a large backlog. fsync and synchronous
  // commit stay at their safe defaults; shop data is not traded
  // for speed.
  "-c checkpoint_timeout=1min -c max_wal_size=64MB -c min_wal_size=32MB " +
  "-c checkpoint_completion_target=0.9 -c wal_writer_delay=200ms " +
  "-c bgwriter_delay=100ms -c wal_compression=on";

const STARTED_AT = Date.now();
let lastStatusMsg = "Starting database";
let statusPhaseStartedAt = Date.now();
let statusSeq = 0;
function writeStartupStatus() {
  try {
    writeFileSync(join(HOME_DIR, "startup-status.json"),
      JSON.stringify({
        at: Date.now(), elapsedMs: Date.now() - STARTED_AT,
        msg: lastStatusMsg, phaseStartedAt: statusPhaseStartedAt,
        seq: statusSeq,
      }));
  } catch { /* status is best-effort */ }
}
function log(msg) {
  console.log(`[offline-pos] ${msg}`);
  // Desktop watchdog is file ko dekh kar samajhta hai ke launcher
  // progress kar raha hai (migrations chal rahi hain) — progress
  // wale launcher ko beech mein kill karna hi 5-minute loop tha:
  // heal database band karta, migration rollback, dobara shuru.
  if (msg !== lastStatusMsg) {
    lastStatusMsg = msg;
    statusPhaseStartedAt = Date.now();
    statusSeq += 1;
  }
  writeStartupStatus();
}
// Heartbeat (Dec 18 solid fix): a long migration / WAL recovery /
// Next cold start prints no log line for a minute+, the status
// file went stale, and the watchdog heal-killed a HEALTHY slow
// start — database stop, migration rollback, repeat. Touch the
// status every 5s for the whole boot so "alive and working" is
// never mistaken for "stuck".
let heartbeatTimer = null;
export function startStartupHeartbeat() {
  if (heartbeatTimer) return;
  writeStartupStatus();
  heartbeatTimer = setInterval(writeStartupStatus, 5_000);
  heartbeatTimer.unref?.();
}
export function stopStartupHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}
function logPhase(name, since) {
  log(`Startup phase ${name}: ${Date.now() - since}ms (total ${Date.now() - STARTED_AT}ms)`);
}

// Cached ready state (owner Dec 22): after one complete start for
// this exact app version, later starts must not repeat the full
// migration directory scan + shop seed/heal queries. The cache is
// trusted only after one small database query proves the applied
// migration count and the real shop tenant still match it. An
// update, a restored older database, or a missing seed marker
// falls back to the full check automatically.
export function readyStateMatches(state, facts) {
  return !!state && !!facts &&
    state.version === facts.version &&
    Number(state.appliedCount) === Number(facts.appliedCount) &&
    state.tenantSlug === "cashcarry" &&
    facts.tenantSlug === "cashcarry" &&
    facts.seedChecked === true;
}
function readReadyState() {
  try {
    return JSON.parse(readFileSync(join(HOME_DIR, "startup-ready.json"), "utf8"));
  } catch { return null; }
}
function writeReadyState(appliedCount) {
  try {
    writeFileSync(join(HOME_DIR, "startup-ready.json"), JSON.stringify({
      version: process.env.OFFLINE_VERSION || "dev",
      appliedCount,
      tenantSlug: "cashcarry",
      at: Date.now(),
    }));
  } catch { /* cache is best-effort; full check still works */ }
}

function pgBinDir() {
  if (process.env.OFFLINE_PG_BIN) return process.env.OFFLINE_PG_BIN;
  if (IS_WINDOWS) return null;
  const base = "/usr/lib/postgresql";
  if (existsSync(base)) {
    const versions = readdirSync(base).sort((a, b) => (parseFloat(b) || 0) - (parseFloat(a) || 0));
    for (const v of versions) {
      if (existsSync(join(base, v, "bin", "initdb"))) return join(base, v, "bin");
    }
  }
  const which = spawnSync("which", ["initdb"], { encoding: "utf8" });
  if (which.status === 0) return dirname(which.stdout.trim());
  return null;
}

// Owner other laptop, first install in Program Files (Dec 16):
// "initdb failed", launcher exit 1, POS could not start. The
// installed resources path is
//   C:\\Program Files\\Cash & Carry Offline POS\\resources\\pgsql\\bin
// initdb internally launches postgres bootstrap commands through a
// shell on Windows, and the "&" in the product folder name splits
// that command ("'Carry' is not recognized..."), so first-run
// database creation dies before PG_VERSION is written. CI and the
// owner PC (D:\\cashcarry, no "&") never hit it. Permanent fix:
// when the bundled binaries live under a shell-metacharacter path,
// copy pgsql (bin/lib/share) once into the app-data runtime folder
// (no "&", always writable) and run every database tool from there.
// Data itself already lives in %APPDATA% and never moves.
export function pgBinNeedsRuntimeCopy(binDir) {
  return /[&^%!]/.test(String(binDir || ""));
}
export function initdbArgs(pgData) {
  // --locale=C: a laptop whose Windows regional locale does not
  // match UTF8 (e.g. Urdu codepage) otherwise fails initdb with an
  // encoding/locale mismatch on first install. C locale is the
  // same on every PC; existing databases are untouched.
  return ["-D", pgData, "-U", "postgres", "--auth=trust",
    "-E", "UTF8", "--locale=C"];
}
function ensurePgBinDir(binDir, { probeInitdb = true } = {}) {
  for (const name of ["initdb", "pg_ctl", "postgres"]) {
    if (!existsSync(join(binDir, name + EXE))) {
      throw new Error(
        `Database program ${name}${EXE} is missing from ${binDir}. ` +
        "Please reinstall the POS; your shop data is safe.");
    }
  }
  if (!IS_WINDOWS) return binDir;
  if (!pgBinNeedsRuntimeCopy(binDir)) {
    // Existing database = binaries already proven on this PC.
    // Har start par initdb.exe spawn karna antivirus scan ke
    // saath slow tha; probe sirf first run par.
    if (!probeInitdb) return binDir;
    // Even a clean path can fail on a fresh laptop (missing VC++
    // runtime DLL, antivirus). Prove initdb actually runs; if not,
    // fall through to the app-data runtime copy and try there.
    const probe = spawnSync(join(binDir, "initdb.exe"), ["--version"],
      { encoding: "utf8", timeout: 15_000, windowsHide: true });
    if (probe.status === 0) return binDir;
    log(`initdb --version failed in ${binDir} (exit ${probe.status}, ` +
      `${(probe.stderr || probe.stdout || "").trim() || "no output"}); ` +
      "trying the app-data runtime copy.");
  }
  const runtimeRoot = join(HOME_DIR, "runtime", "pgsql");
  const runtimeBin = join(runtimeRoot, "bin");
  const marker = join(runtimeRoot, ".copied-from.txt");
  if (existsSync(join(runtimeBin, "initdb.exe")) && existsSync(marker)) {
    return runtimeBin;
  }
  log("Preparing database programs in the app data folder (first run only)...");
  writeStartupStatus();
  const srcRoot = dirname(binDir);
  const tmpRoot = `${runtimeRoot}.tmp-${process.pid}`;
  rmSync(tmpRoot, { recursive: true, force: true });
  mkdirSync(dirname(runtimeRoot), { recursive: true });
  cpSync(srcRoot, tmpRoot, { recursive: true });
  writeFileSync(join(tmpRoot, ".copied-from.txt"), `${srcRoot}\n`);
  rmSync(runtimeRoot, { recursive: true, force: true });
  renameSync(tmpRoot, runtimeRoot);
  log(`Database programs ready in ${runtimeRoot}`);
  const probe = spawnSync(join(runtimeBin, "initdb.exe"), ["--version"],
    { encoding: "utf8", timeout: 15_000, windowsHide: true });
  log(`initdb --version in runtime copy: exit ${probe.status} ` +
    `${(probe.stdout || probe.stderr || "").trim() || "(no output)"}`);
  return runtimeBin;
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
  if ((r.error || r.status !== 0) && !allowFail) {
    // Owner log showed "initdb failed:" with an EMPTY reason, so
    // capture everything: command, exit, signal, spawn error and
    // both streams in full into the launcher log before throwing.
    // An empty-output failure is itself a clue (DLL load failure
    // 0xC0000135 / antivirus block prints nothing at all).
    const out = `${r.stdout || ""}`.trim();
    const err = `${r.stderr || ""}`.trim();
    log(`${name} FAILED cmd=${cmd} args=${full.join(" ")} exit=${r.status} ` +
      `signal=${r.signal || "-"} spawnError=${r.error ? (r.error.code || r.error.message) : "-"}`);
    log(`${name} stdout: ${out || "(empty)"}`);
    log(`${name} stderr: ${err || "(empty)"}`);
    const reason = err || out ||
      `no output (exit ${r.status}${r.signal ? `, signal ${r.signal}` : ""}` +
      `${r.error ? `, ${r.error.code || r.error.message}` : ""}) — ` +
      "a missing Windows runtime DLL or antivirus block prints nothing";
    throw new Error(`${name} failed: ${reason.slice(-2000)}`);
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


// Owner v1.1.25 (Dec 16): "POS could not start — password
// authentication failed", launcher exit 1. Existing pgdata ka
// pg_hba scram/md5 par ho (purani install / env file regenerate)
// to postgres/pos_app login fail, app kabhi nahi khulta. Database
// sirf 127.0.0.1 par hai (listen_addresses loopback), is liye
// loopback lines trust par heal karo — data bilkul nahi chhedta,
// sirf local login rule. Bahar ki lines (0.0.0.0/0 waghera) waisi
// ki waisi rehti hain.
export function healLoopbackTrustHba(hba) {
  let changed = false;
  const out = String(hba).split(/\r?\n/).map((line) => {
    const m = line.match(/^(\s*(?:local|host|hostssl|hostnossl)\s+\S+\s+\S+(?:\s+(?:127\.0\.0\.1\/32|::1\/128|samehost))?)\s+(scram-sha-256|md5|password|peer|ident|reject)\b(.*)$/);
    if (!m) return line;
    const isLocal = /^\s*local\s/.test(line);
    const isLoopbackHost = /(?:127\.0\.0\.1\/32|::1\/128|samehost)/.test(line);
    if (!isLocal && !isLoopbackHost) return line;
    changed = true;
    return `${m[1]} trust${m[3] || ""}`;
  }).join("\n");
  return { hba: out, changed };
}

function portOpen(port) {
  return new Promise((resolveProbe) => {
    const sock = connect({ host: "127.0.0.1", port });
    sock.setTimeout(800);
    sock.once("connect", () => { sock.destroy(); resolveProbe(true); });
    sock.once("error", () => { sock.destroy(); resolveProbe(false); });
    sock.once("timeout", () => { sock.destroy(); resolveProbe(false); });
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

// Migrations run through the bundled pg driver, never psql.exe
// (owner Dec 15: install on D: died with "psql failed", and a
// half-applied file left partial DDL behind so every retry failed
// again forever). The driver has no install-path/DLL/locale surface,
// and each file applies in ONE transaction together with its
// _offline_applied row: a failure rolls the file back completely,
// so the next start simply retries it cleanly.
export function prepareMigrationSql(sql, dbPassword) {
  if (!/^[A-Za-z0-9_-]+$/.test(dbPassword)) {
    throw new Error("Local database password has unexpected characters.");
  }
  return sql
    // Drop psql meta-commands (\if / \else / \set / \endif in 002);
    // the only variable they guarded is substituted just below.
    .split(/\r?\n/)
    .filter((line) => !/^\s*\\[a-zA-Z]/.test(line))
    .join("\n")
    .replaceAll(":'pos_app_password'", `'${dbPassword}'`);
}

export function databaseStateFromError(e) {
  if (!e) return "ready";
  if (e.code === "57P03" || /database system is starting up/i.test(String(e.message || ""))) {
    return "recovering";
  }
  return "down";
}
async function databaseState() {
  // Short, hard-bounded probe: purana 5s race + client.end() hang
  // ho sakta tha (connection attempt 10s tak), aur slow-but-healthy
  // database ko "not answering" samajh kar heal restart kar deta
  // tha. Ab connect+query dono 2s bounded, socket destroy on fail.
  let client = null;
  try {
    client = await pgClient("postgres", {
      connectionTimeoutMillis: 2_000, query_timeout: 2_000,
      statement_timeout: 2_000, lock_timeout: 2_000,
    });
    await client.query("SELECT 1");
    return "ready";
  } catch (e) {
    try { client?.connection?.stream?.destroy(); } catch { /* gone */ }
    return databaseStateFromError(e);
  } finally {
    if (client) await Promise.race([
      client.end().catch(() => {}),
      new Promise((r) => setTimeout(r, 500)),
    ]);
  }
}

async function databaseAnswersQuery() {
  return (await databaseState()) === "ready";
}
async function waitForDatabaseReady(timeoutMs = 120_000) {
  const started = Date.now();
  let logged = false;
  while (Date.now() - started < timeoutMs) {
    const state = await databaseState();
    if (state === "ready") return true;
    if (state === "recovering" && !logged) {
      logged = true;
      log("Database is recovering after shutdown. Waiting for it to finish; shop data is safe.");
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

// Database abhi recovery mein hai (power cut / Windows shutdown
// ke baad WAL replay): TCP accept ho jata hai lekin query par
// 57P03 "database system is starting up" aata hai. Pehle ye error
// launcher ko gira deta tha, watchdog heal database band kar ke
// dobara shuru karta tha — 20s ki recovery 1-3 minute ban jati
// thi. Recovery par ruk kar retry karo, kabhi heal-kill nahi.
export function isDatabaseStartingError(e) {
  return !!e && (e.code === "57P03" || e.code === "ECONNREFUSED" ||
    e.code === "08006" || e.code === "08001" ||
    /database system is starting up/i.test(String(e.message || "")));
}
async function pgClient(db, opts = {}) {
  const { default: pg } = await import("pg");
  const { retryUntilReadyMs = 0, ...clientOpts } = opts;
  const deadline = Date.now() + retryUntilReadyMs;
  let lastLogAt = 0;
  for (;;) {
    const client = new pg.Client({
      host: "127.0.0.1", port: PG_PORT, user: "postgres", database: db,
      connectionTimeoutMillis: 10_000, query_timeout: 45_000,
      statement_timeout: 45_000, lock_timeout: 10_000,
      ...clientOpts,
    });
    try {
      await client.connect();
      return client;
    } catch (e) {
      try { client.connection?.stream?.destroy(); } catch { /* gone */ }
      if (!isDatabaseStartingError(e) || Date.now() >= deadline) throw e;
      if (Date.now() - lastLogAt > 10_000) {
        lastLogAt = Date.now();
        log("Database is recovering after shutdown; waiting for it to finish. Shop data is safe.");
      }
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
}

// Build <=13 applied database files through psql.exe WITHOUT a
// transaction, so a failure mid-file (owner PC, D: install) left
// partial DDL behind: tables like `tenants` exist but the file was
// never recorded in _offline_applied. Build 14 made each file
// transactional, which only turned that into a permanent loop —
// every start retries file 001, hits "relation tenants already
// exists", rolls back, same start error forever. Permanent fix:
// self-heal. When a file fails with an already-exists error and the
// database provably never finished first setup, rename the broken
// database aside as a timestamped backup (nothing is deleted) and
// rebuild clean.
//
// Dec 24, 2026 hardening (owner order: this must never happen again
// on any update): the old test counted tenants whose slug was NOT
// 'cashcarry' — but the real shop tenant's own slug IS 'cashcarry',
// so that count was 0 even on a full shop, and the only real guard
// left was "no sales". A counter PC legitimately has 0 local sales
// (its sales live on the main computer), so the heal could rename
// a real shop database aside and seed a fresh empty one — the
// counter then opened like a brand-new shop (v1.1.157 report).
// The heal now requires every sign of shop BUSINESS data to be
// absent: no products, no customers, no suppliers, no sales and
// no cash counts. Any one of them present means the shop has real
// records and the database is NEVER renamed or rebuilt
// automatically; the original error surfaces instead so the shop
// keeps its data. The seed identity alone (tenant, users,
// branches — created by first setup itself, before any business
// exists) does not block the heal: a database holding only the
// seed is a first setup that never finished (the build-14 partial
// database: schema applied, applied-files record gone, seed in
// place), and without the heal that PC fails every start forever.
// Even then the old database is only renamed aside as a
// timestamped backup — nothing is ever deleted.
const ALREADY_EXISTS_CODES = new Set(["42P07", "42710", "42P06", "42701"]);
export function isAlreadyExistsError(e) {
  return !!e && ALREADY_EXISTS_CODES.has(e.code);
}
export function healDecision(facts) {
  const businessSigns = [
    facts.products, facts.customers, facts.suppliers,
    facts.salesRows, facts.cashCounts,
  ];
  return businessSigns.every((n) => n === 0);
}

// Folders/files that only exist inside a real PostgreSQL cluster.
// A failed first initdb leaves at most a few config files behind;
// it never creates these. If any is present, the folder is (or
// was) a real database and must never be moved aside as
// "incomplete first setup".
const PGDATA_CLUSTER_MARKERS = ["base", "global", "pg_wal", "pg_xact", "pg_multixact", "postgresql.conf"];
export function pgdataClusterMarkers(entries) {
  return entries.filter((name) => PGDATA_CLUSTER_MARKERS.includes(name));
}
export function incompletePgdataDecision(entries) {
  return pgdataClusterMarkers(entries).length === 0;
}

async function countIfTable(client, table, where = "") {
  const found = await client.query(
    "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name=$1",
    [table]);
  if (found.rowCount === 0) return 0;
  const r = await client.query(`SELECT count(*)::int AS n FROM ${table} ${where}`);
  return r.rows[0].n;
}

async function healPartialDatabase() {
  const probe = await pgClient(DB_NAME, { retryUntilReadyMs: 180_000 });
  let facts;
  try {
    facts = {
      tenants: await countIfTable(probe, "tenants"),
      users: await countIfTable(probe, "users"),
      branches: await countIfTable(probe, "branches"),
      products: await countIfTable(probe, "products"),
      customers: await countIfTable(probe, "customers"),
      suppliers: await countIfTable(probe, "suppliers"),
      salesRows: await countIfTable(probe, "retail_sales"),
      cashCounts: await countIfTable(probe, "retail_cash_counts"),
    };
  } finally {
    await probe.end().catch(() => {});
  }
  if (!healDecision(facts)) {
    log(`Partial database holds real shop data (${JSON.stringify(facts)}); not auto-rebuilding.`);
    return false;
  }
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const backupName = `${DB_NAME}_backup_${stamp}`;
  const admin = await pgClient("postgres", { retryUntilReadyMs: 180_000 });
  try {
    await admin.query(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid <> pg_backend_pid()",
      [DB_NAME]);
    await admin.query(`ALTER DATABASE ${DB_NAME} RENAME TO ${backupName}`);
    await admin.query(`CREATE DATABASE ${DB_NAME}`);
  } finally {
    await admin.end().catch(() => {});
  }
  log(`Self-heal: incomplete first-setup database moved aside as ${backupName} (nothing deleted); rebuilding clean.`);
  return true;
}

// ----------------------------------------------------------------
// Update safety (owner Dec 24, 2026: "professional kam krna h,
// update krny sy file ni khrb honi chahye koi b, na e record koi
// khrb hona chahaye"). Every update route — electron-updater on
// the main computer, the LAN package on counters, a manual
// installer — ends with this launcher starting the new version
// against the shop's existing database, so this first boot after
// a version change is the one chokepoint that can protect every
// route at once:
//
//   1. BEFORE any database file runs: if this boot follows a
//      version change and a real shop exists, take a full
//      pg_dump backup into Backup/PreUpdate/ and PROVE it is a
//      good backup — non-empty file AND pg_restore --list can
//      read its table data back. If the backup cannot be made or
//      cannot be verified, the update stops here with a clear
//      message and no database file runs at all (fail closed).
//   2. BEFORE the update: snapshot the record counts of every
//      protected shop table into update-safety.json.
//   3. AFTER the database files run: count again. Any protected
//      table with FEWER records than before the update stops the
//      POS from opening, with the verified backup path in the
//      message — an update must never silently lose a record.
//      Counts that stayed the same or grew pass, and the result
//      is written back into update-safety.json.
//
// A normal same-version start skips all of this (the cached-ready
// fast path already proved the shop), so daily opening is not
// slowed down.
export const UPDATE_PROTECTED_TABLES = [
  "tenants", "users", "branches", "products", "customers",
  "suppliers", "retail_sales", "retail_line_items",
  "retail_sale_returns", "retail_cash_counts", "retail_cash_movements",
];

export function recordCountDrops(before, after) {
  const drops = [];
  for (const table of UPDATE_PROTECTED_TABLES) {
    const b = Number(before?.[table] ?? 0);
    const a = Number(after?.[table] ?? 0);
    if (a < b) drops.push({ table, before: b, after: a });
  }
  return drops;
}

export function countsShowRealShop(counts) {
  return UPDATE_PROTECTED_TABLES.some((t) => Number(counts?.[t] ?? 0) > 0);
}

// pg_restore --list output carries one "TABLE DATA" line per
// table whose rows are inside the dump. A listing with none of
// those is a header-only or corrupt file — not a backup anyone
// could restore the shop from.
export function backupListingLooksValid(listingText) {
  return typeof listingText === "string" && /;\s*\d+\s+\d+\s+TABLE DATA\s/.test(listingText);
}

function updateSafetyFile() { return join(HOME_DIR, "update-safety.json"); }

function writeUpdateSafety(record) {
  try {
    const file = updateSafetyFile();
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n");
    renameSync(tmp, file);
  } catch { /* the log lines still carry the outcome */ }
}

async function snapshotRecordCounts() {
  let client;
  try {
    client = await pgClient(DB_NAME, { retryUntilReadyMs: 180_000 });
  } catch (e) {
    if (e.code === "3D000") return null; // database does not exist yet: fresh install
    throw e;
  }
  try {
    const counts = {};
    for (const table of UPDATE_PROTECTED_TABLES) {
      counts[table] = await countIfTable(client, table);
    }
    return counts;
  } finally {
    await client.end().catch(() => {});
  }
}

function runVerifiedPgDump(binDir, outFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(join(binDir, `pg_dump${EXE}`), [
      "-h", "127.0.0.1", "-p", String(PG_PORT), "-U", "postgres",
      "-Fc", "-f", outFile, DB_NAME,
    ], { windowsHide: true });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      reject(new Error("The pre-update backup timed out."));
    }, 10 * 60 * 1000);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`The pre-update backup failed: ${err.slice(-500)}`));
    });
  });
}

function verifyBackupFile(binDir, file) {
  let size = 0;
  try { size = statSync(file).size; } catch { /* missing file */ }
  if (!size) return { ok: false, reason: "the backup file is empty" };
  const listed = spawnSync(join(binDir, `pg_restore${EXE}`), ["--list", file], {
    encoding: "utf8", windowsHide: true, timeout: 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (listed.status !== 0) {
    return { ok: false, reason: `pg_restore could not read the backup (${String(listed.stderr || "").slice(-300)})` };
  }
  if (!backupListingLooksValid(listed.stdout)) {
    return { ok: false, reason: "the backup holds no table data" };
  }
  return { ok: true, sizeBytes: size };
}

async function prepareUpdateSafety(binDir) {
  const toVersion = process.env.OFFLINE_VERSION || "dev";
  const prev = readReadyState();
  const fromVersion = prev?.version || null;
  if (!fromVersion || fromVersion === toVersion) return null;
  const countsBefore = await snapshotRecordCounts();
  if (!countsBefore || !countsShowRealShop(countsBefore)) return null;
  log(`Update detected (${fromVersion} -> ${toVersion}): taking a verified backup of the shop database before any database file runs...`);
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const dir = join(backupRoot(HOME_DIR), "PreUpdate");
  mkdirSync(dir, { recursive: true });
  const backupPath = join(dir, `shop-before-update-${stamp}.dump`);
  const tmpPath = `${backupPath}.part-${process.pid}`;
  try {
    await runVerifiedPgDump(binDir, tmpPath);
    renameSync(tmpPath, backupPath);
  } catch (e) {
    try { rmSync(tmpPath, { force: true }); } catch { /* best effort */ }
    throw new Error(
      `The update stopped before changing anything: ${e.message} ` +
      "Your shop data was not touched. Please free some disk space, restart the computer and open the POS again.");
  }
  const check = verifyBackupFile(binDir, backupPath);
  if (!check.ok) {
    throw new Error(
      `The update stopped before changing anything: the safety backup could not be verified (${check.reason}). ` +
      "Your shop data was not touched. Please restart the computer and open the POS again; if this repeats, contact support.");
  }
  const safety = {
    status: "backup-verified",
    fromVersion, toVersion,
    at: new Date().toISOString(),
    backupPath, backupSizeBytes: check.sizeBytes,
    countsBefore,
  };
  writeUpdateSafety(safety);
  log(`Pre-update backup verified: ${backupPath} (${check.sizeBytes} bytes). Record counts noted; the update can now run.`);
  return safety;
}

async function verifyUpdateSafety(safety) {
  const countsAfter = await snapshotRecordCounts();
  const drops = recordCountDrops(safety.countsBefore, countsAfter || {});
  if (drops.length) {
    writeUpdateSafety({ ...safety, status: "FAILED-record-count-drop", countsAfter, drops, failedAt: new Date().toISOString() });
    const detail = drops.map((d) => `${d.table}: ${d.before} -> ${d.after}`).join(", ");
    log(`Update safety check FAILED: records dropped (${detail}). Verified pre-update backup: ${safety.backupPath}`);
    throw new Error(
      `The update check found fewer records than before the update (${detail}). ` +
      "The POS stopped to protect your data — nothing was deleted by this check. " +
      `A verified backup taken just before the update is saved at ${safety.backupPath}. ` +
      "Please contact support and share this message before using this computer.");
  }
  writeUpdateSafety({ ...safety, status: "verified", countsAfter, verifiedAt: new Date().toISOString() });
  log("Update safety check passed: backup verified before the update and every record count is safe — no record lost.");
}

async function verifyCachedReadyState() {
  const state = readReadyState();
  if (!state || state.version !== (process.env.OFFLINE_VERSION || "dev")) return false;
  const seedMarkerName = `.seed-checked-${process.env.OFFLINE_VERSION || "dev"}`;
  const seedChecked = [HOME_DIR, process.env.OFFLINE_SEED_DIR, HERE]
    .filter(Boolean)
    .some((dir) => existsSync(join(dir, seedMarkerName)));
  if (!seedChecked) return false;
  let client = null;
  try {
    client = await pgClient(DB_NAME, {
      retryUntilReadyMs: 180_000,
      connectionTimeoutMillis: 5_000, query_timeout: 10_000,
      statement_timeout: 10_000, lock_timeout: 5_000,
    });
    const r = await client.query(
      `SELECT (SELECT count(*)::int FROM _offline_applied) AS applied_count,
              (SELECT slug FROM tenants WHERE slug = 'cashcarry' LIMIT 1) AS tenant_slug`,
    );
    return readyStateMatches(state, {
      version: process.env.OFFLINE_VERSION || "dev",
      appliedCount: r.rows[0]?.applied_count,
      tenantSlug: r.rows[0]?.tenant_slug,
      seedChecked,
    });
  } catch {
    return false;
  } finally {
    if (client) await client.end().catch(() => {});
  }
}

async function applyMigrations(env, attempt = 0) {
  // Warm path ek hi connection (audit Dec 17): pehle admin connect
  // + query + disconnect, phir doosra connect — roz ke start par
  // database maujood hoti hai, seedha usi se connect karo.
  let client;
  try {
    client = await pgClient(DB_NAME, { retryUntilReadyMs: 180_000 });
  } catch (e) {
    if (e.code !== "3D000") throw e; // database does not exist yet
    const admin = await pgClient("postgres", { retryUntilReadyMs: 180_000 });
    try {
      await admin.query(`CREATE DATABASE ${DB_NAME}`);
    } finally {
      await admin.end().catch(() => {});
    }
    client = await pgClient(DB_NAME, { retryUntilReadyMs: 180_000 });
  }
  try {
    // Fast path: CREATE TABLE IF NOT EXISTS har start par DDL
    // write/lock leta tha. Pehle SELECT; table na ho tabhi banao.
    let appliedRows;
    try {
      appliedRows = (await client.query("SELECT file FROM _offline_applied")).rows;
    } catch (e) {
      if (e.code !== "42P01") throw e;
      await client.query(
        "CREATE TABLE IF NOT EXISTS _offline_applied (file text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      appliedRows = [];
    }
    const applied = new Set(appliedRows.map((r) => r.file));
    const jobs = [];
    const migDir = join(ROOT, "infra", "db", "init");
    for (const file of readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort()) {
      if (!applied.has(file)) jobs.push({ key: file, path: join(migDir, file) });
    }
    const offDir = join(HERE, "sql");
    for (const file of readdirSync(offDir).filter((f) => f.endsWith(".sql")).sort()) {
      const key = `offline/${file}`;
      if (!applied.has(key)) jobs.push({ key, path: join(offDir, file) });
    }
    if (jobs.length) log(`Applying ${jobs.length} database files...`);
    let count = 0;
    for (const job of jobs) {
      // Har file ka naam status mein: lambi migration par splash
      // "Starting database" par atka nahi lagta, progress dikhta
      // hai aur watchdog ko fresh status milta hai.
      log(`Database update ${count + 1}/${jobs.length}: ${job.key}`);
      const sql = prepareMigrationSql(readFileSync(job.path, "utf8"), env.OFFLINE_DB_PASSWORD);
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO _offline_applied(file) VALUES ($1)", [job.key]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        const err = new Error(`Database file ${job.key} failed and was rolled back: ${e.message}`);
        err.code = e.code;
        err.jobKey = job.key;
        throw err;
      }
      count++;
      if (count % 25 === 0 || count === jobs.length) {
        log(`Database files: ${count}/${jobs.length}`);
      }
    }
    if (count) {
      log(`Applied ${count} database files (schema up to date).`);
      // Planner stats fresh karna zaroori hai lekin POS khulne
      // ke raste mein nahi (owner Dec 18 74s): bari shop par
      // ANALYZE boot ko minute tak rok sakta tha. Background
      // mein alag connection par, 2 minute baad jab POS khul
      // chuka ho; fail ho to autovacuum khud sambhal lega.
      setTimeout(() => {
        pgClient(DB_NAME, { retryUntilReadyMs: 60_000 })
          .then(async (bg) => {
            try { await bg.query("ANALYZE"); log("Database statistics refreshed in the background."); }
            finally { await bg.end().catch(() => {}); }
          })
          .catch(() => {});
      }, 300_000).unref?.();
    }
    // Keep the app role password in step with this PC's settings
    // file: if .env.local was ever regenerated (or the role came
    // from an older install), the POS would fail every database
    // login while setup looked fine. Trust auth locally, so sync
    // it on every start — cheap and self-healing.
    if (/^[A-Za-z0-9_-]+$/.test(env.OFFLINE_DB_PASSWORD)) {
      // ALTER ROLE har start par catalog write + WAL tha. Sirf
      // tab karo jab password badla ho ya nayi migration lagi ho;
      // marker mein password nahi, sirf uska hash hai.
      const markerFile = join(DATA, ".pos-app-password-synced");
      const markerValue = createHash("sha256").update(env.OFFLINE_DB_PASSWORD).digest("hex");
      let markerMatches = false;
      try { markerMatches = readFileSync(markerFile, "utf8").trim() === markerValue; } catch { /* first sync */ }
      if (!markerMatches || count > 0) {
        const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname='pos_app'");
        if (role.rowCount) {
          await client.query(`ALTER ROLE pos_app PASSWORD '${env.OFFLINE_DB_PASSWORD}'`);
          try { writeFileSync(markerFile, markerValue, { mode: 0o600 }); } catch { /* best effort */ }
        }
      }
    }
  } catch (e) {
    if (attempt === 0 && isAlreadyExistsError(e)) {
      await client.end().catch(() => {});
      log(`Database file ${e.jobKey} hit existing objects from an incomplete first setup; checking self-heal...`);
      if (await healPartialDatabase()) return applyMigrations(env, 1);
    }
    throw e;
  } finally {
    await client.end().catch(() => {});
  }
}

export async function setupDatabase() {
  startStartupHeartbeat();
  const foundBinDir = pgBinDir();
  if (!foundBinDir) {
    throw new Error(
      "PostgreSQL was not found on this PC. Install it once with: " +
        "sudo apt install postgresql-16  (see offline/README.md)",
    );
  }
  const env = loadOrCreateEnv();
  mkdirSync(DATA, { recursive: true });
  // Prove the data folder is writable before initdb, with a plain
  // message instead of a raw initdb failure on a locked profile.
  try {
    const probe = join(DATA, ".write-test");
    writeFileSync(probe, "ok");
    rmSync(probe, { force: true });
  } catch (e) {
    throw new Error(
      `The POS data folder ${DATA} is not writable (${e.code || e.message}). ` +
      "Please restart the computer and try again; your shop data is safe.");
  }
  const binDir = ensurePgBinDir(foundBinDir, { probeInitdb: !existsSync(join(PGDATA, "PG_VERSION")) });
  if (process.getuid && process.getuid() === 0) {
    spawnSync("chown", ["-R", "postgres:postgres", DATA]);
  }
  if (!existsSync(join(PGDATA, "PG_VERSION"))) {
    // A failed first initdb can leave a non-empty pgdata with no
    // PG_VERSION; initdb then refuses every retry ("directory
    // exists but is not empty") forever. Move the incomplete
    // folder aside (nothing deleted) and create clean — but ONLY
    // when nothing in the folder looks like a real database
    // cluster. Dec 24, 2026 hardening: a real cluster always has
    // PG_VERSION, so a folder with cluster folders (base, global,
    // pg_wal, ...) but no PG_VERSION is a damaged real shop
    // database, never a failed first setup; renaming it aside and
    // seeding fresh would hide the shop's whole data. In that
    // case stop with a clear message and touch nothing.
    if (existsSync(PGDATA) && readdirSync(PGDATA).length > 0) {
      const entries = readdirSync(PGDATA);
      if (!incompletePgdataDecision(entries)) {
        throw new Error(
          "The local database folder looks like a real shop database but its version file is missing. " +
          "The POS stopped to protect your data: nothing was moved, renamed or changed. " +
          "Please contact support and share this message.");
      }
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const aside = `${PGDATA}-incomplete-${stamp}`;
      renameSync(PGDATA, aside);
      log(`Incomplete first-setup database folder moved aside as ${aside} (nothing deleted).`);
    }
    log("First run: creating the local database folder...");
    writeStartupStatus();
    runPg(binDir, "initdb", initdbArgs(PGDATA));
    writeStartupStatus();
  }
  // Password-auth heal (v1.1.25): loopback trust, data safe.
  let hbaChanged = false;
  try {
    const hbaPath = join(PGDATA, "pg_hba.conf");
    if (existsSync(hbaPath)) {
      const healed = healLoopbackTrustHba(readFileSync(hbaPath, "utf8"));
      if (healed.changed) {
        writeFileSync(hbaPath, healed.hba);
        hbaChanged = true;
        log("Local database login rule healed (loopback trust); shop data untouched.");
      }
    }
  } catch (e) {
    log(`pg_hba heal skipped: ${e.message}`);
  }
  const dbPhaseAt = Date.now();
  // Fast path (normal roz ka start): database pehle se chal rahi
  // hai aur query ka jawab de rahi hai to pg_ctl status spawn,
  // port scan aur heal checks sab skip — seedha migrations check.
  // Yehi checks har start par seconds se minutes tak le jate thay.
  const dbAlreadyReady = !hbaChanged
    && existsSync(join(PGDATA, "PG_VERSION"))
    && await portOpen(PG_PORT)
    && await databaseAnswersQuery();
  if (dbAlreadyReady) {
    log(`Local database already running on port ${PG_PORT}; fast start.`);
  } else {
    let status = runPg(binDir, "pg_ctl", ["-D", PGDATA, "status"], { allowFail: true, timeout: 15_000 });
    if (status.status === 0 && hbaChanged) {
      runPg(binDir, "pg_ctl", ["-D", PGDATA, "-m", "fast", "stop"], { allowFail: true, timeout: 30_000 });
      status = runPg(binDir, "pg_ctl", ["-D", PGDATA, "status"], { allowFail: true, timeout: 15_000 });
    }
    if (status.status === 0 && !(await portOpen(PG_PORT))) {
      // Stale postmaster / recovery hang: pg_ctl says running lekin
      // port band hai, app "Starting database" par atka rehta tha.
      // Thoda wait, phir saaf stop + fresh start. Data safe.
      log("Database process exists but its port is closed; waiting briefly before heal restart.");
      try { await waitForDatabase(15_000); } catch {
        log("Database port still closed; healing with a clean database restart. Shop data is safe.");
        runPg(binDir, "pg_ctl", ["-D", PGDATA, "-m", "fast", "-w", "-t", "20", "stop"],
          { allowFail: true, timeout: 25_000 });
        status = runPg(binDir, "pg_ctl", ["-D", PGDATA, "status"], { allowFail: true, timeout: 15_000 });
        if (status.status === 0 && !(await portOpen(PG_PORT))) {
          runPg(binDir, "pg_ctl", ["-D", PGDATA, "-m", "immediate", "stop"],
            { allowFail: true, timeout: 15_000 });
          status = runPg(binDir, "pg_ctl", ["-D", PGDATA, "status"], { allowFail: true, timeout: 15_000 });
        }
      }
    }
    if (status.status === 0 && await portOpen(PG_PORT) &&
        (await databaseState()) === "recovering") {
      // Recovery is not wedged: restarting it replays WAL again.
      await waitForDatabaseReady();
    }
    if (status.status === 0 && await portOpen(PG_PORT) && !(await databaseAnswersQuery())) {
      log("Database port is open but queries do not answer; healing with a clean database restart. Shop data is safe.");
      runPg(binDir, "pg_ctl", ["-D", PGDATA, "-m", "fast", "-w", "-t", "20", "stop"],
        { allowFail: true, timeout: 25_000 });
      status = runPg(binDir, "pg_ctl", ["-D", PGDATA, "status"], { allowFail: true, timeout: 15_000 });
      if (status.status === 0) {
        runPg(binDir, "pg_ctl", ["-D", PGDATA, "-m", "immediate", "stop"],
          { allowFail: true, timeout: 15_000 });
        status = runPg(binDir, "pg_ctl", ["-D", PGDATA, "status"], { allowFail: true, timeout: 15_000 });
      }
    }
    if (status.status !== 0 && await portOpen(PG_PORT)) {
      // Port par koi aur (purani) database chal rahi hai — us se
      // connect karne par password auth fail hota tha. Apni database
      // agle free port par chalao, data wahi apna pgdata.
      for (let candidate = PG_PORT + 1; candidate <= PG_PORT + 10; candidate++) {
        if (!(await portOpen(candidate))) {
          log(`Database port ${PG_PORT} is busy with another program; using ${candidate} for this POS.`);
          PG_PORT = candidate;
          break;
        }
      }
    }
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
        // Small fixed footprint: a counter PC is not a database
        // server, and default shared_buffers/work_mem let postgres
        // sit on RAM the till needs (owner Dec 15: system slow).
        "-o", IS_WINDOWS
          ? `-p ${PG_PORT} -c listen_addresses=127.0.0.1 ${PG_LIMITS}`
          // Quote the socket dir: postgres splits -o on spaces, so a
          // home path with a space broke database start (CI smoke).
          : `-p ${PG_PORT} -k '${DATA.replace(/'/g, "'\\''")}' -c listen_addresses=127.0.0.1 ${PG_LIMITS}`,
        "start",
      ], { stdio: "ignore", timeout: 30_000, allowFail: true });
      await waitForDatabase();
      log("Local database is ready.");
    }
  }
  logPhase("database", dbPhaseAt);
  try { writeFileSync(join(HOME_DIR, "pg-port.txt"), String(PG_PORT)); } catch { /* best effort */ }
  const migPhaseAt = Date.now();
  if (await verifyCachedReadyState()) {
    log("Database already checked for this version; opening without repeating database load.");
    logPhase("cached-ready", migPhaseAt);
    return { binDir, env, readyCached: true };
  }
  log("Checking database files...");
  // Update safety (owner Dec 24): on the first boot after a
  // version change, a verified backup + record counts come
  // BEFORE any database file runs, and the counts are verified
  // again after — an update can never cost a file or a record.
  const updateSafety = await prepareUpdateSafety(binDir);
  await applyMigrations(env);
  if (updateSafety) await verifyUpdateSafety(updateSafety);
  logPhase("migrations", migPhaseAt);
  log("Database check complete.");
  return { binDir, env, readyCached: false };
}

export function databaseUrls(env) {
  const app = `postgres://pos_app:${env.OFFLINE_DB_PASSWORD}@127.0.0.1:${PG_PORT}/${DB_NAME}`;
  const admin = `postgres://postgres@127.0.0.1:${PG_PORT}/${DB_NAME}`;
  return { app, admin };
}

let backupRunning = false;
async function dailyBackup(binDir) {
  if (backupRunning) return;
  backupRunning = true;
  try {
    ensureSystemFolders(HOME_DIR, MAIN_SYSTEM);
    await runDailyBackup({
      homeDir: HOME_DIR,
      pgDumpPath: join(binDir, `pg_dump${EXE}`),
      pgPort: PG_PORT,
      dbName: DB_NAME,
      retentionDays: Number(process.env.OFFLINE_BACKUP_RETENTION_DAYS || 14),
      log,
    });
  } catch (e) {
    // A failed backup must never stop selling; it is recorded in
    // each system's backup-history and retried on the next check.
    log(`Daily backup could not finish: ${e.message}`);
  } finally {
    backupRunning = false;
  }
}

async function main() {
  const mode = process.argv[2] || "start";
  startStartupHeartbeat();
  // Printer database se independent hai: setup/seed ke sath
  // parallel start, POS khulne ke raste mein sequential nahi.
  // Printer service is supervised by the desktop app itself
  // (main + counter, owner Dec 22): the launcher must not own
  // it, or a launcher heal/restart kills printing. Standalone
  // launcher runs (no desktop app) still start it here.
  const printerPromise = mode === "setup" || process.env.OFFLINE_PRINTER_EXTERNAL === "1" ? null : startPrinter({
    port: PRINTER_PORT,
    accessFile: join(HOME_DIR, "counter-access.json"),
    registryFile: join(countersRoot(HOME_DIR), "registry.json"),
  })
    .then((printer) => {
      log(`Printer service ready on http://127.0.0.1:${PRINTER_PORT} (inside this app).`);
      return printer;
    })
    .catch((e) => {
      log(`Printer service port ${PRINTER_PORT} is busy (${e.code || e.message}); continuing without starting a second one.`);
      return { close() {} };
    });
  let printer = { close() {} };
  if (printerPromise) printerPromise.then((p) => { printer = p; });

  // Fast open (owner Dec 21, 58s cold start): pehle sab sequential
  // tha — database start, migrations, seed, PHIR POS app (Next)
  // cold load. System on karne par dono cold cheezein ek ke baad
  // ek chalti theen aur splash "Starting database" par 58s rukta
  // tha. Ab POS app database ke SAATH parallel start hoti hai:
  // uska module load / health jawab database start ke doran hi ho
  // jata hai. Desktop window tabhi khulta hai jab launcher
  // "POS ready to open" likhe (database + seed complete), is liye
  // login kabhi aadhi-tayyar database par nahi khulta.
  const earlyEnv = loadOrCreateEnv();
  let app = null;
  let appSpawnedPgPort = null;
  let appExitedEarly = false;
  let readyToOpen = false;
  let stopping = false;
  let binDirForStop = null;

  const spawnApp = (env) => {
    const urls = databaseUrls(env);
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
      appArgs = [nextBin, "start", "-p", String(APP_PORT), "-H", APP_HOST];
      log("Starting POS app (built version)...");
    } else {
      appArgs = [nextBin, "dev", "-p", String(APP_PORT), "-H", APP_HOST];
      log("Starting POS app (dev version, first start is slower)...");
    }
    appSpawnedPgPort = PG_PORT;
    appExitedEarly = false;
    const child = spawn(process.env.OFFLINE_NODE || process.execPath, appArgs, {
      cwd: appCwd,
      windowsHide: true,
      stdio: "inherit",
      env: {
        ...process.env,
        DATABASE_URL_APP: urls.app,
        DATABASE_URL: urls.app,
        AUTH_SECRET: env.AUTH_SECRET,
        COOKIE_SECURE: "false",
        OFFLINE_POS: "1",
        OFFLINE_HOME_DIR: HOME_DIR,
        OFFLINE_BACKUP_FOLDER: backupRoot(HOME_DIR),
        OFFLINE_COUNTERS_FOLDER: countersRoot(HOME_DIR),
        OFFLINE_BACKUP_STATUS_FILE: backupStatusFile(HOME_DIR),
        PORT: String(APP_PORT),
        HOSTNAME: APP_HOST, // loopback behind the counter gate in the desktop app
        // The offline POS must never call the live server.
        NEXT_PUBLIC_OFFLINE_POS: "1",
        ELECTRON_RUN_AS_NODE: "1",
        NODE_OPTIONS: "--max-old-space-size=768",
      },
    });
    try { writeFileSync(join(HOME_DIR, "app.pid"), String(child.pid)); } catch { /* best effort */ }
    child.on("exit", async (code) => {
      if (child === app) {
        try { rmSync(join(HOME_DIR, "app.pid"), { force: true }); } catch { /* best effort */ }
      }
      if (stopping || child !== app) return;
      if (!readyToOpen) {
        // Database tayyar honay se pehle POS app band ho jaye to
        // database setup na girao — ready honay par dobara start
        // ho jayegi (neeche respawn check).
        appExitedEarly = true;
        log(`POS app exited early with code ${code}; it will restart when the database is ready.`);
        return;
      }
      // Update overlap: purani POS app port par healthy serve kar
      // rahi ho to nayi copy EADDRINUSE se band hoti hai. Database
      // band kar ke healthy POS ko bhi na girao; launcher zinda rakho.
      const healthy = await new Promise((resolveProbe) => {
        const req = http.get(
          { host: "127.0.0.1", port: APP_PORT, path: "/login", timeout: 3000 },
          (res) => { res.resume(); resolveProbe(res.statusCode < 500); },
        );
        req.on("error", () => resolveProbe(false));
        req.on("timeout", () => { req.destroy(); resolveProbe(false); });
      }).catch(() => false);
      if (healthy) {
        log(`POS app copy exited (${code}) but the POS already open on port ${APP_PORT} is healthy; keeping database running.`);
        return;
      }
      log(`POS app exited with code ${code}; startup watchdog will heal/relaunch.`);
      stop(code ?? 1);
    });
    return child;
  };

  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    log("Stopping POS app, printer and database...");
    if (app && app.pid) {
      if (IS_WINDOWS) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { windowsHide: true });
      else app.kill("SIGTERM");
    }
    try { printer.close(); } catch { /* already closed */ }
    setTimeout(() => {
      if (binDirForStop) {
        // Fast shutdown checkpoints first, so the next cold open
        // has almost no WAL to replay.
        runPg(binDirForStop, "pg_ctl",
          ["-D", PGDATA, "-m", "fast", "-w", "-t", "20", "stop"],
          { allowFail: true, timeout: 25_000 });
      }
      process.exit(code);
    }, 800);
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));

  if (mode !== "setup") {
    app = spawnApp(earlyEnv);
    log(`POS app loading in parallel with the database (port ${APP_PORT}).`);
  }

  let binDir; let env; let readyCached = false;
  try {
    ({ binDir, env, readyCached } = await setupDatabase());
    binDirForStop = binDir;
    if (readyCached) {
      log("Shop account and settings already checked for this version.");
    } else {
      const urls = databaseUrls(env);
      const { seedShop } = await import("./seed.mjs");
      log("Checking shop account and settings...");
      const seedPhaseAt = Date.now();
      await seedShop(urls.admin, process.env.OFFLINE_SEED_DIR || HERE);
      logPhase("shop-check", seedPhaseAt);
      log("Shop check complete.");
      // Cache only after migrations AND seed/heal completed.
      const client = await pgClient(DB_NAME, { retryUntilReadyMs: 60_000 });
      try {
        const r = await client.query(
          "SELECT count(*)::int AS applied_count FROM _offline_applied");
        writeReadyState(r.rows[0]?.applied_count);
      } finally {
        await client.end().catch(() => {});
      }
    }
  } catch (e) {
    // Parallel POS app orphan na reh jaye: setup fail ho to app
    // band karke error upar, watchdog saaf relaunch karega.
    if (app && app.pid) {
      if (IS_WINDOWS) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { windowsHide: true });
      else app.kill("SIGTERM");
    }
    try { printer.close(); } catch { /* already closed */ }
    throw e;
  }
  // Cash Extra correction (owner Dec 30, 2026 — v1.1.192
  // hardening): the ONE wrong Rs 155 Cash Extra entry from the
  // 27 Dec card-only day. It runs HERE — on every start, whether
  // the ready-cache above skipped the seed or not, on its own
  // connection — because under 190/191 the seed's version-marker
  // fast path and this launcher's ready cache could both skip
  // the seed pass for a whole version, and the seed's silent
  // catch buried the one attempt that did run, so the correction
  // never applied on the owner's MAIN and nobody could see why.
  // The runner logs its outcome on EVERY start (look for
  // "[cash-extra-correction]" in this log) and writes
  // cash-extra-correction.json in the app data folder. It never
  // blocks startup.
  try {
    const { runDec30CashExtraCorrectionStandalone } = await import("./cash-extra-correction.mjs");
    const urls = databaseUrls(env);
    await runDec30CashExtraCorrectionStandalone(urls.admin, {
      log: (m) => log(m),
      resultFile: join(HOME_DIR, "cash-extra-correction.json"),
    });
  } catch (e) {
    log(`[cash-extra-correction] runner failed to run: ${e?.message || e}`);
  }
  recordMainStatus(HOME_DIR, { hostname: hostname() || null, ownerReady: false });
  if (mode === "setup") {
    await dailyBackup(binDir);
    log("Setup complete. Database is running on this PC.");
    return;
  }

  // Database port badla ho (purana port busy tha) ya POS app
  // early band ho gayi ho to sahi settings ke saath dobara start.
  if (!app || appExitedEarly || appSpawnedPgPort !== PG_PORT) {
    if (app && app.pid && !appExitedEarly) {
      log(`Database port changed to ${PG_PORT}; restarting POS app with the right settings.`);
      if (IS_WINDOWS) spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], { windowsHide: true });
      else app.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 500));
    }
    app = spawnApp(env);
  }
  readyToOpen = true;
  log("POS ready to open.");
  log(`Open the POS in the browser: http://127.0.0.1:${APP_PORT}`);
  // Warm the login route in the background so the first window
  // does not pay Next's cold route load. Never blocks opening.
  setTimeout(() => {
    const req = http.get(
      { host: "127.0.0.1", port: APP_PORT, path: "/login", timeout: 10_000 },
      (res) => res.resume(),
    );
    req.on("error", () => {});
    req.on("timeout", () => req.destroy());
  }, 250).unref?.();
  // Keep WAL short while the shop is open. checkpoint_timeout is
  // already 1 minute; this explicit background checkpoint also
  // covers a database started by an older version with old limits.
  const checkpointTimer = setInterval(() => {
    pgClient(DB_NAME, {
      connectionTimeoutMillis: 5_000, query_timeout: 30_000,
      statement_timeout: 30_000,
    }).then(async (client) => {
      try { await client.query("CHECKPOINT"); }
      finally { await client.end().catch(() => {}); }
    }).catch(() => {});
  }, 5 * 60 * 1000);
  checkpointTimer.unref?.();
  // Heartbeat chalta rehta hai: Next ka cold start bhi lamba ho
  // sakta hai aur watchdog use beech mein kill na kare (300s
  // hard cap phir bhi heal kar deta hai agar asal mein atka ho).
  // Daily backup in the background: once now if today's is missing,
  // then an hourly check so a computer left on overnight still gets
  // the new day's backup. Never blocks punching.
  // Backup khulne ke 3 minute baad: subah pehle open par pg_dump
  // aur POS cold start ek sath CPU kha kar 70s laga dete thay.
  setTimeout(() => { void dailyBackup(binDir); }, 600_000).unref?.();
  const backupTimer = setInterval(() => { void dailyBackup(binDir); }, 60 * 60 * 1000);
  backupTimer.unref?.();
}

import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`[offline-pos] ${e.message}`); process.exit(1); });
}
