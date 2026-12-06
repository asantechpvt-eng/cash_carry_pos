// Retail Reports hub catalog (Dec 1, 2026 — owner complaint: the
// Reports page was one endless scroll of stacked sections).
//
// Pure data + helpers for the /retail/reports hub: every report the
// page already had, grouped the way Candela groups its Reports menu
// (Sales / Purchases / Stock / Customers / Suppliers / Accounts…),
// each with a one-line plain-English description and search keywords.
// The hub renders one card per entry; clicking opens ONLY that
// report's existing section (ReportsApp maps id → section component).
// No figure, API or export lives here — presentation only.
//
// Roles mirror the server gates exactly: every /api/retail/reports/*
// route is owner/supervisor (lib/retail-report-route.ts REPORT_ROLES),
// except Customer ledgers, which reads /api/retail/credit
// (owner/supervisor/cashier). The hub only HIDES what the role cannot
// use — the APIs keep enforcing the real gate.

export type ReportRole = "owner" | "supervisor" | "cashier";

export interface ReportEntry {
  /** Stable URL id — used as ?report=<id> deep link. */
  id: string;
  /** Card title — Candela's exact wording where the section has one. */
  title: string;
  /** One plain-English line: what the report shows. */
  description: string;
  /** Extra search words (A-codes, khata/udhaar, plain synonyms). */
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

const MANAGERS: readonly ReportRole[] = ["owner", "supervisor"];
const ALL_STAFF: readonly ReportRole[] = ["owner", "supervisor", "cashier"];

export const REPORT_GROUPS: ReportGroup[] = [
  {
    title: "Sales",
    description: "What was sold, what came back, and who sold it.",
    reports: [
      {
        id: "sales-by-day",
        title: "Sales report — by day",
        description: "Day-by-day sales totals with the cash, card, credit and wallet split.",
        keywords: "sales daily day bills revenue takings",
        roles: MANAGERS,
      },
      {
        id: "return-items",
        title: "Return Items Report",
        description: "Every item customers returned — item, qty, amount, customer and reason.",
        keywords: "return returns returned refund wapas exchange items",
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
        id: "salesperson-sales",
        title: "Sales by Salesperson (C-11)",
        description: "Sales made by each salesperson.",
        keywords: "salesperson salesman staff c-11",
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
        id: "cashier-exceptions",
        title: "Cashier exceptions",
        description: "Cancelled bills, big discounts and supervisor approvals — per cashier, per day.",
        keywords: "voids exceptions cashier override",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "Purchases",
    description: "Goods bought from suppliers (GRNs) and what they cost.",
    reports: [
      {
        id: "purchases",
        title: "Purchases report",
        description: "Goods received (GRNs) and purchase cost for the period.",
        keywords: "purchases grn buying goods received supplier",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "Stock & Inventory",
    description: "What is in stock, what it is worth, and what is not moving.",
    reports: [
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
        id: "product-profit",
        title: "Product Profit / Margin (G)",
        description: "Profit and margin earned on each product.",
        keywords: "profit margin product g",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "Customers",
    description: "Customer credit, balances and payments received.",
    reports: [
      {
        id: "customer-ledgers",
        title: "Customer ledgers — credit",
        description: "Credit customers with their limit, outstanding balance and ledger.",
        keywords: "ledger khata udhaar credit customers balance",
        roles: ALL_STAFF,
      },
      {
        id: "customer-ageing",
        title: "Ageing Receivable Report (A-25)",
        description: "How old each customer's outstanding balance is.",
        keywords: "ageing receivable outstanding a-25 khata udhaar",
        roles: MANAGERS,
      },
      {
        id: "customer-sales",
        title: "Customer Sales / Visit Analysis (H)",
        description: "Sales and visits per customer.",
        keywords: "customer sales visits analysis h",
        roles: MANAGERS,
      },
      {
        id: "customer-receipts",
        title: "Date Wise Customer Receipt/Payment Report (A-09)",
        description: "Payments received from customers, date by date.",
        keywords: "receipts payments received customers a-09",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "Suppliers",
    description: "What the shop owes suppliers and what has been paid to them.",
    reports: [
      {
        id: "supplier-payables",
        title: "Supplier Payables by Branch",
        description: "What the shop owes each supplier, branch by branch.",
        keywords: "payable suppliers owed branch dues",
        roles: MANAGERS,
      },
      {
        id: "supplier-payments",
        title: "Date Wise Supplier Payments Report (A-10)",
        description: "Payments made to suppliers, date by date.",
        keywords: "supplier payments paid a-10",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "Accounts & Finance",
    description: "Profit, cash, bank and tax — the shop's money picture.",
    reports: [
      {
        id: "income-statement",
        title: "Shop Income Statement Report (A-01)",
        description: "Income, expenses and net profit for the period.",
        keywords: "income statement profit loss p&l a-01",
        roles: MANAGERS,
      },
      {
        id: "receivable-payable",
        title: "Receivable and Payable Report (A-05)",
        description: "Total receivable from customers and payable to suppliers.",
        keywords: "receivable payable a-05",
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
        description: "Cash and cheques deposited into bank accounts.",
        keywords: "bank deposits a-21",
        roles: MANAGERS,
      },
      {
        id: "bank-summary",
        title: "Day Wise Bank Summary Report (A-27)",
        description: "Bank account activity, day by day.",
        keywords: "bank summary a-27",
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
        id: "expenses",
        title: "Shop Accounting Transaction / Expense Report (A-06)",
        description: "All shop expenses and accounting transactions.",
        keywords: "expenses kharcha accounting a-06",
        roles: MANAGERS,
      },
      {
        id: "manual-profits",
        title: "Manual profits",
        description: "Profit entries recorded by hand.",
        keywords: "manual profit entries",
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
        id: "consolidated",
        title: "Consolidated report — branches, departments, P&L",
        description: "Combined sales, purchases and profit across branches and departments.",
        keywords: "consolidated branches departments p&l combined",
        roles: MANAGERS,
      },
    ],
  },
  {
    title: "Day Close & Printer",
    description: "End-of-day drawer slips (Z / X) from the receipt printer.",
    reports: [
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
    title: "Downloads & Activity",
    description: "Download report files, and see who changed what in the system.",
    reports: [
      {
        id: "audit-trail",
        title: "Audit Trail (B)",
        description: "Who changed what, and when — the full activity log.",
        keywords: "audit trail log history activity b",
        roles: MANAGERS,
      },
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

/** Every report in the catalog, in group order. */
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
