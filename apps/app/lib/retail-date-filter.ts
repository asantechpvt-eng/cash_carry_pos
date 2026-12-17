// Date filter (owner Dec 17, 2026): Today / Yesterday / date range
// hisaab se data — dashboard, Counter History, reports, lists.
// One range definition everywhere; shift date (07:00-03:00) is
// "today", same bucketing as sales/session server queries.
export interface DateRange { from: string; to: string }

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(v: string | null | undefined): v is string {
  if (!v || !ISO.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** Parse ?from&to; defaults to today..today. Returns error string
 *  for a bad date or from > to (never silently swap figures). */
export function parseDateRange(
  fromRaw: string | null,
  toRaw: string | null,
  today: string,
): { range: DateRange } | { error: string } {
  const from = fromRaw ?? today;
  const to = toRaw ?? today;
  if (!isIsoDate(from) || !isIsoDate(to)) return { error: "Invalid date" };
  if (from > to) return { error: "From date must be before To date" };
  return { range: { from, to } };
}

export function shiftIsoDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type DatePreset = "today" | "yesterday" | "last7" | "thisMonth" | "custom";

export function presetRange(preset: Exclude<DatePreset, "custom">, today: string): DateRange {
  switch (preset) {
    case "today": return { from: today, to: today };
    case "yesterday": { const y = shiftIsoDays(today, -1); return { from: y, to: y }; }
    case "last7": return { from: shiftIsoDays(today, -6), to: today };
    case "thisMonth": return { from: `${today.slice(0, 8)}01`, to: today };
  }
}

export function matchPreset(range: DateRange, today: string): DatePreset {
  for (const p of ["today", "yesterday", "last7", "thisMonth"] as const) {
    const r = presetRange(p, today);
    if (r.from === range.from && r.to === range.to) return p;
  }
  return "custom";
}

export function dateRangeLabel(range: DateRange, today: string): string {
  const p = matchPreset(range, today);
  if (p === "today") return `Today · ${range.from}`;
  if (p === "yesterday") return `Yesterday · ${range.from}`;
  if (p === "last7") return `Last 7 days · ${range.from} to ${range.to}`;
  if (p === "thisMonth") return `This month · ${range.from} to ${range.to}`;
  return range.from === range.to ? range.from : `${range.from} to ${range.to}`;
}

/** Inclusive range test for a business/shift date string. */
export function inDateRange(date: string, range: DateRange): boolean {
  const d = date.slice(0, 10);
  return d >= range.from && d <= range.to;
}
