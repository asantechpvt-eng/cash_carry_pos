// Split-payment leg reporting (owner Dec 3, 2026: "or reports m
// b" — split bills must be clear in reports too). Pure helpers
// over the stored split legs (retail_sales.split_legs JSONB,
// 175: [{ method, amountPaisa, paymentBankId }], exactly two).
//
// The day-close buckets keep a split bill's total in its own
// split bucket (lib/retail-day-close.ts) — that math is
// untouched. These helpers only ADD the per-tender breakdown of
// the split portions so reports can show "Split bills were paid
// by: Cash Rs X · Card Rs Y · Bank Transfer Rs Z" and a per-bill
// payment detail like "Cash Rs 500 + Card Rs 300".

export interface SplitLegLike {
  method: string;
  amountPaisa: number;
}

export const SPLIT_METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  credit: "Credit",
  jazzcash: "JazzCash",
  easypaisa: "EasyPaisa",
  bank_transfer: "Bank Transfer",
  cash_on_delivery: "Cash on Delivery",
};

export function splitMethodLabel(method: string): string {
  return SPLIT_METHOD_LABELS[method] ?? method;
}

/** Parse a stored split_legs JSONB value (pg may hand it back
 *  parsed or as text). Anything malformed reads as no legs. */
export function parseStoredSplitLegs(value: unknown): SplitLegLike[] {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const legs: SplitLegLike[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const leg = item as Record<string, unknown>;
    const amount =
      typeof leg.amountPaisa === "number"
        ? leg.amountPaisa
        : typeof leg.amountPaisa === "string"
          ? Number(leg.amountPaisa)
          : NaN;
    if (typeof leg.method !== "string" || !Number.isFinite(amount) || amount <= 0) continue;
    legs.push({ method: leg.method, amountPaisa: Math.trunc(amount) });
  }
  return legs;
}

export interface SplitBreakdownEntry {
  method: string;
  label: string;
  amount_paisa: number;
}

/** Per-tender totals of split portions, biggest first. */
export function summarizeSplitLegs(
  salesLegs: readonly (readonly SplitLegLike[])[],
): SplitBreakdownEntry[] {
  const byMethod = new Map<string, number>();
  for (const legs of salesLegs) {
    for (const leg of legs) {
      byMethod.set(leg.method, (byMethod.get(leg.method) ?? 0) + leg.amountPaisa);
    }
  }
  return [...byMethod.entries()]
    .map(([method, amount_paisa]) => ({
      method,
      label: splitMethodLabel(method),
      amount_paisa,
    }))
    .sort((a, b) => b.amount_paisa - a.amount_paisa);
}

/** "Cash Rs 500.00 + Card Rs 300.00" for one bill's split legs. */
export function formatSplitLegsDetail(legs: readonly SplitLegLike[]): string {
  return legs
    .map((l) => `${splitMethodLabel(l.method)} Rs ${(l.amountPaisa / 100).toFixed(2)}`)
    .join(" + ");
}
