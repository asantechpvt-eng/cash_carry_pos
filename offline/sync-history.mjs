// Sync movement history (owner Dec 24, 2026): the Sync popup
// must SHOW what actually moved — "pata hi nahi chalta
// connection hui ya nahi... konsa data import ho raha hai
// offline se online aur online se offline... ek report ho jis
// mein saaf dikhe kab konsa data kidhar gaya kitna gaya filters
// ke sath".
//
// Every completed sync run appends ONE entry to
// sync-history.json in the data folder:
//
//   { at, mode, ok,
//     sent:     { products: 12, sales: 3, ... },  // Offline -> Live
//     received: { products: 40, stock: 9, ... },  // Live -> Offline
//     sentTotal, receivedTotal,
//     pendingAfter, error }
//
// Counts are REAL tallies from the run itself: `sent` is
// counted row-by-row as the outbox push succeeds, `received`
// is the importer's own per-table count folded into the same
// categories the popup's "What syncs" switches use. Nothing
// here is estimated. The file is capped so it can never grow
// without bound; the popup filters it by period (today,
// yesterday, last 7 days, this month, custom dates),
// direction and category.

import {
  categoryForMasterTable,
  categoryForPullTable,
  categoryForPushEntity,
} from "./sync-categories.mjs";

export const SYNC_HISTORY_FILE = "sync-history.json";
export const SYNC_PROGRESS_FILE = "sync-progress.json";
export const SYNC_HISTORY_CAP = 200;

/** Category of one pushed outbox row (master rows carry their
 *  table in the payload; everything else maps by entity). */
export function categoryForPushedRow(row) {
  if (!row) return null;
  if (row.entity === "master") {
    return categoryForMasterTable(row.payload?.table) ?? "settings";
  }
  return categoryForPushEntity(row.entity) ?? null;
}

/** Fold the importer's per-table pull counts into popup
 *  categories. Core tables (tenants/branches) and unmapped
 *  tables are skipped — they are plumbing, not shop data the
 *  owner asked to see. */
export function pullCountsByCategory(counts) {
  const out = {};
  if (!counts || typeof counts !== "object") return out;
  for (const [table, n] of Object.entries(counts)) {
    const c = Number(n) || 0;
    if (c <= 0) continue;
    const cat = categoryForPullTable(table);
    if (!cat) continue;
    out[cat] = (out[cat] ?? 0) + c;
  }
  return out;
}

function cleanCounts(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const n = Math.max(0, Math.floor(Number(v) || 0));
    if (n > 0) out[k] = n;
  }
  return out;
}

function totalOf(counts) {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

/** Build one history entry from a run's real tallies.
 *  `running` marks an entry written WHILE the run is still
 *  moving (owner Dec 27, 2026): tallies used to land only
 *  when a run finished cleanly, so the big runs that were
 *  interrupted — exactly the runs the owner asked about —
 *  left no entry at all and the report showed an old small
 *  run's numbers ("Products 19") beside a live catalog of
 *  thousands. The worker now rewrites its own entry as the
 *  tallies grow and finalises it at the end; an entry left
 *  `running` by a stopped process still tells the truth
 *  about what really moved before it stopped.
 *  `alreadyOnLive` counts the records a presence check
 *  proved were already on the live server at the run's
 *  start — they were not sent and are not movement, but the
 *  owner asked to SEE that figure next to what did move. */
export function buildSyncHistoryEntry({
  at,
  mode,
  ok,
  sent,
  received,
  pendingAfter,
  error,
  running,
  alreadyOnLive,
} = {}) {
  const s = cleanCounts(sent);
  const r = cleanCounts(received);
  return {
    at: at ? new Date(at).toISOString() : new Date().toISOString(),
    mode: typeof mode === "string" && mode ? mode : "selected",
    ok: ok !== false,
    sent: s,
    received: r,
    sentTotal: totalOf(s),
    receivedTotal: totalOf(r),
    pendingAfter: Number.isFinite(Number(pendingAfter))
      ? Math.max(0, Math.floor(Number(pendingAfter)))
      : null,
    error: error ? String(error).slice(0, 300) : null,
    running: running === true,
    alreadyOnLive: Number.isFinite(Number(alreadyOnLive))
      ? Math.max(0, Math.floor(Number(alreadyOnLive)))
      : 0,
  };
}

/** Newest first, capped. Entries with no movement at all are
 *  kept only when the run failed — an empty successful run is
 *  noise in the report. */
export function appendSyncHistory(list, entry, cap = SYNC_HISTORY_CAP) {
  const cur = Array.isArray(list) ? list.filter((e) => e && e.at) : [];
  if (!entry) return cur.slice(0, cap);
  const quiet = entry.sentTotal === 0 && entry.receivedTotal === 0;
  if (quiet && entry.ok) return cur.slice(0, cap);
  return [entry, ...cur].slice(0, cap);
}

/** Insert or replace the entry with the same `at` (a run
 *  rewrites its own entry while it moves, then finalises it).
 *  Newest first, capped, same as appendSyncHistory. */
export function upsertSyncHistoryEntry(list, entry, cap = SYNC_HISTORY_CAP) {
  const cur = Array.isArray(list) ? list.filter((e) => e && e.at) : [];
  if (!entry) return cur.slice(0, cap);
  const rest = cur.filter((e) => e.at !== entry.at);
  return [entry, ...rest].slice(0, cap);
}

/** Parse a stored history file body; anything unreadable is an
 *  empty history, never a crash. */
export function parseSyncHistory(raw) {
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(v)) return [];
    return v
      .filter((e) => e && typeof e.at === "string")
      .map((e) => buildSyncHistoryEntry({
        at: e.at,
        mode: e.mode,
        ok: e.ok,
        sent: e.sent,
        received: e.received,
        pendingAfter: e.pendingAfter,
        error: e.error,
        running: e.running,
        alreadyOnLive: e.alreadyOnLive,
      }))
      .slice(0, SYNC_HISTORY_CAP);
  } catch {
    return [];
  }
}

/** Period presets for the report filters (owner Dec 24, 2026:
 *  "today yesterday last week monthly aur apni date select
 *  karke bhi"). Returns { from, to } ISO bounds; `to` null
 *  means "up to now". All bounds are LOCAL time — the shop's
 *  day, not UTC's. */
export function syncPeriodRange(preset, now = new Date(), custom = null) {
  const d = new Date(now);
  const startOfDay = (x) => {
    const c = new Date(x);
    c.setHours(0, 0, 0, 0);
    return c;
  };
  const today = startOfDay(d);
  switch (preset) {
    case "today":
      return { from: today.toISOString(), to: null };
    case "yesterday": {
      const from = new Date(today);
      from.setDate(from.getDate() - 1);
      return { from: from.toISOString(), to: today.toISOString() };
    }
    case "week": {
      const from = new Date(today);
      from.setDate(from.getDate() - 6);
      return { from: from.toISOString(), to: null };
    }
    case "month": {
      const from = new Date(today);
      from.setDate(1);
      return { from: from.toISOString(), to: null };
    }
    case "custom": {
      if (!custom?.from) return { from: null, to: null };
      const from = startOfDay(new Date(`${custom.from}T00:00:00`));
      let to = null;
      if (custom.to) {
        to = startOfDay(new Date(`${custom.to}T00:00:00`));
        to.setDate(to.getDate() + 1);
      }
      return {
        from: Number.isNaN(from.getTime()) ? null : from.toISOString(),
        to: to && !Number.isNaN(to.getTime()) ? to.toISOString() : null,
      };
    }
    default:
      return { from: null, to: null };
  }
}

/** Filter + summarise history entries for the report.
 *  direction: "all" | "up" (Offline -> Live) | "down"
 *  (Live -> Offline). category: a category id or null.
 *  The returned rows keep only the counts the filters ask
 *  for, so the popup can render them as-is. */
export function filterSyncHistory(entries, {
  direction = "all",
  category = null,
  from = null,
  to = null,
} = {}) {
  const rows = [];
  let sentTotal = 0;
  let receivedTotal = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    const at = new Date(e.at).getTime();
    if (from && at < new Date(from).getTime()) continue;
    if (to && at >= new Date(to).getTime()) continue;
    const sent = direction === "down" ? {} : pickCategory(e.sent, category);
    const received = direction === "up" ? {} : pickCategory(e.received, category);
    const s = totalOf(sent);
    const r = totalOf(received);
    if (s === 0 && r === 0 && e.ok) continue;
    sentTotal += s;
    receivedTotal += r;
    rows.push({ ...e, sent, received, sentTotal: s, receivedTotal: r });
  }
  return { rows, sentTotal, receivedTotal };
}

function pickCategory(counts, category) {
  const clean = cleanCounts(counts);
  if (!category) return clean;
  return clean[category] ? { [category]: clean[category] } : {};
}
