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
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import {
  DELIVERY_ZONE_COLS,
  parseDeliveryZoneBody,
} from "@/lib/delivery-zones";

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/settings/delivery-zones/[id] — full edit, including the
// is_active toggle the Settings UI uses to deactivate / reactivate.
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid delivery zone id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDeliveryZoneBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE delivery_zones SET name = $1, fee_paisa = $2,
           is_active = $3, sort_order = $4, updated_at = now()
         WHERE id = $5 RETURNING ${DELIVERY_ZONE_COLS}`,
        [
          parsed.name, parsed.fee_paisa, parsed.is_active,
          parsed.sort_order, id,
        ],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "settings.delivery_zone.update", "delivery_zone", id, {
        name: parsed.name, fee_paisa: parsed.fee_paisa, is_active: parsed.is_active,
      });
      return res.rows[0];
    });
    if (!row) return notFound("Delivery zone not found");
    return NextResponse.json({ deliveryZone: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE is a SOFT deactivate, deliberately not the service-charges
// hard delete: orders carry delivery_zone_id as their area label, and
// hard-deleting the zone would blank that label on history (the FK is
// ON DELETE SET NULL). Deactivation keeps the record, drops the zone
// from the till's picker, and can be undone with a PUT.
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid delivery zone id");
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE delivery_zones SET is_active = false, updated_at = now()
        WHERE id = $1 RETURNING ${DELIVERY_ZONE_COLS}`,
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "settings.delivery_zone.deactivate", "delivery_zone", id);
    }
    return res.rows[0] ?? null;
  });
  if (!row) return notFound("Delivery zone not found");
  return NextResponse.json({ deliveryZone: row });
}
