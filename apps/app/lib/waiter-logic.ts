// Waiter-surface rules (pure, client- and server-safe).
//
// The waiter tablet is an order-and-service surface: the waiter rings
// menu items at the prices the database holds, sends rounds to the
// kitchen, signals for the bill, prints the guest check, and prints
// a sent order's kitchen slip directly (kitchen copy only — the
// waiter never bills). Money
// powers — discounts, bill-level percent overrides, delivery fees,
// client-priced lines — belong to the till. The shared order
// preparation (lib/till.ts prepareOrder / resolveLine) honours those
// fields for the till's sake, so the WAITER routes must refuse them
// loudly instead of letting a waiter session smuggle them through
// the API (the tablet UI never sends them — this is the server-side
// half of "no discount / no price edit for the waiter role").

/** The waiter attribution rule (owner order, Oct 24 2026 — "the
 *  waiter name MUST appear, always, no exceptions" on every slip
 *  of a waiter-originated order): the EXPLICITLY picked waiter
 *  (order_context.waiter_user_id, from the till's waiter picker)
 *  wins; else the order's creator when the creator holds the
 *  waiter role (a waiter-app order); else no waiter — and then
 *  NO waiter line renders at all, never a blank "Waiter: —".
 *  Server routes (detail, receipt, order list, ticket detail)
 *  and slip builders all implement this one rule; this pure
 *  function is the rule itself, unit-tested. */
export function pickWaiterName(
  pickedName: string | null | undefined,
  creatorName: string | null | undefined,
  creatorIsWaiter: boolean,
): string | null {
  const picked = (pickedName ?? "").trim();
  if (picked) return picked;
  if (creatorIsWaiter) {
    const creator = (creatorName ?? "").trim();
    if (creator) return creator;
  }
  return null;
}

/** Waiter attribution, server half (owner order, Oct 25 2026 —
 *  "waiter ka name b ay ... auto setup hona chahye"): a
 *  waiter-created order stamps its creator as
 *  order_context.waiter_user_id at creation, so the till panel
 *  picker, the KDS ticket and the boards show the waiter
 *  automatically — never "Unassigned" for a waiter-rung order.
 *  A picked waiter still wins wherever one was picked (the waiter
 *  route picks none — this only fills the unpicked case).
 *  Returns the creator's id when the creator holds the waiter
 *  role, else null. The client is structural so tests can pass a
 *  stub query. */
export async function resolveCreatorWaiterId(
  client: {
    query: (
      text: string,
      params?: unknown[],
    ) => Promise<{ rows: { id: string }[] }>;
  },
  userId: string,
): Promise<string | null> {
  const res = await client.query(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1 AND u.is_active = true AND r.name = 'waiter'`,
    [userId],
  );
  return res.rows[0]?.id ?? null;
}

/** Order-level money fields a waiter request may never carry. */
export const WAITER_FORBIDDEN_ORDER_FIELDS = [
  "discountRuleId",
  "discount",
  "discountReasonId",
  "couponCode",
  "loyaltyRedeemPoints",
  "servicePercentOverride",
  "taxPercentOverride",
  "deliveryFeePaisa",
] as const;

/** Line-level fields a waiter line may never carry: per-line
 *  discounts, client-stated prices, deal ids and client-chosen KOT
 *  round numbers (the server owns round numbering). */
export const WAITER_FORBIDDEN_LINE_FIELDS = [
  "lineDiscountPaisa",
  "lineDiscount",
  "dealId",
  "price",
  "pricePaisa",
  "kotRound",
] as const;

function present(body: Record<string, unknown>, field: string): boolean {
  return body[field] !== undefined && body[field] !== null;
}

/** The first forbidden order-level field present in a waiter request
 *  body, or null when the body is clean. */
export function findWaiterForbiddenOrderField(
  body: Record<string, unknown>,
): string | null {
  for (const field of WAITER_FORBIDDEN_ORDER_FIELDS) {
    if (present(body, field)) return field;
  }
  return null;
}

/** Validate the lines of a waiter order/round request. Returns a
 *  loud error message, or null when every line is a plain menu-item
 *  line (itemId + optional variantId/qty/note + addons chosen by id)
 *  priced by the server. Structural checks (qty ranges, uuid shape,
 *  item availability) stay with the shared preparation — this only
 *  judges the waiter-role boundary. */
export function validateWaiterLines(lines: unknown): string | null {
  if (!Array.isArray(lines)) return null; // prepareOrder names this error
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const at = `Line ${i + 1}`;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return `${at}: must be an object`;
    }
    const line = raw as Record<string, unknown>;
    for (const field of WAITER_FORBIDDEN_LINE_FIELDS) {
      if (present(line, field)) {
        return `${at}: ${field} is set at the till — a waiter line can only name a menu item, its variant and its addons`;
      }
    }
    if (typeof line.itemId !== "string" || line.itemId.length === 0) {
      return `${at}: a waiter can only ring menu items — every line needs an itemId (free-priced lines are rung at the till)`;
    }
    const addons = line.addons ?? [];
    if (!Array.isArray(addons)) return `${at}: addons must be an array`;
    for (const rawAddon of addons) {
      if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon)) {
        return `${at}: addon entries must be objects`;
      }
      const addon = rawAddon as Record<string, unknown>;
      if (present(addon, "price") || present(addon, "pricePaisa")) {
        return `${at}: addon prices come from the menu — a waiter cannot price an addon`;
      }
      if (typeof addon.id !== "string" || addon.id.length === 0) {
        return `${at}: addons must be chosen from the menu (an addon id is required)`;
      }
    }
  }
  return null;
}

/** The kitchen status words for an order, word-for-word the ones the
 *  Orders board shows (app/orders kitchenBadge) — the input is the
 *  server's own rollup (fetchOrderDetail's `kitchen`), so the waiter
 *  tablet can never invent a state the board would not show. */
export function kitchenBadgeText(
  state: string,
  acknowledged: boolean,
): string {
  switch (state) {
    case "in_kitchen":
      return acknowledged
        ? "Kitchen ✓ acknowledged"
        : "In kitchen — awaiting ack";
    case "ready":
      return "Ready";
    case "served":
      return "Served";
    case "cancelled":
      return "Kitchen cancelled";
    default:
      return "Not sent to kitchen";
  }
}

/** A voided/refunded order is dead at the till: the panel must stop
 *  offering Send / Request bill / Print Bill for it (the server
 *  refuses all three) and say what happened instead. Paid is NOT
 *  dead — in paper mode a paid order still owes the table its food
 *  and keeps its Mark served action — so the two are classified
 *  separately. */
export function isDeadOrderStatus(status: string | null | undefined): boolean {
  return status === "voided" || status === "refunded";
}

/** The waiter's one-glance order state (flow-clarity pass): where an
 *  order stands in the send → cook → serve → pay chain, in plain
 *  short words a new waiter reads at a glance. Derived ONLY from
 *  what the waiter client already holds — the order row's status /
 *  paid_at / bill_requested and the server's own kitchen rollup
 *  (fetchOrderDetail's `kitchen`, the same rollup kitchenBadgeText
 *  renders) — so the tablet can never invent a state the board
 *  would not show. The payment half matters most: the waiter never
 *  takes money, so once the food is served the label must say out
 *  loud that the CASHIER takes the payment — before this pass that
 *  state was invisible and an open order just sat there. */
export type WaiterOrderStateKind =
  | "not_sent"
  | "in_kitchen"
  | "ready"
  | "served"
  | "bill_requested"
  | "held"
  | "paid"
  | "closed";

export interface WaiterOrderStateInfo {
  kind: WaiterOrderStateKind;
  /** Full plain line for the order panel's state strip. */
  label: string;
  /** Short form for tight spots (phone bottom bar, order chooser). */
  short: string;
}

export function waiterOrderState(order: {
  status: string;
  paid_at?: string | null;
  bill_requested?: boolean | null;
  kitchen?: { state: string; acknowledged?: boolean } | null;
}): WaiterOrderStateInfo {
  if (isDeadOrderStatus(order.status)) {
    return {
      kind: "closed",
      label: `This order was ${order.status} at the till — it is closed.`,
      short: "Closed",
    };
  }
  if (order.status === "paid" || order.paid_at) {
    return {
      kind: "paid",
      label: "Paid — the cashier has taken the payment.",
      short: "Paid",
    };
  }
  if (order.status === "held") {
    return {
      kind: "held",
      label: "Held — parked at the till. The cashier can open it again.",
      short: "Held",
    };
  }
  // Bill requested outranks the kitchen states (the same precedence
  // the table boxes use): the guest is waiting on the cashier, and
  // that is the one fact the waiter must not lose sight of. The
  // kitchen badge beside the strip still shows Ready / Served.
  if (order.bill_requested) {
    return {
      kind: "bill_requested",
      label: "Bill requested — the cashier will take the payment.",
      short: "Bill requested",
    };
  }
  switch (order.kitchen?.state) {
    case "served":
      return {
        kind: "served",
        label: "Served — waiting for the cashier to take payment.",
        short: "Served · waiting for cashier",
      };
    case "ready":
      return {
        kind: "ready",
        label: "Food is ready — take it to the table.",
        short: "Ready to serve",
      };
    case "in_kitchen":
      return order.kitchen.acknowledged
        ? {
            kind: "in_kitchen",
            label: "In the kitchen — being made.",
            short: "In the kitchen",
          }
        : {
            kind: "in_kitchen",
            label: "Sent to the kitchen.",
            short: "In the kitchen",
          };
    case "cancelled":
      return {
        kind: "closed",
        label: "Cancelled in the kitchen.",
        short: "Closed",
      };
    default:
      return {
        kind: "not_sent",
        label: "Not sent to the kitchen yet.",
        short: "Not sent",
      };
  }
}

// ---------------------------------------------------------------------------
// Waiter-round replay guard (re-audit v2 Pass 2, observation O2).
//
// The rounds route already dedupes on clientRef — but only when the
// caller sends the SAME ref twice. The online sender mints a FRESH
// uuid per sendRound call, so a double-tap / double-POST / driver
// re-fire of the same lines arrives with a new ref (or none) and the
// route happily appends the lines a second time as a new round:
// order #117 rounds 2+3 were both KarahiFull, double-charged.
//
// The server-side second layer: an exact re-send of the order's
// LATEST round, while that round is still fresh, answers with the
// existing round instead of appending anything. "Exact" means the
// same items, variants, quantities and addons (order-insensitive);
// "fresh" means the round was created within
// ROUND_REPLAY_WINDOW_SECONDS. A deliberate second helping of the
// same dishes after the window is a real new round and goes through
// normally — the guard only ever swallows the immediate duplicate
// a double-tap or a lost-response retry produces.
//
// No schema change: the comparison reads order_items (kot_round,
// created_at, addons jsonb) and kot_tickets, both already there.
// ---------------------------------------------------------------------------

/** A re-send inside this many seconds of the latest round's creation
 *  is treated as the same send, not a new round. Long enough to
 *  cover a double-tap and a lost-response retry, short enough that a
 *  table ordering the same dish again a minute later still gets it. */
export const ROUND_REPLAY_WINDOW_SECONDS = 60;

/** One round line in canonical (order-insensitive) form. Prices are
 *  deliberately NOT part of it: the server re-prices from the menu,
 *  so two sends of the same dishes are the same round whatever the
 *  client claimed they cost. */
export interface CanonicalRoundLine {
  itemId: string;
  variantId: string | null;
  qty: number;
  addons: { id: string | null; qty: number }[];
}

function sortCanonicalLines(lines: CanonicalRoundLine[]): CanonicalRoundLine[] {
  return [...lines].sort(
    (a, b) =>
      a.itemId.localeCompare(b.itemId) ||
      (a.variantId ?? "").localeCompare(b.variantId ?? "") ||
      a.qty - b.qty ||
      JSON.stringify(a.addons).localeCompare(JSON.stringify(b.addons)),
  );
}

/** Canonical form of the client's round lines ({itemId, variantId,
 *  qty, addons: [{id, qty}]}). Returns null when the shape is not a
 *  usable round — the caller then skips the replay check and lets
 *  the normal validation/append path answer (400) instead. */
export function canonicalRoundLines(lines: unknown): CanonicalRoundLine[] | null {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const out: CanonicalRoundLine[] = [];
  for (const raw of lines) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const line = raw as Record<string, unknown>;
    if (typeof line.itemId !== "string" || line.itemId.length === 0) return null;
    if (
      typeof line.qty !== "number" ||
      !Number.isInteger(line.qty) ||
      line.qty <= 0
    )
      return null;
    if (
      line.variantId !== undefined &&
      line.variantId !== null &&
      typeof line.variantId !== "string"
    )
      return null;
    const rawAddons = line.addons ?? [];
    if (!Array.isArray(rawAddons)) return null;
    const addons: { id: string | null; qty: number }[] = [];
    for (const rawAddon of rawAddons) {
      if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon))
        return null;
      const addon = rawAddon as Record<string, unknown>;
      if (addon.id !== null && typeof addon.id !== "string") return null;
      if (
        typeof addon.qty !== "number" ||
        !Number.isInteger(addon.qty) ||
        addon.qty <= 0
      )
        return null;
      addons.push({ id: (addon.id as string | null) ?? null, qty: addon.qty });
    }
    addons.sort(
      (a, b) => (a.id ?? "").localeCompare(b.id ?? "") || a.qty - b.qty,
    );
    out.push({
      itemId: line.itemId,
      variantId: (line.variantId as string | null) ?? null,
      qty: line.qty,
      addons,
    });
  }
  return sortCanonicalLines(out);
}

/** Canonical form of stored order_items rows ({item_id, variant_id,
 *  qty, addons: [{id, name, price_paisa, qty}]}). A row with no
 *  item_id is a deal line — waiter rounds never carry deals, so the
 *  round is not comparable and the replay check must not fire. */
export function canonicalStoredRoundLines(
  rows: unknown,
): CanonicalRoundLine[] | null {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const out: CanonicalRoundLine[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const row = raw as Record<string, unknown>;
    if (typeof row.item_id !== "string" || row.item_id.length === 0) return null;
    if (
      typeof row.qty !== "number" ||
      !Number.isInteger(row.qty) ||
      row.qty <= 0
    )
      return null;
    if (
      row.variant_id !== undefined &&
      row.variant_id !== null &&
      typeof row.variant_id !== "string"
    )
      return null;
    const rawAddons = row.addons ?? [];
    if (!Array.isArray(rawAddons)) return null;
    const addons: { id: string | null; qty: number }[] = [];
    for (const rawAddon of rawAddons) {
      if (!rawAddon || typeof rawAddon !== "object" || Array.isArray(rawAddon))
        return null;
      const addon = rawAddon as Record<string, unknown>;
      if (addon.id !== null && typeof addon.id !== "string") return null;
      if (
        typeof addon.qty !== "number" ||
        !Number.isInteger(addon.qty) ||
        addon.qty <= 0
      )
        return null;
      addons.push({ id: (addon.id as string | null) ?? null, qty: addon.qty });
    }
    addons.sort(
      (a, b) => (a.id ?? "").localeCompare(b.id ?? "") || a.qty - b.qty,
    );
    out.push({
      itemId: row.item_id,
      variantId: (row.variant_id as string | null) ?? null,
      qty: row.qty,
      addons,
    });
  }
  return sortCanonicalLines(out);
}

/** True when two canonical round line-sets are the same round:
 *  same lines in any order. Null on either side is never equal —
 *  an unparseable side must not dedupe. */
export function roundLinesEqual(
  a: CanonicalRoundLine[] | null,
  b: CanonicalRoundLine[] | null,
): boolean {
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface RoundReplayTicket {
  id: string;
  station_id: string;
  kot_round: number;
  station_name: string | null;
}

export interface RoundReplay {
  round: number;
  tickets: RoundReplayTicket[];
}

/** The replay lookup the rounds route runs inside its transaction
 *  (order row locked FOR UPDATE first, so two concurrent appends
 *  cannot both pass this check before either commits). Returns the
 *  existing round + its tickets when the incoming lines exactly
 *  re-send the order's latest live round inside the replay window,
 *  else null — and the route appends a new round normally. The
 *  client is structural so tests can pass a stub query. */
export async function findRoundReplay(
  client: {
    query: (
      text: string,
      params?: unknown[],
    ) => Promise<{ rows: Record<string, unknown>[] }>;
  },
  orderId: string,
  lines: unknown,
  now: Date = new Date(),
): Promise<RoundReplay | null> {
  const incoming = canonicalRoundLines(lines);
  if (!incoming) return null;
  const res = await client.query(
    `SELECT oi.item_id, oi.variant_id, oi.qty, oi.addons, oi.kot_round,
            MAX(oi.created_at) OVER () AS round_created_at
       FROM order_items oi
      WHERE oi.order_id = $1 AND oi.is_voided = false
        AND oi.kot_round = (SELECT MAX(kot_round) FROM order_items WHERE order_id = $1 AND is_voided = false)
      ORDER BY oi.sort_order, oi.created_at`,
    [orderId],
  );
  if (res.rows.length === 0) return null;
  if (!roundLinesEqual(incoming, canonicalStoredRoundLines(res.rows))) {
    return null;
  }
  const createdAt = res.rows[0].round_created_at;
  const createdMs =
    createdAt instanceof Date
      ? createdAt.getTime()
      : new Date(String(createdAt)).getTime();
  if (!Number.isFinite(createdMs)) return null;
  if (now.getTime() - createdMs > ROUND_REPLAY_WINDOW_SECONDS * 1000) {
    return null;
  }
  const round = res.rows[0].kot_round as number;
  const tickets = await client.query(
    `SELECT kt.id, kt.station_id, kt.kot_round,
            (SELECT name FROM kitchen_stations WHERE id = kt.station_id) AS station_name
       FROM kot_tickets kt
      WHERE kt.order_id = $1 AND kt.kot_round = $2
      ORDER BY kt.station_id`,
    [orderId, round],
  );
  return {
    round,
    tickets: tickets.rows as unknown as RoundReplayTicket[],
  };
}
