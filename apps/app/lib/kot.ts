// Kitchen ticket (KOT) routing + creation — the server side of the KDS.
//
// The NOSH failure this kills: a till order "sent to kitchen" that never
// appeared on any KDS. Here a ticket is not a notification — it is DATA,
// written in the same database transaction as the order itself. If the
// transaction commits, the tickets exist; the realtime event is only a
// doorbell on top (screens also poll + load via REST).
//
// Routing ladder — every live line lands on exactly one station:
//   1. category_stations row for (branch, line's category)
//   2. category_stations row for (branch, parent category) — sub-categories
//      inherit their parent's routing
//   3. the branch's default station (is_default)
//   4. the branch's first active station (sort order)
//   5. a "Main Kitchen" station created on the spot for the branch
// Steps 3–5 mean a branch with zero configuration still routes everything
// to one place instead of dropping it on the floor.
import type { PoolClient } from "pg";
import { notifyKdsNew } from "@/lib/notifications";
import { desiMenuFlagsInContext } from "@/lib/desi-menu-server";
import {
  normalizeKitchenMode,
  type KitchenMode,
} from "@/lib/kitchen-mode";

export interface KotTicketRow {
  id: string;
  order_id: string;
  branch_id: string;
  station_id: string;
  station_name: string;
  kot_round: number;
  status: string;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  /** Schema 050: 'user' | 'paper_mode' | null (pre-050 rows). */
  acknowledged_via: string | null;
  ready_at: string | null;
  served_at: string | null;
  created_at: string;
}

/** The tenant's kitchen handling mode (schema 050). No settings row —
 *  or any value other than the exact 'paper' — means "kds", the
 *  pre-050 behaviour. */
export async function fetchKitchenMode(
  client: PoolClient,
  tenantId: string,
): Promise<KitchenMode> {
  const res = await client.query<{ kitchen_mode: string | null }>(
    "SELECT kitchen_mode FROM tenant_settings WHERE tenant_id = $1",
    [tenantId],
  );
  return normalizeKitchenMode(res.rows[0]?.kitchen_mode);
}

/**
 * Paper mode (schema 050): acknowledge every outstanding "new" ticket
 * of the tenant in one sweep — the switch-on moment for a kitchen with
 * no screen, whose board is stuck on tickets nobody can acknowledge.
 * The tickets keep their honesty: acknowledged_by stays NULL and
 * acknowledged_via records that the SYSTEM did it ('paper_mode').
 * Returns how many tickets were swept.
 */
export async function autoAckOutstandingTickets(
  client: PoolClient,
  tenantId: string,
): Promise<number> {
  const res = await client.query(
    `UPDATE kot_tickets
        SET status = 'acknowledged', acknowledged_at = now(),
            acknowledged_via = 'paper_mode', updated_at = now()
      WHERE tenant_id = $1 AND status = 'new'`,
    [tenantId],
  );
  return res.rowCount ?? 0;
}

interface StationRow {
  id: string;
  name: string;
  is_default: boolean;
}

/** The branch's stations (active), creating the fallback station if the
 *  branch has none at all. Returns rows ordered default-first. */
export async function ensureStations(
  client: PoolClient,
  tenantId: string,
  branchId: string,
): Promise<StationRow[]> {
  const res = await client.query<StationRow>(
    `SELECT id, name, is_default FROM kitchen_stations
      WHERE branch_id = $1 AND is_active = true
      ORDER BY is_default DESC, sort_order, name`,
    [branchId],
  );
  if (res.rows.length > 0) return res.rows;
  const created = await client.query<StationRow>(
    `INSERT INTO kitchen_stations (tenant_id, branch_id, name, is_default, sort_order)
     VALUES ($1, $2, 'Main Kitchen', true, 0)
     RETURNING id, name, is_default`,
    [tenantId, branchId],
  );
  return created.rows;
}

/**
 * Create tickets for one KOT round of an order, in the caller's
 * transaction. Lines are the order's live (non-voided) order_items at the
 * given round (optionally restricted to specific line ids). One ticket is
 * created per station that receives lines. Returns the created tickets.
 */
export async function createTicketsForRound(
  client: PoolClient,
  tenantId: string,
  order: { id: string; branch_id: string },
  round: number,
  onlyLineIds?: string[],
  /** Offline sync (migration 086): stamp the round's tickets with
   *  the waiter_round op's clientRef, so a replayed round sync is
   *  recognised instead of appended twice. Online callers pass
   *  nothing — their tickets stay NULL, exactly as before. */
  opts?: { clientRef?: string },
): Promise<KotTicketRow[]> {
  const lines = await client.query<{
    id: string;
    qty: number;
    category_id: string | null;
  }>(
    `SELECT oi.id, oi.qty, mi.category_id
       FROM order_items oi
       LEFT JOIN menu_items mi ON mi.id = oi.item_id
      WHERE oi.order_id = $1 AND oi.kot_round = $2 AND oi.is_voided = false
        ${onlyLineIds ? "AND oi.id = ANY($3)" : ""}
      ORDER BY oi.sort_order, oi.created_at`,
    onlyLineIds ? [order.id, round, onlyLineIds] : [order.id, round],
  );
  if (lines.rows.length === 0) return [];

  // Category chain per line: own category, then its parent.
  const categoryIds = new Set<string>();
  for (const l of lines.rows) if (l.category_id) categoryIds.add(l.category_id);
  const parentByCategory = new Map<string, string | null>();
  if (categoryIds.size > 0) {
    const cats = await client.query<{ id: string; parent_id: string | null }>(
      "SELECT id, parent_id FROM menu_categories WHERE id = ANY($1)",
      [[...categoryIds]],
    );
    for (const c of cats.rows) parentByCategory.set(c.id, c.parent_id);
  }

  const stations = await ensureStations(client, tenantId, order.branch_id);
  const fallback =
    stations.find((s) => s.is_default) ?? stations[0];

  // (branch, category) -> station routing for this branch.
  const routing = new Map<string, string>();
  if (categoryIds.size > 0 || parentByCategory.size > 0) {
    const allCats = new Set<string>(categoryIds);
    for (const p of parentByCategory.values()) if (p) allCats.add(p);
    const routes = await client.query<{ category_id: string; station_id: string }>(
      `SELECT category_id, station_id FROM category_stations
        WHERE branch_id = $1 AND category_id = ANY($2)`,
      [order.branch_id, [...allCats]],
    );
    for (const r of routes.rows) routing.set(r.category_id, r.station_id);
  }
  const activeStationIds = new Set(stations.map((s) => s.id));

  const byStation = new Map<string, { id: string; qty: number }[]>();
  for (const line of lines.rows) {
    let stationId: string | undefined;
    if (line.category_id) {
      stationId = routing.get(line.category_id);
      if (!stationId) {
        const parentId = parentByCategory.get(line.category_id);
        if (parentId) stationId = routing.get(parentId);
      }
    }
    if (!stationId || !activeStationIds.has(stationId)) {
      stationId = fallback.id;
    }
    const bucket = byStation.get(stationId) ?? [];
    bucket.push({ id: line.id, qty: line.qty });
    byStation.set(stationId, bucket);
  }

  // Paper mode (schema 050): a kitchen with no screen can never
  // acknowledge, so tickets are acknowledged by the system at birth —
  // marked acknowledged_via='paper_mode' with acknowledged_by NULL
  // (never a fake kitchen user). KDS mode takes the original path,
  // untouched.
  const kitchenMode = await fetchKitchenMode(client, tenantId);

  const created: KotTicketRow[] = [];
  for (const [stationId, items] of byStation) {
    const ticket = await client.query<KotTicketRow>(
      opts?.clientRef
        ? `INSERT INTO kot_tickets (tenant_id, branch_id, order_id, station_id, kot_round, client_ref)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (order_id, station_id, kot_round) DO NOTHING
           RETURNING id, order_id, branch_id, station_id, kot_round, status,
                     acknowledged_by, acknowledged_at, acknowledged_via, ready_at, served_at, created_at,
                     (SELECT name FROM kitchen_stations WHERE id = $4) AS station_name`
        : `INSERT INTO kot_tickets (tenant_id, branch_id, order_id, station_id, kot_round)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (order_id, station_id, kot_round) DO NOTHING
           RETURNING id, order_id, branch_id, station_id, kot_round, status,
                     acknowledged_by, acknowledged_at, acknowledged_via, ready_at, served_at, created_at,
                     (SELECT name FROM kitchen_stations WHERE id = $4) AS station_name`,
      opts?.clientRef
        ? [tenantId, order.branch_id, order.id, stationId, round, opts.clientRef]
        : [tenantId, order.branch_id, order.id, stationId, round],
    );
    let row = ticket.rows[0];
    if (!row) continue; // an identical ticket already exists for this round
    if (kitchenMode === "paper") {
      const acked = await client.query<KotTicketRow>(
        `UPDATE kot_tickets
            SET status = 'acknowledged', acknowledged_at = now(),
                acknowledged_via = 'paper_mode', updated_at = now()
          WHERE id = $1
          RETURNING id, order_id, branch_id, station_id, kot_round, status,
                    acknowledged_by, acknowledged_at, acknowledged_via, ready_at, served_at, created_at,
                    (SELECT name FROM kitchen_stations WHERE id = station_id) AS station_name`,
        [row.id],
      );
      if (acked.rows[0]) row = acked.rows[0];
    }
    for (const item of items) {
      await client.query(
        `INSERT INTO kot_ticket_items (tenant_id, ticket_id, order_item_id, qty)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (ticket_id, order_item_id) DO NOTHING`,
        [tenantId, row.id, item.id, item.qty],
      );
    }
    created.push(row);
  }
  // Notification (kds_new): every round that actually produced
  // tickets lands in the kitchen role's bells in the same
  // transaction — a replay that created nothing notifies nobody.
  // Paper mode skips it: there is no kitchen screen to ring, and the
  // ticket is already acknowledged by the system.
  if (created.length > 0 && kitchenMode !== "paper") {
    const ord = await client.query<{ order_number: number }>(
      "SELECT order_number FROM orders WHERE id = $1",
      [order.id],
    );
    if (ord.rows[0]) {
      await notifyKdsNew(client, tenantId, {
        orderId: order.id,
        orderNumber: ord.rows[0].order_number,
        round,
        stationNames: created.map((t) => t.station_name),
      });
    }
  }
  return created;
}

/** Cancel every not-yet-served ticket of an order (void / cart rewrite). */
export async function cancelLiveTickets(
  client: PoolClient,
  orderId: string,
): Promise<number> {
  const res = await client.query(
    `UPDATE kot_tickets SET status = 'cancelled', updated_at = now()
      WHERE order_id = $1 AND status IN ('new', 'acknowledged', 'preparing')`,
    [orderId],
  );
  return res.rowCount ?? 0;
}

/** Tickets of one order, with station names and their line snapshots. */
export async function fetchOrderTickets(client: PoolClient, orderId: string) {
  const tickets = await client.query(
    `SELECT t.*, s.name AS station_name
       FROM kot_tickets t
       JOIN kitchen_stations s ON s.id = t.station_id
      WHERE t.order_id = $1
      ORDER BY t.kot_round, t.created_at`,
    [orderId],
  );
  if (tickets.rows.length === 0) return [];
  // Desi pack (043): only a desi tenant with desi_kitchen_sections on
  // gets each line's kitchen_section (from the live menu item — a
  // since-deleted item reads NULL = General). Everyone else runs the
  // original query and gets the original shape, byte for byte.
  const desi = await desiMenuFlagsInContext(client);
  const items = await client.query(
    desi.kitchenSections
      ? `SELECT ti.ticket_id, ti.order_item_id, ti.qty,
                oi.name_snapshot, oi.variant_name_snapshot, oi.addons, oi.kot_round,
                oi.unit_price_paisa,
                mi.kitchen_section
           FROM kot_ticket_items ti
           JOIN order_items oi ON oi.id = ti.order_item_id
           LEFT JOIN menu_items mi ON mi.id = oi.item_id
          WHERE ti.ticket_id = ANY($1)
          ORDER BY oi.sort_order, oi.created_at`
      : `SELECT ti.ticket_id, ti.order_item_id, ti.qty,
            oi.name_snapshot, oi.variant_name_snapshot, oi.addons, oi.kot_round,
            oi.unit_price_paisa
       FROM kot_ticket_items ti
       JOIN order_items oi ON oi.id = ti.order_item_id
      WHERE ti.ticket_id = ANY($1)
      ORDER BY oi.sort_order, oi.created_at`,
    [tickets.rows.map((t) => t.id)],
  );
  return tickets.rows.map((t) => ({
    ...t,
    items: items.rows.filter((i) => i.ticket_id === t.id),
  }));
}

/** One ticket with order context, line snapshots and staleness — the
 *  exact shape the KDS board renders. Staleness is computed against the
 *  tenant's kds_stale_minutes and only applies while food is outstanding. */
export async function fetchTicketDetail(client: PoolClient, ticketId: string) {
  const res = await client.query(
    `SELECT t.*, s.name AS station_name,
            o.order_number, o.token_no, o.type AS order_type, o.status AS order_status,
            o.trading_day, o.delivery_address, o.guests, o.order_context,
            dt.name AS table_name,
            -- Waiter attribution (owner order, Oct 24 2026):
            -- picked waiter first, else the creator when the
            -- creator is a waiter (text join: no uuid cast, so
            -- a malformed context value can never break the
            -- ticket read).
            COALESCE(wu.full_name,
                     CASE WHEN lower(cr.name) = 'waiter' THEN cu.full_name ELSE NULL END
            ) AS waiter_name,
            (SELECT kds_stale_minutes FROM tenant_settings ts WHERE ts.tenant_id = t.tenant_id) AS stale_minutes,
            EXTRACT(EPOCH FROM (now() - t.created_at))::int AS age_seconds,
            CASE WHEN t.status IN ('new', 'acknowledged', 'preparing')
                  AND t.created_at < now() - make_interval(mins =>
                        COALESCE((SELECT kds_stale_minutes FROM tenant_settings ts WHERE ts.tenant_id = t.tenant_id), 10))
                 THEN true ELSE false END AS stale
       FROM kot_tickets t
       JOIN kitchen_stations s ON s.id = t.station_id
       JOIN orders o ON o.id = t.order_id
       LEFT JOIN dining_tables dt ON dt.id = o.table_id
       LEFT JOIN users wu ON wu.id::text = (o.order_context->>'waiter_user_id')
       LEFT JOIN users cu ON cu.id = o.created_by
       LEFT JOIN roles cr ON cr.id = cu.role_id
      WHERE t.id = $1`,
    [ticketId],
  );
  const row = res.rows[0];
  if (!row) return null;
  // Desi pack (043): kitchen_section rides along only for a desi
  // tenant with desi_kitchen_sections on (see fetchOrderTickets).
  const desi = await desiMenuFlagsInContext(client);
  const items = await client.query(
    desi.kitchenSections
      ? `SELECT ti.order_item_id, ti.qty, oi.name_snapshot,
                oi.variant_name_snapshot, oi.addons, oi.kot_round,
                oi.unit_price_paisa, mi.kitchen_section
           FROM kot_ticket_items ti
           JOIN order_items oi ON oi.id = ti.order_item_id
           LEFT JOIN menu_items mi ON mi.id = oi.item_id
          WHERE ti.ticket_id = $1
          ORDER BY oi.sort_order, oi.created_at`
      : `SELECT ti.order_item_id, ti.qty, oi.name_snapshot,
            oi.variant_name_snapshot, oi.addons, oi.kot_round,
            oi.unit_price_paisa
       FROM kot_ticket_items ti
       JOIN order_items oi ON oi.id = ti.order_item_id
      WHERE ti.ticket_id = $1
      ORDER BY oi.sort_order, oi.created_at`,
    [ticketId],
  );
  return { ...row, items: items.rows };
}

/**
 * Many tickets with order context — the batch twin of
 * fetchTicketDetail (audit fix, Oct 2026 — M-1). The KDS board's
 * list route used to call fetchTicketDetail once per ticket (a
 * detail query + an items query + a desi-flags read, per ticket):
 * on the audit's staging fixtures limit=20 took ~78 s and the
 * default limit=200 never returned. This runs the SAME three reads
 * once for the whole set — one ticket query (id = ANY), one items
 * query, one flags read — and groups the items per ticket in
 * memory. The result is field-for-field fetchTicketDetail's shape,
 * in exactly the order the ids were passed in; an id with no row
 * is skipped, precisely like the loop skipped a null detail. The
 * single-ticket path (fetchTicketDetail) is untouched.
 */
export async function fetchTicketDetails(
  client: PoolClient,
  ticketIds: string[],
) {
  if (ticketIds.length === 0) return [];
  const res = await client.query(
    `SELECT t.*, s.name AS station_name,
            o.order_number, o.token_no, o.type AS order_type, o.status AS order_status,
            o.trading_day, o.delivery_address, o.guests, o.order_context,
            dt.name AS table_name,
            -- Waiter attribution (owner order, Oct 24 2026): same
            -- rule as fetchTicketDetail — picked waiter first,
            -- else the creator when the creator is a waiter.
            COALESCE(wu.full_name,
                     CASE WHEN lower(cr.name) = 'waiter' THEN cu.full_name ELSE NULL END
            ) AS waiter_name,
            (SELECT kds_stale_minutes FROM tenant_settings ts WHERE ts.tenant_id = t.tenant_id) AS stale_minutes,
            EXTRACT(EPOCH FROM (now() - t.created_at))::int AS age_seconds,
            CASE WHEN t.status IN ('new', 'acknowledged', 'preparing')
                  AND t.created_at < now() - make_interval(mins =>
                        COALESCE((SELECT kds_stale_minutes FROM tenant_settings ts WHERE ts.tenant_id = t.tenant_id), 10))
                 THEN true ELSE false END AS stale
       FROM kot_tickets t
       JOIN kitchen_stations s ON s.id = t.station_id
       JOIN orders o ON o.id = t.order_id
       LEFT JOIN dining_tables dt ON dt.id = o.table_id
       LEFT JOIN users wu ON wu.id::text = (o.order_context->>'waiter_user_id')
       LEFT JOIN users cu ON cu.id = o.created_by
       LEFT JOIN roles cr ON cr.id = cu.role_id
      WHERE t.id = ANY($1)`,
    [ticketIds],
  );
  const byId = new Map<string, Record<string, unknown>>(
    res.rows.map((r) => [r.id as string, r as Record<string, unknown>]),
  );
  // Desi pack (043): same rule as fetchTicketDetail — kitchen_section
  // rides along only for a desi tenant with desi_kitchen_sections on.
  const desi = await desiMenuFlagsInContext(client);
  const items = await client.query(
    desi.kitchenSections
      ? `SELECT ti.ticket_id, ti.order_item_id, ti.qty,
                oi.name_snapshot, oi.variant_name_snapshot, oi.addons, oi.kot_round,
                oi.unit_price_paisa,
                mi.kitchen_section
           FROM kot_ticket_items ti
           JOIN order_items oi ON oi.id = ti.order_item_id
           LEFT JOIN menu_items mi ON mi.id = oi.item_id
          WHERE ti.ticket_id = ANY($1)
          ORDER BY oi.sort_order, oi.created_at`
      : `SELECT ti.ticket_id, ti.order_item_id, ti.qty,
            oi.name_snapshot, oi.variant_name_snapshot, oi.addons, oi.kot_round,
            oi.unit_price_paisa
       FROM kot_ticket_items ti
       JOIN order_items oi ON oi.id = ti.order_item_id
      WHERE ti.ticket_id = ANY($1)
      ORDER BY oi.sort_order, oi.created_at`,
    [ticketIds],
  );
  // Group per ticket, preserving the (sort_order, created_at) order
  // the single query returned — filtering a sorted sequence keeps
  // each ticket's lines in the same relative order fetchTicketDetail
  // produced. The grouping key is stripped again so each item keeps
  // fetchTicketDetail's exact shape.
  const itemsByTicket = new Map<string, Record<string, unknown>[]>();
  for (const row of items.rows) {
    const { ticket_id, ...item } = row as Record<string, unknown> & {
      ticket_id: string;
    };
    const list = itemsByTicket.get(ticket_id) ?? [];
    list.push(item);
    itemsByTicket.set(ticket_id, list);
  }
  const out: Record<string, unknown>[] = [];
  for (const id of ticketIds) {
    const row = byId.get(id);
    if (row) out.push({ ...row, items: itemsByTicket.get(id) ?? [] });
  }
  return out;
}

export type TicketAction = "acknowledge" | "start" | "ready" | "serve";

export const TICKET_TRANSITIONS: Record<
  TicketAction,
  { from: string[]; to: string; stamp: string }
> = {
  acknowledge: { from: ["new"], to: "acknowledged", stamp: "acknowledged_at" },
  start: { from: ["acknowledged"], to: "preparing", stamp: "" },
  ready: { from: ["acknowledged", "preparing"], to: "ready", stamp: "ready_at" },
  serve: { from: ["ready"], to: "served", stamp: "served_at" },
};

export type KitchenState =
  | "not_sent"
  | "in_kitchen"
  | "ready"
  | "served"
  | "cancelled";

/** Roll a set of ticket statuses up into the board's one kitchen state. */
export function rollupKitchenState(
  tickets: { status: string; acknowledged_at?: unknown }[],
): { state: KitchenState; acknowledged: boolean } {
  const live = tickets.filter((t) => t.status !== "cancelled");
  if (live.length === 0) {
    return { state: tickets.length ? "cancelled" : "not_sent", acknowledged: false };
  }
  const acknowledged = live.some((t) => t.acknowledged_at != null || t.status !== "new");
  if (live.every((t) => t.status === "served")) return { state: "served", acknowledged };
  if (live.every((t) => t.status === "ready" || t.status === "served")) {
    return { state: "ready", acknowledged };
  }
  return { state: "in_kitchen", acknowledged };
}
