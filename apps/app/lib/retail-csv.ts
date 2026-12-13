// Retail CSV export — pure formatting (Wave 2 h6).
// No DB, no server imports. RFC-4180-style: a field is quoted when it
// contains a comma, quote, CR or LF; inner quotes are doubled. Rows
// are joined with CRLF, the line ending spreadsheet tools expect.

export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
): string {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) lines.push(row.map(csvEscape).join(","));
  return lines.join("\r\n") + "\r\n";
}

/** Rupees text for a paisa amount (2dp, no currency symbol — a CSV
 *  column should stay numeric-friendly and unambiguous). */
export function paisaToRupeesText(paisa: number): string {
  return (paisa / 100).toFixed(2);
}

export const RETAIL_EXPORT_KINDS = [
  "products", "stock", "sales", "credit", "stock-health", "tax",
  // Phase 5 (Xona parity): "ledgers" is the Reports-hub name for the
  // credit-ledger export (same rows as "credit", kept for compat);
  // "sales-report" is the grouped day report (same rows as
  // GET /api/retail/reports/sales), distinct from per-bill "sales".
  "monthly", "top-selling", "purchases", "expenses", "manual-profits", "ledgers", "sales-report",
  // Candela C6 (175): the formal A-suite reports — same tables the
  // Reports screen shows, so the file can never disagree with it.
  "customer-ageing", "card-banks", "bank-summary", "income-statement", "inventory-worth", "receivable-payable",
  // Candela C7: the audit extras — same rule.
  "bank-deposits", "customer-receipts", "supplier-payments", "cash-position", "product-profit", "audit-trail",
  // DoE Train B: the Retail Dashboard export (same tables as the
  // dashboard screen) + the per-branch supplier payables export
  // (same table as the Reports "Supplier Payables by Branch" section).
  "dashboard", "supplier-payables",
  // DOE audit sweep (Nov 24 2026): H customer sales / visit analysis.
  "customer-sales",
  // Candela completion T5 (188): Sales by Salesperson (C-11).
  "salesperson-sales",
  // Candela completion T7 (190): Discounted Items Detail (J23).
  "discounted-items",
  // Owner Dec 3, 2026: Return Items Report (every returned item line).
  // Owner Dec 3, 2026: Return Items Report (every returned item line).
  "return-items",
  // Owner Dec 7, 2026: Account Ledger Report (Nimbus A-05 parity).
  "account-ledger",
  // Owner Dec 7, 2026: Customers + Suppliers directory exports —
  // the same rows the filtered directory screens show, so the file
  // can never disagree with the screen.
  "customers", "suppliers",
  // Owner Dec 7, 2026: per-party ledger reports — one customer's or
  // one supplier's specific report (entries + running balance,
  // range-aware) and the list reports (same table as the ledger
  // screen, so the file can never disagree with it).
  "customer-ledger",
  "supplier-ledger",
  "customer-ledger-list",
  "supplier-ledger-list",
  // Owner Dec 7, 2026: Custom Report Builder datasets — All items
  // (same table the builder screen shows, so the file can never
  // disagree with the screen).
  "all-items",
  // Owner Dec 8, 2026: Audit Stock Report — same rows as the Audit
  // Stock Report section (counted vs system stock, variance qty
  // and amount, loss and gain), so the file can never disagree
  // with the screen.
  "audit",
  // Owner Dec 8, 2026: Price Change History (B) — same table as the
  // report screen, so the file can never disagree with it.
  "price-change-history",
  // Owner Dec 8, 2026: Branch Transfers Report — same item-level
  // rows as the Reports screen and the Stock transfers tab.
  "transfers",
  // Owner Dec 9, 2026: Bill Wise Gross Profit — same rows as the
  // report screen, so the file can never disagree with it.
  "bill-profit",
  // Owner Dec 9, 2026: Deleted / Edited Bill Audit — same rows as
  // the report screen, so the file can never disagree with it.
  "bill-audit",
  // Owner Dec 9, 2026: FBR / PRA invoice-wise sales tax reports —
  // same rows as the report screens, so the file can never
  // disagree with them. Structure only: nothing is submitted to
  // either authority.
  "fbr-tax",
  "pra-tax",
  // Owner Dec 13, 2026: Purchase Return Report — same rows as the
  // report screen, so the file can never disagree with it.
  "purchase-returns",
  // Owner Dec 14, 2026: Head Office + Receiving as Custom Report
  // Builder datasets — same rows as their report screens.
  "head-office",
  "receiving",
  // Owner Dec 14, 2026: Cashier exceptions + Missed Sales exports
  // (specific-slice search) — same rows as their report screens.
  "exceptions",
  "missed-sales",
] as const;
export type RetailExportKind = (typeof RETAIL_EXPORT_KINDS)[number];

export function isRetailExportKind(value: unknown): value is RetailExportKind {
  return typeof value === "string" && (RETAIL_EXPORT_KINDS as readonly string[]).includes(value);
}
