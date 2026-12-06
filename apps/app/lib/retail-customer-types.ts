// Retail customer types + per-customer discount % + Security On
// masking (Candela completion T2, Nov 30, 2026 — Candela E2/G4/G6).
// Pure: no DB, no server imports, so lib/retail-customer-types.test.ts
// covers this file directly with node --test, and the counter
// preview, the sale transaction and the Customers page all share
// exactly one set of rules.
//
// The model (migration 185):
//   * retail_customer_types — tenant-managed discount classes, each
//     with ONE flat discount percent (e.g. "10 percent").
//   * customers.customer_type_id — the customer's type (NULL = none).
//     NOT the older customers.customer_type column (039), which is
//     the RATE type (retail/wholesale/distributor) and stays as is.
//   * customers.discount_percent — optional per-customer OVERRIDE of
//     the type's percent: NULL = use the type's; an explicit 0 means
//     this customer gets no discount even if their type has one.
//
// How the discount lands on a bill (the sale store enforces it; the
// counter preview computes the same figure with these functions):
//   order — per-line Dis% first (each line's own), then schemes on
//   the discountable lines, then the customer % on the REMAINING
//   discountable net, capped so bill + scheme + customer discounts
//   can never exceed what is left payable on discountable lines.
//   Not-For-Discount lines (170) never enter the base. The result
//   joins the sale's discount_paisa (037 identity total = subtotal
//   − discount stays exact) and is also stored on its own in
//   retail_sales.customer_discount_paisa. Returns refund it through
//   the existing bill-pool allocation (lib/retail-sale-returns.ts) —
//   it is a discountable-base discount, exactly like bill + scheme.

/** One customer type as the APIs return it (discount_percent may
 *  arrive as a string — pg numeric). */
export interface RetailCustomerType {
  id: string;
  name: string;
  discount_percent: number | string;
  is_default: boolean;
  is_active: boolean;
}

/** Parse a stored/input percent into a finite 0–100 number, or null
 *  when absent/garbage. Numeric columns come back as strings. */
export function parseStoredPercent(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(Math.max(n, 0), 100);
}

/** The discount percent that applies to a customer: the per-customer
 *  override when set (an explicit 0 counts — it switches the type's
 *  discount OFF for this customer), else the type's percent, else 0. */
export function resolveCustomerDiscountPercent(args: {
  discountPercentOverride: number | string | null | undefined;
  typeDiscountPercent: number | string | null | undefined;
}): number {
  const override = parseStoredPercent(args.discountPercentOverride);
  if (override !== null) return override;
  return parseStoredPercent(args.typeDiscountPercent) ?? 0;
}

/** The percent that actually applies to ONE bill: the resolved
 *  customer percent, gated by the counter rail's "% Age Allowed"
 *  tick (Candela's rail checkbox, owner Dec 2 ~22:14). Unticked =
 *  the customer's % discount does not apply to this bill (the
 *  customer record is untouched — the next bill defaults back to
 *  allowed). Shared by the counter preview and the sale store so
 *  the rail figure and the stored bill agree to the paisa. */
export function effectiveCustomerDiscountPercent(args: {
  percent: number;
  allowed: boolean;
}): number {
  return args.allowed ? Math.min(Math.max(args.percent, 0), 100) : 0;
}

/** The customer-% discount on one bill, in paisa.
 *
 *  discountableNetPaisa — sum of the discountable lines' NET totals
 *  (after each line's own Dis%; Not-For-Discount lines excluded).
 *  The percent applies to that net; the result is capped at what
 *  remains payable on those lines after the bill discount and the
 *  scheme discount, so the three bill-level discounts together can
 *  never take a discountable line below zero. Rounded to the
 *  nearest paisa, the same rounding computeCheckoutLinePaisa uses. */
export function computeCustomerDiscountPaisa(args: {
  discountableNetPaisa: number;
  billDiscountPaisa: number;
  schemeDiscountPaisa: number;
  percent: number;
}): number {
  const pct = Math.min(Math.max(args.percent, 0), 100);
  if (pct <= 0 || args.discountableNetPaisa <= 0) return 0;
  const raw = Math.round((args.discountableNetPaisa * pct) / 100);
  const cap = Math.max(
    args.discountableNetPaisa - args.billDiscountPaisa - args.schemeDiscountPaisa,
    0,
  );
  return Math.min(raw, cap);
}

/** Parse a discount-% textbox (type form / per-customer override):
 *  empty is null (unset — the override field's "use the type's"
 *  state); a number 0–100 with at most 2 decimals; anything else is
 *  the sentinel "invalid" so the form can refuse the save. */
export function parseDiscountPercentInput(
  input: string,
): number | null | "invalid" {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0 || n > 100) return "invalid";
  // numeric(5,2): keep at most 2 decimal places.
  return Math.round(n * 100) / 100;
}

/** Validate a customer-type create/edit body (shared by the POST and
 *  PATCH routes): name required (≤60 chars), discount percent a
 *  number 0–100 (default 0), isDefault a boolean when present. */
export function parseCustomerTypeBody(body: Record<string, unknown>): {
  name?: string;
  discountPercent?: number;
  isDefault?: boolean;
  isActive?: boolean;
  error?: string;
} {
  const out: {
    name?: string;
    discountPercent?: number;
    isDefault?: boolean;
    isActive?: boolean;
    error?: string;
  } = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim() === "" || body.name.trim().length > 60) {
      return { error: "Type name is required (up to 60 characters)" };
    }
    out.name = body.name.trim();
  }
  const rawPct = body.discountPercent ?? body.discount_percent;
  if (rawPct !== undefined) {
    const pct = parseStoredPercent(rawPct as number | string);
    if (pct === null || (typeof rawPct === "number" && (rawPct < 0 || rawPct > 100))) {
      return { error: "Discount percent must be a number between 0 and 100" };
    }
    out.discountPercent = Math.round(pct * 100) / 100;
  }
  const rawDefault = body.isDefault ?? body.is_default;
  if (rawDefault !== undefined) {
    if (typeof rawDefault !== "boolean") return { error: "isDefault must be a boolean" };
    out.isDefault = rawDefault;
  }
  const rawActive = body.isActive ?? body.is_active;
  if (rawActive !== undefined) {
    if (typeof rawActive !== "boolean") return { error: "isActive must be a boolean" };
    out.isActive = rawActive;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Security On (Candela G6): with the setting ON, the counter's
// customer search lists must not show names — a member is identified
// by card number + the phone's last digits instead. Display-side
// only: the attached customer's chip (and the receipt) still carry
// the real name, exactly as Candela behaves.
// ---------------------------------------------------------------------------

/** The last 4 digits of a phone (fewer when the phone is short). */
export function phoneLastDigits(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.slice(-4);
}

/** What a customer search-list row shows: the real name normally;
 *  with Security On, the card number (or a plain "Customer") as the
 *  title and "••1234" phone tail as the subtitle. */
export function customerListLabel(
  customer: { name: string; phone: string; card_no?: string | null },
  securityOn: boolean,
): { title: string; subtitle: string } {
  if (!securityOn) return { title: customer.name, subtitle: customer.phone };
  const card = (customer.card_no ?? "").trim();
  const tail = phoneLastDigits(customer.phone);
  return {
    title: card ? `Card ${card}` : "Customer",
    subtitle: tail ? `••${tail}` : "••",
  };
}
