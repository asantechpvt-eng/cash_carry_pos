import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  optBool,
  optInt,
  readJson,
  reqString,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET/POST /api/menu/discount-reasons
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "SELECT id, name, is_active, sort_order, created_at, updated_at FROM discount_reasons ORDER BY sort_order, name",
    );
    return res.rows;
  });
  return NextResponse.json({ reasons: rows });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Reason name is required");
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return badRequest("sortOrder must be an integer");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO discount_reasons (tenant_id, name, is_active, sort_order)
         VALUES ($1,$2,$3,$4) RETURNING id, name, is_active, sort_order, created_at, updated_at`,
        [session.tenantId, name, optBool(body.isActive) ?? true, sortOrder],
      );
      await audit(client, session, "menu.discount_reason.create", "discount_reason", res.rows[0].id, { name });
      return res.rows[0];
    });
    return NextResponse.json({ reason: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
