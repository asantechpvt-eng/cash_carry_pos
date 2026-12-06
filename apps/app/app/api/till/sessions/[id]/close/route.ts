import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { priceToPaisa } from "@/lib/money";
import { fail, isFailure, sessionSummary } from "@/lib/till";

// POST /api/till/sessions/[id]/close — blind-count close.
// Expected cash = opening float + cash applied on PAID orders of this
// session (refunded orders have already left 'paid', so their cash is out
// of the figure). The variance is recorded, and a mismatch NEVER blocks
// the close — the drawer must always be able to close (Guarantee #9).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Session not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const blindPaisa = priceToPaisa({
    price: body.blindCount,
    pricePaisa: body.blindCountPaisa,
  });
  if (blindPaisa === null) {
    return badRequest("blindCount (rupees) or blindCountPaisa is required");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("SELECT * FROM till_sessions WHERE id = $1", [id]);
    const row = res.rows[0];
    if (!row) return fail(404, { error: "Session not found" });
    if (row.opened_by !== session.userId) {
      return fail(403, { error: "Only the cashier who opened this session can close it" });
    }
    if (row.status !== "open") {
      return fail(400, { error: "This till session is already closed" });
    }
    const summary = await sessionSummary(client, row);
    const expected = summary.expected_paisa;
    const variance = blindPaisa - expected;
    const closed = await client.query(
      `UPDATE till_sessions
          SET status = 'closed', expected_paisa = $2, blind_count_paisa = $3,
              variance_paisa = $4, closed_at = now(), closed_by = $5, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [id, expected, blindPaisa, variance, session.userId],
    );
    await audit(client, session, "till.session.close", "till_session", id, {
      expected_paisa: expected,
      blind_count_paisa: blindPaisa,
      variance_paisa: variance,
      paid_orders: summary.paid_orders,
    });
    return { session: closed.rows[0], summary };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result);
}
