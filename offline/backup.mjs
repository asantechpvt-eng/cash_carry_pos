// Offline backup + per-system folders (owner Dec 15, 2026).
//
// Every system gets its own clear folder on the main computer:
//   Counters/Main Computer/   status.json + backup-history.jsonl
//   Counters/Counter 1/       status.json + backup-history.jsonl
//   Counters/Counter 2/       ...
//   Backup/Main Computer/Daily/2026-12-15/Main Computer Backup 2026-12-15.dump
//   Backup/Counter 1/Daily/2026-12-15/Counter 1 Backup 2026-12-15.dump
// The shop database lives once on the main computer; the daily dump
// is copied into each system's own Backup folder with that system's
// clear name, so no system's backup is mixed with another's.
// Daily folders older than the retention window are pruned.

import { spawn } from "node:child_process";
import {
  appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync,
  readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MAIN_SYSTEM = "Main Computer";
export const DEFAULT_RETENTION_DAYS = 14;
// Counter seats are 1..79 (Counter 1, 2, 3, ... as many counter
// systems as the shop adds). 80..89 are Supervisor tills and
// 90..99 Owner tills, so a counter computer is never named into
// their numbers (owner Dec 18, 2026).
export const MAX_COUNTER_NO = 79;

export function sanitizeSystemName(name) {
  const clean = String(name || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return clean || "Counter";
}

export function backupRoot(homeDir) { return join(homeDir, "Backup"); }
export function countersRoot(homeDir) { return join(homeDir, "Counters"); }
export function systemDataDir(homeDir, systemName) {
  return join(countersRoot(homeDir), sanitizeSystemName(systemName));
}
export function systemBackupDir(homeDir, systemName) {
  return join(backupRoot(homeDir), sanitizeSystemName(systemName));
}
export function backupStatusFile(homeDir) {
  return join(backupRoot(homeDir), "backup-status.json");
}

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fallback; }
}

export function ensureSystemFolders(homeDir, systemName) {
  const name = sanitizeSystemName(systemName);
  const dataDir = systemDataDir(homeDir, name);
  const dailyDir = join(systemBackupDir(homeDir, name), "Daily");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(dailyDir, { recursive: true });
  return { name, dataDir, backupDir: systemBackupDir(homeDir, name), dailyDir };
}

function registryFile(homeDir) { return join(countersRoot(homeDir), "registry.json"); }

export function listSystems(homeDir) {
  const registry = readJson(registryFile(homeDir), { counters: {} });
  const counters = Object.values(registry.counters || {})
    .map((c) => c.name)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return [MAIN_SYSTEM, ...counters];
}

/**
 * Give every counter computer its own permanent clear name
 * (Counter 1, Counter 2, ...) keyed by its device id, and keep its
 * status in its own folder. Same computer = same name forever,
 * even when the router gives it a new IP address.
 */
export function assignCounter(homeDir, { deviceId, hostname, address, version, ownerReady } = {}) {
  mkdirSync(countersRoot(homeDir), { recursive: true });
  const registry = readJson(registryFile(homeDir), { counters: {} });
  registry.counters = registry.counters || {};
  const key = String(deviceId || hostname || address || "unknown-counter");
  let entry = registry.counters[key];
  if (!entry) {
    const used = new Set(Object.values(registry.counters).map((c) => c.name));
    let n = 1;
    while (n <= MAX_COUNTER_NO && used.has(`Counter ${n}`)) n++;
    if (n > MAX_COUNTER_NO) {
      // Every counter seat name is taken. Refuse a Supervisor /
      // Owner number instead of silently mixing this computer
      // into their name; the caller logs it and the counter
      // still connects (its till user decides the hisaab).
      throw new Error(
        `All counter numbers from 1 to ${MAX_COUNTER_NO} are already used by other systems. ` +
          "Remove an old counter system before adding another one.",
      );
    }
    entry = { name: `Counter ${n}`, deviceId: key, firstSeenAt: new Date().toISOString() };
    registry.counters[key] = entry;
  }
  entry.hostname = hostname || entry.hostname || null;
  entry.address = address || entry.address || null;
  entry.version = version || entry.version || null;
  entry.lastSeenAt = new Date().toISOString();
  writeJsonAtomic(registryFile(homeDir), registry);
  const folders = ensureSystemFolders(homeDir, entry.name);
  writeJsonAtomic(join(folders.dataDir, "status.json"), {
    system: entry.name,
    role: "counter",
    hostname: entry.hostname,
    address: entry.address,
    version: entry.version,
    firstSeenAt: entry.firstSeenAt,
    lastSeenAt: entry.lastSeenAt,
    mainOwnerLoggedIn: !!ownerReady,
    backupFolder: folders.backupDir,
  });
  return entry.name;
}

export function recordMainStatus(homeDir, { hostname, address, version, ownerReady } = {}) {
  const folders = ensureSystemFolders(homeDir, MAIN_SYSTEM);
  writeJsonAtomic(join(folders.dataDir, "status.json"), {
    system: MAIN_SYSTEM,
    role: "main",
    hostname: hostname || null,
    address: address || null,
    version: version || null,
    lastSeenAt: new Date().toISOString(),
    ownerLoggedIn: !!ownerReady,
    backupFolder: folders.backupDir,
  });
  return folders;
}

export function dateStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dailyBackupPath(homeDir, systemName, date = new Date()) {
  const name = sanitizeSystemName(systemName);
  const day = dateStamp(date);
  return join(systemBackupDir(homeDir, name), "Daily", day, `${name} Backup ${day}.dump`);
}

function pruneRetention(homeDir, systemName, now, retentionDays) {
  const dailyRoot = join(systemBackupDir(homeDir, systemName), "Daily");
  if (!existsSync(dailyRoot)) return [];
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - retentionDays);
  const cutoffDay = dateStamp(cutoff);
  const removed = [];
  for (const entry of readdirSync(dailyRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
    if (entry.name < cutoffDay) {
      rmSync(join(dailyRoot, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    }
  }
  return removed;
}

function appendHistory(homeDir, systemName, record) {
  const { dataDir } = ensureSystemFolders(homeDir, systemName);
  appendFileSync(join(dataDir, "backup-history.jsonl"), JSON.stringify(record) + "\n");
}

function runPgDump({ pgDumpPath, pgPort, dbName, outFile }) {
  return new Promise((resolve, reject) => {
    const child = spawn(pgDumpPath, [
      "-h", "127.0.0.1", "-p", String(pgPort), "-U", "postgres",
      "-Fc", "-f", outFile, dbName,
    ], { windowsHide: true });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      reject(new Error("Database backup timed out."));
    }, 10 * 60 * 1000);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`Database backup failed: ${err.slice(-500)}`));
    });
  });
}

/**
 * One daily backup per system. Skips systems whose backup for today
 * already exists; a counter that appears later the same day still
 * gets its own named copy. Returns the aggregate status object that
 * Settings reads (backup folder path + last backup per system).
 */
export async function runDailyBackup({
  homeDir,
  pgDumpPath,
  pgPort = 55432,
  dbName = "cash_carry_offline",
  now = new Date(),
  retentionDays = DEFAULT_RETENTION_DAYS,
  dumpImpl = null,
  log = () => {},
} = {}) {
  if (!homeDir) throw new Error("Backup home folder is not set.");
  const systems = listSystems(homeDir);
  for (const name of systems) ensureSystemFolders(homeDir, name);
  const day = dateStamp(now);
  // An empty/partial file left by a crash mid-copy is NOT a
  // backup: it must be redone today, never counted as done.
  const missing = systems.filter((name) => {
    try { return statSync(dailyBackupPath(homeDir, name, now)).size === 0; }
    catch { return true; }
  });
  const previous = readJson(backupStatusFile(homeDir), { systems: {} });
  const status = {
    backupFolder: backupRoot(homeDir),
    countersFolder: countersRoot(homeDir),
    retentionDays,
    updatedAt: now.toISOString(),
    systems: { ...(previous.systems || {}) },
  };

  if (missing.length) {
    const tmpDir = join(backupRoot(homeDir), ".tmp");
    mkdirSync(tmpDir, { recursive: true });
    const tmpFile = join(tmpDir, `shop-backup-${day}.dump`);
    try {
      log(`Daily backup started for ${missing.join(", ")}.`);
      if (dumpImpl) await dumpImpl(tmpFile);
      else await runPgDump({ pgDumpPath, pgPort, dbName, outFile: tmpFile });
      const size = statSync(tmpFile).size;
      if (!size) throw new Error("Database backup file was empty.");
      for (const name of missing) {
        const dest = dailyBackupPath(homeDir, name, now);
        mkdirSync(dirname(dest), { recursive: true });
        // Temp + rename: a crash mid-copy can never leave a
        // truncated .dump at the final backup path.
        const destTmp = `${dest}.part-${process.pid}`;
        copyFileSync(tmpFile, destTmp);
        renameSync(destTmp, dest);
        const record = {
          system: name, date: day, ok: true,
          at: now.toISOString(), path: dest, sizeBytes: size,
        };
        appendHistory(homeDir, name, record);
        status.systems[name] = {
          lastBackupAt: record.at, lastBackupPath: dest,
          lastBackupDate: day, sizeBytes: size, ok: true,
        };
        log(`Daily backup saved: ${dest}`);
      }
    } catch (e) {
      for (const name of missing) {
        const record = {
          system: name, date: day, ok: false,
          at: now.toISOString(), error: String(e.message || e),
        };
        appendHistory(homeDir, name, record);
        status.systems[name] = {
          ...(status.systems[name] || {}),
          lastAttemptAt: record.at, ok: false, error: record.error,
        };
      }
      writeJsonAtomic(backupStatusFile(homeDir), status);
      throw e;
    } finally {
      try { rmSync(tmpFile, { force: true }); } catch { /* best effort */ }
    }
  }

  for (const name of systems) {
    const removed = pruneRetention(homeDir, name, now, retentionDays);
    if (removed.length) log(`Backup retention: removed ${name} daily folders ${removed.join(", ")}.`);
    if (!status.systems[name]?.lastBackupPath) {
      const todayPath = dailyBackupPath(homeDir, name, now);
      if (existsSync(todayPath)) {
        status.systems[name] = {
          lastBackupAt: statSync(todayPath).mtime.toISOString(),
          lastBackupPath: todayPath, lastBackupDate: day,
          sizeBytes: statSync(todayPath).size, ok: true,
        };
      }
    }
  }
  const last = Object.values(status.systems)
    .filter((s) => s.lastBackupAt)
    .sort((a, b) => String(b.lastBackupAt).localeCompare(String(a.lastBackupAt)))[0];
  status.lastBackupAt = last?.lastBackupAt || null;
  status.lastBackupPath = last?.lastBackupPath || null;
  writeJsonAtomic(backupStatusFile(homeDir), status);
  return status;
}

// Manual "Backup Now" from the desktop menu: node backup.mjs
// (env OFFLINE_HOME_DIR + OFFLINE_PG_BIN + OFFLINE_PG_PORT).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const homeDir = process.env.OFFLINE_HOME_DIR;
  const pgBin = process.env.OFFLINE_PG_BIN || "";
  const exe = process.platform === "win32" ? ".exe" : "";
  runDailyBackup({
    homeDir,
    pgDumpPath: pgBin ? join(pgBin, `pg_dump${exe}`) : `pg_dump${exe}`,
    pgPort: Number(process.env.OFFLINE_PG_PORT || 55432),
    log: (m) => console.log(`[offline-pos] ${m}`),
  }).then((s) => {
    console.log(JSON.stringify({ ok: true, lastBackupAt: s.lastBackupAt, backupFolder: s.backupFolder }));
  }).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
