// Owner Shift Close (owner Dec 9, 2026 ~19:44: "ak day close ham ny
// owner k liye b bnana hai") — pure helpers: the date-range presets
// the chips use and the CSV rows (screen = export, one definition).
// No DB, no server imports; the API route aggregates with the SAME
// summarizeDayClose core the cashier Shift Close uses, so the two
// screens can never disagree on a figure.

export type OwnerDayClosePreset =
  | "today"
  | "yesterday"
  | "week"
  | "month"
  | "custom";

export const OWNER_DAY_CLOSE_PRESETS: {
  key: OwnerDayClosePreset;
  label: string;
}[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "custom", label: "Custom Range" },
];

function iso(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseIso(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

/**
 * The from/to (inclusive, YYYY-MM-DD) a preset means for a given
 * "today" (Asia/Karachi calendar day, supplied by the caller).
 * Week = Monday..today, Month = 1st..today. Custom returns null —
 * the caller keeps its own from/to.
 */
export function ownerDayCloseRange(
  preset: OwnerDayClosePreset,
  today: string,
): { from: string; to: string } | null {
  if (preset === "custom") return null;
  const t = parseIso(today);
  if (preset === "today") return { from: today, to: today };
  if (preset === "yesterday") {
    const y = new Date(t.getTime() - 86400000);
    return { from: iso(y), to: iso(y) };
  }
  if (preset === "week") {
    // Monday-start week (getUTCDay: 0=Sun..6=Sat).
    const back = (t.getUTCDay() + 6) % 7;
    const monday = new Date(t.getTime() - back * 86400000);
    return { from: iso(monday), to: today };
  }
  // month
  return { from: `${today.slice(0, 8)}01`, to: today };
}

export interface OwnerDayCloseCsvInput {
  from: string;
  to: string;
  branchLabel: string;
  bills: number;
  grossPaisa: number;
  discountPaisa: number;
  totalSalePaisa: number;
  returnsCount: number;
  returnsPaisa: number;
  voidsCount: number;
  voidsPaisa: number;
  cashPaisa: number;
  cardPaisa: number;
  cardBankName: string;
  bankTransferPaisa: number;
  bankName: string;
  creditPaisa: number;
  jazzcashPaisa: number;
  easypaisaPaisa: number;
  codPaisa: number;
  expensesPaisa: number;
  supplierPaymentsPaisa: number;
  customerReceiptsPaisa: number;
  grossProfitPaisa: number;
  netSalePaisa?: number;
  cogsPaisa?: number;
  cashExtraPaisa?: number;
  otherIncomePaisa?: number;
  marginPercent: number | null;
  floatPaisa: number;
  cashYouShouldHavePaisa: number;
  countedPaisa: number | null;
  cashShortagePaisa?: number;
  variancePaisa: number | null;
  banks: { name: string; channel: string; balancePaisa: number }[];
  khataReceivablePaisa: number;
  supplierPayablePaisa: number;
  branches: {
    name: string;
    bills: number;
    totalPaisa: number;
    cashPaisa: number;
    cardPaisa: number;
    bankTransferPaisa: number;
    creditPaisa: number;
  }[];
  counters: {
    branchName: string;
    counterNo: number;
    bills: number;
    totalPaisa: number;
    cashPaisa: number;
  }[];
}

const rs = (paisa: number) => (paisa / 100).toFixed(2);

/** CSV rows (header first) — exactly the figures on screen. */
export function ownerDayCloseCsvRows(
  d: OwnerDayCloseCsvInput,
): string[][] {
  const rows: string[][] = [
    ["ACC Shift Close", `${d.from} to ${d.to}`, d.branchLabel],
    ["Section", "Item", "Amount (Rs)"],
    ["Sale", `Bills (${d.bills})`, rs(d.totalSalePaisa)],
    ["Sale", "Gross sale", rs(d.grossPaisa)],
    ["Sale", "Discount given", rs(d.discountPaisa)],
    ["Sale", "Total sale", rs(d.totalSalePaisa)],
    ["Sale", `Returns (${d.returnsCount})`, rs(d.returnsPaisa)],
    ["Sale", `Void bills (${d.voidsCount})`, rs(d.voidsPaisa)],
    ["How the sale was paid", "Cash", rs(d.cashPaisa)],
    ["How the sale was paid", `Card — ${d.cardBankName}`, rs(d.cardPaisa)],
    [
      "How the sale was paid",
      `Bank Transfer — ${d.bankName}`,
      rs(d.bankTransferPaisa),
    ],
    ["How the sale was paid", "Credit (khata)", rs(d.creditPaisa)],
  ];
  if (d.jazzcashPaisa !== 0)
    rows.push(["How the sale was paid", "JazzCash", rs(d.jazzcashPaisa)]);
  if (d.easypaisaPaisa !== 0)
    rows.push(["How the sale was paid", "EasyPaisa", rs(d.easypaisaPaisa)]);
  if (d.codPaisa !== 0)
    rows.push(["How the sale was paid", "Cash on Delivery", rs(d.codPaisa)]);
  rows.push(
    ["Money out / in", "Expenses", rs(d.expensesPaisa)],
    ["Money out / in", "Supplier payments", rs(d.supplierPaymentsPaisa)],
    ["Money out / in", "Customer receipts", rs(d.customerReceiptsPaisa)],
    ["Money out / in", "Total money in (receipts)", rs(d.customerReceiptsPaisa)],
    ["Money out / in", "Total money out (supplier + expenses)", rs(d.supplierPaymentsPaisa + d.expensesPaisa)],
    ["Profit", "Net sale (after returns)", rs(d.netSalePaisa ?? d.totalSalePaisa)],
    ["Profit", "Cost of goods (COGS)", rs(d.cogsPaisa ?? 0)],
    [
      "Profit",
      `Gross profit${d.marginPercent === null ? "" : ` (${d.marginPercent}%)`}`,
      rs(d.grossProfitPaisa),
    ],
    ["Cash drawer", "Opening float", rs(d.floatPaisa)],
    ["Cash drawer", "Cash you should have", rs(d.cashYouShouldHavePaisa)],
  );
  // Owner Dec 9 ~19:52: "report m mention hona chahye ye lazmi" —
  // the drawer shortage is always named in the report.
  if ((d.cashShortagePaisa ?? 0) > 0)
    rows.push(["Cash drawer", "Cash Shortage", rs(-(d.cashShortagePaisa ?? 0))]);
  else if (d.variancePaisa !== null && d.variancePaisa < 0)
    rows.push(["Cash drawer", "Cash Shortage", rs(d.variancePaisa)]);
  if (d.countedPaisa !== null)
    rows.push(["Cash drawer", "Counted cash", rs(d.countedPaisa)]);
  if (d.variancePaisa !== null)
    rows.push([
      "Cash drawer",
      d.variancePaisa < 0
        ? "Short"
        : d.variancePaisa > 0
          ? "Extra"
          : "Difference",
      rs(d.variancePaisa),
    ]);
  // Owner Dec 9 ~20:19: Cash Extra clearly mentioned + profit hit.
  if ((d.cashExtraPaisa ?? 0) > 0)
    rows.push(["Profit", "Cash Extra (profit hit +)", rs(d.cashExtraPaisa ?? 0)]);
  rows.push(
    ["Profit", "Other income (incl. Cash Extra)", rs(d.otherIncomePaisa ?? 0)],
    ["Profit", "Less: expenses", rs(-d.expensesPaisa)],
    [
      "Profit",
      "Net profit (gross + other income - expenses)",
      rs(d.grossProfitPaisa + (d.otherIncomePaisa ?? 0) - d.expensesPaisa),
    ],
  );
  for (const b of d.banks)
    rows.push(["Bank balances", `${b.name} (${b.channel})`, rs(b.balancePaisa)]);
  rows.push(
    ["Position now", "Khata receivable (customers owe)", rs(d.khataReceivablePaisa)],
    ["Position now", "Supplier payable (we owe)", rs(d.supplierPayablePaisa)],
  );
  for (const b of d.branches)
    rows.push([
      "Branch-wise sale",
      `${b.name} — ${b.bills} bills`,
      rs(b.totalPaisa),
    ]);
  for (const c of d.counters)
    rows.push([
      "Counter-wise sale",
      `${c.branchName} Counter ${c.counterNo} — ${c.bills} bills`,
      rs(c.totalPaisa),
    ]);
  return rows;
}
