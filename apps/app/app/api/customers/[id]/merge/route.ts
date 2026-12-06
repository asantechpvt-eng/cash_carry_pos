import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { CUSTOMER_COLUMNS } from "@/lib/customers";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/customers/[id]/merge { intoId }
// The merge tool (Guarantee #8): this record (the duplicate) is folded
// into `intoId` (the survivor). Orders are re-pointed, the duplicate is
// soft-deleted with merged_into_id as the paper trail, and the survivor
// keeps its own phone (it owns the number from now on). Fully audited.
export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "customers");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Customer not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.intoId)) return badRequest("intoId is required");
  if (body.intoId === id) return badRequest("A customer cannot merge into itself");

  const result = await withTenant(session.tenantId, async (client) => {
    const loser = await client.query(
      "SELECT id, name, merged_into_id FROM customers WHERE id = $1",
      [id],
    );
    if (!loser.rows[0]) return { status: 404, err: "Customer not found" } as const;
    if (loser.rows[0].merged_into_id) {
      return { status: 400, err: "This record was already merged" } as const;
    }
    const winner = await client.query(
      "SELECT id, name, merged_into_id FROM customers WHERE id = $1",
      [body.intoId],
    );
    if (!winner.rows[0]) return { status: 404, err: "Target customer not found" } as const;
    if (winner.rows[0].merged_into_id) {
      return { status: 400, err: "The target record was itself merged — pick the surviving record" } as const;
    }

    const moved = await client.query(
      "UPDATE orders SET customer_id = $1, updated_at = now() WHERE customer_id = $2",
      [body.intoId, id],
    );
    await client.query(
      `UPDATE customers SET merged_into_id = $1, is_active = false, updated_at = now()
        WHERE id = $2`,
      [body.intoId, id],
    );
    await audit(client, session, "customer.merge", "customer", id, {
      into_id: body.intoId,
      into_name: winner.rows[0].name,
      loser_name: loser.rows[0].name,
      orders_moved: moved.rowCount ?? 0,
    });
    const full = await client.query(
      `SELECT ${CUSTOMER_COLUMNS} FROM customers c WHERE c.id = $1`,
      [body.intoId],
    );
    return {
      status: 200,
      customer: full.rows[0],
      ordersMoved: moved.rowCount ?? 0,
    } as const;
  });
  if (result.status !== 200) {
    return NextResponse.json({ error: result.err }, { status: result.status });
  }
  return NextResponse.json({
    customer: result.customer,
    orders_moved: result.ordersMoved,
  });
}
