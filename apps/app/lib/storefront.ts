// Storefront (Phase 8, module M12) — the PUBLIC online-ordering surface.
//
// Threat model & trust boundaries (read before touching this file):
//   * These handlers are the ONLY unauthenticated surface in the system.
//     A request arrives with nothing but a tenant SLUG in the URL. The
//     slug resolves to a tenant via storefront_lookup() (SECURITY
//     DEFINER, exact match, active tenants only — see migration 009);
//     every subsequent query runs inside that tenant's RLS context.
//   * What the public may see: the tenant's storefront settings texts
//     and the PUBLISHED menu (available items, active deals) at database
//     prices. Nothing else exists on this surface: no costs, no stock,
//     no orders of other customers, no internal settings, no other
//     tenant — the queries below select the public columns explicitly.
//   * Prices are NEVER taken from the client. The cart carries ids and
//     quantities only; pricing goes through prepareOrder() — the exact
//     engine path the till uses — so an online order's totals are
//     computed identically to a till order's (Guarantee #2). Any price
//     fields a client sends are dropped by the sanitizer, not "checked".
//   * Abuse: order placement is rate-limited per (slug, IP) — see
//     lib/rate-limit.ts — and the payload is capped (line count, qty,
//     total items, text lengths). A placed order is inert until a
//     merchant accepts it: it holds no kitchen tickets, cannot be paid,
//     and if rejected it lands in status 'rejected', which no sales
//     report counts.
//   * Placement needs an open till session at the storefront branch —
//     the order attaches to the branch's drawer exactly like a waiter
//     order (Phase 6), because payment is settled at that till. When no
//     session is open the restaurant is, for ordering purposes, closed:
//     placement is refused with a clear code, never queued into a void.
import type { PoolClient } from "pg";
import { isDealEligible, karachiMoment } from "@asantech/billing";
import { storefrontLookup } from "@asantech/db";
import {
  audit,
  isUuid,
  reqString,
  type SessionClaims,
} from "@/lib/api";
import { normalizePhone } from "@/lib/customers";
import { createTicketsForRound, cancelLiveTickets } from "@/lib/kot";
import {
  fail,
  fetchOrderDetail,
  findBranchOpenSession,
  isFailure,
  persistNewOrder,
  prepareOrder,
  type ApiFailure,
} from "@/lib/till";

export { isFailure };
export type { ApiFailure };

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface StorefrontSettings {
  tenant_id: string;
  branch_id: string | null;
  enabled: boolean;
  accepting_orders: boolean;
  headline: string | null;
  welcome_text: string | null;
  announcement: string | null;
  banner_color: string;
  min_order_paisa: number;
}

const SETTINGS_COLUMNS = `tenant_id, branch_id, enabled, accepting_orders,
  headline, welcome_text, announcement, banner_color, min_order_paisa`;

export async function getStorefrontSettings(
  client: PoolClient,
  tenantId: string,
): Promise<StorefrontSettings> {
  const res = await client.query(
    `SELECT ${SETTINGS_COLUMNS} FROM storefront_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return (
    res.rows[0] ?? {
      tenant_id: tenantId,
      branch_id: null,
      enabled: false,
      accepting_orders: true,
      headline: null,
      welcome_text: null,
      announcement: null,
      banner_color: "#111827",
      min_order_paisa: 0,
    }
  );
}

/** The storefront branch's street address (the configured branch, else
 *  the first active one — the same resolution placement uses). Public:
 *  it is the restaurant's own address, printed on its receipts. The
 *  storefront uses it only to centre the delivery-location map near
 *  the branch's city before the customer shares a GPS fix. */
export async function getStorefrontBranchAddress(
  client: PoolClient,
  settings: StorefrontSettings,
): Promise<string | null> {
  if (settings.branch_id) {
    const b = await client.query<{ address: string | null }>(
      "SELECT address FROM branches WHERE id = $1 AND is_active = true",
      [settings.branch_id],
    );
    if (b.rows[0]) return b.rows[0].address ?? null;
  }
  const b = await client.query<{ address: string | null }>(
    "SELECT address FROM branches WHERE is_active = true ORDER BY created_at, name LIMIT 1",
  );
  return b.rows[0]?.address ?? null;
}

/** A dining table a table-QR link (?table=<id>) points at. Tables
 *  have stable UUID ids (schema 003), so a printed card never needs
 *  reprinting when a table is renamed — the name is read fresh here,
 *  and an inactive/deleted table simply stops resolving (the public
 *  page then falls back to ordinary pickup/delivery ordering). */
export interface StorefrontTable {
  id: string;
  name: string;
  branch_id: string;
}

export async function resolveStorefrontTable(
  client: PoolClient,
  tableId: string,
): Promise<StorefrontTable | null> {
  const res = await client.query<StorefrontTable>(
    `SELECT id, name, branch_id FROM dining_tables
      WHERE id = $1 AND is_active = true`,
    [tableId],
  );
  return res.rows[0] ?? null;
}

/** The tenant's flat delivery fee — a customer-facing price (it is
 *  printed on the customer's bill), so it belongs in the public
 *  payload next to the menu prices. Read from tenant_settings. */
export async function getPublicDeliveryFeePaisa(client: PoolClient): Promise<number> {
  const res = await client.query<{ delivery_fee_paisa: number }>(
    "SELECT delivery_fee_paisa FROM tenant_settings",
  );
  return res.rows[0]?.delivery_fee_paisa ?? 0;
}

// ---------------------------------------------------------------------------
// Slug resolution + the public payload (settings + published menu only)
// ---------------------------------------------------------------------------

export async function resolveStorefrontSlug(slug: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/i.test(slug)) return null;
  return storefrontLookup(slug);
}

export interface PublicMenu {
  categories: { id: string; name: string; parent_id: string | null }[];
  items: {
    id: string;
    name: string;
    description: string | null;
    price_paisa: number;
    category_id: string | null;
    /** Display fields for the shared Style C card (photo + prep
     *  chip) — the same face the till/waiter render. */
    image_url: string | null;
    prep_minutes: number | null;
    variants: { id: string; name: string; price_paisa: number | null; price_delta_paisa: number }[];
    addon_groups: {
      id: string; name: string; min_select: number; max_select: number;
      addons: { id: string; name: string; price_paisa: number }[];
    }[];
  }[];
  deals: {
    id: string; name: string; description: string | null; price_paisa: number;
    items: { name: string; qty: number }[];
  }[];
}

export async function getPublicMenu(client: PoolClient): Promise<PublicMenu> {
  const categories = await client.query(
    `SELECT id, name, parent_id FROM menu_categories
      WHERE is_active = true ORDER BY sort_order, name`,
  );
  const items = await client.query(
    `SELECT id, name, description, price_paisa, category_id, image_url, prep_minutes FROM menu_items
      WHERE is_available = true ORDER BY sort_order, name`,
  );
  const itemIds = items.rows.map((i) => i.id);
  const variants = itemIds.length
    ? await client.query(
        `SELECT id, item_id, name, price_paisa, price_delta_paisa
           FROM item_variants WHERE item_id = ANY($1) ORDER BY sort_order, name`,
        [itemIds],
      )
    : { rows: [] as Record<string, unknown>[] };
  const groups = itemIds.length
    ? await client.query(
        `SELECT iag.item_id, g.id, g.name, g.min_select, g.max_select
           FROM item_addon_groups iag
           JOIN addon_groups g ON g.id = iag.group_id
          WHERE iag.item_id = ANY($1)
          ORDER BY g.sort_order, g.name`,
        [itemIds],
      )
    : { rows: [] as Record<string, unknown>[] };
  const groupIds = groups.rows.map((g) => g.id as string);
  const addons = groupIds.length
    ? await client.query(
        `SELECT id, group_id, name, price_paisa FROM item_addons
          WHERE group_id = ANY($1) AND is_active = true ORDER BY sort_order, name`,
        [groupIds],
      )
    : { rows: [] as Record<string, unknown>[] };
  // Schema 019: the public menu lists only deals that are eligible
  // HERE (the storefront channel) and NOW (inside their schedule) —
  // the same verdict prepareOrder will reach at placement, so a
  // customer can never fill a cart with a deal that then vanishes.
  const dealRows = await client.query(
    `SELECT id, name, description, price_paisa, is_active,
            valid_from::text AS valid_from, valid_to::text AS valid_to,
            weekdays, time_from::text AS time_from,
            time_to::text AS time_to, applies_to
       FROM deals
      WHERE is_active = true ORDER BY sort_order, name`,
  );
  const dealMoment = karachiMoment(new Date());
  const deals = {
    rows: dealRows.rows.filter((d) =>
      isDealEligible(
        {
          isActive: d.is_active,
          validFrom: d.valid_from,
          validTo: d.valid_to,
          weekdays: d.weekdays,
          timeFrom: d.time_from,
          timeTo: d.time_to,
          appliesTo: d.applies_to,
        },
        dealMoment,
        "storefront",
      ),
    ),
  };
  const dealIds = deals.rows.map((d) => d.id);
  const dealItems = dealIds.length
    ? await client.query(
        `SELECT di.deal_id, mi.name, di.qty
           FROM deal_items di JOIN menu_items mi ON mi.id = di.item_id
          WHERE di.deal_id = ANY($1) ORDER BY di.sort_order, mi.name`,
        [dealIds],
      )
    : { rows: [] as Record<string, unknown>[] };

  const addonsByGroup = new Map<string, { id: string; name: string; price_paisa: number }[]>();
  for (const a of addons.rows) {
    const list = addonsByGroup.get(a.group_id as string) ?? [];
    list.push({ id: a.id as string, name: a.name as string, price_paisa: a.price_paisa as number });
    addonsByGroup.set(a.group_id as string, list);
  }
  const groupsByItem = new Map<string, PublicMenu["items"][number]["addon_groups"]>();
  for (const g of groups.rows) {
    const list = groupsByItem.get(g.item_id as string) ?? [];
    list.push({
      id: g.id as string,
      name: g.name as string,
      min_select: g.min_select as number,
      max_select: g.max_select as number,
      addons: addonsByGroup.get(g.id as string) ?? [],
    });
    groupsByItem.set(g.item_id as string, list);
  }
  const variantsByItem = new Map<string, PublicMenu["items"][number]["variants"]>();
  for (const v of variants.rows) {
    const list = variantsByItem.get(v.item_id as string) ?? [];
    list.push({
      id: v.id as string,
      name: v.name as string,
      price_paisa: (v.price_paisa as number | null) ?? null,
      price_delta_paisa: v.price_delta_paisa as number,
    });
    variantsByItem.set(v.item_id as string, list);
  }
  const dealItemsByDeal = new Map<string, { name: string; qty: number }[]>();
  for (const di of dealItems.rows) {
    const list = dealItemsByDeal.get(di.deal_id as string) ?? [];
    list.push({ name: di.name as string, qty: di.qty as number });
    dealItemsByDeal.set(di.deal_id as string, list);
  }
  return {
    categories: categories.rows,
    items: items.rows.map((i) => ({
      id: i.id,
      name: i.name,
      description: i.description,
      price_paisa: i.price_paisa,
      category_id: i.category_id,
      image_url: i.image_url,
      prep_minutes: i.prep_minutes,
      variants: variantsByItem.get(i.id) ?? [],
      addon_groups: groupsByItem.get(i.id) ?? [],
    })),
    deals: deals.rows.map((d) => ({
      id: d.id,
      name: d.name,
      description: d.description,
      price_paisa: d.price_paisa,
      items: dealItemsByDeal.get(d.id) ?? [],
    })),
  };
}

// ---------------------------------------------------------------------------
// Placement — sanitize the public body into a till-shaped cart, price it
// with the engine, persist as a PENDING online order with NO tickets.
// ---------------------------------------------------------------------------

export interface PublicOrderInput {
  customerName: string;
  phoneRaw: string;
  phoneNormalized: string;
  fulfillment: "delivery" | "pickup" | "dine_in";
  /** The table a table-QR order belongs to (fulfillment "dine_in"
   *  only). An id here is a CLAIM, not a fact — placement re-resolves
   *  it against dining_tables before anything is written. */
  tableId: string | null;
  address: string | null;
  /** Schema 022: the customer's drop pin — REQUIRED (and validated)
   *  for delivery, always null for pickup. */
  deliveryLat: number | null;
  deliveryLng: number | null;
  note: string | null;
  lines: Record<string, unknown>[];
}

const MAX_LINES = 50;
const MAX_QTY_PER_LINE = 50;
const MAX_TOTAL_ITEMS = 200;

export function sanitizePublicOrder(
  body: Record<string, unknown>,
): PublicOrderInput | ApiFailure {
  const customerName = reqString(body.customerName, 120);
  if (!customerName) return fail(400, { error: "Your name is required", code: "NAME_REQUIRED" });
  const phoneRaw = reqString(body.phone, 40);
  const phoneNormalized = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (!phoneRaw || !phoneNormalized) {
    return fail(400, { error: "A valid phone number is required", code: "PHONE_INVALID" });
  }
  const fulfillment = body.fulfillment ?? "pickup";
  if (fulfillment !== "delivery" && fulfillment !== "pickup" && fulfillment !== "dine_in") {
    return fail(400, { error: "fulfillment must be \"delivery\", \"pickup\" or \"dine_in\"", code: "FULFILLMENT_INVALID" });
  }
  // Table-QR ordering: the guest scanned a card on a table, so the
  // order is a dine-in order FOR that table. The pairing is strict —
  // a tableId is meaningless (and refused) on pickup/delivery, and a
  // dine-in order without one has nowhere to be served.
  let tableId: string | null = null;
  if (body.tableId !== undefined && body.tableId !== null) {
    if (!isUuid(body.tableId)) {
      return fail(400, { error: "tableId is invalid", code: "TABLE_INVALID" });
    }
    tableId = body.tableId as string;
  }
  if (fulfillment === "dine_in" && !tableId) {
    return fail(400, { error: "A table is required for a dine-in order", code: "TABLE_REQUIRED" });
  }
  if (fulfillment !== "dine_in" && tableId) {
    return fail(400, { error: "tableId is only valid for dine-in orders", code: "TABLE_MISMATCH" });
  }
  let address: string | null = null;
  let deliveryLat: number | null = null;
  let deliveryLng: number | null = null;
  if (fulfillment === "delivery") {
    address = reqString(body.address, 1000);
    if (!address) {
      return fail(400, { error: "A delivery address is required", code: "ADDRESS_REQUIRED" });
    }
    // Schema 022: a storefront delivery order MUST carry the
    // customer's location (GPS fix and/or confirmed map pin) — scam
    // protection for the restaurant and a real drop pin for the
    // rider. Anything but a finite in-range number pair is refused;
    // the coordinates are data, never trusted beyond their range.
    const lat = body.deliveryLat;
    const lng = body.deliveryLng;
    if (
      typeof lat !== "number" || typeof lng !== "number" ||
      !Number.isFinite(lat) || !Number.isFinite(lng) ||
      lat < -90 || lat > 90 || lng < -180 || lng > 180
    ) {
      return fail(400, {
        error: "Your location is required for a delivery order — please share your location and try again",
        code: "LOCATION_REQUIRED",
      });
    }
    deliveryLat = lat;
    deliveryLng = lng;
  }
  const note = body.note === undefined || body.note === null
    ? null
    : reqString(body.note, 500);
  if (body.note !== undefined && body.note !== null && note === null) {
    return fail(400, { error: "note is too long", code: "NOTE_INVALID" });
  }
  const rawLines = body.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0) {
    return fail(400, { error: "Your cart is empty", code: "CART_EMPTY" });
  }
  if (rawLines.length > MAX_LINES) {
    return fail(400, { error: `Too many different items (max ${MAX_LINES})`, code: "CART_TOO_LARGE" });
  }
  const lines: Record<string, unknown>[] = [];
  let totalQty = 0;
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(400, { error: `Line ${i + 1}: must be an object`, code: "LINE_INVALID" });
    }
    const r = raw as Record<string, unknown>;
    const qty = r.qty === undefined ? 1 : r.qty;
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_LINE) {
      return fail(400, { error: `Line ${i + 1}: qty must be between 1 and ${MAX_QTY_PER_LINE}`, code: "QTY_INVALID" });
    }
    totalQty += qty;
    // ONLY ids + qty survive sanitizing. Any price/name fields a client
    // sends are dropped here — the engine re-reads everything from the
    // database (Guarantee #2 applied to the public surface).
    const line: Record<string, unknown> = { qty };
    if (r.itemId !== undefined && r.itemId !== null) {
      if (!isUuid(r.itemId)) return fail(400, { error: `Line ${i + 1}: itemId is invalid`, code: "LINE_INVALID" });
      line.itemId = r.itemId;
      if (r.variantId !== undefined && r.variantId !== null) {
        if (!isUuid(r.variantId)) return fail(400, { error: `Line ${i + 1}: variantId is invalid`, code: "LINE_INVALID" });
        line.variantId = r.variantId;
      }
      if (r.addons !== undefined && r.addons !== null) {
        if (!Array.isArray(r.addons) || r.addons.length > 20) {
          return fail(400, { error: `Line ${i + 1}: addons are invalid`, code: "LINE_INVALID" });
        }
        const addons: Record<string, unknown>[] = [];
        for (const ra of r.addons as Record<string, unknown>[]) {
          if (!ra || typeof ra !== "object" || !isUuid(ra.id)) {
            return fail(400, { error: `Line ${i + 1}: addon id is invalid`, code: "LINE_INVALID" });
          }
          const aq = ra.qty === undefined ? 1 : ra.qty;
          if (typeof aq !== "number" || !Number.isInteger(aq) || aq < 1 || aq > 99) {
            return fail(400, { error: `Line ${i + 1}: addon qty is invalid`, code: "LINE_INVALID" });
          }
          addons.push({ id: ra.id, qty: aq });
        }
        line.addons = addons;
      }
    } else if (r.dealId !== undefined && r.dealId !== null) {
      if (!isUuid(r.dealId)) return fail(400, { error: `Line ${i + 1}: dealId is invalid`, code: "LINE_INVALID" });
      line.dealId = r.dealId;
    } else {
      return fail(400, { error: `Line ${i + 1}: itemId or dealId is required`, code: "LINE_INVALID" });
    }
    lines.push(line);
  }
  if (totalQty > MAX_TOTAL_ITEMS) {
    return fail(400, { error: `Too many items in one order (max ${MAX_TOTAL_ITEMS})`, code: "CART_TOO_LARGE" });
  }
  return { customerName, phoneRaw, phoneNormalized, fulfillment, tableId, address, deliveryLat, deliveryLng, note, lines };
}

export async function placeStorefrontOrder(
  client: PoolClient,
  tenantId: string,
  settings: StorefrontSettings,
  input: PublicOrderInput,
): Promise<
  | { orderId: string; orderNumber: number; grandTotalPaisa: number; deliveryFeePaisa: number; fulfillment: string }
  | ApiFailure
> {
  if (!settings.accepting_orders) {
    return fail(409, {
      error: "This restaurant is not accepting online orders right now",
      code: "NOT_ACCEPTING",
    });
  }
  // A table-QR order belongs to the TABLE's branch — that is where
  // the guest is sitting, whatever branch the storefront defaults to.
  // The sanitizer only checked the id's shape; resolve the claim now,
  // before anything is priced or written.
  let table: StorefrontTable | null = null;
  if (input.tableId) {
    table = await resolveStorefrontTable(client, input.tableId);
    if (!table) {
      return fail(400, {
        error: "That table code is no longer valid — please let the staff know, or order at the counter",
        code: "TABLE_INVALID",
      });
    }
  }
  // The branch online orders belong to: the table's branch for a
  // dine-in order, else the configured one, else the tenant's first
  // active branch.
  let branchId = table ? table.branch_id : settings.branch_id;
  if (branchId) {
    const b = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [branchId],
    );
    if (b.rowCount === 0) branchId = null;
  }
  if (!branchId && table) {
    // The table's branch is closed/inactive — never reroute a seated
    // guest's order to a different branch behind their back.
    return fail(409, { error: "This restaurant is not accepting online orders right now", code: "NOT_ACCEPTING" });
  }
  if (!branchId) {
    const b = await client.query(
      "SELECT id FROM branches WHERE is_active = true ORDER BY created_at, name LIMIT 1",
    );
    branchId = b.rows[0]?.id ?? null;
  }
  if (!branchId) {
    return fail(409, { error: "This restaurant is not accepting online orders right now", code: "NOT_ACCEPTING" });
  }
  const till = await findBranchOpenSession(client, branchId as string);
  if (!till) {
    return fail(409, {
      error: "This restaurant is not accepting online orders right now (the till is closed)",
      code: "NOT_ACCEPTING",
    });
  }

  const type =
    input.fulfillment === "delivery"
      ? "delivery"
      : input.fulfillment === "dine_in"
        ? "dine_in"
        : "takeaway";
  // Price FIRST, while everything is still read-only: prepareOrder runs
  // the shared engine path and writes nothing, so a pricing failure
  // (item unavailable, bad variant) leaves no trace at all.
  const prepared = await prepareOrder(
    client,
    { lines: input.lines },
    type,
    { channel: "storefront" },
  );
  if (isFailure(prepared)) return prepared;
  if (
    settings.min_order_paisa > 0 &&
    prepared.bill.subtotalPaisa < settings.min_order_paisa
  ) {
    return fail(400, {
      error: `Minimum order is ${settings.min_order_paisa} paisa of items — your items total ${prepared.bill.subtotalPaisa} paisa`,
      code: "MIN_ORDER_NOT_MET",
      minOrderPaisa: settings.min_order_paisa,
      subtotalPaisa: prepared.bill.subtotalPaisa,
    });
  }

  // The ONE customer database (Guarantee #8): match by normalized phone
  // or create the record — the same rule the till's customer create uses
  // (a phone that exists is never duplicated).
  let customerId: string;
  const existing = await client.query(
    `SELECT id FROM customers
      WHERE phone_normalized = $1 AND merged_into_id IS NULL AND is_active = true`,
    [input.phoneNormalized],
  );
  if (existing.rows[0]) {
    customerId = existing.rows[0].id;
  } else {
    const created = await client.query(
      `INSERT INTO customers (tenant_id, name, phone, phone_normalized, address)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenantId, input.customerName, input.phoneRaw, input.phoneNormalized, input.address],
    );
    customerId = created.rows[0].id;
  }

  // created_by: the cashier whose open session carries the order (the
  // order lives on their drawer, like a waiter order). There is no
  // public "user" — inventing one would break every FK and report.
  const claims: SessionClaims = {
    userId: till.opened_by as string,
    tenantId,
    pinVerified: false,
    // Synthetic claims for order persistence only (audit columns) —
    // never an authenticated session, so no role.
    role: null,
  };
  const { detail } = await persistNewOrder(client, claims, {
    branchId: branchId as string,
    tillSessionId: till.id as string,
    type,
    tableId: table ? table.id : null,
    customerId,
    status: "open",
    deliveryAddress: input.fulfillment === "delivery" ? input.address : null,
    deliveryLat: input.fulfillment === "delivery" ? input.deliveryLat : null,
    deliveryLng: input.fulfillment === "delivery" ? input.deliveryLng : null,
    source: "online",
    onlineStatus: "pending",
    deferTickets: true,
    onlineNote: input.note,
    prepared,
  });
  return {
    orderId: detail.id as string,
    orderNumber: detail.order_number as number,
    grandTotalPaisa: detail.grand_total_paisa as number,
    deliveryFeePaisa: detail.delivery_fee_paisa as number,
    fulfillment: input.fulfillment,
  };
}

// ---------------------------------------------------------------------------
// Merchant acceptance — the other half of the flow. Accept creates the
// kitchen tickets NOW (through the same createTicketsForRound the till
// uses); reject is terminal and report-invisible.
// ---------------------------------------------------------------------------

export async function acceptOnlineOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
) {
  const res = await client.query("SELECT * FROM orders WHERE id = $1", [orderId]);
  const order = res.rows[0];
  if (!order) return fail(404, { error: "Order not found" });
  if (order.source !== "online") {
    return fail(400, { error: "Only online orders go through acceptance", code: "NOT_ONLINE" });
  }
  if (order.online_status !== "pending" || order.status !== "open") {
    return fail(409, {
      error: `This order is not awaiting acceptance (status ${order.status}, online ${order.online_status})`,
      code: "NOT_PENDING",
    });
  }
  await client.query(
    "UPDATE orders SET online_status = 'accepted', updated_at = now() WHERE id = $1",
    [orderId],
  );
  // THE moment the kitchen learns about this order — the same ticket
  // path as every other order (routing ladder, one ticket per station).
  const tickets = await createTicketsForRound(
    client,
    session.tenantId,
    { id: orderId, branch_id: order.branch_id },
    1,
  );
  await audit(client, session, "order.online_accept", "order", orderId, {
    order_number: order.order_number,
    tickets: tickets.length,
  });
  const detail = await fetchOrderDetail(client, orderId);
  return { order: detail, tickets };
}

export async function rejectOnlineOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  reason: string | null,
) {
  const res = await client.query("SELECT * FROM orders WHERE id = $1", [orderId]);
  const order = res.rows[0];
  if (!order) return fail(404, { error: "Order not found" });
  if (order.source !== "online") {
    return fail(400, { error: "Only online orders can be rejected here", code: "NOT_ONLINE" });
  }
  if (order.online_status !== "pending" || order.status !== "open") {
    return fail(409, {
      error: `This order is not awaiting acceptance (status ${order.status}, online ${order.online_status})`,
      code: "NOT_PENDING",
    });
  }
  await client.query(
    `UPDATE orders SET status = 'rejected', online_status = 'rejected',
            online_reject_reason = $2, updated_at = now()
      WHERE id = $1`,
    [orderId, reason],
  );
  // Belt and braces: a pending order has no tickets by construction,
  // but if any live ticket somehow exists it must not cook a refusal.
  await cancelLiveTickets(client, orderId);
  await audit(client, session, "order.online_reject", "order", orderId, {
    order_number: order.order_number,
    reason,
  });
  const detail = await fetchOrderDetail(client, orderId);
  return { order: detail };
}
