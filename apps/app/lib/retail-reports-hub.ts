// Retail Reports hub catalog (Nimbus-style grouped reports, owner
// Dec 7, 2026). Groups carry Nimbus's letters — A Account, B Audit,
// C Sales, D Stock — so the owner finds reports where Nimbus puts
// them. Report TITLES stay our live Candela names (A-01, A-02,
// A-05, A-27, G, H, C-11, J23, ...): only the grouping is new,
// never the names. New reports added for the Nimbus lists where
// the data exists: Account Ledger (A-05 parity — no A-code of its
// own, ours is taken by Receivable & Payable), Supplier Ledger,
// Store Wise Sale Summary (C-04, groupBy=branch), Inventory
// Average Cost / Snapshot / Cut Size / Ageing purchase-based /
// Ageing sale-based (D-25/26/27/30/31), and the Custom Report
// builder. Groups expand/collapse on the hub; every report is
// deep-linkable as /retail/reports?report=<id>.
export type ReportRole = "owner" | "supervisor" | "cashier" | "counter" | "accountant";

export interface ReportEntry {
  /** Stable URL id — used as ?report=<id> deep link. */
  id: string;
  /** Card title — Candela's exact wording where the section has one. */
  title: string;
  /** One plain-English line: what the report shows. */
  description: string;
  /** Extra search words (A-codes, plain synonyms). */
  keywords: string;
  /** Roles whose APIs will answer for this report. */
  roles: readonly ReportRole[];
}

export interface ReportGroup {
  title: string;
  /** One plain line under the group heading: what is inside. */
  description: string;
  reports: ReportEntry[];
}

const MANAGERS: readonly ReportRole[] = ["owner", "supervisor", "cashier", "counter", "accountant"];
const ALL_STAFF: readonly ReportRole[] = ["owner", "supervisor", "cashier", "counter", "accountant"];

export const REPORT_GROUPS: ReportGroup[] = [
  {
    title: "Custom Reports",
    description: "Build any report yourself — pick the dates, item, customer, supplier and department, choose the columns, generate, save it and download it as CSV, PDF or Excel.",
    reports: [
      {
        id: "custom-reports",
        title: "Custom Report Builder",
        description: "Pick a dataset, filter it and choose the columns — then generate, save and download it.",
        keywords: "custom builder make own report download save",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "A — Account Reports",
    description: "Income, ledgers, banks and cash — the shop's money picture (Nimbus A-01 to A-06 and the rest of the A-suite).",
    reports: [
      {
        id: "income-statement",
        title: "Shop Income Statement Report (A-01)",
        description: "Income, expenses and net profit for the period.",
        keywords: "income statement profit loss p&l a-01",
        roles: MANAGERS,
      },
      {
        id: "customer-ledgers",
        title: "Customer Ledger (A-03)",
        description: "Credit customers with their limit, outstanding balance and ledger.",
        keywords: "ledger credit customers balance a-03",
        roles: ALL_STAFF,
      },
      {
        id: "supplier-ledgers",
        title: "Supplier Ledger (A-04)",
        description: "What the shop owes each supplier — purchases, payments and balance.",
        keywords: "ledger supplier owed balance a-04",
        roles: MANAGERS,
      },
      {
        id: "bank-summary",
        title: "Day Wise Bank Summary Report (A-27)",
        description: "Bank account activity, day by day.",
        keywords: "bank summary a-27 a-04",
        roles: MANAGERS,
      },
      {
        id: "account-ledger",
        title: "Account Ledger Report",
        description: "Every accounting account — opening balance, debits, credits and closing balance, from the journal.",
        keywords: "account ledger journal accounts a-05",
        roles: MANAGERS,
      },
      {
        id: "receivable-payable",
        title: "Receivable and Payable Report (A-05)",
        description: "Total receivable from customers and payable to suppliers.",
        keywords: "receivable payable a-05 a-06",
        roles: MANAGERS,
      },
      {
        id: "expenses",
        title: "Shop Accounting Transaction / Expense Report (A-06)",
        description: "All shop expenses and accounting transactions.",
        keywords: "expenses accounting a-06",
        roles: MANAGERS,
      },
      {
        id: "owner-capital",
        title: "ACC Account Report",
        description: "ACC Account in and Head Office out, date-wise with running total.",
        keywords: "owner capital drawings owner account equity",
        roles: MANAGERS,
      },
      {
        id: "h-office",
        title: "Head Office Report",
        description: "Head Office accounts: received, paid out and balance, account-wise. This cash does not change profit.",
        keywords: "h-office head office ledger account received paid out",
        roles: MANAGERS,
      },
      {
        id: "customer-ageing",
        title: "Ageing Receivable Report (A-25)",
        description: "How old each customer's outstanding balance is.",
        keywords: "ageing receivable outstanding a-25 credit",
        roles: MANAGERS,
      },
      {
        id: "customer-receipts",
        title: "Date Wise Customer Receipt/Payment Report (A-09)",
        description: "Payments received from customers, date by date.",
        keywords: "receipts payments received customers a-09",
        roles: MANAGERS,
      },
      {
        id: "supplier-payments",
        title: "Date Wise Supplier Payments Report (A-10)",
        description: "Payments made to suppliers, date by date.",
        keywords: "supplier payments paid a-10",
        roles: MANAGERS,
      },
      {
        id: "supplier-payables",
        title: "Supplier Payables by Branch",
        description: "What the shop owes each supplier, branch by branch.",
        keywords: "payable suppliers owed branch dues",
        roles: MANAGERS,
      },
      {
        id: "cash-position",
        title: "Daily Cash Position Report (A-23)",
        description: "Cash in hand at the end of each day.",
        keywords: "cash position drawer a-23",
        roles: MANAGERS,
      },
      {
        id: "bank-deposits",
        title: "Bank Deposit Summary Report (A-21)",
        description: "Bank-paid bills, split bank parts and cash deposited into bank accounts.",
        keywords: "bank deposits bank bill split a-21",
        roles: MANAGERS,
      },
      {
        id: "card-banks",
        title: "Day wise Credit Card Banks Report (A-22)",
        description: "Card sales settled into each bank, day by day.",
        keywords: "credit card banks a-22 a-26",
        roles: MANAGERS,
      },
      {
        id: "consolidated",
        title: "Consolidated report — branches, departments, P&L",
        description: "Combined sales, purchases and profit across branches and departments.",
        keywords: "consolidated branches departments p&l combined",
        roles: MANAGERS,
      },
      {
        id: "sales-tax",
        title: "Sales tax report",
        description: "Sales tax collected for the month.",
        keywords: "tax gst fbr sales tax",
        roles: MANAGERS,
      },
      {
        id: "fbr-sales-tax",
        title: "FBR Sales Tax Report",
        description: "Invoice-wise sales tax record for FBR filing — taxable value, GST and total per bill. Not connected to FBR yet.",
        keywords: "fbr sales tax gst invoice filing federal board revenue",
        roles: MANAGERS,
      },
      {
        id: "pra-sales-tax",
        title: "PRA Sales Tax Report",
        description: "Invoice-wise sales tax record for PRA (Punjab) filing — taxable value, tax and total per bill. Not connected to PRA yet.",
        keywords: "pra punjab revenue authority sales tax services gst invoice filing",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "B — Audit Reports",
    description: "Who changed what, and what the cashiers overrode.",
    reports: [
      {
        id: "audit-trail",
        title: "Audit Trail (B)",
        description: "Who changed what, and when — the full activity log.",
        keywords: "audit trail log history activity b",
        roles: MANAGERS,
      },
      {
        id: "price-change-history",
        title: "Price Change History (B)",
        description: "When an item's price changed, who changed it, old price vs new price side by side.",
        keywords: "price change history old new who changed b",
        roles: MANAGERS,
      },
      {
        id: "bill-audit",
        title: "Deleted / Edited Bill Audit (B)",
        description: "Every voided, deleted, edited or return-adjusted bill — who changed it, when, before and after amount, and the reason.",
        keywords: "deleted bill edited bill void bill audit deleted edited voided cancelled bill history who voided b",
        roles: MANAGERS,
      },
      {
        id: "cashier-exceptions",
        title: "Cashier exceptions",
        description: "Cancelled bills, big discounts and supervisor approvals — per cashier, per day.",
        keywords: "voids exceptions cashier override",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "C — Sales Reports",
    description: "What was sold, what came back, and who sold it (Nimbus C-01 to C-04 and the rest).",
    reports: [
      {
        id: "sales-by-day",
        title: "Sales report — by day",
        description: "Day-by-day sales totals with the cash, card, credit and wallet split.",
        keywords: "sales daily day bills revenue takings c-01 store sales",
        roles: MANAGERS,
      },
      {
        id: "salesperson-sales",
        title: "Sales by Salesperson (C-11)",
        description: "Sales made by each salesperson.",
        keywords: "salesperson salesman staff c-11 c-02",
        roles: MANAGERS,
      },
      {
        id: "product-profit",
        title: "Product Profit / Margin (G)",
        description: "Profit and margin earned on each product.",
        keywords: "profit margin product g c-03 item wise",
        roles: MANAGERS,
      },
      {
        id: "bill-profit",
        title: "Bill Wise Gross Profit",
        description: "Gross profit and margin on every bill / invoice — net sale, COGS and profit bill by bill.",
        keywords: "bill wise profit invoice wise gross profit per bill invoice profit margin",
        roles: MANAGERS,
      },
      {
        id: "store-sales-summary",
        title: "Store Wise Sale Summary",
        description: "Sales totals for each store (branch) — bills, gross, discount, total and payment split.",
        keywords: "store wise branch summary sales c-04",
        roles: MANAGERS,
      },
      {
        id: "return-items",
        title: "Return Items Report",
        description: "Every item customers returned — item, qty, amount, customer and reason.",
        keywords: "return returns returned refund exchange items",
        roles: MANAGERS,
      },
      {
        id: "sales-insights",
        title: "Sales insights",
        description: "Sales trend and totals for the last 7 or 30 days.",
        keywords: "trend insights growth last days",
        roles: MANAGERS,
      },
      {
        id: "top-selling",
        title: "Top selling products",
        description: "Best-selling products by revenue, profit and units sold.",
        keywords: "top sellers best products fast selling",
        roles: MANAGERS,
      },
      {
        id: "discounted-items",
        title: "Discounted Items Detail",
        description: "Every bill line that was sold at a discount.",
        keywords: "discount discounted j23",
        roles: MANAGERS,
      },
      {
        id: "missed-sales",
        title: "Missed Sales",
        description: "Items customers asked for that the shop did not have.",
        keywords: "missed demand asked not available",
        roles: MANAGERS,
      },
      {
        id: "customer-sales",
        title: "Customer Sales / Visit Analysis (H)",
        description: "Sales and visits per customer.",
        keywords: "customer sales visits analysis h",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "D — Stock Reports",
    description: "What is in stock, what it cost, how old it is and what is not moving (Nimbus D-25 to D-31 and the rest).",
    reports: [
      {
        id: "inventory-average-cost",
        title: "Inventory Average Cost Report",
        description: "Weighted average cost of every stocked product, from the batches on hand.",
        keywords: "average cost inventory d-25",
        roles: MANAGERS,
      },
      {
        id: "inventory-snapshot",
        title: "Inventory Snapshot Report",
        description: "Stock on hand right now, product by product and location by location.",
        keywords: "snapshot stock on hand location d-26",
        roles: MANAGERS,
      },
      {
        id: "cut-size",
        title: "Cut Size Report",
        description: "Stock by pack and unit size — how much of each product sits in each selling unit.",
        keywords: "cut size pack unit sizes d-27",
        roles: MANAGERS,
      },
      {
        id: "inventory-ageing-purchase",
        title: "Inventory Ageing Report (Purchase Based)",
        description: "How old the stock on hand is, measured from the day each batch was received.",
        keywords: "ageing purchase based old stock d-30",
        roles: MANAGERS,
      },
      {
        id: "inventory-ageing-sale",
        title: "Inventory Ageing Report (Sale Based)",
        description: "How long since each product last sold — slowest sellers first.",
        keywords: "ageing sale based slow last sold d-31",
        roles: MANAGERS,
      },
      {
        id: "stock-health",
        title: "Stock Health",
        description: "Dead stock, fast and slow movers, stock ageing and reorder suggestions.",
        keywords: "dead stock movers ageing reorder slow fast health",
        roles: MANAGERS,
      },
      {
        id: "inventory-worth",
        title: "Net Inventory Worth Report (A-02)",
        description: "Total value of the stock on hand, at cost and at selling price.",
        keywords: "inventory worth stock value a-02",
        roles: MANAGERS,
      },
      {
        id: "audit",
        title: "Audit Stock Report",
        description: "Physical stock audits — counted vs system stock, variance qty and amount, loss and gain, by date.",
        keywords: "audit stock count variance theft physical loss gain",
        roles: MANAGERS,
      },
      {
        id: "branch-transfers",
        title: "Branch Transfers Report",
        description: "Stock moved between branches — sent, in transit and received, item by item with categories.",
        keywords: "branch transfer stock move sent received d-32",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "E — Purchases",
    description: "Goods bought from suppliers (GRNs) and what they cost.",
    reports: [
      {
        id: "purchases",
        title: "Purchases report",
        description: "Goods received (GRNs) and purchase cost for the period.",
        keywords: "purchases grn buying goods received supplier",
        roles: MANAGERS,
      },
      {
        id: "purchase-returns",
        title: "Purchase Return Report",
        description: "Stock returned to suppliers (RTV) — draft, sent and cancelled, with the claim amount for each.",
        keywords: "purchase return rtv return to vendor supplier claim draft sent cancelled",
        roles: MANAGERS,
      },
      {
        id: "manual-profits",
        title: "Other income",
        description: "Profit entries recorded by hand.",
        keywords: "other income entries manual profit",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "F — Shift Close & Printer",
    description: "Counter and session accounts, and end-of-day drawer slips (Z / X) from the receipt printer.",
    reports: [
      {
        id: "counter-sessions",
        title: "Counter Session Report",
        description: "Every counter's account, session by session — opening float, sales, cash in and out, expected drawer, counted cash and difference. Pick a counter to see only that counter.",
        keywords: "counter session report counter wise session wise drawer float shift close counter history",
        roles: MANAGERS,
      },
      {
        id: "daily-closing",
        title: "Daily Closing Report",
        description: "Every closing in the period — manual or auto, shift close or day close — with date, counter, opened by, closed by, opening, sale, expected, counted, variance and closing time.",
        keywords: "daily closing report shift close day close auto closed manual closing history",
        roles: MANAGERS,
      },
      {
        id: "data-movement",
        title: "Data Movement Report",
        description: "What data moved between the offline main computer and Live, which way and how much — every sync run with period, direction and category filters, download and print. Recorded on the main computer, so it is fullest in the offline app on the main computer.",
        keywords: "sync data movement offline live upload import offline to online online to offline",
        roles: MANAGERS,
      },
      {
        id: "z-reports",
        title: "Receipt Printer Reports (Z / X)",
        description: "Print the Z end-of-day or X mid-day drawer slip.",
        keywords: "z report x report printer slip day close",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "G — Downloads",
    description: "Download any report or data list as a file.",
    reports: [
      {
        id: "exports",
        title: "Export CSV / PDF / Excel",
        description: "Download any report or data list as a file.",
        keywords: "export download csv pdf excel file",
        roles: MANAGERS,
      },
    ],
  },
];

export function allReports(): ReportEntry[] {
  return REPORT_GROUPS.flatMap((g) => g.reports);
}

/** The catalog entry for a ?report=<id> value, if it is a real report. */
export function findReport(id: string | null | undefined): ReportEntry | undefined {
  if (!id) return undefined;
  return allReports().find((r) => r.id === id);
}

/**
 * Whether the hub should show this report to the role. An unknown
 * role (still loading /api/me) shows everything — the owner is the
 * main reader and the APIs keep the real gate either way.
 */
export function reportVisibleToRole(entry: ReportEntry, role: string | null | undefined): boolean {
  if (!role) return true;
  return entry.roles.includes(role as ReportRole);
}

/** Groups with only the reports the role can use (empty groups dropped). */
export function visibleReportGroups(role: string | null | undefined): ReportGroup[] {
  return REPORT_GROUPS.map((g) => ({
    title: g.title,
    description: g.description,
    reports: g.reports.filter((r) => reportVisibleToRole(r, role)),
  })).filter((g) => g.reports.length > 0);
}

/**
 * Collapsible groups (owner add-on Dec 1: "collabse b lgy hon open
 * close waly"). The hub remembers which groups the reader closed;
 * every group starts open. While a search is running every matching
 * group counts as open, so a match inside a closed group is never
 * hidden from the searcher.
 */
export function isReportGroupOpen(
  groupTitle: string,
  closedGroups: ReadonlySet<string>,
  searching: boolean,
): boolean {
  if (searching) return true;
  return !closedGroups.has(groupTitle);
}

/** Toggle one group in the closed set; returns a new set. */
export function toggleReportGroup(
  closedGroups: ReadonlySet<string>,
  groupTitle: string,
): Set<string> {
  const next = new Set(closedGroups);
  if (next.has(groupTitle)) next.delete(groupTitle);
  else next.add(groupTitle);
  return next;
}

/**
 * Collapse defaults (owner Dec 7, 2026: "collapse b lgao jaha jaha
 * zrurt h"; owner Dec 16, 2026, superseding the Dec 7 working-group
 * exception: "Reports ke andar chote groups collapsed" — EVERY
 * report group starts collapsed, one click opens it, searching
 * auto-expands every matching group).
 */
export function defaultClosedGroups(): Set<string> {
  return new Set(REPORT_GROUPS.map((g) => g.title));
}

/**
 * Search the catalog: every word of the query must appear in the
 * report's title, description or keywords (case-insensitive).
 * Role visibility applies first. Empty query = the full visible list.
 */
export function searchReportGroups(
  query: string,
  role: string | null | undefined,
): ReportGroup[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = visibleReportGroups(role);
  if (tokens.length === 0) return groups;
  return groups
    .map((g) => ({
      title: g.title,
      description: g.description,
      reports: g.reports.filter((r) => {
        const haystack = `${r.title} ${r.description} ${r.keywords}`.toLowerCase();
        return tokens.every((t) => haystack.includes(t));
      }),
    }))
    .filter((g) => g.reports.length > 0);
}
