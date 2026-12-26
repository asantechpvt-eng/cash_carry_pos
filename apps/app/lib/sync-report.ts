// Data movement report (owner Dec 24, 2026): inside the Sync
// popup, a clear report of what moved, when, which way and how
// much — with filters for period (today, yesterday, last 7
// days, this month, custom dates), direction (Offline -> Live
// / Live -> Offline) and category.
//
// The entries come from the desktop shell's sync-status
// payload (`history`), recorded by the sync worker from each
// run's REAL tallies (rows pushed, rows imported). This module
// is only the filter/summary math, shared by the popup and
// its tests. It mirrors offline/sync-history.mjs — keep the
// two in step.

export interface SyncHistoryEntry {
  at: string;
  mode: string;
  ok: boolean;
  sent: Record<string, number>;
  received: Record<string, number>;
  sentTotal: number;
  receivedTotal: number;
  pendingAfter: number | null;
  error: string | null;
  /** True while the run is still moving (or stopped
   *  mid-run): the entry is written incrementally by the
   *  worker so an interrupted run still reports what
   *  really moved (owner Dec 27, 2026). */
  running?: boolean;
  /** Records a presence check proved were already on the
   *  live server at the run's start — not sent, not
   *  waiting (owner Dec 27, 2026). */
  alreadyOnLive?: number;
}

export type SyncPeriodPreset =
  | "today"
  | "yesterday"
  | "week"
  | "month"
  | "all"
  | "custom";

export type SyncDirection = "all" | "up" | "down";

export const SYNC_PERIOD_UI: { id: SyncPeriodPreset; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "week", label: "Last 7 days" },
  { id: "month", label: "This month" },
  { id: "all", label: "All time" },
  { id: "custom", label: "Custom dates" },
];

export function syncModeLabel(mode: string): string {
  switch (mode) {
    case "import-all":
      return "Import All from Live (Live to Offline)";
    case "full-everything":
      return "Full Everything (Both Ways)";
    case "upload-first":
      return "Upload All to Live (Offline to Online)";
    case "resend":
      return "Send Again — Missing Data (Offline to Online)";
    case "auto":
      return "Auto Sync";
    default:
      return "Sync Now (Both Ways)";
  }
}

/** Period bounds in LOCAL time — the shop's day, not UTC's. */
export function syncPeriodRange(
  preset: SyncPeriodPreset,
  now: Date = new Date(),
  custom: { from?: string; to?: string } | null = null,
): { from: string | null; to: string | null } {
  const startOfDay = (x: Date) => {
    const c = new Date(x);
    c.setHours(0, 0, 0, 0);
    return c;
  };
  const today = startOfDay(now);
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
      let to: Date | null = null;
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

function cleanCounts(raw: Record<string, number> | null | undefined) {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    const n = Math.max(0, Math.floor(Number(v) || 0));
    if (n > 0) out[k] = n;
  }
  return out;
}

function totalOf(counts: Record<string, number>) {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}

function pickCategory(
  counts: Record<string, number> | null | undefined,
  category: string | null,
) {
  const clean = cleanCounts(counts);
  if (!category) return clean;
  return clean[category] ? { [category]: clean[category] } : {};
}

export interface SyncReportRow extends SyncHistoryEntry {}

function csvCell(v: string | number): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Download shape for the movement report (owner Dec 24, 2026):
 * one line per run per category, so the file opens in Excel
 * with the same figures the wide report shows — Time, Mode,
 * Status, Category, Offline to Live, Live to Offline.
 */
export function buildSyncMovementCsv(
  rows: { at: string; mode: string; ok: boolean; sent: Record<string, number>; received: Record<string, number>; error?: string | null }[],
): string {
  const head = "Time,Mode,Status,Category,Offline to Live,Live to Offline";
  const lines = [head];
  for (const row of rows) {
    const cats = new Set([
      ...Object.keys(row.sent ?? {}),
      ...Object.keys(row.received ?? {}),
    ]);
    const at = new Date(row.at).toLocaleString();
    const status = row.ok ? "OK" : `Needs attention${row.error ? `: ${row.error}` : ""}`;
    if (cats.size === 0) {
      lines.push([at, syncModeLabel(row.mode), status, "-", 0, 0].map(csvCell).join(","));
      continue;
    }
    for (const cat of cats) {
      lines.push(
        [at, syncModeLabel(row.mode), status, cat, row.sent?.[cat] ?? 0, row.received?.[cat] ?? 0]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return lines.join("\n") + "\n";
}

export function filterSyncHistory(
  entries: SyncHistoryEntry[] | null | undefined,
  opts: {
    direction?: SyncDirection;
    category?: string | null;
    from?: string | null;
    to?: string | null;
  } = {},
): { rows: SyncReportRow[]; sentTotal: number; receivedTotal: number } {
  const direction = opts.direction ?? "all";
  const category = opts.category ?? null;
  const rows: SyncReportRow[] = [];
  let sentTotal = 0;
  let receivedTotal = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || typeof e.at !== "string") continue;
    const at = new Date(e.at).getTime();
    if (opts.from && at < new Date(opts.from).getTime()) continue;
    if (opts.to && at >= new Date(opts.to).getTime()) continue;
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
