// Delivery Board query (schema 028): the CURRENT trading day's
// delivery orders for the map + list — where each order is going, who
// is taking it, and what is still owed at the door.
//
// Pins come from orders.delivery_lat / delivery_lng, which only
// storefront orders carry: the storefront's mandatory-location rule
// (022 — the checkout refuses a delivery order without a pin, server
// 400 LOCATION_REQUIRED) guarantees them there. Till and waiter
// delivery orders have no customer device to capture a fix from, so
// they ride along in the list with NULL coordinates and a "No
// location" tag — never a faked pin.
//
// Totals come from the orders table's stored snapshots (the billing
// engine's figures), never recomputed here (Guarantee #2). The COD due
// uses the rider view's own rule: the full bill while the order is
// unpaid, 0 once the till has the money.
import type { PoolClient } from "pg";
import { currentTradingDay } from "@/lib/delivery";

export type BoardStatus = "open" | "assigned" | "picked_up" | "delivered";

export interface DeliveryBoardOrder {
  [key: string]: unknown;
  id: string;
  order_number: number;
  branch_id: string;
  status: string;
  source: string;
  grand_total_paisa: number;
  delivery_fee_paisa: number;
  delivery_address: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  delivery_zone_id: string | null;
  zone_name: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  rider_user_id: string | null;
  rider_name: string | null;
  assignment_status: string | null;
  board_status: BoardStatus;
  cod_due_paisa: number;
  created_at: string;
  paid_at: string | null;
}

export interface DeliveryBoardBranch {
  id: string;
  name: string;
  address: string | null;
  is_active: boolean;
}

export interface DeliveryBoardData {
  tradingDay: string;
  branches: DeliveryBoardBranch[];
  orders: DeliveryBoardOrder[];
}

/** The board's four dispatch states, from the LATEST assignment:
 *  delivered by the rider flow, out with the rider, assigned and
 *  waiting for pickup — or "open": no live assignment, so the order
 *  still needs dispatch attention (paid or not). */
function boardStatus(assignmentStatus: string | null): BoardStatus {
  if (assignmentStatus === "delivered") return "delivered";
  if (assignmentStatus === "picked_up") return "picked_up";
  if (assignmentStatus === "assigned") return "assigned";
  return "open";
}

export async function fetchDeliveryBoard(
  client: PoolClient,
  branchId: string | null,
): Promise<DeliveryBoardData> {
  const tradingDay = await currentTradingDay(client);

  const branchesRes = await client.query<DeliveryBoardBranch>(
    `SELECT id, name, address, is_active FROM branches
      ORDER BY is_active DESC, created_at, name`,
  );

  const res = await client.query(
    `SELECT o.id, o.order_number, o.branch_id, o.status, o.source,
            o.grand_total_paisa, o.delivery_fee_paisa, o.delivery_address,
            o.delivery_lat, o.delivery_lng, o.delivery_zone_id,
            z.name AS zone_name,
            c.name AS customer_name, c.phone AS customer_phone,
            COALESCE(a.rider_user_id, o.rider_user_id) AS rider_user_id,
            u.full_name AS rider_name,
            a.status AS assignment_status,
            o.created_at, o.paid_at
       FROM orders o
       LEFT JOIN delivery_zones z ON z.id = o.delivery_zone_id
       LEFT JOIN customers c ON c.id = o.customer_id
       LEFT JOIN LATERAL (
         SELECT rider_user_id, status FROM delivery_assignments
          WHERE order_id = o.id
          ORDER BY created_at DESC LIMIT 1
       ) a ON true
       LEFT JOIN users u ON u.id = COALESCE(a.rider_user_id, o.rider_user_id)
      WHERE o.type = 'delivery'
        AND o.trading_day = $1::date
        AND o.status NOT IN ('voided', 'refunded', 'rejected')
        AND o.online_status NOT IN ('pending', 'rejected')
        ${branchId ? "AND o.branch_id = $2" : ""}
      ORDER BY o.created_at DESC`,
    branchId ? [tradingDay, branchId] : [tradingDay],
  );

  const orders: DeliveryBoardOrder[] = res.rows.map((r) => {
    const row = r as Record<string, unknown>;
    const status = row.status as string;
    const assignmentStatus = (row.assignment_status as string | null) ?? null;
    return {
      ...row,
      board_status: boardStatus(assignmentStatus),
      assignment_status: assignmentStatus,
      // The rider view's COD rule (api/rider/orders): the full bill is
      // due at the door while the order is unpaid; 0 once paid.
      cod_due_paisa: status === "paid" ? 0 : (row.grand_total_paisa as number),
    } as DeliveryBoardOrder;
  });

  return { tradingDay, branches: branchesRes.rows, orders };
}
