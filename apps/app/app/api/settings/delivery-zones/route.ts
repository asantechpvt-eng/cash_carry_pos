import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
  audit,
  badRequest,
  readJson,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import {
  DELIVERY_ZONE_COLS,
  parseDeliveryZoneBody,
} from "@/lib/delivery-zones";

// GET/POST /api/settings/delivery-zones (schema 028)
// Reads are operational — the till loads the active zones for its
// delivery panel — so they follow the service-charges read roles.
// Writes are settings: owner + PIN, like every other settings write.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (denied) return denied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${DELIVERY_ZONE_COLS} FROM delivery_zones ORDER BY sort_order, name`,
    );
    return res.rows;
  });
  return NextResponse.json({ deliveryZones: rows });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDeliveryZoneBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO delivery_zones
           (tenant_id, name, fee_paisa, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5) RETURNING ${DELIVERY_ZONE_COLS}`,
        [
          session.tenantId, parsed.name, parsed.fee_paisa,
          parsed.is_active, parsed.sort_order,
        ],
      );
      await audit(client, session, "settings.delivery_zone.create", "delivery_zone", res.rows[0].id, {
        name: parsed.name, fee_paisa: parsed.fee_paisa,
      });
      return res.rows[0];
    });
    return NextResponse.json({ deliveryZone: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
