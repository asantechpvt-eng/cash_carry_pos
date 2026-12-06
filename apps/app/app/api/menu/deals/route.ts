import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseDealBody } from "@/lib/deal-payload";
import { fetchDealDetail, replaceDealItems } from "@/lib/deal-store";

// GET /api/menu/deals — deals with their component items.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const deals = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("SELECT id FROM deals ORDER BY sort_order, name");
    const out = [];
    for (const row of res.rows) out.push(await fetchDealDetail(client, row.id));
    return out;
  });
  return NextResponse.json({ deals });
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
  const parsed = parseDealBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const detail = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO deals (tenant_id, name, description, price_paisa, valid_from, valid_to,
                            weekdays, time_from, time_to, applies_to, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [
          session.tenantId,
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
        ],
      );
      const dealId = res.rows[0].id as string;
      await replaceDealItems(client, session.tenantId, dealId, parsed);
      await audit(client, session, "menu.deal.create", "deal", dealId, {
        name: parsed.name,
        price_paisa: parsed.price_paisa,
      });
      return fetchDealDetail(client, dealId);
    });
    return NextResponse.json({ deal: detail }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
