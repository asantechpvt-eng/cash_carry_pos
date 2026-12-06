import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, requireSession, unauthorized, requireFeature, requireRestaurantTenant } from "@/lib/api";

// GET /api/waiter/tables?branchId= — the waiter's floor plan: every
// active table of the branch with its live state. A table is "occupied"
// while it has an open/held dine-in order; the order's number, running
// total and bill-requested flag ride along so the grid is the truth at
// a glance (the board and the till read the same rows). ONLY unpaid
// orders join: a paid order never occupies its table — owner rule,
// Oct 24 2026 ("paid means free"). This supersedes the old
// kitchen-paper-mode widening where a paid-but-unserved order kept
// its table Occupied; the waiter marks food served from the order
// panel while the order is open, and a settled table is free for
// the next party at once.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "waiter");
  if (featureDenied) return featureDenied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (!isUuid(branchId)) return badRequest("branchId is required");

  const data = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [branchId],
    );
    if (branch.rowCount === 0) return null;

    // Paid, voided and cancelled orders never join: only an unpaid
    // (open/held) order keeps its table busy.
    const orderStatusClause = `o.status IN ('open', 'held')`;
    const rows = await client.query(
      `SELECT f.id AS floor_id, f.name AS floor_name,
              t.id AS table_id, t.name AS table_name, t.seats,
              o.id AS order_id, o.order_number, o.grand_total_paisa,
              o.bill_requested, o.status AS order_status, o.created_at AS order_created_at,
              (SELECT count(*)::int FROM order_items oi
                WHERE oi.order_id = o.id AND oi.is_voided = false) AS line_count
         FROM dining_tables t
         LEFT JOIN floors f ON f.id = t.floor_id
         LEFT JOIN orders o
           ON o.table_id = t.id AND o.type = 'dine_in'
          AND ${orderStatusClause}
        WHERE t.branch_id = $1 AND t.is_active = true
        ORDER BY f.sort_order NULLS LAST, f.name NULLS LAST,
                 t.sort_order, t.name, o.created_at`,
      [branchId],
    );

    interface TableState {
      id: string;
      name: string;
      seats: number;
      state: "free" | "occupied";
      orders: {
        id: string;
        order_number: number;
        grand_total_paisa: number;
        bill_requested: boolean;
        status: string;
        line_count: number;
        created_at: string;
      }[];
    }
    const floors = new Map<string, { id: string | null; name: string; tables: Map<string, TableState> }>();
    for (const r of rows.rows) {
      const floorKey = r.floor_id ?? "__none__";
      if (!floors.has(floorKey)) {
        floors.set(floorKey, {
          id: r.floor_id,
          name: r.floor_name ?? "No floor",
          tables: new Map(),
        });
      }
      const floor = floors.get(floorKey)!;
      if (!floor.tables.has(r.table_id)) {
        floor.tables.set(r.table_id, {
          id: r.table_id,
          name: r.table_name,
          seats: r.seats,
          state: "free",
          orders: [],
        });
      }
      const table = floor.tables.get(r.table_id)!;
      if (r.order_id) {
        table.state = "occupied";
        table.orders.push({
          id: r.order_id,
          order_number: r.order_number,
          grand_total_paisa: r.grand_total_paisa,
          bill_requested: r.bill_requested,
          status: r.order_status,
          line_count: r.line_count,
          created_at: r.order_created_at,
        });
      }
    }
    return {
      branchId,
      floors: [...floors.values()].map((f) => ({
        id: f.id,
        name: f.name,
        tables: [...f.tables.values()],
      })),
    };
  });
  if (!data) return badRequest("Branch not found");
  return NextResponse.json(data);
}
