// Two-way sync merge rules (owner Dec 15, 2026: "local data update
// kryn to live pr jay or agr live sy data update kryn to local pr b
// ay .... like mn stock kahi sy b update kru").
//
// - Master records (product/price/discount/customer/supplier/
//   settings): last-write-wins per record by updated_at; the losing
//   version is kept in the conflict log, never silently dropped.
// - Stock: NEVER an absolute quantity overwrite. Every stock change
//   is a movement delta (sale -2, GRN +100, adjustment +5) with its
//   own UUID; both sides apply each movement exactly once, so
//   local +5 and live -2 merge to +3 with no double count.
// - Money rows (sales/expenses/receiving/Head Office/day close):
//   append-only, deduped by client UUID.
// - Deletes: tombstones sync both ways; a tombstone newer than the
//   record wins, an edit newer than the tombstone revives it.

export function mergeRecord(local, remote) {
  if (!local) return { winner: remote, conflict: null };
  if (!remote) return { winner: local, conflict: null };
  const lt = new Date(local.updatedAt).getTime();
  const rt = new Date(remote.updatedAt).getTime();
  if (lt === rt) return { winner: local, conflict: null };
  const winner = rt > lt ? remote : local;
  const loser = rt > lt ? local : remote;
  const differs = JSON.stringify(winner.data) !== JSON.stringify(loser.data);
  return {
    winner,
    conflict: differs
      ? {
          entity: winner.entity,
          entityId: winner.entityId,
          winnerDevice: winner.deviceId,
          loserDevice: loser.deviceId,
          winnerAt: winner.updatedAt,
          loserAt: loser.updatedAt,
          loserData: loser.data,
        }
      : null,
  };
}

/** Apply movement deltas once each; returns merged quantity. */
export function mergeStockMovements(baseQty, movements, alreadyApplied = new Set()) {
  let qty = baseQty;
  const applied = new Set(alreadyApplied);
  for (const m of movements) {
    if (applied.has(m.id)) continue; // never double count
    qty += m.delta;
    applied.add(m.id);
  }
  return { qty, applied };
}

export function mergeTombstone(record, tombstone) {
  if (!tombstone) return { deleted: false, record };
  if (!record) return { deleted: true, record: null };
  const rt = new Date(record.updatedAt).getTime();
  const tt = new Date(tombstone.deletedAt).getTime();
  return tt >= rt
    ? { deleted: true, record: null }
    : { deleted: false, record };
}

export const SYNC_INTERVALS_MIN = [1, 5, 10, 15, 30, 60, 120, 360, 720, 1440];

export function normalizeSyncSettings(raw = {}) {
  const interval = SYNC_INTERVALS_MIN.includes(Number(raw.intervalMinutes))
    ? Number(raw.intervalMinutes)
    : 5;
  return { syncEnabled: raw.syncEnabled !== false, autoSync: raw.autoSync !== false, intervalMinutes: interval };
}

export function nextSyncAt(lastRunAt, settings, now = Date.now()) {
  if (settings.syncEnabled === false || !settings.autoSync) return null;
  const last = lastRunAt ? new Date(lastRunAt).getTime() : now;
  return new Date(Math.max(last + settings.intervalMinutes * 60_000, now));
}
