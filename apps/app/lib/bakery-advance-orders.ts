// Bakery advance / cake orders — pure rules (150, Phase B/D5, spec
// §4.5). Client-safe (no server imports).
//
// Status machine: open → partial → delivered | cancelled. An order
// is 'partial' once any advance has been collected and delivery is
// still pending (the advance may be part or all of the total — the
// list shows advance vs total, so staff always see which). A
// delivered or cancelled order never moves again.
//
// Money: total_paisa is the order-time total from the items' price
// snapshots; advance_paisa is the sum of the payments. Balance due
// = total − advance (never below zero — when a price drop makes the
// delivery sale cheaper than the advance, the excess stays as
// customer credit). The delivery sale itself is a NORMAL retail sale
// (lib/bakery-advance-store.ts) priced from the SAME order-time
// snapshots, so its total equals total_paisa — the customer pays
// exactly what was quoted at order time, even if the owner changed
// a catalog price afterwards. A custom cake's snapshot price comes
// from the cake matrix (lib/bakery-cake-matrix.ts), never the client.

export type AdvanceOrderStatus =
  | "open"
  | "partial"
  | "delivered"
  | "cancelled";

export const ADVANCE_ORDER_STATUSES: readonly AdvanceOrderStatus[] = [
  "open",
  "partial",
  "delivered",
  "cancelled",
];

export function isAdvanceOrderStatus(
  value: unknown,
): value is AdvanceOrderStatus {
  return (
    typeof value === "string" &&
    (ADVANCE_ORDER_STATUSES as readonly string[]).includes(value)
  );
}

export const ADVANCE_PAYMENT_METHODS = ["cash", "card", "bank"] as const;
export type AdvancePaymentMethod = (typeof ADVANCE_PAYMENT_METHODS)[number];

export function isAdvancePaymentMethod(
  value: unknown,
): value is AdvancePaymentMethod {
  return (
    typeof value === "string" &&
    (ADVANCE_PAYMENT_METHODS as readonly string[]).includes(value)
  );
}

/** Balance still due on the order: total − advance, floored at 0. */
export function balanceDuePaisa(
  totalPaisa: number,
  advancePaisa: number,
): number {
  return Math.max(totalPaisa - advancePaisa, 0);
}

/** Balance due against the DELIVERY sale's actual total (the sale
 *  may re-price when the owner changed a price after the order). */
export function deliveryBalanceDuePaisa(
  saleTotalPaisa: number,
  advancePaisa: number,
): number {
  return Math.max(saleTotalPaisa - advancePaisa, 0);
}

export type AdvanceAction =
  | "collect"
  | "deliver"
  | "cancel";

/** Which actions a status allows. Delivered / cancelled orders
 *  never move again — a correction is a new order, never an edit. */
export function canAdvanceAction(
  status: string,
  action: AdvanceAction,
): boolean {
  if (action === "collect") return status === "open" || status === "partial";
  if (action === "deliver") return status === "open" || status === "partial";
  if (action === "cancel") return status === "open" || status === "partial";
  return false;
}

/** Plain-language refusal for a disallowed action (the screen shows
 *  this, never a bare code). */
export function advanceActionRefusal(
  orderNo: string,
  status: string,
  action: AdvanceAction,
): string {
  const verb =
    action === "collect"
      ? "collect an advance on"
      : action === "deliver"
        ? "deliver"
        : "cancel";
  if (status === "delivered") {
    return `${orderNo} is already delivered and can never be changed — record a correction as a new order with a reason`;
  }
  if (status === "cancelled") {
    return `${orderNo} is cancelled and can never be changed — record a correction as a new order with a reason`;
  }
  return `Cannot ${verb} ${orderNo} while it is ${status}`;
}

// ---------------------------------------------------------------------------
// Request-body parsing
// ---------------------------------------------------------------------------

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function isValidQty(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return false;
  }
  return Math.round(value * 1000) === value * 1000;
}

function asText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export interface AdvanceOrderItemInput {
  productId: string;
  qty: number;
}

export type AdvanceDeliveryMode = "pickup" | "delivery";

export function isAdvanceDeliveryMode(
  value: unknown,
): value is AdvanceDeliveryMode {
  return value === "pickup" || value === "delivery";
}

/**
 * A custom-cake order (P1 cake matrix). The client picks the cake
 * product + the matrix choices; the ROUTE prices them server-side
 * (priceCakeFromMatrix) and fills in unitPricePaisa + cakeConfig —
 * those two fields are NEVER read from the client. The order has
 * exactly one line (the cake product); qty = number of cakes.
 * deliveryMode/deliveryAddress/pickupSlotId live here because a
 * custom cake is the order that is picked up or delivered.
 */
export interface CustomCakeOrderInput {
  productId: string;
  sizeId: string;
  tierOptionIds: string[];
  fillingOptionIds: string[];
  decorationOptionIds: string[];
  pickupSlotId: string | null;
  deliveryMode: AdvanceDeliveryMode;
  deliveryAddress: string | null;
  /** Filled in by the route after server-side matrix pricing. */
  unitPricePaisa: number | null;
  /** Snapshot of the priced choices (size/options/quote). */
  cakeConfig: Record<string, unknown> | null;
}

export interface AdvanceOrderCreateInput {
  customerId: string;
  deliveryDate: string;
  items: AdvanceOrderItemInput[];
  notes: string | null;
  cakeSize: string | null;
  cakeFlavour: string | null;
  messageOnCake: string | null;
  /** Plain orders: pickup (default) or delivery with an address. */
  deliveryMode: AdvanceDeliveryMode;
  deliveryAddress: string | null;
  /** Null for a plain order; set for a matrix-priced custom cake. */
  customCake: CustomCakeOrderInput | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parse a create-advance-order body:
 *   { customerId, deliveryDate: "YYYY-MM-DD",
 *     items: [{ productId, qty }], notes?, cakeSize?, cakeFlavour?,
 *     messageOnCake?, deliveryMode?: pickup|delivery,
 *     deliveryAddress?, customCake?: { productId, sizeId,
 *     tierOptionIds?, fillingOptionIds?, decorationOptionIds?,
 *     pickupSlotId?, deliveryMode?, deliveryAddress? } }
 * Prices are NEVER read from the client — the store snapshots the
 * catalog retail price at order time and computes the total; a
 * custom cake's price comes from the cake matrix, priced by the
 * route before the store runs.
 */
export function parseAdvanceOrderBody(
  body: Record<string, unknown>,
): AdvanceOrderCreateInput | { error: string } {
  if (!isUuid(body.customerId)) {
    return { error: "An advance order needs a customer — pick a customer with a name and mobile number" };
  }
  const deliveryDate = body.deliveryDate;
  if (typeof deliveryDate !== "string" || !DATE_RE.test(deliveryDate)) {
    return { error: "deliveryDate must be a date in YYYY-MM-DD format" };
  }
  const d = new Date(`${deliveryDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== deliveryDate) {
    return { error: "deliveryDate must be a valid date" };
  }
  if (!Array.isArray(body.items) || body.items.length === 0) {
    return { error: "Add at least one item to the advance order" };
  }
  if (body.items.length > 200) {
    return { error: "An advance order cannot have more than 200 items" };
  }
  const items: AdvanceOrderItemInput[] = [];
  for (const raw of body.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: "Each item must be an object" };
    }
    const item = raw as Record<string, unknown>;
    if (!isUuid(item.productId)) {
      return { error: "Each item needs a valid productId" };
    }
    if (!isValidQty(item.qty)) {
      return {
        error:
          "Each item quantity must be a number greater than 0 with at most 3 decimal places",
      };
    }
    items.push({ productId: item.productId, qty: item.qty });
  }
  const notes = asText(body.notes);
  const cakeSize = asText(body.cakeSize ?? body.cake_size);
  const cakeFlavour = asText(body.cakeFlavour ?? body.cake_flavour);
  const messageOnCake = asText(body.messageOnCake ?? body.message_on_cake);
  for (const [label, value] of [
    ["notes", notes],
    ["cakeSize", cakeSize],
    ["cakeFlavour", cakeFlavour],
    ["messageOnCake", messageOnCake],
  ] as const) {
    if (value !== null && value.length > 500) {
      return { error: `${label} must be 500 characters or fewer` };
    }
  }
  // Delivery mode (plain orders too — the delivery sheet covers
  // every delivery-mode advance order, not just custom cakes).
  let deliveryMode: AdvanceDeliveryMode = "pickup";
  if (body.deliveryMode !== undefined && body.deliveryMode !== null) {
    if (!isAdvanceDeliveryMode(body.deliveryMode)) {
      return { error: "deliveryMode must be pickup or delivery" };
    }
    deliveryMode = body.deliveryMode;
  }
  const deliveryAddress = asText(body.deliveryAddress ?? body.delivery_address);
  if (deliveryAddress !== null && deliveryAddress.length > 500) {
    return { error: "deliveryAddress must be 500 characters or fewer" };
  }
  if (deliveryMode === "delivery" && deliveryAddress === null) {
    return {
      error: "A delivery order needs an address — the rider cannot deliver without one",
    };
  }
  // Custom cake (P1 matrix): exactly the choices, never a price —
  // the route prices them and fills unitPricePaisa + cakeConfig.
  let customCake: CustomCakeOrderInput | null = null;
  if (body.customCake !== undefined && body.customCake !== null) {
    const raw = body.customCake;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: "customCake must be an object" };
    }
    const cc = raw as Record<string, unknown>;
    if (!isUuid(cc.productId)) {
      return { error: "customCake needs a valid productId for the cake" };
    }
    if (!isUuid(cc.sizeId)) {
      return { error: "Pick a cake size first" };
    }
    const parseOptionIds = (
      value: unknown,
      label: string,
    ): string[] | { error: string } => {
      if (value === undefined || value === null) return [];
      if (!Array.isArray(value)) return { error: `${label} must be a list` };
      if (value.length > 10) return { error: `Pick at most 10 ${label}` };
      const ids: string[] = [];
      for (const id of value) {
        if (!isUuid(id)) return { error: `${label} must be a list of valid ids` };
        ids.push(id);
      }
      return ids;
    };
    const tiers = parseOptionIds(cc.tierOptionIds ?? cc.tierIds, "tiers");
    if ("error" in tiers) return tiers;
    const fillings = parseOptionIds(cc.fillingOptionIds ?? cc.fillingIds, "fillings");
    if ("error" in fillings) return fillings;
    const decorations = parseOptionIds(
      cc.decorationOptionIds ?? cc.decorationIds,
      "decorations",
    );
    if ("error" in decorations) return decorations;
    let ccPickupSlotId: string | null = null;
    if (cc.pickupSlotId !== undefined && cc.pickupSlotId !== null) {
      if (!isUuid(cc.pickupSlotId)) {
        return { error: "pickupSlotId must be a valid id" };
      }
      ccPickupSlotId = cc.pickupSlotId;
    }
    let ccDeliveryMode: AdvanceDeliveryMode = "pickup";
    if (cc.deliveryMode !== undefined && cc.deliveryMode !== null) {
      if (!isAdvanceDeliveryMode(cc.deliveryMode)) {
        return { error: "customCake deliveryMode must be pickup or delivery" };
      }
      ccDeliveryMode = cc.deliveryMode;
    }
    const ccAddress = asText(cc.deliveryAddress ?? cc.delivery_address);
    if (ccAddress !== null && ccAddress.length > 500) {
      return { error: "deliveryAddress must be 500 characters or fewer" };
    }
    if (ccDeliveryMode === "delivery" && ccAddress === null) {
      return {
        error: "A delivery cake needs an address — the rider cannot deliver without one",
      };
    }
    customCake = {
      productId: cc.productId,
      sizeId: cc.sizeId,
      tierOptionIds: tiers,
      fillingOptionIds: fillings,
      decorationOptionIds: decorations,
      pickupSlotId: ccPickupSlotId,
      deliveryMode: ccDeliveryMode,
      deliveryAddress: ccAddress,
      unitPricePaisa: null,
      cakeConfig: null,
    };
    // The custom cake's own mode/address win over the top level.
    deliveryMode = ccDeliveryMode;
    // deliveryAddress below is the top-level one; the store reads
    // the custom cake's address when customCake is set.
  }
  return {
    customerId: body.customerId,
    deliveryDate,
    items,
    notes,
    cakeSize,
    cakeFlavour,
    messageOnCake,
    deliveryMode,
    deliveryAddress,
    customCake,
  };
}

export interface AdvancePaymentInput {
  amountPaisa: number;
  method: AdvancePaymentMethod;
}

/**
 * Parse a collect-advance body: { amountPaisa | amount (rupees),
 * method: cash|card|bank }. Amounts are positive integer paisa;
 * the store applies the ledger sign (payments are stored negative).
 */
export function parseAdvancePaymentBody(
  body: Record<string, unknown>,
): AdvancePaymentInput | { error: string } {
  let amountPaisa: number | null = null;
  if (body.amountPaisa !== undefined && body.amountPaisa !== null) {
    const v = body.amountPaisa;
    amountPaisa =
      typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
  } else if (body.amount !== undefined && body.amount !== null) {
    const v = body.amount;
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      const paisa = Math.round(v * 100);
      amountPaisa = Math.abs(v * 100 - paisa) < 1e-9 ? paisa : null;
    } else if (typeof v === "string" && /^\d+(\.\d{1,2})?$/.test(v.trim())) {
      const [whole, frac = ""] = v.trim().split(".");
      amountPaisa =
        parseInt(whole, 10) * 100 + parseInt(frac.padEnd(2, "0"), 10);
      if (amountPaisa <= 0) amountPaisa = null;
    }
  }
  if (amountPaisa === null) {
    return { error: "amount must be a positive amount (amountPaisa in paisa, or amount in rupees)" };
  }
  if (!isAdvancePaymentMethod(body.method)) {
    return { error: "method must be cash, card or bank" };
  }
  return { amountPaisa, method: body.method };
}

export type BalanceMethod = "cash" | "card" | "credit";

export function isBalanceMethod(value: unknown): value is BalanceMethod {
  return value === "cash" || value === "card" || value === "credit";
}

export interface AdvanceDeliverInput {
  /** How the balance due is settled at delivery: cash/card paid now
   *  (a ledger payment in the same transaction), or 'credit' (the
   *  balance stays outstanding on the customer's ledger). Bank is
   *  NOT a delivery-balance method — a bank balance is collected as
   *  a ledger payment after delivery, never relabelled as card. */
  balanceMethod: BalanceMethod;
  counterNo: number;
  approvalPassword: string | null;
}

/**
 * Parse a deliver body: { balanceMethod: cash|card|credit,
 * counterNo?, approvalPassword? }. The approval password is only used when
 * the delivery sale needs an over-limit credit approval (the sale
 * store verifies it); a customer with no credit limit at all still
 * needs a limit set first — a PIN cannot invent one (039 rule).
 */
export function parseAdvanceDeliverBody(
  body: Record<string, unknown>,
): AdvanceDeliverInput | { error: string } {
  if (!isBalanceMethod(body.balanceMethod)) {
    return { error: "balanceMethod must be cash, card or credit" };
  }
  let counterNo = 1;
  if (body.counterNo !== undefined && body.counterNo !== null) {
    if (
      typeof body.counterNo !== "number" ||
      !Number.isInteger(body.counterNo) ||
      body.counterNo < 1 ||
      body.counterNo > 999
    ) {
      return { error: "counterNo must be a whole number between 1 and 999" };
    }
    counterNo = body.counterNo;
  }
  let approvalPassword: string | null = null;
  if (body.approvalPassword !== undefined && body.approvalPassword !== null) {
    if (typeof body.approvalPassword !== "string" || body.approvalPassword.length > 200) {
      return { error: "approvalPassword must be a password string" };
    }
    approvalPassword = body.approvalPassword;
  }
  return { balanceMethod: body.balanceMethod, counterNo, approvalPassword };
}

// ---------------------------------------------------------------------------
// Customer-facing receipt
// ---------------------------------------------------------------------------

export interface AdvanceReceiptLine {
  productName: string;
  qty: number;
  unitPricePaisa: number;
  lineTotalPaisa: number;
}

export interface AdvanceReceipt {
  orderNo: string;
  customerName: string;
  deliveryDate: string;
  status: string;
  lines: AdvanceReceiptLine[];
  /** Order-time total (from the price snapshots). */
  totalPaisa: number;
  /** Advance collected so far. */
  advancePaisa: number;
  /** Still due: total − advance (never below zero). */
  balanceDuePaisa: number;
  cakeSize: string | null;
  cakeFlavour: string | null;
  messageOnCake: string | null;
  /** Delivery sale total, once delivered (equals the order-time
   *  total — the delivery sale is priced from the order snapshots). */
  deliveredTotalPaisa: number | null;
  /** "Advance orders do not reserve stock — stock is checked on the
   *  delivery day" — the spec's no-reservation rule, shown on the
   *  order screen and the receipt. */
  noReservationNote: string;
}

export const NO_STOCK_RESERVATION_NOTE =
  "Advance orders do not reserve stock — stock is checked on the delivery day, and delivery fails if there is not enough stock.";

export function buildAdvanceReceipt(args: {
  orderNo: string;
  customerName: string;
  deliveryDate: string;
  status: string;
  lines: AdvanceReceiptLine[];
  totalPaisa: number;
  advancePaisa: number;
  cakeSize: string | null;
  cakeFlavour: string | null;
  messageOnCake: string | null;
  deliveredTotalPaisa?: number | null;
}): AdvanceReceipt {
  return {
    orderNo: args.orderNo,
    customerName: args.customerName,
    deliveryDate: args.deliveryDate,
    status: args.status,
    lines: args.lines,
    totalPaisa: args.totalPaisa,
    advancePaisa: args.advancePaisa,
    balanceDuePaisa: balanceDuePaisa(args.totalPaisa, args.advancePaisa),
    cakeSize: args.cakeSize,
    cakeFlavour: args.cakeFlavour,
    messageOnCake: args.messageOnCake,
    deliveredTotalPaisa: args.deliveredTotalPaisa ?? null,
    noReservationNote: NO_STOCK_RESERVATION_NOTE,
  };
}
