// Karigar performance (166, Phase 3 People/Shop) — pure shaping
// for the per-karigar view. The aggregation itself is SQL in
// lib/karigar-performance-store.ts (completed orders, units made,
// wastage — all from bakery_production_orders, 159); this module
// holds the arithmetic and the period parsing so both are testable
// without a database.

export interface KarigarPerformanceRow {
  userId: string;
  name: string;
  completedOrders: number;
  unitsProduced: number;
  unitsWasted: number;
  inProgressOrders: number;
}

/** Wastage as a percentage of everything the karigar made (0 when nothing was made). */
export function wastagePct(row: Pick<KarigarPerformanceRow, "unitsProduced" | "unitsWasted">): number {
  const total = row.unitsProduced + row.unitsWasted;
  if (total <= 0) return 0;
  return (row.unitsWasted / total) * 100;
}

/** Whole-number display for a quantity that may arrive as a pg numeric string. */
export function toQty(value: unknown): number {
  const n = typeof value === "string" ? Number(value) : typeof value === "number" ? value : 0;
  return Number.isFinite(n) ? n : 0;
}

export interface PerformanceTotals {
  karigars: number;
  completedOrders: number;
  unitsProduced: number;
  unitsWasted: number;
  inProgressOrders: number;
  wastagePct: number;
}

export function performanceTotals(rows: readonly KarigarPerformanceRow[]): PerformanceTotals {
  const totals = rows.reduce(
    (acc, r) => ({
      karigars: acc.karigars + 1,
      completedOrders: acc.completedOrders + r.completedOrders,
      unitsProduced: acc.unitsProduced + r.unitsProduced,
      unitsWasted: acc.unitsWasted + r.unitsWasted,
      inProgressOrders: acc.inProgressOrders + r.inProgressOrders,
    }),
    { karigars: 0, completedOrders: 0, unitsProduced: 0, unitsWasted: 0, inProgressOrders: 0 },
  );
  return { ...totals, wastagePct: wastagePct(totals) };
}

export interface PerformancePeriod {
  from: string;
  to: string; // exclusive end, YYYY-MM-DD
  label: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function addDays(dateStr: string, n: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function todayStr(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/**
 * Parse the period query (?preset=7d|30d|month, or ?from&to).
 * Defaults to the last 30 days ending today. The end is exclusive
 * (to = day after the last included day) so a month is a clean
 * [from, to) range in SQL.
 */
export function parsePerformancePeriod(
  query: { preset?: string | null; from?: string | null; to?: string | null },
  now = new Date(),
): PerformancePeriod {
  const today = todayStr(now);
  if (query.from && query.to && isDate(query.from) && isDate(query.to) && query.to > query.from) {
    return { from: query.from, to: addDays(query.to, 1), label: `${query.from} to ${query.to}` };
  }
  if (query.preset === "7d") {
    return { from: addDays(today, -6), to: addDays(today, 1), label: "Last 7 days" };
  }
  if (query.preset === "month") {
    const first = `${today.slice(0, 7)}-01`;
    return { from: first, to: addDays(today, 1), label: "This month" };
  }
  return { from: addDays(today, -29), to: addDays(today, 1), label: "Last 30 days" };
}
