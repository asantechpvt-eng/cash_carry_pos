// Retail counter sale logic (037, Retail POS C1) — the pure core:
// price resolution, line / sale totals, FEFO batch allocation and
// request-body parsing. No DB, no server imports (the money helpers
// are duplicated in miniature for the same reason as in
// lib/retail-product-payload.ts), so lib/retail-sale.test.ts can cover
// this file directly with node --test, and the route, the store and
// the counter UI all share exactly one set of rules.
//
// Money is integer paisa everywhere. Quantities are numeric with at
// most 3 decimal places (the numeric(14,3) columns) — weighted goods
// are sold fractionally. Internally, quantities are handled as integer
// milli-units (qty × 1000) wherever drift would matter.
import type { BillDiscountMode } from "./retail-bill.ts";

export type RateType = "retail" | "wholesale";
// "credit" (039, C2): the bill is booked to the customer's credit
// ledger instead of money in hand — customer required, given/change
// always 0, limit enforced in the store (lib/retail-sale-store.ts).
// "jazzcash" / "easypaisa" (088, Xona parity Phase 2): wallet
// tenders, charged exactly the total like card — the method is
// stored on the sale as itself so the day-close can tell wallets
// apart from cards. All three are gated by the Retail Settings
// toggles (default OFF); cash and credit are never gated.
// "bank_transfer" / "cash_on_delivery" (145, Xona checkout Nov
// 2026): Xona's other two methods, charged exactly the total like
// card. Neither needs an integration, so neither is gated — both
// are always available, like cash.
export type PaymentMethod = "cash" | "card" | "split" | "credit" | "jazzcash" | "easypaisa" | "bank_transfer" | "cash_on_delivery";

export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  "cash",
  "card",
  "split",
  "credit",
  "jazzcash",
  "easypaisa",
  "bank_transfer",
  "cash_on_delivery",
];

/** Methods charged exactly the total at the counter: no amount
 *  given, no change. Cash is the only tender that takes money in
 *  hand; credit takes nothing in hand either (the total lands on
 *  the ledger — handled by its own branch in computeSaleTotals). */
export const EXACT_CHARGE_METHODS: readonly PaymentMethod[] = [
  "card",
  "jazzcash",
  "easypaisa",
  "bank_transfer",
  "cash_on_delivery",
];

/** Methods that carry a bank: the payment went to a bank account,
 *  so the sale can name which one (Candela C6, 175). */
export const BANKED_METHODS: readonly PaymentMethod[] = [
  "card",
  "bank_transfer",
];

/** One leg of a split payment (Candela C6, 175): the method, the
 *  amount in paisa, and the bank when the leg is a banked method.
 *  Split legs were never stored before — a split sale carried only
 *  payment_method='split' — so a split card leg could never be
 *  attributed to its bank in a report. */
export interface SplitLeg {
  method: PaymentMethod;
  amountPaisa: number;
  paymentBankId: string | null;
}

/**
 * Parse split legs from a sale body: two or more legs (the rail
 * split types one amount per tender — Cash + Card + Credit is
 * three), different methods, every amount positive whole paisa,
 * a bank id (when present) a UUID. The SUM check against the
 * bill total lives in the store — the parser only validates the
 * legs' own shape. (Dec 3, 2026: was exactly two legs for the
 * old modal split; the rail split generalises it. A Credit leg
 * is a valid leg here — the store posts it to the khata under
 * the credit rules.)
 */
export function parseSplitLegs(
  value: unknown,
): { legs: SplitLeg[] } | { error: string } {
  if (!Array.isArray(value)) {
    return { error: "splitLegs must be a list of payment legs" };
  }
  if (value.length < 2 || value.length > 6) {
    return { error: "A split payment needs at least two payment legs" };
  }
  const legs: SplitLeg[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: "Each split leg must be an object" };
    }
    const leg = raw as Record<string, unknown>;
    if (
      typeof leg.method !== "string" ||
      !(PAYMENT_METHODS as readonly string[]).includes(leg.method)
    ) {
      return { error: "Each split leg needs a valid payment method" };
    }
    if (
      typeof leg.amountPaisa !== "number" ||
      !Number.isInteger(leg.amountPaisa) ||
      leg.amountPaisa <= 0
    ) {
      return { error: "Each split leg needs an amount above 0 in paisa" };
    }
    let paymentBankId: string | null = null;
    if (leg.paymentBankId !== undefined && leg.paymentBankId !== null) {
      if (typeof leg.paymentBankId !== "string" || !isUuid(leg.paymentBankId)) {
        return { error: "Each split leg bank must be a valid id" };
      }
      paymentBankId = leg.paymentBankId;
    }
    legs.push({
      method: leg.method as PaymentMethod,
      amountPaisa: leg.amountPaisa,
      paymentBankId,
    });
  }
  if (new Set(legs.map((l) => l.method)).size !== legs.length) {
    return { error: "A split payment needs a different method on each leg" };
  }
  return { legs };
}

export function isRateType(value: unknown): value is RateType {
  return value === "retail" || value === "wholesale";
}

// ---------------------------------------------------------------------------
// Price resolution
// ---------------------------------------------------------------------------

export interface PricedProduct {
  retail_price_paisa: number;
  wholesale_price_paisa: number;
}

export interface PricedUnit {
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
  factor_to_base: number;
}

/**
 * The price of one sellable unit: the unit's own override when it
 * is set (non-NULL in 036), otherwise the product's price. A unit
 * override is the price of ONE of that unit (one carton, one
 * pack) — it is never multiplied by factor_to_base.
 *
 * (Dec 2, owner order — one-price wholesale: "product ki price ab
 * ak e hogi wholesale pr jany pr price m ab ham khud likhyn gy
 * price") The product has ONE price now: the wholesale rate no
 * longer auto-loads a separate wholesale price — in Wholesale the
 * cashier types the price himself (it rides the add as the line's
 * rate override). So "wholesale" resolves the SAME (retail) price
 * here; `wholesale_price_paisa` stays in the schema but counter
 * pricing no longer reads it. The rateType argument stays for the
 * callers' shape (sale rate_type reporting is unchanged).
 */
export function resolveUnitPricePaisa(
  product: PricedProduct,
  unit: PricedUnit | null,
  rateType: RateType,
): number {
  void rateType; // one price per product (Dec 2) — see above
  if (unit) {
    const override = unit.retail_price_paisa;
    if (override !== null && override !== undefined) return override;
  }
  return product.retail_price_paisa;
}

/** Base-unit quantity a line consumes: qty × factor (1 for base). */
export function lineBaseQty(qty: number, factorToBase: number): number {
  return roundQty(qty * factorToBase);
}

/** Round a quantity to the 3 decimal places the columns store. */
export function roundQty(qty: number): number {
  return Math.round(qty * 1000) / 1000;
}

/** A valid sellable quantity: finite, > 0, at most 3 decimal places. */
export function isValidQty(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (value <= 0 || value > 1_000_000) return false;
  return Math.abs(value * 1000 - Math.round(value * 1000)) <= 1e-6;
}

/**
 * Line total in integer paisa: unit price × qty, rounded to the
 * nearest paisa (a fractional kilogram of an odd-priced product can
 * land between paisa; the line total is what is stored and summed).
 */
export function computeLineTotalPaisa(
  unitPricePaisa: number,
  qty: number,
): number {
  return Math.round(unitPricePaisa * qty);
}

// ---------------------------------------------------------------------------
// Sale totals
// ---------------------------------------------------------------------------

export interface SaleTotals {
  subtotal_paisa: number;
  discount_paisa: number;
  total_paisa: number;
  given_paisa: number;
  change_paisa: number;
}

/**
 * Totals for a completed sale. Discount may not exceed the subtotal.
 * For card, an omitted given amount means "charged exactly the
 * total" (change 0). For cash / split, the given amount must cover
 * the total — the caller turns a shortfall into a clear error before
 * relying on this (change would otherwise go negative; it is clamped
 * at 0 here as a last-resort guard, never as the validation).
 */
export function computeSaleTotals(args: {
  lineTotalsPaisa: readonly number[];
  discountPaisa: number;
  paymentMethod: PaymentMethod;
  givenPaisa: number | null;
}): SaleTotals {
  const subtotal = args.lineTotalsPaisa.reduce((a, b) => a + b, 0);
  const discount = Math.min(Math.max(args.discountPaisa, 0), subtotal);
  const total = subtotal - discount;
  // Credit (039): nothing is handed over at the counter — given and
  // change are always 0; the full total lands on the ledger.
  if (args.paymentMethod === "credit") {
    return {
      subtotal_paisa: subtotal,
      discount_paisa: discount,
      total_paisa: total,
      given_paisa: 0,
      change_paisa: 0,
    };
  }
  const given =
    args.givenPaisa ??
    ((EXACT_CHARGE_METHODS as readonly string[]).includes(args.paymentMethod)
      ? total
      : 0);
  return {
    subtotal_paisa: subtotal,
    discount_paisa: discount,
    total_paisa: total,
    given_paisa: given,
    change_paisa: Math.max(given - total, 0),
  };
}

// ---------------------------------------------------------------------------
// FEFO allocation
// ---------------------------------------------------------------------------

export interface FefoBatch {
  id: string;
  qty_on_hand: number;
}

export interface FefoAllocation {
  batch_id: string;
  qty: number;
}

/**
 * Allocate a required BASE-unit quantity across batches that the
 * caller has already sorted in FEFO order (expiry_date NULLS LAST,
 * received_at — the idx_stock_batches_fefo order from 036).
 *
 * Returns the allocations (each qty in base units, ≤ the batch's
 * stock), or null when the batches together cannot cover the
 * requirement — the sale is then rejected whole; stock never goes
 * negative and a partial allocation is never returned.
 * Arithmetic runs in integer milli-units so fractional (weighted)
 * quantities cannot drift.
 */
export function allocateFefo(
  batches: readonly FefoBatch[],
  requiredBaseQty: number,
): FefoAllocation[] | null {
  let remainingMilli = Math.round(requiredBaseQty * 1000);
  if (remainingMilli <= 0) return [];
  const out: FefoAllocation[] = [];
  for (const batch of batches) {
    if (remainingMilli <= 0) break;
    const availableMilli = Math.round(Number(batch.qty_on_hand) * 1000);
    if (availableMilli <= 0) continue;
    const takeMilli = Math.min(availableMilli, remainingMilli);
    out.push({ batch_id: batch.id, qty: takeMilli / 1000 });
    remainingMilli -= takeMilli;
  }
  return remainingMilli <= 0 ? out : null;
}

/**
 * (187, Candela completion T4 — Candela O5) The warn/allow twin of
 * allocateFefo: allocate as much as the batches hold (same FEFO
 * order, same milli-unit arithmetic) and report the uncovered
 * remainder as `shortfall` instead of returning null. The caller
 * (the sale store) decides by tenant mode: block refuses, warn
 * demands the cashier's confirmation, allow proceeds — in the
 * last two the shortfall is recorded against the last FEFO batch
 * so On Hand (SUM qty_on_hand) goes honestly negative.
 * `shortfall` is 0 when the batches cover the requirement, and
 * then `allocations` equals allocateFefo's result exactly.
 */
export function allocateFefoWithShortfall(
  batches: readonly FefoBatch[],
  requiredBaseQty: number,
): { allocations: FefoAllocation[]; shortfall: number } {
  let remainingMilli = Math.round(requiredBaseQty * 1000);
  if (remainingMilli <= 0) return { allocations: [], shortfall: 0 };
  const out: FefoAllocation[] = [];
  for (const batch of batches) {
    if (remainingMilli <= 0) break;
    const availableMilli = Math.round(Number(batch.qty_on_hand) * 1000);
    if (availableMilli <= 0) continue;
    const takeMilli = Math.min(availableMilli, remainingMilli);
    out.push({ batch_id: batch.id, qty: takeMilli / 1000 });
    remainingMilli -= takeMilli;
  }
  return { allocations: out, shortfall: remainingMilli / 1000 };
}

export interface StockShortfall {
  productId: string;
  required: number;
  available: number;
  shortfall: number;
}

/**
 * (187, Candela completion T4) Per-product stock shortfalls for a
 * bill: required base qty (aggregated across lines/units) vs the
 * on-hand figure the caller holds. Milli-unit exact, like the
 * allocators. Only products actually short are returned, in the
 * required map's iteration order. Used by the counter's warn-mode
 * pre-check and line flag; the sale store re-derives the same
 * truth from the locked batches.
 */
export function stockShortfalls(
  requiredByProduct: ReadonlyMap<string, number>,
  availableByProduct: ReadonlyMap<string, number>,
): StockShortfall[] {
  const out: StockShortfall[] = [];
  for (const [productId, required] of requiredByProduct) {
    const available = availableByProduct.get(productId) ?? 0;
    const shortfallMilli =
      Math.round(required * 1000) - Math.round(available * 1000);
    if (shortfallMilli > 0) {
      out.push({
        productId,
        required: Math.round(required * 1000) / 1000,
        available: Math.round(available * 1000) / 1000,
        shortfall: shortfallMilli / 1000,
      });
    }
  }
  return out;
}

/** Total stock across batches, in base units (3dp-exact). */
export function totalBatchQty(batches: readonly FefoBatch[]): number {
  const milli = batches.reduce(
    (sum, b) => sum + Math.round(Number(b.qty_on_hand) * 1000),
    0,
  );
  return milli / 1000;
}

/** Counter stock badge for a summed batch quantity. */
export function stockBadge(qty: number): "Available" | "Low" | "Out of Stock" {
  if (qty <= 0) return "Out of Stock";
  if (qty <= 5) return "Low";
  return "Available";
}

/** Weighted products sell in fractional steppers (counter UI rule). */
export function isWeightBaseUnit(baseUnit: string): boolean {
  const u = baseUnit.trim().toLowerCase();
  return u === "kg" || u === "g" || u === "kilogram" || u === "gram";
}

export function qtyStepForBaseUnit(baseUnit: string): number {
  return isWeightBaseUnit(baseUnit) ? 0.25 : 1;
}

// ---------------------------------------------------------------------------
// Request-body parsing (POST /api/retail/sales)
// ---------------------------------------------------------------------------

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

function asPaisa(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return null;
}

export interface RetailSaleItemInput {
  productId: string;
  unitId: string | null;
  qty: number;
  /** Per-line Dis% from the checkout modal (0–100, default 0):
   *  the discount is that percent of the line's gross (price ×
   *  qty), computed server-side and folded into the sale's
   *  discount_paisa. */
  discountPercent: number;
  /** Per-line Price override from the checkout modal (integer
   *  paisa, null = the resolved catalog / customer / tier price):
   *  a cashier-set price wins outright — no tier applies on top of
   *  it — and is stored on the line as price_override_paisa so the
   *  override stays auditable. */
  unitPricePaisa: number | null;
  /** Per-line salesperson (188, Candela D3/I3 — the SP Code
   *  column): null = the line follows the bill-level salesperson
   *  (today's behaviour). Only sent by the counter while the
   *  tenant's item-wise salesperson setting is ON; the store
   *  validates it against the tenant's active salespersons. */
  salespersonId: string | null;
  /** Line ka apna mode (owner Dec 16 F7): wholesale add hui line
   *  par Default Discount kabhi nahi, retail add ke baad bhi.
   *  Absent = bill rateType (purani calls). */
  rateType?: RateType | null;
}

/** Checkout Payment Status (145, Xona checkout Nov 2026): shown in
 *  the modal ONLY when a customer is attached — no customer, no
 *  field, the sale is paid in full. "paid" is the current
 *  behaviour; "unpaid" is the whole total on credit (the Udhaar
 *  flow, stored as method 'credit'); "partial" is cash only, 0 <
 *  received < total, the remainder on credit. */
export type CheckoutPaymentStatus = "paid" | "unpaid" | "partial";

export function isCheckoutPaymentStatus(
  value: unknown,
): value is CheckoutPaymentStatus {
  return value === "paid" || value === "unpaid" || value === "partial";
}

const SALE_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A real YYYY-MM-DD calendar date (no time component). */
export function isSaleDateString(value: string): boolean {
  if (!SALE_DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
  );
}

/** Today's date in Asia/Karachi (the shop's timezone), YYYY-MM-DD.
 *  The sale-date "not in the future" rule is judged against this,
 *  not UTC — a Karachi evening is already tomorrow in UTC. */
export function todayInKarachi(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export interface RetailSaleInput {
  items: RetailSaleItemInput[];
  paymentMethod: PaymentMethod;
  givenPaisa: number | null;
  discountPaisa: number;
  customerId: string | null;
  branchId: string | null;
  counterNo: number;
  rateType: RateType;
  /** True when the request explicitly set rateType. An explicit rate
   *  always wins; without one, a wholesale/distributor customer
   *  resolves the bill to the wholesale rate (039, store-side). */
  rateTypeExplicit: boolean;
  /** Owner/supervisor password approving an over-limit credit sale (039).
   *  Verified in the store, only when the limit check needs it. */
  approvalPassword: string | null;
  /** Loyalty points the cashier asked to redeem (063, Wave 2 b6).
   *  Whole points; the store validates them against the customer's
   *  balance and the amount due, and computes their paisa value —
   *  the client-supplied point count is a request, never a figure. */
  loyaltyRedeemPoints: number | null;
  /** Offline idempotency key (066, Wave 3 j1): a UUID the counter
   *  minted before the first POST of this bill. A resubmission with
   *  the same client_ref returns the ORIGINAL sale — the store
   *  checks before any stock / credit / loyalty work runs. */
  clientRef: string | null;
  /** Checkout Payment Status (145): "paid" (default), "unpaid"
   *  (whole total on credit — the Udhaar flow), "partial" (cash
   *  only, remainder on credit). Only "paid" is possible without
   *  a customer. */
  paymentStatus: CheckoutPaymentStatus;
  /** Amount Received for a PARTIAL payment (integer paisa). The
   *  store checks 0 < received < total; null for paid/unpaid. */
  amountReceivedPaisa: number | null;
  /** Sales Person name from the checkout modal (max 120 chars,
   *  null when empty) — stored on the sale, printed on the receipt. */
  salespersonName: string | null;
  /** (173, Candela C5) Salesperson master id (retail_salespersons),
   *  null when none picked. When set, the store resolves the name
   *  from the master — the client-supplied name is only a fallback
   *  for older clients. Optional: callers that predate C5 (e.g.
   *  advance-order completion) omit it. */
  salespersonId?: string | null;
  /** Note from the checkout modal (max 500 chars, null when empty)
   *  — stored on the sale, printed on the receipt. */
  note: string | null;
  /** (173, Candela C5) Additional Comments from the counter's
   *  bottom strip (max 500 chars, null when empty) — a second
   *  comments box, stored on the sale, printed on the receipt.
   *  Optional: pre-C5 callers omit it. */
  additionalNote?: string | null;
  /** (173, Candela C5) Receipt adjustment in integer paisa (signed:
   *  negative lowers the payable, positive raises it). Applied
   *  AFTER tax as a final tweak; the store rejects it when it
   *  would make the payable negative. 0 when absent. Optional:
   *  pre-C5 callers omit it. */
  receiptAdjustmentPaisa?: number;
  /** (173, Candela C5) Reason / note for the receipt adjustment
   *  (max 200 chars, null when empty) — printed on the receipt.
   *  Optional: pre-C5 callers omit it. */
  receiptAdjustmentNote?: string | null;
  /** (173, Candela C5) Receipt type: "primary" (the original bill)
   *  or "duplicate" (a reprint). Defaults to "primary". Optional:
   *  pre-C5 callers omit it. */
  receiptType?: "primary" | "duplicate";
  /** (173, Candela C5) How many copies of the receipt to print
   *  (1–5, default 1). The QZ direct path prints this many; the
   *  browser fallback prints once (the dialog's own copy control).
   *  Optional: pre-C5 callers omit it. */
  receiptCopies?: number;
  /** Sale Date from the checkout modal (YYYY-MM-DD, defaults to
   *  today in Karachi): the business date of the sale, stored on
   *  the sale. created_at stays the true completion timestamp —
   *  the day-close and the reports keep keying off created_at. */
  saleDate: string;
  /** (175, Candela C6) The bank a single-method card or
   *  bank-transfer payment went to (retail_banks id), null when
   *  none was picked. The store verifies it names an ACTIVE bank
   *  in this tenant. Optional: pre-C6 callers omit it. */
  paymentBankId?: string | null;
  /** (175, Candela C6) The two legs of a split payment (method +
   *  amount + bank per leg). Only for paymentMethod "split". The
   *  store verifies the legs sum to the bill total and each bank
   *  names an ACTIVE bank in this tenant. Optional: pre-C6 callers
   *  omit it. */
  splitLegs?: SplitLeg[] | null;
  /** (182) Typed walk-in name for a no-customer bill (owner order
   *  Nov 27: "Walking Customer" must not be fixed) — a per-bill
   *  label printed on the receipt, never a customer record. Null
   *  when empty; the store nulls it when a customer is attached.
   *  Optional: pre-182 callers omit it. */
  walkInName?: string | null;
  /** (187, Candela completion T4 — Candela O5) The cashier saw the
   *  counter's "Only X in stock — sell anyway?" warning and
   *  confirmed. Consulted only in the tenant's 'warn' negative-
   *  stock mode: without it a short bill is refused (409,
   *  code negative_stock_confirm); with it the sale proceeds and
   *  the acceptance is recorded in the audit. Ignored in 'block'
   *  (always refused) and 'allow' (always proceeds). Optional:
   *  pre-187 callers omit it. */
  negativeStockConfirmed?: boolean;
  /** (190, Candela completion T7 — Candela J24) The gift-coupon
   *  code typed at the counter, trimmed (null when none). The
   *  store looks the code up in this tenant, re-evaluates it
   *  against the resolved bill (window, cap, minimum) and folds
   *  its discount into discount_paisa — the client sends only
   *  the code, never a figure. Optional: pre-190 callers omit it. */
  couponCode?: string | null;
  /** (Dec 2, Candela rail) The rail's "% Age Allowed" tick: false
   *  = NO percentage discount applies to this bill — neither the
   *  attached customer's discount % (the customer record is
   *  untouched) nor a % typed in the Receipt Disc box (Dec 3,
   *  owner: "% allowed m off kia tha but phr b lga"). Absent/true
   *  = percentages apply, exactly as before. Optional: older
   *  callers omit it. */
  applyCustomerDiscount?: boolean;
  /** (Dec 3, % Age gate) How the bill discount was typed at the
   *  counter — "percent" or "rupees" — so the store can re-gate
   *  a percent discount when "% Age Allowed" is off (the paisa
   *  figure alone cannot say how it was derived). Optional:
   *  older callers omit it and keep the clamped-figure path. */
  billDiscountMode?: BillDiscountMode;
  /** (Dec 3, % Age gate) Percent mode only: the typed percent
   *  0–100. The store recomputes the discount from the resolved
   *  discountable gross with it instead of trusting the client's
   *  paisa figure. Null/absent = no percent typed. */
  billDiscountPercent?: number | null;
}

/**
 * Parse a create-sale body:
 *   { items: [{ productId, unitId?, qty }], payment: { method,
 *     givenPaisa }, customerId?, branchId?, counterNo?, discountPaisa?,
 *     rateType? }
 * Client totals are never read — prices, totals and change are all
 * recomputed server-side from the catalog.
 */
export function parseRetailSaleBody(
  body: Record<string, unknown>,
  // (Dec 3, negative-qty return lines) A return-only bill — every
  // line typed negative — carries NO sale items: the sale stores
  // a zero total and the linked bill return carries the value.
  // Only the route passes this, and only when a valid billReturns
  // group rides the same body; every other caller keeps the
  // at-least-one-item rule exactly as before.
  opts?: { allowEmptyItems?: boolean },
): RetailSaleInput | { error: string } {
  if (
    !Array.isArray(body.items) ||
    (body.items.length === 0 && !opts?.allowEmptyItems)
  ) {
    return { error: "Add at least one item to the bill" };
  }
  if (body.items.length > 200) {
    return { error: "A single bill cannot have more than 200 items" };
  }
  const items: RetailSaleItemInput[] = [];
  for (const raw of body.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: "Each item must be an object" };
    }
    const item = raw as Record<string, unknown>;
    if (!isUuid(item.productId)) {
      return { error: "Each item needs a valid productId" };
    }
    let unitId: string | null = null;
    if (item.unitId !== undefined && item.unitId !== null) {
      if (!isUuid(item.unitId)) {
        return { error: "unitId must be a valid id" };
      }
      unitId = item.unitId;
    }
    if (!isValidQty(item.qty)) {
      return {
        error:
          "Each item quantity must be a number greater than 0 with at most 3 decimal places",
      };
    }
    // Per-line checkout overrides (145): Dis% 0–100 (default 0),
    // Price override a non-negative integer paisa (null = resolved
    // price). Both are validated here; the store recomputes every
    // line total from them and never trusts a client total.
    let discountPercent = 0;
    if (item.discountPercent !== undefined && item.discountPercent !== null) {
      if (
        typeof item.discountPercent !== "number" ||
        !Number.isFinite(item.discountPercent) ||
        item.discountPercent < 0 ||
        item.discountPercent > 100
      ) {
        return { error: "Each item discountPercent must be a number between 0 and 100" };
      }
      discountPercent = item.discountPercent;
    }
    let unitPricePaisa: number | null = null;
    if (item.unitPricePaisa !== undefined && item.unitPricePaisa !== null) {
      unitPricePaisa = asPaisa(item.unitPricePaisa);
      if (unitPricePaisa === null) {
        return { error: "Each item unitPricePaisa must be a non-negative integer amount in paisa" };
      }
    }
    // Per-line salesperson (188, Candela D3/I3): optional id,
    // null = bill-level default. The store checks it is one of
    // this tenant's active salespersons.
    let salespersonId: string | null = null;
    if (item.salespersonId !== undefined && item.salespersonId !== null) {
      if (!isUuid(item.salespersonId)) {
        return { error: "Each item salespersonId must be a valid id" };
      }
      salespersonId = item.salespersonId;
    }
    let itemRateType: RateType | null = null;
    if (item.rateType !== undefined && item.rateType !== null) {
      if (!isRateType(item.rateType)) {
        return { error: "Each item rateType must be retail or wholesale" };
      }
      itemRateType = item.rateType;
    }
    items.push({ productId: item.productId, unitId, qty: item.qty, discountPercent, unitPricePaisa, salespersonId, rateType: itemRateType });
  }

  const payment = body.payment;
  if (!payment || typeof payment !== "object" || Array.isArray(payment)) {
    return { error: "Payment details are required" };
  }
  const pay = payment as Record<string, unknown>;
  if (
    typeof pay.method !== "string" ||
    !(PAYMENT_METHODS as readonly string[]).includes(pay.method)
  ) {
    return { error: "Payment method must be cash, card, split, credit, jazzcash, easypaisa, bank_transfer or cash_on_delivery" };
  }
  const paymentMethod = pay.method as PaymentMethod;
  let givenPaisa: number | null = null;
  if (pay.givenPaisa !== undefined && pay.givenPaisa !== null) {
    givenPaisa = asPaisa(pay.givenPaisa);
    if (givenPaisa === null) {
      return { error: "givenPaisa must be a non-negative integer amount in paisa" };
    }
  }

  let discountPaisa = 0;
  if (body.discountPaisa !== undefined && body.discountPaisa !== null) {
    const parsed = asPaisa(body.discountPaisa);
    if (parsed === null) {
      return { error: "discountPaisa must be a non-negative integer amount in paisa" };
    }
    discountPaisa = parsed;
  }

  let customerId: string | null = null;
  if (body.customerId !== undefined && body.customerId !== null) {
    if (!isUuid(body.customerId)) {
      return { error: "customerId must be a valid id" };
    }
    customerId = body.customerId;
  }

  let branchId: string | null = null;
  if (body.branchId !== undefined && body.branchId !== null) {
    if (!isUuid(body.branchId)) {
      return { error: "branchId must be a valid id" };
    }
    branchId = body.branchId;
  }

  let counterNo = 1;
  if (body.counterNo !== undefined && body.counterNo !== null) {
    if (
      typeof body.counterNo !== "number" ||
      !Number.isInteger(body.counterNo) ||
      body.counterNo < 1 ||
      body.counterNo > 99
    ) {
      return { error: "Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99." };
    }
    counterNo = body.counterNo;
  }

  let rateType: RateType = "retail";
  let rateTypeExplicit = false;
  if (body.rateType !== undefined && body.rateType !== null) {
    if (!isRateType(body.rateType)) {
      return { error: "rateType must be retail or wholesale" };
    }
    rateType = body.rateType;
    rateTypeExplicit = true;
  }

  // Credit sales (039) are booked against a customer — there is no
  // anonymous credit. Checked here so the route answers a plain 400
  // before any stock or ledger work begins. The same rule covers
  // the checkout Payment Status (145): UNPAID and PARTIAL both put
  // money on a customer's ledger, so both need one.
  if (paymentMethod === "credit" && !customerId) {
    return { error: "A credit sale requires a customer" };
  }

  // Checkout Payment Status (145): "paid" by default; "unpaid" /
  // "partial" need a customer (checked above for unpaid; partial
  // is checked here with its own message). Partial is cash-only —
  // an exact-charge method cannot be part-paid — and needs a
  // positive amount received; the store checks received < total.
  let paymentStatus: CheckoutPaymentStatus = "paid";
  if (body.paymentStatus !== undefined && body.paymentStatus !== null) {
    if (!isCheckoutPaymentStatus(body.paymentStatus)) {
      return { error: "paymentStatus must be paid, unpaid or partial" };
    }
    paymentStatus = body.paymentStatus;
  }
  if (paymentStatus === "unpaid" && !customerId) {
    return { error: "An unpaid sale requires a customer" };
  }
  let amountReceivedPaisa: number | null = null;
  if (body.amountReceivedPaisa !== undefined && body.amountReceivedPaisa !== null) {
    amountReceivedPaisa = asPaisa(body.amountReceivedPaisa);
    if (amountReceivedPaisa === null) {
      return { error: "amountReceivedPaisa must be a non-negative integer amount in paisa" };
    }
  }
  if (paymentStatus === "partial") {
    if (!customerId) {
      return { error: "A partial payment requires a customer" };
    }
    if (paymentMethod !== "cash") {
      return { error: "Partial payment is only available for cash sales" };
    }
    if (amountReceivedPaisa === null || amountReceivedPaisa <= 0) {
      return { error: "A partial payment needs an amount received above 0" };
    }
  }

  // Sales Person + Note (145): free text from the checkout modal,
  // trimmed, length-capped, null when empty. Stored on the sale
  // and printed on the receipt — never used for any money maths.
  let salespersonName: string | null = null;
  if (body.salespersonName !== undefined && body.salespersonName !== null) {
    if (typeof body.salespersonName !== "string") {
      return { error: "salespersonName must be a string" };
    }
    const trimmed = body.salespersonName.trim();
    if (trimmed.length > 120) {
      return { error: "salespersonName must be at most 120 characters" };
    }
    salespersonName = trimmed === "" ? null : trimmed;
  }
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") {
      return { error: "note must be a string" };
    }
    const trimmed = body.note.trim();
    if (trimmed.length > 500) {
      return { error: "note must be at most 500 characters" };
    }
    note = trimmed === "" ? null : trimmed;
  }

  // (173, Candela C5) Salesperson master id — a UUID when present.
  let salespersonId: string | null = null;
  if (body.salespersonId !== undefined && body.salespersonId !== null) {
    if (typeof body.salespersonId !== "string" || !isUuid(body.salespersonId)) {
      return { error: "salespersonId must be a valid id" };
    }
    salespersonId = body.salespersonId;
  }

  // (173, Candela C5) Additional Comments — same shape as note.
  let additionalNote: string | null = null;
  if (body.additionalNote !== undefined && body.additionalNote !== null) {
    if (typeof body.additionalNote !== "string") {
      return { error: "additionalNote must be a string" };
    }
    const trimmed = body.additionalNote.trim();
    if (trimmed.length > 500) {
      return { error: "additionalNote must be at most 500 characters" };
    }
    additionalNote = trimmed === "" ? null : trimmed;
  }

  // (173, Candela C5) Receipt adjustment — a signed integer paisa
  // amount; the store applies it after tax and rejects it when it
  // would make the payable negative.
  let receiptAdjustmentPaisa = 0;
  if (
    body.receiptAdjustmentPaisa !== undefined &&
    body.receiptAdjustmentPaisa !== null
  ) {
    if (
      typeof body.receiptAdjustmentPaisa !== "number" ||
      !Number.isInteger(body.receiptAdjustmentPaisa)
    ) {
      return { error: "receiptAdjustmentPaisa must be a whole number of paisa" };
    }
    receiptAdjustmentPaisa = body.receiptAdjustmentPaisa;
  }
  let receiptAdjustmentNote: string | null = null;
  if (
    body.receiptAdjustmentNote !== undefined &&
    body.receiptAdjustmentNote !== null
  ) {
    if (typeof body.receiptAdjustmentNote !== "string") {
      return { error: "receiptAdjustmentNote must be a string" };
    }
    const trimmed = body.receiptAdjustmentNote.trim();
    if (trimmed.length > 200) {
      return { error: "receiptAdjustmentNote must be at most 200 characters" };
    }
    receiptAdjustmentNote = trimmed === "" ? null : trimmed;
  }

  // (173, Candela C5) Receipt type + copies.
  let receiptType: "primary" | "duplicate" = "primary";
  if (body.receiptType !== undefined && body.receiptType !== null) {
    if (body.receiptType !== "primary" && body.receiptType !== "duplicate") {
      return { error: "receiptType must be primary or duplicate" };
    }
    receiptType = body.receiptType;
  }
  let receiptCopies = 1;
  if (body.receiptCopies !== undefined && body.receiptCopies !== null) {
    if (
      typeof body.receiptCopies !== "number" ||
      !Number.isInteger(body.receiptCopies) ||
      body.receiptCopies < 1 ||
      body.receiptCopies > 5
    ) {
      return { error: "receiptCopies must be a whole number from 1 to 5" };
    }
    receiptCopies = body.receiptCopies;
  }

  // Sale Date (145): a real YYYY-MM-DD date, never in the future
  // (judged against Karachi today). Defaults to today.
  let saleDate = todayInKarachi();
  if (body.saleDate !== undefined && body.saleDate !== null) {
    if (typeof body.saleDate !== "string" || !isSaleDateString(body.saleDate)) {
      return { error: "saleDate must be a valid date in YYYY-MM-DD format" };
    }
    if (body.saleDate > saleDate) {
      return { error: "Sale date cannot be in the future" };
    }
    saleDate = body.saleDate;
  }

  // (175, Candela C6) Bank capture: the bank a single-method card
  // or bank-transfer payment went to, and the split legs. Both are
  // optional at the API level — a sale made while the tenant has no
  // banks, or from an older client, completes unassigned and reads
  // "Unassigned" in the reports. The store verifies any bank id
  // names an ACTIVE bank in this tenant.
  let paymentBankId: string | null = null;
  if (body.paymentBankId !== undefined && body.paymentBankId !== null) {
    if (typeof body.paymentBankId !== "string" || !isUuid(body.paymentBankId)) {
      return { error: "paymentBankId must be a valid id" };
    }
    paymentBankId = body.paymentBankId;
  }
  let splitLegs: SplitLeg[] | null = null;
  if (body.splitLegs !== undefined && body.splitLegs !== null) {
    const parsed = parseSplitLegs(body.splitLegs);
    if ("error" in parsed) return { error: parsed.error };
    splitLegs = parsed.legs;
  }
  // A split sale with no legs is an older client: the legs are
  // unknown, not wrong — the sale completes and the card/bank
  // reports simply cannot attribute its legs.
  if (paymentMethod !== "split" && splitLegs !== null) {
    return { error: "splitLegs are only valid for a split payment" };
  }
  // Split legs already settle the bill between them (a Credit leg
  // is the khata part). An unpaid/partial status on top would book
  // the same money on credit a second time.
  if (splitLegs !== null && paymentStatus !== "paid") {
    return {
      error: "A split payment cannot also be unpaid or partial — use a Credit leg for the credit part",
    };
  }

  let approvalPassword: string | null = null;
  if (body.approvalPassword !== undefined && body.approvalPassword !== null) {
    if (typeof body.approvalPassword !== "string" || body.approvalPassword.length > 200) {
      return { error: "approvalPassword must be a password string" };
    }
    approvalPassword = body.approvalPassword;
  }

  let loyaltyRedeemPoints: number | null = null;
  if (body.loyaltyRedeemPoints !== undefined && body.loyaltyRedeemPoints !== null) {
    if (
      typeof body.loyaltyRedeemPoints !== "number" ||
      !Number.isInteger(body.loyaltyRedeemPoints) ||
      body.loyaltyRedeemPoints <= 0
    ) {
      return { error: "loyaltyRedeemPoints must be a whole number of points above 0" };
    }
    loyaltyRedeemPoints = body.loyaltyRedeemPoints;
  }

  let clientRef: string | null = null;
  if (body.clientRef !== undefined && body.clientRef !== null) {
    if (!isUuid(body.clientRef)) {
      return { error: "clientRef must be a valid id" };
    }
    clientRef = body.clientRef;
  }

  // (182) Typed walk-in name — same shape as salespersonName:
  // trimmed, length-capped, null when empty. A per-bill label for
  // a no-customer sale; never a customer record, never money maths.
  let walkInName: string | null = null;
  if (body.walkInName !== undefined && body.walkInName !== null) {
    if (typeof body.walkInName !== "string") {
      return { error: "walkInName must be a string" };
    }
    const trimmed = body.walkInName.trim();
    if (trimmed.length > 120) {
      return { error: "walkInName must be at most 120 characters" };
    }
    walkInName = trimmed === "" ? null : trimmed;
  }

  // (187, Candela completion T4) Negative-stock confirmation —
  // a strict boolean; anything else is refused so a malformed
  // body can never read as a confirmation.
  let negativeStockConfirmed = false;
  if (body.negativeStockConfirmed !== undefined && body.negativeStockConfirmed !== null) {
    if (typeof body.negativeStockConfirmed !== "boolean") {
      return { error: "negativeStockConfirmed must be a boolean" };
    }
    negativeStockConfirmed = body.negativeStockConfirmed;
  }

  // (190, Candela completion T7) Gift-coupon code — a short
  // string, trimmed, null when empty. The store resolves it
  // against this tenant's coupons; an unknown code is a plain
  // 400 there, never a silent no-discount.
  let couponCode: string | null = null;
  if (body.couponCode !== undefined && body.couponCode !== null) {
    if (typeof body.couponCode !== "string") {
      return { error: "couponCode must be a string" };
    }
    const trimmed = body.couponCode.trim();
    if (trimmed.length > 40) {
      return { error: "couponCode must be at most 40 characters" };
    }
    couponCode = trimmed === "" ? null : trimmed;
  }

  // (Dec 2, Candela rail) "% Age Allowed" unticked — a plain
  // boolean when present; absent = percentages apply. (Dec 3)
  // False now gates EVERY percentage discount (customer % and
  // the Receipt Disc % alike) — see billDiscountMode below.
  let applyCustomerDiscount: boolean | undefined;
  if (
    body.applyCustomerDiscount !== undefined &&
    body.applyCustomerDiscount !== null
  ) {
    if (typeof body.applyCustomerDiscount !== "boolean") {
      return { error: "applyCustomerDiscount must be a boolean" };
    }
    applyCustomerDiscount = body.applyCustomerDiscount;
  }

  // (Dec 3, % Age gate) How the bill discount was typed — the
  // store needs the mode (and, in percent mode, the percent) to
  // re-gate a % discount when "% Age Allowed" is off; the paisa
  // figure alone cannot say how it was derived.
  let billDiscountMode: BillDiscountMode | undefined;
  if (body.billDiscountMode !== undefined && body.billDiscountMode !== null) {
    if (body.billDiscountMode !== "rupees" && body.billDiscountMode !== "percent") {
      return { error: "billDiscountMode must be \"rupees\" or \"percent\"" };
    }
    billDiscountMode = body.billDiscountMode;
  }
  let billDiscountPercent: number | null | undefined;
  if (body.billDiscountPercent !== undefined && body.billDiscountPercent !== null) {
    if (
      typeof body.billDiscountPercent !== "number" ||
      !Number.isFinite(body.billDiscountPercent) ||
      body.billDiscountPercent < 0 ||
      body.billDiscountPercent > 100
    ) {
      return { error: "billDiscountPercent must be a number between 0 and 100" };
    }
    if (billDiscountMode !== "percent") {
      return { error: "billDiscountPercent needs billDiscountMode \"percent\"" };
    }
    billDiscountPercent = body.billDiscountPercent;
  }

  return {
    items,
    paymentMethod,
    givenPaisa,
    discountPaisa,
    customerId,
    branchId,
    counterNo,
    rateType,
    rateTypeExplicit,
    approvalPassword,
    loyaltyRedeemPoints,
    clientRef,
    paymentStatus,
    amountReceivedPaisa,
    salespersonName,
    salespersonId,
    note,
    additionalNote,
    receiptAdjustmentPaisa,
    receiptAdjustmentNote,
    receiptType,
    receiptCopies,
    saleDate,
    paymentBankId,
    splitLegs,
    walkInName,
    negativeStockConfirmed,
    couponCode,
    ...(applyCustomerDiscount !== undefined ? { applyCustomerDiscount } : {}),
    ...(billDiscountMode !== undefined ? { billDiscountMode } : {}),
    ...(billDiscountPercent !== undefined ? { billDiscountPercent } : {}),
  };
}

// ---------------------------------------------------------------------------
// Offline sync snapshot (mix audit Dec 17, C3/C4) — the stored
// figures of a bill punched on the offline main computer, carried
// in the push payload so the live server replays it paisa-exact
// instead of re-running schemes / customer % / coupon / loyalty
// on top of a discount that already contains them. ONLY the
// device-token push route parses this and hands it to the sale
// store as a trusted replay; the counter sales route never reads
// it, so a browser client cannot forge snapshot figures.
// ---------------------------------------------------------------------------

export interface SyncSnapshotLine {
  productName: string | null;
  unitName: string | null;
  factorToBase: number;
  lineDiscountPaisa: number;
  schemeDiscountPaisa: number;
  schemeName: string | null;
  lineTotalPaisa: number;
  taxPaisa: number;
  priceOverridePaisa: number | null;
  notForDiscount: boolean;
}

export interface SyncSnapshot {
  version: 1;
  subtotalPaisa: number;
  discountPaisa: number;
  totalPaisa: number;
  billDiscountPaisa: number;
  lineDiscountPaisa: number;
  schemeDiscountPaisa: number;
  customerDiscountPaisa: number;
  couponDiscountPaisa: number;
  couponId: string | null;
  loyaltyRedeemPaisa: number;
  loyaltyPointsRedeemed: number;
  loyaltyPointsEarned: number;
  taxPaisa: number;
  taxRatePercent: number;
  taxInclusive: boolean;
  returnTotalPaisa: number;
  returnCreditReversedPaisa: number;
  /** Invoice number as printed offline (249). Null for payloads
   *  from older app versions that did not carry it. */
  printedInvoiceNo: number | null;
  /** (Owner Dec 30, 2026) The bill's original created_at on
   *  the punching computer, ISO. The replay stamps it on the
   *  received copy so created_at-bucketed surfaces (Session
   *  History, drawer, reports) agree with sale_date surfaces
   *  (pending list) — a late sync must not move a bill to the
   *  arrival day. Null for older payloads. */
  createdAt: string | null;
  lines: SyncSnapshotLine[];
}

function snapPaisa(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

/** Parse + cross-check a sync snapshot against the parsed sale
 *  body. Every identity the sale store relies on is verified
 *  here: discount components sum to the combined discount, line
 *  grosses sum to the subtotal, each line total is gross minus
 *  its line discount, and the payable is subtotal - discount
 *  (+ exclusive tax) + receipt adjustment. A snapshot that does
 *  not tie is refused whole — the bill parks with the reason
 *  instead of landing with wrong figures. */
export function parseSyncSnapshot(
  raw: unknown,
  input: RetailSaleInput,
): SyncSnapshot | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "syncSnapshot is required for an offline sync bill" };
  }
  const s = raw as Record<string, unknown>;
  if (s.version !== 1) return { error: "syncSnapshot version is not supported" };
  const fields = [
    "subtotalPaisa",
    "discountPaisa",
    "totalPaisa",
    "billDiscountPaisa",
    "lineDiscountPaisa",
    "schemeDiscountPaisa",
    "customerDiscountPaisa",
    "couponDiscountPaisa",
    "loyaltyRedeemPaisa",
    "loyaltyPointsRedeemed",
    "loyaltyPointsEarned",
    "taxPaisa",
    "returnTotalPaisa",
    "returnCreditReversedPaisa",
  ] as const;
  const nums = {} as Record<(typeof fields)[number], number>;
  for (const field of fields) {
    const value = snapPaisa(s[field]);
    if (value === null) {
      return { error: `syncSnapshot.${field} must be a non-negative whole number of paisa` };
    }
    nums[field] = value;
  }
  if (
    typeof s.taxRatePercent !== "number" ||
    !Number.isFinite(s.taxRatePercent) ||
    s.taxRatePercent < 0 ||
    s.taxRatePercent > 100
  ) {
    return { error: "syncSnapshot.taxRatePercent must be a number between 0 and 100" };
  }
  if (typeof s.taxInclusive !== "boolean") {
    return { error: "syncSnapshot.taxInclusive must be a boolean" };
  }
  let couponId: string | null = null;
  if (s.couponId !== undefined && s.couponId !== null) {
    if (!isUuid(s.couponId)) return { error: "syncSnapshot.couponId must be a valid id" };
    couponId = s.couponId;
  }
  if (!Array.isArray(s.lines) || s.lines.length !== input.items.length) {
    return { error: "syncSnapshot lines must match the bill items" };
  }
  const lines: SyncSnapshotLine[] = [];
  for (const rawLine of s.lines) {
    if (!rawLine || typeof rawLine !== "object" || Array.isArray(rawLine)) {
      return { error: "Each syncSnapshot line must be an object" };
    }
    const l = rawLine as Record<string, unknown>;
    const lineDiscountPaisa = snapPaisa(l.lineDiscountPaisa);
    const schemeDiscountPaisa = snapPaisa(l.schemeDiscountPaisa);
    const lineTotalPaisa = snapPaisa(l.lineTotalPaisa);
    const taxPaisa = snapPaisa(l.taxPaisa);
    if (
      lineDiscountPaisa === null ||
      schemeDiscountPaisa === null ||
      lineTotalPaisa === null ||
      taxPaisa === null
    ) {
      return { error: "Each syncSnapshot line needs whole-paisa figures" };
    }
    if (
      typeof l.factorToBase !== "number" ||
      !Number.isFinite(l.factorToBase) ||
      l.factorToBase <= 0
    ) {
      return { error: "Each syncSnapshot line needs a positive factorToBase" };
    }
    let priceOverridePaisa: number | null = null;
    if (l.priceOverridePaisa !== undefined && l.priceOverridePaisa !== null) {
      priceOverridePaisa = snapPaisa(l.priceOverridePaisa);
      if (priceOverridePaisa === null) {
        return { error: "Each syncSnapshot line priceOverridePaisa must be whole paisa" };
      }
    }
    lines.push({
      productName: typeof l.productName === "string" ? l.productName : null,
      unitName: typeof l.unitName === "string" ? l.unitName : null,
      factorToBase: l.factorToBase,
      lineDiscountPaisa,
      schemeDiscountPaisa,
      schemeName: typeof l.schemeName === "string" ? l.schemeName : null,
      lineTotalPaisa,
      taxPaisa,
      priceOverridePaisa,
      notForDiscount: l.notForDiscount === true,
    });
  }
  let printedInvoiceNo: number | null = null;
  if (s.printedInvoiceNo !== undefined && s.printedInvoiceNo !== null) {
    if (
      typeof s.printedInvoiceNo !== "number" ||
      !Number.isInteger(s.printedInvoiceNo) ||
      s.printedInvoiceNo <= 0
    ) {
      return { error: "syncSnapshot.printedInvoiceNo must be a positive whole number" };
    }
    printedInvoiceNo = s.printedInvoiceNo;
  }
  let createdAt: string | null = null;
  if (s.createdAt !== undefined && s.createdAt !== null) {
    if (typeof s.createdAt !== "string" || Number.isNaN(Date.parse(s.createdAt))) {
      return { error: "syncSnapshot.createdAt must be an ISO timestamp" };
    }
    createdAt = new Date(s.createdAt).toISOString();
  }
  const snapshot: SyncSnapshot = {
    version: 1,
    ...nums,
    printedInvoiceNo,
    createdAt,
    couponId,
    taxRatePercent: s.taxRatePercent,
    taxInclusive: s.taxInclusive,
    lines,
  };
  const componentSum =
    snapshot.billDiscountPaisa +
    snapshot.lineDiscountPaisa +
    snapshot.schemeDiscountPaisa +
    snapshot.customerDiscountPaisa +
    snapshot.couponDiscountPaisa +
    snapshot.loyaltyRedeemPaisa;
  if (componentSum !== snapshot.discountPaisa) {
    return { error: "Offline bill discount components do not add up — bill parked for checking" };
  }
  if (snapshot.billDiscountPaisa !== input.discountPaisa) {
    return { error: "Offline bill discount does not match its snapshot — bill parked for checking" };
  }
  let grossSum = 0;
  let lineDiscountSum = 0;
  let lineSchemeSum = 0;
  let lineTaxSum = 0;
  for (let i = 0; i < lines.length; i++) {
    const item = input.items[i];
    if (item.unitPricePaisa === null) {
      return { error: "Each offline bill line must carry its stored price" };
    }
    const gross = Math.round(item.unitPricePaisa * item.qty);
    grossSum += gross;
    lineDiscountSum += lines[i].lineDiscountPaisa;
    lineSchemeSum += lines[i].schemeDiscountPaisa;
    lineTaxSum += lines[i].taxPaisa;
    if (gross - lines[i].lineDiscountPaisa !== lines[i].lineTotalPaisa) {
      return { error: "Offline bill line total does not tie — bill parked for checking" };
    }
  }
  if (grossSum !== snapshot.subtotalPaisa) {
    return { error: "Offline bill subtotal does not tie — bill parked for checking" };
  }
  if (lineDiscountSum !== snapshot.lineDiscountPaisa) {
    return { error: "Offline bill line discounts do not tie — bill parked for checking" };
  }
  if (lineSchemeSum > snapshot.schemeDiscountPaisa) {
    return { error: "Offline bill scheme figures do not tie — bill parked for checking" };
  }
  if (lineTaxSum !== snapshot.taxPaisa) {
    return { error: "Offline bill tax does not tie — bill parked for checking" };
  }
  const payable =
    snapshot.subtotalPaisa -
    snapshot.discountPaisa +
    (snapshot.taxInclusive ? 0 : snapshot.taxPaisa) +
    (input.receiptAdjustmentPaisa ?? 0);
  if (payable !== snapshot.totalPaisa || payable < 0) {
    return { error: "Offline bill total does not tie — bill parked for checking" };
  }
  if (snapshot.returnCreditReversedPaisa > snapshot.returnTotalPaisa) {
    return { error: "Offline bill return figures do not tie — bill parked for checking" };
  }
  return snapshot;
}

/** The replay totals identity, pure: gross 1000 with line 100 +
 *  scheme 50 + customer 45 lands 805 — never 715 (scheme and
 *  customer counted twice). */
export function syncReplayTotalPaisa(
  snapshot: Pick<
    SyncSnapshot,
    "subtotalPaisa" | "discountPaisa" | "taxPaisa" | "taxInclusive"
  >,
  receiptAdjustmentPaisa: number,
): number {
  return (
    snapshot.subtotalPaisa -
    snapshot.discountPaisa +
    (snapshot.taxInclusive ? 0 : snapshot.taxPaisa) +
    receiptAdjustmentPaisa
  );
}
