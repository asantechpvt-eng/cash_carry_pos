// Shared report design system — pure helpers (Dec 12, 2026).
// GREEN / RED SENSE (owner rule, applied everywhere):
//   money IN  / Cash+  -> green
//   money OUT / Cash-  / minus amounts -> red WITH the minus sign
//   zero -> neutral grey
// The minus sign is the plain hyphen from formatPaisa ("-Rs 75") —
// a unicode minus (U+2212) was tried before and did not render in
// the till font (Dec 10 unicode-minus bug), so the hyphen stays;
// the red colour + bold weight carry the "minus" meaning.
// No figure ever changes here: this file only colours/labels.
//
// Modes:
//   "auto" — sign decides: positive green, negative red, zero neutral.
//   "in"   — the column is money in (sales, receipts, deposits):
//            positive green, negative red (a negative in-column is a
//            reversal and stays red).
//   "out"  — the column is money out (discounts, expenses, payments,
//            paid-out): a positive stored value is still money out,
//            so it renders red; negative stays red too.
//   "plain" — no colour (quantities, stock values that are not flows).

export type ReportMoneyMode = "auto" | "in" | "out" | "plain";

/** Tailwind classes for one money amount. Pure — unit-tested. */
export function moneyClsFor(paisa: number, mode: ReportMoneyMode = "auto"): string {
  if (mode === "plain") return "text-ink2";
  if (mode === "out") return paisa === 0 ? "text-muted" : "font-semibold text-red-500";
  if (mode === "in") {
    if (paisa > 0) return "font-semibold text-emerald-600";
    if (paisa < 0) return "font-semibold text-red-500";
    return "text-muted";
  }
  if (paisa > 0) return "font-semibold text-emerald-600";
  if (paisa < 0) return "font-semibold text-red-500";
  return "text-muted";
}

