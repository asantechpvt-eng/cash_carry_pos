import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { priceToPaisa } from "@/lib/money";
import { fail, isFailure, sessionSummary } from "@/lib/till";

// GET /api/till/sessions — the signed-in cashier's open sessions
// (optionally narrowed to one branch via ?branchId=).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (branchId !== null && !isUuid(branchId)) {
    return badRequest("branchId is invalid");
  }
  const sessions = await withTenant(session.tenantId, async (client) => {
    const res = branchId
      ? await client.query(
          "SELECT * FROM till_sessions WHERE opened_by = $1 AND branch_id = $2 AND status = 'open' ORDER BY opened_at DESC",
          [session.userId, branchId],
        )
      : await client.query(
          "SELECT * FROM till_sessions WHERE opened_by = $1 AND status = 'open' ORDER BY opened_at DESC",
          [session.userId],
        );
    return res.rows;
  });
  return NextResponse.json({ sessions });
}

// POST /api/till/sessions — open a drawer session with an opening float.
// One open session per cashier per branch: a second attempt is a 409 that
// names the session already open (Guarantee #9 — no silent dead ends).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // A drawer session is a till role's to open (owner / supervisor /
  // cashier), gated exactly like payment: with a session of their own
  // any other staff role (waiter / kitchen / rider) would pass the
  // till routes' ownership checks, so the drawer itself is the gate.
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  // Audit v2 #19: the old code returned ONE technical message for
  // a missing float AND an invalid one ("openingFloat (rupees) or
  // openingFloatPaisa is required"), so a typed "abc" read as a
  // missing field. Missing, both-present and unparseable are now
  // three plain messages — the client additionally blocks a
  // non-numeric value locally (no POST) and confirms a Rs 0 float.
  const hasFloat =
    body.openingFloat !== undefined && body.openingFloat !== null;
  const hasFloatPaisa =
    body.openingFloatPaisa !== undefined && body.openingFloatPaisa !== null;
  if (!hasFloat && !hasFloatPaisa) {
    return badRequest(
      "An opening float is required — enter the cash in the drawer, e.g. 500",
    );
  }
  if (hasFloat && hasFloatPaisa) {
    return badRequest(
      "Send only one opening float — rupees or paisa, not both",
    );
  }
  const floatPaisa = priceToPaisa({
    price: body.openingFloat,
    pricePaisa: body.openingFloatPaisa,
  });
  if (floatPaisa === null) {
    return badRequest("Opening float must be a number — e.g. 500, not text");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [body.branchId],
    );
    if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });

    const existing = await client.query(
      "SELECT * FROM till_sessions WHERE opened_by = $1 AND branch_id = $2 AND status = 'open'",
      [session.userId, body.branchId],
    );
    if (existing.rowCount && existing.rowCount > 0) {
      return fail(409, {
        error: "You already have an open till session for this branch",
        code: "SESSION_ALREADY_OPEN",
        session: existing.rows[0],
      });
    }

    const res = await client.query(
      `INSERT INTO till_sessions (tenant_id, branch_id, opened_by, opening_float_paisa)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [session.tenantId, body.branchId, session.userId, floatPaisa],
    );
    const row = res.rows[0];
    await audit(client, session, "till.session.open", "till_session", row.id, {
      branch_id: body.branchId,
      opening_float_paisa: floatPaisa,
    });
    return { session: row, summary: await sessionSummary(client, row) };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json(result, { status: 201 });
}
