// Retail Customers directory — pure shaping (Xona full-parity,
// Nov 2026). No DB, no server imports, so
// lib/retail-customers-page.test.ts can cover it directly.
//
// DATA SOURCE: the SHARED customer core — GET /api/customers
// (full profiles: name, phone, phone2, email, address, date of
// birth, customer type, credit limit, notes) for the rows, plus
// GET /api/retail/credit for the live outstanding per customer.
// No second customer store is forked: the counter, the credit
// ledger and this directory all read the same `customers` table,
// and creating here POSTs to /api/customers (a duplicate phone is
// a 409 naming the existing record — one database, no dupes).
//
// What the directory honestly shows — and what it does NOT:
//   * Credit limit, address, type, DOB: from the profile row.
//   * Outstanding / opening position: the credit ledger is the
//     source of truth; the directory shows the live outstanding
//     from /api/retail/credit and links each row to its ledger
//     (opening entries live there, not on the customer row).
//   * CNIC: there is NO cnic column on `customers` — Xona has
//     name+phone only, and adding a column would be a migration
//     for a field Xona does not even have. NOT added; the
//     directory shows every profile field that exists.

/** One customer profile, as GET /api/customers returns it. */
export interface RetailCustomerProfile {
  id: string;
  name: string;
  phone: string;
  phone2: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  credit_limit_paisa: number;
  customer_type: string;
  date_of_birth: string | null;
  khata_balance_paisa?: number;
  /** (185, Candela completion T2) Discount type + override percent
   *  + group + member card (CUSTOMER_COLUMNS). Percents arrive as
   *  strings (pg numeric). */
  customer_type_id?: string | null;
  discount_percent?: number | string | null;
  type_discount_percent?: number | string | null;
  customer_type_name?: string | null;
  group_name?: string | null;
  card_no?: string | null;
  /** Added-on date (GET /api/customers returns c.created_at via
   *  CUSTOMER_COLUMNS) — the directory's date filter reads it. */
  created_at?: string | Date | null;
}

/** The date (YYYY-MM-DD, Asia/Karachi) a timestamp falls on —
 *  the directory date filters compare this, never the raw UTC
 *  instant, so "added on Dec 7" means Dec 7 in Karachi. */
export function karachiDateOf(value: string | Date): string {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/** Balance filter for the directory (owner Dec 7, 2026): only
 *  customers who owe the shop, only settled ones, or only the
 *  over-limit ones. */
export type CustomerBalanceFilter = "all" | "owing" | "settled" | "over_limit";

export interface CustomerDirectoryFilters {
  /** retail_customer_types id — "" / undefined means every type. */
  typeId?: string;
  balance?: CustomerBalanceFilter;
  /** Added-on range (Karachi dates, YYYY-MM-DD, inclusive). */
  from?: string;
  to?: string;
}

/** One credit-ledger customer, as GET /api/retail/credit returns it. */
export interface RetailCreditCustomer {
  id: string;
  outstanding_paisa: number;
  over_limit: boolean;
}

export interface RetailCustomerDirectoryRow extends RetailCustomerProfile {
  /** Live outstanding from the credit ledger (0 when the customer has no credit row). */
  outstanding_paisa: number;
  over_limit: boolean;
}

/** Attach the live outstanding to each profile row (by customer id). */
export function attachCustomerOutstanding(
  profiles: readonly RetailCustomerProfile[],
  credit: readonly RetailCreditCustomer[],
): RetailCustomerDirectoryRow[] {
  const byId = new Map(credit.map((c) => [c.id, c]));
  return profiles.map((p) => {
    const c = byId.get(p.id);
    return {
      ...p,
      outstanding_paisa: c?.outstanding_paisa ?? 0,
      over_limit: c?.over_limit ?? false,
    };
  });
}

/** Filter directory rows by name / phone / email / address /
 *  card number, optionally within one customer group (185),
 *  one customer type, one balance state and one added-on date
 *  range (owner Dec 7, 2026: Nimbus-style filters on the
 *  Customers screen). group "" (or undefined) means every group;
 *  typeId "" means every type; balance "all" (or undefined) means
 *  every balance; from/to "" mean no date bound. */
export function filterCustomers(
  rows: readonly RetailCustomerDirectoryRow[],
  query: string,
  group?: string,
  options?: CustomerDirectoryFilters,
): RetailCustomerDirectoryRow[] {
  const inGroup = group
    ? rows.filter((r) => (r.group_name ?? "").trim() === group)
    : [...rows];
  const q = query.trim().toLowerCase();
  const byQuery = !q
    ? inGroup
    : inGroup.filter((r) =>
        [r.name, r.phone, r.phone2 ?? "", r.email ?? "", r.address ?? "", r.card_no ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(q),
      );
  const typeId = (options?.typeId ?? "").trim();
  const byType = !typeId
    ? byQuery
    : byQuery.filter((r) => (r.customer_type_id ?? "") === typeId);
  const balance = options?.balance ?? "all";
  const byBalance =
    balance === "owing"
      ? byType.filter((r) => r.outstanding_paisa > 0)
      : balance === "settled"
        ? byType.filter((r) => r.outstanding_paisa === 0)
        : balance === "over_limit"
          ? byType.filter((r) => r.over_limit)
          : byType;
  const from = (options?.from ?? "").trim();
  const to = (options?.to ?? "").trim();
  if (!from && !to) return byBalance;
  return byBalance.filter((r) => {
    if (!r.created_at) return false;
    const day = karachiDateOf(r.created_at);
    if (!day) return false;
    if (from && day < from) return false;
    if (to && day > to) return false;
    return true;
  });
}

/** The distinct customer groups present, sorted — the directory's
 *  group filter options. Blank groups are not listed. */
export function customerGroups(
  rows: readonly RetailCustomerDirectoryRow[],
): string[] {
  const seen = new Set<string>();
  for (const r of rows) {
    const g = (r.group_name ?? "").trim();
    if (g) seen.add(g);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

export interface CustomerDirectoryTotals {
  customers: number;
  with_outstanding: number;
  total_outstanding_paisa: number;
  total_credit_limit_paisa: number;
}

/** Totals for the directory header cards. */
export function summarizeCustomerDirectory(
  rows: readonly RetailCustomerDirectoryRow[],
): CustomerDirectoryTotals {
  return {
    customers: rows.length,
    with_outstanding: rows.filter((r) => r.outstanding_paisa > 0).length,
    total_outstanding_paisa: rows.reduce((s, r) => s + r.outstanding_paisa, 0),
    total_credit_limit_paisa: rows.reduce((s, r) => s + (r.credit_limit_paisa ?? 0), 0),
  };
}
