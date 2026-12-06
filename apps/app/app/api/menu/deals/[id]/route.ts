import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseDealBody } from "@/lib/deal-payload";
import { fetchDealDetail, replaceDealItems } from "@/lib/deal-store";

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid deal id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDealBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const detail = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE deals SET name = $1, description = $2, price_paisa = $3,
           valid_from = $4, valid_to = $5, weekdays = $6, time_from = $7,
           time_to = $8, applies_to = $9, is_active = $10, sort_order = $11,
           updated_at = now() WHERE id = $12 RETURNING id`,
        [
          parsed.name,
          parsed.description,
          parsed.price_paisa,
          parsed.valid_from,
          parsed.valid_to,
          parsed.weekdays,
          parsed.time_from,
          parsed.time_to,
          parsed.applies_to,
          parsed.is_active,
          parsed.sort_order,
          id,
        ],
      );
      if (res.rowCount === 0) return null;
      await replaceDealItems(client, session.tenantId, id, parsed);
      await audit(client, session, "menu.deal.update", "deal", id, {
        name: parsed.name,
        price_paisa: parsed.price_paisa,
      });
      return fetchDealDetail(client, id);
    });
    if (!detail) return notFound("Deal not found");
    return NextResponse.json({ deal: detail });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid deal id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("DELETE FROM deals WHERE id = $1 RETURNING id", [id]);
    if (res.rowCount) {
      await audit(client, session, "menu.deal.delete", "deal", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Deal not found");
  return NextResponse.json({ ok: true });
}
