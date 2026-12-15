// Sync config shape — ONE definition for the desktop setup writer
// (offline/desktop/main.cjs writes { serverUrl, deviceToken }) and
// the sync worker reader. Dec 15 retest P0: the writer saved the
// token under `token` while the worker required `deviceToken`, so
// sync could never run from the app. The reader accepts BOTH keys
// so a config already saved by the old build starts working after
// the update without pasting the token again.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function normalizeSyncConfig(cfg) {
  if (!cfg || typeof cfg !== "object") return null;
  const deviceToken = cfg.deviceToken || cfg.token || null;
  if (!cfg.serverUrl || !deviceToken) return null;
  return { serverUrl: cfg.serverUrl, deviceToken };
}

export function loadSyncConfig(dataDir) {
  const file = join(dataDir, "sync-config.json");
  if (!existsSync(file)) return null;
  try {
    return normalizeSyncConfig(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}
