// Sidebar entry -> permission ticks that open it (any one).
//
// Owner Dec 19, 2026: "Counter ko bas wohi access jo owner allow
// kare" — a Counter 1 login showed Retail Dashboard, Total
// Profit, Day Close, Sales, Supplier, Products, Stock and
// Purchase. Root cause: a till ACTION tick opened the admin
// SCREEN (supplier_payment opened Supplier + Supplier Ledger,
// stock_view opened Products + Stock + Purchase, void_bill
// opened Sales, price_change opened Prices, banks_manage opened
// Settings, expenses opened Head Office). A screen now needs its
// own screen tick; till buttons keep working on their action
// ticks inside the counter screen. The owner can still tick the
// screen tick in Users to give a counter that screen.
//
// Cosmetic only — every API enforces its tick server-side too.
import { REPORT_PERMISSION_KEYS } from "./retail-permissions-core.ts";

export const NAV_PERMISSIONS: Record<string, readonly string[]> = {
  "/retail/counter": ["sell"],
  // Dashboard figures + Sales list are report data: the sell tick
  // alone must not open them for a limited counter cashier (owner
  // Dec 14, 2026 Counter 1/2 limited IDs). Their APIs already
  // require reports_view for retail.
  "/retail/dashboard": ["reports_view"],
  "/retail/day-close": ["day_close"],
  "/retail/counter-history": ["reports_view"],
  // Owner Day Close is owner/supervisor only: a cashier's day_close
  // tick (session + own Shift Close) must not open it.
  "/retail/owner-day-close": ["day_close"],
  "/retail/reports": ["reports_view", ...REPORT_PERMISSION_KEYS],
  "/retail/schemes": ["promotions_manage"],
  "/retail/credit": ["customer_receipt", "credit_sale"],
  "/retail/credit/reminders": ["customers_manage", "customer_receipt", "credit_sale"],
  "/retail/expenses": ["expenses"],
  // Sales list = report data. void_bill is a till action (void own
  // bill), never a key to every bill + profit on the Sales screen.
  "/retail/sales": ["reports_view"],
  "/retail/top-selling": ["report:top-selling"],
  "/retail/manual-profits": ["profit_view"],
  "/retail/accounts/transactions": ["accounts_view"],
  // Card Payments is money hisaab, same audience as Account
  // Transactions (owner Dec 23, 2026) — its API is owner/
  // supervisor only on top of this tick gate.
  "/retail/card-payments": ["accounts_view"],
  "/retail/ledgers/customers": ["customer_receipt", "credit_sale"],
  "/retail/customers": ["customers_manage"],
  // Supplier + Supplier Ledger (owner Dec 21, 2026): counter ko
  // access deni hai — the supplier_payment tick every counter
  // holds opens both screens (view/search/pay); purchase also
  // opens them. Untick both = screens band, API 403.
  "/retail/ledgers/suppliers": ["supplier_payment", "purchase"],
  // Head Office ledger screen is owner hisaab. The till Head
  // Office button (expenses tick) must not open the screen.
  "/retail/h-office": ["reports_view"],
  "/retail/suppliers": ["supplier_payment", "purchase"],
  "/payroll": ["payroll_manage"],
  // Product Definition needs products_manage. Seeing stock on the
  // till (stock_view) or printing a label must not open it.
  "/retail/products": ["products_manage", "delete_product"],
  "/retail/departments": ["branches_manage"],
  "/retail/branches": ["branches_manage"],
  "/retail/categories": ["products_manage"],
  // Price screens need products_manage. Typing a rate on a bill
  // (price_change) must not open shop-wide price control.
  "/retail/prices": ["products_manage"],
  "/retail/branch-prices": ["products_manage"],
  "/retail/stock": ["stock_view"],
  // Purchase screens need the purchase tick, not stock_view/labels.
  "/retail/purchases": ["purchase"],
  "/retail/purchase-returns": ["purchase"],
  "/retail/transfers": ["stock_view", "stock_adjust"],
  // Settings needs settings_manage. Bank accounts for till
  // payments (banks_manage) must not open Settings.
  "/retail/settings": ["settings_manage"],
  // Printers (owner Dec 22): this PC's own printer settings —
  // counter holds the tick by default, owner can untick it.
  "/retail/printers": ["printer_settings"],
  "/retail/users": ["users_manage"],
  "/retail/roles": ["users_manage"],
};

/** May a user holding `ticks` see this sidebar entry? Entries with
 *  no tick list are role/business-type gated elsewhere. */
export function navEntryTicked(
  href: string,
  ticks: ReadonlySet<string> | readonly string[],
): boolean {
  const needed = NAV_PERMISSIONS[href];
  if (!needed) return true;
  const held = Array.isArray(ticks) ? ticks : [...ticks];
  return needed.some((k) => held.includes(k));
}
