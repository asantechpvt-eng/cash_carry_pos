import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mergeRecord,
  mergeStockMovements,
  mergeTombstone,
  normalizeSyncSettings,
  nextSyncAt,
} from "./sync-merge.mjs";

const rec = (price, at, device) => ({
  entity: "product",
  entityId: "p1",
  updatedAt: at,
  deviceId: device,
  data: { price },
});

test("price both ways: last write wins, loser in conflict log", () => {
  const local = rec(500, "2026-12-15T01:00:00Z", "counter1");
  const live = rec(550, "2026-12-15T01:05:00Z", "live");
  const m = mergeRecord(local, live);
  assert.equal(m.winner.data.price, 550);
  assert.equal(m.conflict.loserData.price, 500);
  const m2 = mergeRecord(
    rec(600, "2026-12-15T01:10:00Z", "counter1"),
    live,
  );
  assert.equal(m2.winner.data.price, 600);
});

test("stock movements merge exact, never double count", () => {
  const moves = [
    { id: "a", delta: 5 }, // local adjustment
    { id: "b", delta: -2 }, // live sale
    { id: "a", delta: 5 }, // re-sync duplicate
  ];
  const { qty } = mergeStockMovements(100, moves);
  assert.equal(qty, 103);
});

test("tombstone newer deletes, edit newer revives", () => {
  const record = rec(500, "2026-12-15T01:00:00Z", "counter1");
  assert.equal(
    mergeTombstone(record, { deletedAt: "2026-12-15T02:00:00Z" }).deleted,
    true,
  );
  assert.equal(
    mergeTombstone(record, { deletedAt: "2026-12-15T00:00:00Z" }).deleted,
    false,
  );
});

test("auto sync settings + next sync countdown", () => {
  assert.deepEqual(normalizeSyncSettings({ intervalMinutes: 7 }), {
    syncEnabled: true,
    autoSync: true,
    intervalMinutes: 5,
  });
  assert.deepEqual(
    normalizeSyncSettings({ autoSync: false, intervalMinutes: 15 }),
    { syncEnabled: true, autoSync: false, intervalMinutes: 15 },
  );
  const now = Date.parse("2026-12-15T01:00:00Z");
  assert.equal(
    nextSyncAt("2026-12-15T01:00:00Z", { autoSync: true, intervalMinutes: 5 }, now).toISOString(),
    "2026-12-15T01:05:00.000Z",
  );
  assert.equal(nextSyncAt(null, { autoSync: false, intervalMinutes: 5 }, now), null);
  // Owner Sync OFF (Dec 18, 2026): master off stops everything.
  assert.equal(normalizeSyncSettings({ syncEnabled: false }).syncEnabled, false);
  assert.equal(nextSyncAt(null, { syncEnabled: false, autoSync: true, intervalMinutes: 5 }, now), null);
});
