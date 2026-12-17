import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assignCounter, dailyBackupPath, listSystems, runDailyBackup,
} from "./backup.mjs";

test("each counter gets its own permanent clear folder name", () => {
  const home = mkdtempSync(join(tmpdir(), "offline-backup-"));
  assert.equal(assignCounter(home, { deviceId: "pc-a", hostname: "SHOP1", address: "192.168.1.5" }), "Counter 1");
  assert.equal(assignCounter(home, { deviceId: "pc-b", hostname: "SHOP2", address: "192.168.1.6" }), "Counter 2");
  // Same computer, new IP from the router: same name, same folder.
  assert.equal(assignCounter(home, { deviceId: "pc-a", hostname: "SHOP1", address: "192.168.1.99" }), "Counter 1");
  assert.deepEqual(listSystems(home), ["Main Computer", "Counter 1", "Counter 2"]);
  const status = JSON.parse(readFileSync(join(home, "Counters", "Counter 1", "status.json"), "utf8"));
  assert.equal(status.system, "Counter 1");
  assert.equal(status.address, "192.168.1.99");
});

test("daily backup is separate per system with retention + records", async () => {
  const home = mkdtempSync(join(tmpdir(), "offline-backup-"));
  assignCounter(home, { deviceId: "pc-a", hostname: "SHOP1" });
  assignCounter(home, { deviceId: "pc-b", hostname: "SHOP2" });
  // An old daily folder beyond retention must be pruned.
  const oldDir = join(home, "Backup", "Counter 1", "Daily", "2026-11-01");
  mkdirSync(oldDir, { recursive: true });
  writeFileSync(join(oldDir, "old.dump"), "old");

  let dumps = 0;
  const now = new Date(2026, 11, 15, 21, 0, 0);
  const status = await runDailyBackup({
    homeDir: home, now, retentionDays: 14,
    dumpImpl: async (file) => { dumps++; writeFileSync(file, "shop-data"); },
  });
  assert.equal(dumps, 1);
  for (const name of ["Main Computer", "Counter 1", "Counter 2"]) {
    const path = dailyBackupPath(home, name, now);
    assert.ok(path.includes(join("Backup", name, "Daily", "2026-12-15")), path);
    assert.ok(path.endsWith(`${name} Backup 2026-12-15.dump`), path);
    assert.equal(readFileSync(path, "utf8"), "shop-data");
    const history = readFileSync(join(home, "Counters", name, "backup-history.jsonl"), "utf8");
    assert.ok(history.includes('"ok":true'));
    assert.equal(status.systems[name].lastBackupPath, path);
  }
  assert.equal(existsSync(oldDir), false);
  assert.equal(status.backupFolder, join(home, "Backup"));
  assert.ok(status.lastBackupAt);

  // Same day again: no second dump, backups already exist.
  await runDailyBackup({
    homeDir: home, now, retentionDays: 14,
    dumpImpl: async () => { dumps++; },
  });
  assert.equal(dumps, 1);
});

test("empty partial backup file is redone, never counted as done", async () => {
  const home = mkdtempSync(join(tmpdir(), "offline-backup-partial-"));
  const now = new Date(2026, 11, 18, 9, 0, 0);
  // Crash mid-copy left an empty .dump at today's final path.
  const dest = dailyBackupPath(home, "Main Computer", now);
  mkdirSync(join(dest, ".."), { recursive: true });
  writeFileSync(dest, "");
  let dumps = 0;
  await runDailyBackup({
    homeDir: home, now, retentionDays: 14,
    dumpImpl: async (file) => { dumps++; writeFileSync(file, "real-shop-data"); },
  });
  assert.equal(dumps, 1, "empty partial must trigger a fresh dump");
  assert.equal(readFileSync(dest, "utf8"), "real-shop-data");
});
