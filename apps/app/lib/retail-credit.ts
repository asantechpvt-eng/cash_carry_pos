// Retail credit ledger logic (039, Retail POS C2) — the pure core:
// outstanding balances, FIFO aging, credit-limit decisions and the
// request-body parsing for the credit API. No DB, no server imports,
// so lib/retail-credit.test.ts can cover this file directly with
// node --test, and the store, the routes and the Credit Ledger UI all
// share exactly one set of rules.
//
// Money is integer paisa everywhere. A ledger entry's amount_paisa is
// a SIGNED delta to outstanding (039): credit_sale / opening /
// positive adjustment raise it; payment rows are stored negative and
// lower it. Outstanding = SUM(amount_paisa) — there is no stored
// balance to drift.

// Owner Dec 9, 2026 ~21:56: "ap type mn none ki field b lga do" —
// "none" = aam customer, koi khaas price nahi (normal rate, same
// as retail pricing; only wholesale/distributor get wholesale rate).
export const CUSTOMER_TYPES = ["retail", "wholesale", "distributor", "none"] as const;
export type CustomerType = (typeof CUSTOMER_TYPES)[number];

export function isCustomerType(value: unknown): value is CustomerType {
  return (
    typeof value === "string" &&
    (CUSTOMER_TYPES as readonly string[]).includes(value)
  );
}

/** Wholesale-rate customer types: billed at the wholesale rate by
 *  default at the counter (037 rate_type) unless the cashier
 *  explicitly picks a rate for the bill. */
export function isWholesaleCustomerType(value: unknown): boolean {
  return value === "wholesale" || value === "distributor";
}

export type CreditKind = "credit_sale" | "payment" | "opening" | "adjustment";

export interface LedgerEntryLike {
  kind: string;
  amount_paisa: number;
  created_at: string | Date;
}

/** Outstanding balance from a set of ledger entries: the signed sum. */
export function outstandingFromEntries(
  entries: readonly LedgerEntryLike[],
): number {
  return entries.reduce((sum, e) => sum + Number(e.amount_paisa), 0);
}

/** Percentage of the credit limit in use (0 when there is no limit —
 *  a zero limit means no credit line at all, not "0% used"). */
export function creditUsagePercent(
  outstandingPaisa: number,
  creditLimitPaisa: number,
): number {
  if (creditLimitPaisa <= 0) return 0;
  return Math.round((outstandingPaisa / creditLimitPaisa) * 1000) / 10;
}

export function isOverLimit(
  outstandingPaisa: number,
  creditLimitPaisa: number,
): boolean {
  return creditLimitPaisa > 0 && outstandingPaisa > creditLimitPaisa;
}

// ---------------------------------------------------------------------------
// Credit-limit decision for a new credit sale
// ---------------------------------------------------------------------------

export type CreditLimitDecision =
  | { decision: "allow" }
  | { decision: "no_credit_line" }
  | { decision: "over_limit"; outstandingPaisa: number; creditLimitPaisa: number };

/**
 * May a credit sale of `newCreditPaisa` proceed without a supervisor
 * approval?
 *   - limit 0  → "no_credit_line": NO credit is allowed at all. A
 *     supervisor password cannot override a zero limit — a limit must be
 *     set on the customer first (deliberate choice, 039: a PIN
 *     override exists to stretch a real credit line for a known
 *     customer, not to invent one for a customer the shop has never
 *     extended credit to).
 *   - outstanding + new > limit → "over_limit": refused unless a
 *     valid owner/supervisor approvalPassword is supplied (the store
 *     verifies it; this function only states the rule).
 *   - otherwise → "allow".
 */
export function evaluateCreditLimit(args: {
  creditLimitPaisa: number;
  outstandingPaisa: number;
  newCreditPaisa: number;
}): CreditLimitDecision {
  const limit = args.creditLimitPaisa;
  if (limit <= 0) return { decision: "no_credit_line" };
  if (args.outstandingPaisa + args.newCreditPaisa > limit) {
    return {
      decision: "over_limit",
      outstandingPaisa: args.outstandingPaisa,
      creditLimitPaisa: limit,
    };
  }
  return { decision: "allow" };
}

// ---------------------------------------------------------------------------
// FIFO aging
// ---------------------------------------------------------------------------

export interface AgingBuckets {
  /** Unpaid remainder aged 0–30 days. */
  days0to30: number;
  /** Unpaid remainder aged 31–60 days. */
  days31to60: number;
  /** Unpaid remainder aged more than 60 days. */
  over60: number;
}

export interface AgingResult {
  outstandingPaisa: number;
  buckets: AgingBuckets;
}

const DAY_MS = 86_400_000;

/**
 * Age a customer's unpaid balance with FIFO allocation: entries are
 * walked oldest-first; every positive entry (credit_sale, opening,
 * positive adjustment) opens an unpaid "lot"; every negative entry
 * (payment, negative adjustment) settles the OLDEST open lots first.
 * What remains in each lot is aged by the lot's own date against
 * `now`: ≤30 days → 0–30, 31–60 → 31–60, >60 days → 60+.
 *
 * The three buckets always sum exactly to the outstanding balance
 * when it is positive; a customer who has overpaid (negative
 * outstanding) ages to all-zero buckets.
 */
export function computeAging(
  entries: readonly LedgerEntryLike[],
  now: Date = new Date(),
): AgingResult {
  const sorted = [...entries].sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );
  const lots: { at: number; remaining: number }[] = [];
  // (Mix4 B) Credit that arrives while no lot is open — a return
  // adjustment after the bill was paid, an advance — is carried
  // forward and settles the NEXT sale. Discarding it aged the
  // next sale at its full amount: sale Rs 1,000 paid, return
  // credit Rs 500, new sale Rs 800 aged Rs 800 against an
  // outstanding of Rs 300.
  let creditPool = 0;
  for (const entry of sorted) {
    const amount = Number(entry.amount_paisa);
    if (amount > 0) {
      const settled = Math.min(amount, creditPool);
      creditPool -= settled;
      lots.push({
        at: new Date(entry.created_at).getTime(),
        remaining: amount - settled,
      });
    } else if (amount < 0) {
      let credit = -amount;
      for (const lot of lots) {
        if (credit <= 0) break;
        const take = Math.min(lot.remaining, credit);
        lot.remaining -= take;
        credit -= take;
      }
      creditPool += credit;
    }
  }
  const buckets: AgingBuckets = { days0to30: 0, days31to60: 0, over60: 0 };
  let outstanding = 0;
  for (const lot of lots) {
    if (lot.remaining <= 0) continue;
    outstanding += lot.remaining;
    const ageDays = Math.floor((now.getTime() - lot.at) / DAY_MS);
    if (ageDays <= 30) buckets.days0to30 += lot.remaining;
    else if (ageDays <= 60) buckets.days31to60 += lot.remaining;
    else buckets.over60 += lot.remaining;
  }
  return { outstandingPaisa: outstandingFromEntries(entries), buckets };
}

// ---------------------------------------------------------------------------
// Request-body parsing (credit payments / openings / settings)
// ---------------------------------------------------------------------------

/**
 * An amount from a credit body: `amountPaisa` (integer paisa) wins
 * when present; otherwise `amount` is rupees — a number (2500.5) or a
 * string ("2500.50") with at most 2 decimal places. Returns positive
 * integer paisa, or null when the value is missing, malformed, zero
 * or negative (credit movements are always entered as positive
 * amounts; the store applies the sign for the kind).
 */
export function parseCreditAmountPaisa(
  body: Record<string, unknown>,
): number | null {
  if (body.amountPaisa !== undefined && body.amountPaisa !== null) {
    const v = body.amountPaisa;
    return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
  }
  const value = body.amount;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    const paisa = Math.round(value * 100);
    if (Math.abs(value * 100 - paisa) > 1e-9 || paisa <= 0) return null;
    return paisa;
  }
  if (typeof value === "string") {
    const s = value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const [whole, frac = ""] = s.split(".");
    const paisa =
      parseInt(whole, 10) * 100 + parseInt(frac.padEnd(2, "0"), 10);
    return paisa > 0 ? paisa : null;
  }
  return null;
}

/** (Dec 7, Record Payment date) Today's Asia/Karachi date as
 *  YYYY-MM-DD — the same rule the server's day reads use. */
export function todayPktDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** Parse an optional payment `date` (YYYY-MM-DD) from a request
 *  body. `{ date: null, createdAt: null }` when absent (the entry
 *  keeps created_at DEFAULT now()); `{ error }` when the value is
 *  not a real calendar date or lies in the future — a future
 *  payment is refused, a payment is money already received/paid.
 *  `createdAt` is the timestamptz to store: noon Asia/Karachi on
 *  the chosen day, so every PKT-date read (ledger, Shift Close
 *  money-received) lands on that day. */
export function parsePaymentDate(
  body: Record<string, unknown>,
  now = new Date(),
): { date: string | null; createdAt: string | null } | { error: string } {
  const raw = body.date ?? body.paymentDate;
  if (raw === undefined || raw === null || raw === "") {
    return { date: null, createdAt: null };
  }
  if (typeof raw !== "string") return { error: "date must be a YYYY-MM-DD date" };
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return { error: "date must be a YYYY-MM-DD date" };
  const [, y, mo, d] = m;
  const dt = new Date(Date.UTC(+y, +mo - 1, +d));
  if (
    dt.getUTCFullYear() !== +y ||
    dt.getUTCMonth() !== +mo - 1 ||
    dt.getUTCDate() !== +d
  ) {
    return { error: "date must be a real calendar date" };
  }
  const date = `${y}-${mo}-${d}`;
  if (date > todayPktDate(now)) {
    return { error: "Payment date cannot be in the future." };
  }
  return { date, createdAt: `${date}T12:00:00+05:00` };
}

/** A credit limit from a PATCH body: `creditLimitPaisa` (integer
 *  paisa, 0 allowed — it closes the line) or `creditLimit` in rupees. */
export function parseCreditLimitPaisa(
  body: Record<string, unknown>,
): number | null | undefined {
  if (body.creditLimitPaisa !== undefined && body.creditLimitPaisa !== null) {
    const v = body.creditLimitPaisa;
    return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
  }
  if (body.creditLimit !== undefined && body.creditLimit !== null) {
    // parseCreditAmountPaisa refuses 0 (it validates movements); a
    // limit of exactly 0 is valid here, so handle it directly.
    if (body.creditLimit === 0) return 0;
    if (
      typeof body.creditLimit === "string" &&
      /^0+(\.0{1,2})?$/.test(body.creditLimit.trim())
    ) {
      return 0;
    }
    return parseCreditAmountPaisa({ amount: body.creditLimit });
  }
  return undefined;
}

/** The counter rail's "Allowed" tick, Candela-style PER-BILL
 *  (owner Dec 3 ~00:18: "hamra b candela jesa e hona chahye" —
 *  in Candela the three rail ticks are bill-level toggles,
 *  tickable on ANY bill including a Walking Customer bill, not
 *  customer-record settings). A fresh bill's default: ON when
 *  the attached customer has a credit line (limit > 0), OFF
 *  otherwise (Walking Customer / no line — still tickable).
 *  The tick never touches the customer record; the actual
 *  credit sale still needs an attached customer with a limit
 *  (the server's own rule + the supervisor-PIN over-limit
 *  flow, both unchanged). */
export function defaultBillCreditAllowed(
  creditLimitPaisa: number | null | undefined,
): boolean {
  return (Number(creditLimitPaisa) || 0) > 0;
}

/** The counter rail's "Allowed" tick (Candela's rail checkbox,
 *  owner Dec 2 ~22:14) against this platform's credit model:
 *  credit is allowed exactly when the customer's credit limit is
 *  above 0 (039 — 0 closes the line; there is no separate flag
 *  column). The tick therefore drives the limit itself through
 *  the existing PATCH /api/retail/credit/[id] (owner/supervisor
 *  only, enforced server-side):
 *   - untick → PATCH limit 0 (the line closes). The caller keeps
 *     the previous limit in memory so a re-tick in the same
 *     session restores it — the tick never destroys a figure the
 *     cashier can't get back.
 *   - tick with a remembered limit → PATCH that limit back.
 *   - tick with NO remembered limit (the customer never had one
 *     this session) → nothing to restore and a limit must never
 *     be invented: the caller shows the notice and the tick stays
 *     off until a limit is set (Customers page / Add-customer).
 *   - tick already in the asked state → no-op.
 *  Pure: the counter owns the fetch + the remembered-limit store. */
export type CreditAllowedTogglePlan =
  | { action: "patch"; creditLimitPaisa: number }
  | { action: "notice"; message: string }
  | { action: "noop" };

export function planCreditAllowedToggle(args: {
  /** The attached customer's current credit limit (paisa). */
  currentLimitPaisa: number;
  /** The limit this session last saw before an untick closed the
   *  line (null when none was remembered). */
  rememberedLimitPaisa: number | null;
  /** The state the tick was moved to. */
  next: boolean;
}): CreditAllowedTogglePlan {
  const allowedNow = args.currentLimitPaisa > 0;
  if (args.next === allowedNow) return { action: "noop" };
  if (!args.next) return { action: "patch", creditLimitPaisa: 0 };
  if (
    args.rememberedLimitPaisa !== null &&
    args.rememberedLimitPaisa > 0
  ) {
    return { action: "patch", creditLimitPaisa: args.rememberedLimitPaisa };
  }
  return {
    action: "notice",
    message:
      "This customer has no credit limit yet — set one from Customers, then tick Allowed.",
  };
}
