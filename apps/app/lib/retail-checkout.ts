// Retail checkout (Xona parity, Nov 2026) — the pure maths behind
// the Sale Counter's checkout modal (CounterApp.tsx). No DB, no
// server imports, so lib/retail-checkout.test.ts covers this file
// directly with node --test, and the counter preview, the modal and
// the sale API all share exactly one set of rules.
//
// Money is integer paisa everywhere. Quantities are numeric with at
// most 3 decimal places (the numeric(14,3) columns).
//
// The modal's model, in one place:
//   * Per-line Dis% (0–100) and Price override: a line's gross is
//     its (override ?? resolved) unit price × qty; its discount is
//     Dis% of that gross; its total is gross − discount. The bill
//     subtotal is the SUM OF GROSSES, so the stored sale keeps the
//     037 identity total = subtotal − discount with the line
//     discounts folded into the header discount_paisa.
//   * Overall Discount (the bill-rail discount, rupees or percent)
//     is the SAME state the rail edits — single source of truth.
//   * Amount Received starts at exactly the total. The Exact chip
//     SETS it to the total; a denomination chip ADDS to it. Give
//     Change is max(0, received − total).
//   * Payment Status exists ONLY when a customer is attached (Xona's
//     rule — no customer, no field, the sale is paid in full):
//     PAID = full payment by the chosen method; UNPAID = the whole
//     total goes on the customer's credit ledger (the existing
//     Udhaar/credit flow, same limit + PIN override); PARTIAL PAID =
//     cash only, 0 < received < total, the remainder goes on credit.

import {
  grossProfitEstimatePaisa,
  type SoldItemCost,
} from "./retail-dashboard.ts";
import type { CounterTender } from "./retail-counter-payments.ts";

export type CheckoutPaymentStatus = "paid" | "unpaid" | "partial";

export const CHECKOUT_PAYMENT_STATUSES: readonly CheckoutPaymentStatus[] = [
  "paid",
  "unpaid",
  "partial",
];

export function isCheckoutPaymentStatus(
  value: unknown,
): value is CheckoutPaymentStatus {
  return (
    value === "paid" || value === "unpaid" || value === "partial"
  );
}

/** Methods charged exactly the total at checkout: no amount given,
 *  no change. Cash is the only method that takes money in hand and
 *  the only one that can be partial-paid; credit (UNPAID) takes
 *  nothing in hand — the total lands on the ledger. */
export const CHECKOUT_EXACT_CHARGE_METHODS: readonly string[] = [
  "card",
  "jazzcash",
  "easypaisa",
  "bank_transfer",
  "cash_on_delivery",
];

export function isExactChargeMethod(method: string): boolean {
  return (CHECKOUT_EXACT_CHARGE_METHODS as readonly string[]).includes(
    method,
  );
}

// ---------------------------------------------------------------------------
// Per-line Dis% + Price override
// ---------------------------------------------------------------------------

export interface CheckoutLineInput {
  unitPricePaisa: number;
  qty: number;
  /** Per-line discount percent, 0–100. 0 / absent = no discount. */
  discountPercent?: number | null;
}

export interface CheckoutLinePaisa {
  grossPaisa: number;
  discountPaisa: number;
  totalPaisa: number;
}

/** Parse a Dis% textbox: empty or garbage is null (no discount);
 *  a number is clamped to 0–100. */
export function parseLineDiscountPercent(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(n, 100);
}

/** Parse a Price textbox (rupees): empty or garbage is null (no
 *  override — the resolved catalog price stands); otherwise the
 *  paisa value, which must be a non-negative integer. */
export function parseLinePricePaisa(
  input: string,
  rupeesToPaisaFn: (value: unknown) => number | null,
): number | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const paisa = rupeesToPaisaFn(trimmed);
  if (paisa === null || paisa < 0) return null;
  return paisa;
}

/** One line's money: gross = price × qty (rounded to the nearest
 *  paisa), discount = Dis% of the gross (rounded, clamped so it
 *  can never exceed the gross), total = gross − discount. */
export function computeCheckoutLinePaisa(
  line: CheckoutLineInput,
): CheckoutLinePaisa {
  const grossPaisa = Math.round(line.unitPricePaisa * line.qty);
  const pct =
    line.discountPercent === null || line.discountPercent === undefined
      ? 0
      : Math.min(Math.max(line.discountPercent, 0), 100);
  const discountPaisa = Math.min(
    Math.round((grossPaisa * pct) / 100),
    Math.max(grossPaisa, 0),
  );
  return {
    grossPaisa,
    discountPaisa,
    totalPaisa: grossPaisa - discountPaisa,
  };
}

/** U.Dist (Candela, Dec 1 T3): the per-unit discount amount on
 *  a line — its discount paisa spread over its quantity. The
 *  counter's U.Dist cell shows this; 0 when there is no discount
 *  (or no quantity to spread over). */
export function unitDiscountPaisaForLine(line: CheckoutLineInput): number {
  if (!(line.qty > 0)) return 0;
  const { discountPaisa } = computeCheckoutLinePaisa(line);
  return discountPaisa / line.qty;
}

/** U.Dist entry (Candela, Dec 1 T3): the cashier types a
 *  per-unit discount in paisa; the line's discount percent is
 *  derived so the line discount lands at U.Dist × qty (clamped
 *  to the line gross, so the percent never exceeds 100). The
 *  percent is kept to 4 decimal places so the recomputed
 *  discount (computeCheckoutLinePaisa rounds gross × pct / 100)
 *  lands on the typed amount to the paisa for ordinary figures
 *  (10 × Rs 100 with U.Dist Rs 5 → exactly 5%). A zero/negative
 *  U.Dist, a zero price or a zero quantity all mean no discount.
 *  The sale payload still carries discountPercent — the server
 *  recomputes the same discount from it, so no API change. */
/** (Owner Dec 14, 2026 — "Discount percentage mn b convert ni ho
 *  raha") Total line discount percent: DISC Rs 150 on Rs 1,250 =
 *  12%, Rs 50 on Rs 1,400 = 3.57%. Includes Default Discount /
 *  scheme slice — the DISC column figure over gross. */
export function totalDiscountPercent(args: {
  lineDiscPaisa: number;
  unitPricePaisa: number;
  qty: number;
}): number {
  const gross = Math.round(args.unitPricePaisa * Math.abs(args.qty));
  if (!(gross > 0) || !(args.lineDiscPaisa > 0)) return 0;
  const pct = (Math.min(args.lineDiscPaisa, gross) / gross) * 100;
  return Math.min(Math.round(pct * 100) / 100, 100);
}

/** Display form: 12 / 3.57 / "" for zero. */
export function formatDiscountPercent(pct: number): string {
  if (!(pct > 0)) return "";
  return String(Math.round(pct * 100) / 100);
}

/** (Audit fix Dec 15) Typed DISC % is the TOTAL discount percent
 *  (manual + scheme/Default Discount, Dec 14 rule); the manual
 *  slice stored on the line is what remains after the scheme
 *  slice, never below 0. Typing 20 digit-by-digit on a Rs 1,000
 *  line with a 5% (Rs 50) Default Discount: the half-typed "2"
 *  is below the scheme slice, so manual is 0 and the total stays
 *  Rs 50 — the input must keep the raw typed text (see
 *  LineDiscountPercentInput) or the display snaps back to "5"
 *  and the next digit appends, landing on 50% / Rs 500. The
 *  finished "20" gives manual 15%, total exactly 20% / Rs 200. */
export function manualDiscountPercentFromTotal(args: {
  typedTotalPercent: number;
  grossPaisa: number;
  schemePaisa: number;
}): number {
  const typed = Math.min(Math.max(args.typedTotalPercent, 0), 100);
  if (!(args.grossPaisa > 0)) return typed;
  const totalPaisa = (typed / 100) * args.grossPaisa;
  const manualPaisa = Math.max(totalPaisa - Math.max(args.schemePaisa, 0), 0);
  return Math.min((manualPaisa / args.grossPaisa) * 100, 100);
}

export function discountPercentFromUnitDiscountPaisa(args: {
  unitDiscountPaisa: number;
  unitPricePaisa: number;
  qty: number;
}): number {
  const { unitDiscountPaisa, unitPricePaisa, qty } = args;
  if (
    !Number.isFinite(unitDiscountPaisa) ||
    unitDiscountPaisa <= 0 ||
    !(unitPricePaisa > 0) ||
    !(qty > 0)
  ) {
    return 0;
  }
  const grossPaisa = Math.round(unitPricePaisa * qty);
  if (grossPaisa <= 0) return 0;
  const targetPaisa = Math.min(unitDiscountPaisa * qty, grossPaisa);
  const pct = (targetPaisa / grossPaisa) * 100;
  return Math.min(Math.round(pct * 10000) / 10000, 100);
}

/** The bill's line-level figures: subtotal is the sum of GROSSES
 *  (the 037 identity needs it so), lineDiscountPaisa the sum of
 *  the per-line discounts, and the bill discount (rupees/percent,
 *  already computed by lib/retail-bill.ts) joins them in
 *  totalDiscountPaisa. The payable total here is BEFORE schemes,
 *  loyalty and GST — the counter adds those on top exactly as the
 *  sale transaction does. */
export function computeCheckoutBillPaisa(args: {
  lines: readonly CheckoutLineInput[];
  billDiscountPaisa: number;
}): {
  subtotalPaisa: number;
  lineDiscountPaisa: number;
  totalDiscountPaisa: number;
  totalPaisa: number;
} {
  let subtotalPaisa = 0;
  let lineDiscountPaisa = 0;
  for (const line of args.lines) {
    const computed = computeCheckoutLinePaisa(line);
    subtotalPaisa += computed.grossPaisa;
    lineDiscountPaisa += computed.discountPaisa;
  }
  const billDiscount = Math.min(
    Math.max(args.billDiscountPaisa, 0),
    subtotalPaisa,
  );
  const totalDiscountPaisa = Math.min(
    billDiscount + lineDiscountPaisa,
    subtotalPaisa,
  );
  return {
    subtotalPaisa,
    lineDiscountPaisa,
    totalDiscountPaisa,
    totalPaisa: subtotalPaisa - totalDiscountPaisa,
  };
}

// ---------------------------------------------------------------------------
// Amount Received chips + Give Change
// ---------------------------------------------------------------------------

/** Quick chips on the modal: Exact, 10, 20, 50, 100, 500, 1000,
 *  5000 (rupees). */
export const CHECKOUT_RECEIVED_CHIPS_RUPEES: readonly number[] = [
  10, 20, 50, 100, 500, 1000, 5000,
];

/** The Exact chip SETS Amount Received to exactly the total. */
export function applyExactChip(totalPaisa: number): number {
  return Math.max(totalPaisa, 0);
}

/** A denomination chip ADDS that amount to Amount Received — it
 *  never replaces it (Xona's rule: tap 500 twice and 1000 is added).
 *  Amounts are integer paisa; a non-positive denomination adds
 *  nothing. */
export function applyDenominationChip(
  receivedPaisa: number,
  denominationPaisa: number,
): number {
  if (!Number.isFinite(denominationPaisa) || denominationPaisa <= 0) {
    return Math.max(receivedPaisa, 0);
  }
  return Math.max(receivedPaisa, 0) + Math.floor(denominationPaisa);
}

/** Give Change: what the cashier hands back. Never negative — a
 *  shortfall is not change, it is a partial payment (or an error
 *  when no customer is attached to carry it). */
export function computeGiveChangePaisa(
  receivedPaisa: number,
  totalPaisa: number,
): number {
  return Math.max(receivedPaisa - totalPaisa, 0);
}

/** The PARTIAL PAID remainder: what goes on the customer's credit
 *  ledger. Zero when the bill is fully paid. */
export function computePartialRemainderPaisa(
  totalPaisa: number,
  receivedPaisa: number,
): number {
  return Math.max(totalPaisa - receivedPaisa, 0);
}

// ---------------------------------------------------------------------------
// Sale Date
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A checkout Sale Date: a real YYYY-MM-DD calendar date, never in
 *  the future (against the caller's `today`, a YYYY-MM-DD date in
 *  the shop's timezone — the counter passes Karachi today). A
 *  backdated sale is allowed; a future one is not, because the
 *  day-close and the reports key off the sale's date. */
export function isValidCheckoutSaleDate(
  value: string,
  today: string,
): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return false;
  if (d.toISOString().slice(0, 10) !== value) return false;
  return value <= today;
}

// ---------------------------------------------------------------------------
// Completion validation — the modal's Complete button rule
// ---------------------------------------------------------------------------

export interface CheckoutCompletionInput {
  hasLines: boolean;
  totalPaisa: number;
  /** The chosen payment method (cash, card, bank_transfer, …). */
  method: string;
  paymentStatus: CheckoutPaymentStatus;
  hasCustomer: boolean;
  /** Amount Received in paisa, null when nothing was entered. */
  receivedPaisa: number | null;
  busy: boolean;
}

export type CheckoutCompletion =
  | {
      ok: true;
      /** What lands on the customer's credit ledger (0 unless
       *  UNPAID or PARTIAL). */
      creditPaisa: number;
      /** What is recorded as given/received (0 for UNPAID). */
      givenPaisa: number;
    }
  | { ok: false; error: string };

/** Whether "Complete Sale - F8" may fire, and what it posts. The
 *  messages are plain cashier language — never a code. */
export function validateCheckoutCompletion(
  args: CheckoutCompletionInput,
): CheckoutCompletion {
  if (args.busy) return { ok: false, error: "Please wait — the sale is already being completed." };
  if (!args.hasLines) {
    return { ok: false, error: "Add at least one item to the bill" };
  }
  if (args.totalPaisa < 0) {
    return { ok: false, error: "The bill total is not valid" };
  }
  if (args.paymentStatus === "unpaid") {
    if (!args.hasCustomer) {
      return {
        ok: false,
        error: "Select a customer first to sell on credit",
      };
    }
    return { ok: true, creditPaisa: args.totalPaisa, givenPaisa: 0 };
  }
  if (args.paymentStatus === "partial") {
    if (!args.hasCustomer) {
      return {
        ok: false,
        error: "Select a customer first — the unpaid balance goes on their credit",
      };
    }
    if (args.method !== "cash") {
      return {
        ok: false,
        error: "Partial payment is only available for cash sales",
      };
    }
    if (args.receivedPaisa === null || args.receivedPaisa <= 0) {
      return {
        ok: false,
        error: "Enter the amount received for a partial payment",
      };
    }
    if (args.receivedPaisa >= args.totalPaisa) {
      return {
        ok: false,
        error: "The amount received covers the full bill — use Paid instead of Partial",
      };
    }
    return {
      ok: true,
      creditPaisa: args.totalPaisa - args.receivedPaisa,
      givenPaisa: args.receivedPaisa,
    };
  }
  // PAID: the sale is paid in full by the chosen method.
  if (isExactChargeMethod(args.method)) {
    return { ok: true, creditPaisa: 0, givenPaisa: args.totalPaisa };
  }
  if (args.method === "cash") {
    if (args.receivedPaisa === null || args.receivedPaisa < args.totalPaisa) {
      return {
        ok: false,
        error: "Amount received is less than the bill total",
      };
    }
    return { ok: true, creditPaisa: 0, givenPaisa: args.receivedPaisa };
  }
  return { ok: false, error: "Choose a payment method first" };
}

// ---------------------------------------------------------------------------
// Credit order + Cash Paid split (owner Dec 10, 2026 ~04:42 PKT:
// "credit order hai cash paid mn kuch payment likhty hn to wo
// cash hona chahye or baki credit m"). A credit order where the
// cashier typed a Cash Paid amount settles SPLIT: the typed part
// is cash in the drawer (My Today / Shift Close / Day Close /
// reports cash bucket), the remainder goes on the customer's
// khata — the existing PARTIAL PAID sale, reached automatically
// from the Credit mode instead of forcing the cashier to find
// the PARTIAL PAID status. Nothing typed (or 0) stays a full
// credit order; typed at/above the total is a full cash sale
// (change handed back, nothing on credit).
// ---------------------------------------------------------------------------

export type CreditCashSplit =
  | { kind: "credit"; cashPaisa: 0; creditPaisa: number }
  | { kind: "split"; cashPaisa: number; creditPaisa: number }
  | { kind: "paid"; cashPaisa: number; creditPaisa: 0 };

export function resolveCreditCashSplit(args: {
  totalPaisa: number;
  /** Cash Paid typed by the cashier, null when the field is empty. */
  cashPaidPaisa: number | null;
}): CreditCashSplit {
  const total = Math.max(args.totalPaisa, 0);
  const cash = args.cashPaidPaisa;
  if (cash === null || cash <= 0) {
    return { kind: "credit", cashPaisa: 0, creditPaisa: total };
  }
  if (cash >= total) {
    return { kind: "paid", cashPaisa: cash, creditPaisa: 0 };
  }
  return { kind: "split", cashPaisa: cash, creditPaisa: total - cash };
}

// ---------------------------------------------------------------------------
// Split payment (Nov 18 2026, batch (a) — KKR `6b4b1596` in retail
// form). Two methods cover the bill between them; change is always
// 0. The server already accepts method "split"
// (lib/retail-sale.ts:27 — given must cover the total, no
// per-method parts are stored; day-close buckets the whole total
// under split_paisa), so the modal posts method "split" with
// givenPaisa = the total. The second amount is derived, never
// typed: first + second = total, always. Udhaar is never a split
// leg — credit is a whole-bill Payment Status, not a part-payment.
// ---------------------------------------------------------------------------

// (Dec 3, split clarity) The old modal two-leg split helpers
// (validateSplitPayment / computeSplitSecondPaisa) are gone —
// the split is set in the counter rail now; its rules live in
// lib/retail-split.ts (validateRailSplit).

// ---------------------------------------------------------------------------
// Show Profit — the bill's estimated profit, on the same rule as
// the dashboard (lib/retail-dashboard.ts grossProfitEstimatePaisa):
// the payable total minus the lines at their CURRENT product cost
// (never a sale-time snapshot, because none is stored).
// ---------------------------------------------------------------------------

export interface CheckoutProfitLine {
  qty: number;
  /** The unit's factor to the product's base unit (1 for base). */
  factorToBase: number;
  /** The product's CURRENT cost per base unit, integer paisa. */
  costPaisa: number;
}

/** Map bill lines to the estimator's SoldItemCost rows: base_qty is
 *  qty × factor_to_base, cost is the product's current cost. */
export function checkoutProfitItems(
  lines: readonly CheckoutProfitLine[],
): SoldItemCost[] {
  return lines.map((l) => ({
    base_qty: l.qty * l.factorToBase,
    cost_paisa: l.costPaisa,
  }));
}

/** The estimated profit for the bill at its payable total. */
export function estimateCheckoutProfitPaisa(
  totalPaisa: number,
  lines: readonly CheckoutProfitLine[],
): number {
  return grossProfitEstimatePaisa(totalPaisa, checkoutProfitItems(lines));
}

/** (173, Candela C5) Parse the rail's receipt-adjustment input.
 *  A signed rupees amount ("-50", "25", "12.50") — the final
 *  tweak on the bill, applied AFTER tax. Empty input = no
 *  adjustment (0); anything that is not a signed 2dp number
 *  returns null so the checkout can refuse it plainly instead
 *  of silently paying the un-adjusted total. */
export function parseReceiptAdjustmentPaisa(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === "") return 0;
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(trimmed);
  if (!m) return null;
  const paisa =
    parseInt(m[2], 10) * 100 + parseInt((m[3] ?? "").padEnd(2, "0"), 10);
  return m[1] === "-" ? -paisa : paisa;
}
