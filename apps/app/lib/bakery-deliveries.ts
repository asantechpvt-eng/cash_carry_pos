// Delivery sheet + rider assignment — pure rules (164, Bakery P1,
// research B9). Client-safe (no server imports).
//
// An advance order with delivery_mode = 'delivery' gets one delivery
// row: a rider is assigned, the rider takes it out, and at the door
// the rider brings the cash back. Cash to collect is the order's
// balance due (total − advance, never below zero). The delivery
// sheet NEVER posts money itself: "Deliver now" runs the existing
// delivery sale (balance cash/card/credit) and then marks the
// delivery delivered — one money posting, never two. A delivery that
// is already delivered or failed never moves again.

export type DeliveryStatus =
  | "scheduled"
  | "out_for_delivery"
  | "delivered"
  | "failed";

export const DELIVERY_STATUSES: readonly DeliveryStatus[] = [
  "scheduled",
  "out_for_delivery",
  "delivered",
  "failed",
];

export function isDeliveryStatus(value: unknown): value is DeliveryStatus {
  return (
    value === "scheduled" ||
    value === "out_for_delivery" ||
    value === "delivered" ||
    value === "failed"
  );
}

export type DeliveryAction = "assign" | "out" | "delivered" | "failed";

/** The delivery state machine. Assigning a rider is allowed from
 *  scheduled (or to change the rider while still scheduled); a
 *  delivery goes out only from scheduled; it is delivered or failed
 *  only from out_for_delivery. Delivered / failed are terminal. */
export function canDeliveryAction(
  status: string,
  action: DeliveryAction,
): boolean {
  if (action === "assign") return status === "scheduled";
  if (action === "out") return status === "scheduled";
  if (action === "delivered") return status === "out_for_delivery";
  if (action === "failed") return status === "out_for_delivery";
  return false;
}

/** Plain-language refusal for a disallowed delivery action. */
export function deliveryActionRefusal(
  orderNo: string,
  status: string,
  action: DeliveryAction,
): string {
  const verb =
    action === "assign"
      ? "assign a rider to"
      : action === "out"
        ? "send out"
        : action === "delivered"
          ? "mark delivered"
          : "mark failed";
  if (status === "delivered") {
    return `${orderNo} is already delivered and can never be changed — record a correction as a new order with a reason`;
  }
  if (status === "failed") {
    return `${orderNo} is marked as a failed delivery and can never be changed — record a correction as a new order with a reason`;
  }
  return `Cannot ${verb} ${orderNo} while its delivery is ${status}`;
}

/** Cash the rider must bring back: the order's balance due
 *  (total − advance, never below zero). */
export function cashToCollectPaisa(
  totalPaisa: number,
  advancePaisa: number,
): number {
  return Math.max(totalPaisa - advancePaisa, 0);
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function reqName(value: unknown, max = 100): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

function optText(value: unknown, max = 500): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  return s.length <= max ? s || null : undefined;
}

export interface RiderCreateInput {
  name: string;
  phone: string | null;
}

export type ParsedRiderBody = { rider: RiderCreateInput } | { error: string };

/** Parse a rider body: { name, phone? }. A rider is the bakery's
 *  own delivery rider — name is required, phone is optional. */
export function parseRiderBody(
  body: Record<string, unknown>,
): ParsedRiderBody {
  const name = reqName(body.name);
  if (!name) return { error: "A rider needs a name" };
  const phoneRaw = body.phone;
  if (phoneRaw !== undefined && phoneRaw !== null && typeof phoneRaw !== "string") {
    return { error: "phone must be text" };
  }
  const phone =
    typeof phoneRaw === "string" ? phoneRaw.trim().slice(0, 30) || null : null;
  return { rider: { name, phone } };
}

export interface RiderPatch {
  name?: string;
  phone?: string | null;
  isActive?: boolean;
}

export type ParsedRiderPatch = { patch: RiderPatch } | { error: string };

/** Parse a rider PATCH body — every field optional, at least one
 *  required. phone null clears the phone number. */
export function parseRiderPatch(
  body: Record<string, unknown>,
): ParsedRiderPatch {
  const patch: RiderPatch = {};
  if (body.name !== undefined) {
    const name = reqName(body.name);
    if (!name) return { error: "A rider needs a name" };
    patch.name = name;
  }
  if (body.phone !== undefined) {
    if (body.phone !== null && typeof body.phone !== "string") {
      return { error: "phone must be text" };
    }
    patch.phone =
      typeof body.phone === "string"
        ? body.phone.trim().slice(0, 30) || null
        : null;
  }
  if (body.isActive !== undefined || body.is_active !== undefined) {
    const v = body.isActive ?? body.is_active;
    if (typeof v !== "boolean") return { error: "isActive must be true or false" };
    patch.isActive = v;
  }
  if (Object.keys(patch).length === 0) {
    return { error: "Provide at least one field to update" };
  }
  return { patch };
}

export interface DeliveryAssignInput {
  riderId: string;
}

export type ParsedDeliveryAssignBody =
  | { assign: DeliveryAssignInput }
  | { error: string };

/** Parse an assign body: { riderId }. */
export function parseDeliveryAssignBody(
  body: Record<string, unknown>,
): ParsedDeliveryAssignBody {
  const riderId =
    typeof body.riderId === "string"
      ? body.riderId
      : typeof body.rider_id === "string"
        ? body.rider_id
        : null;
  if (!riderId || !isUuid(riderId)) {
    return { error: "Assigning a delivery needs a valid rider — pick a rider first" };
  }
  return { assign: { riderId } };
}

export interface DeliveryDeliveredInput {
  /** Cash the rider actually brought back, in paisa. Defaults to
   *  the full cash to collect; a smaller amount means the customer
   *  paid less than the balance (the rest stays outstanding). */
  cashCollectedPaisa: number | null;
  /** How the balance was settled at the door: cash (the rider
   *  brought it back), card, or credit (the balance stays
   *  outstanding on the customer's ledger). */
  balanceMethod: "cash" | "card" | "credit";
  notes: string | null;
}

export type ParsedDeliveryDeliveredBody =
  | { delivered: DeliveryDeliveredInput }
  | { error: string };

/** Parse a mark-delivered body: { cashCollectedPaisa?, balanceMethod,
 *  notes? }. cashCollectedPaisa defaults to the full amount to
 *  collect (the store fills it in from the order). */
export function parseDeliveryDeliveredBody(
  body: Record<string, unknown>,
): ParsedDeliveryDeliveredBody {
  const balanceMethod = body.balanceMethod ?? body.balance_method;
  if (
    balanceMethod !== "cash" &&
    balanceMethod !== "card" &&
    balanceMethod !== "credit"
  ) {
    return { error: 'balanceMethod must be "cash", "card" or "credit"' };
  }
  const raw =
    body.cashCollectedPaisa ?? body.cash_collected_paisa ?? null;
  if (raw !== null) {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 0
    ) {
      return { error: "cashCollectedPaisa must be a whole number of paisa, 0 or more" };
    }
  }
  const notes = optText(body.notes);
  if (notes === undefined) return { error: "notes must be text" };
  return {
    delivered: {
      cashCollectedPaisa: raw,
      balanceMethod,
      notes,
    },
  };
}

export interface DeliveryFailedInput {
  notes: string | null;
}

export type ParsedDeliveryFailedBody =
  | { failed: DeliveryFailedInput }
  | { error: string };

/** Parse a mark-failed body: { notes? } — a reason is required so
 *  the owner knows why the cake never reached the customer. */
export function parseDeliveryFailedBody(
  body: Record<string, unknown>,
): ParsedDeliveryFailedBody {
  const notes = optText(body.notes);
  if (notes === undefined) return { error: "notes must be text" };
  if (!notes) {
    return { error: "A failed delivery needs a reason — write what happened" };
  }
  return { failed: { notes } };
}
