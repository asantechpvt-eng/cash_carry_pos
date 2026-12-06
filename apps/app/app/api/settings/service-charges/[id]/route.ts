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
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { parseServiceChargeBody } from "@/lib/charge-payload";

type Ctx = { params: Promise<{ id: string }> };
const COLS = `id, name, charge_type, value_percent, value_paisa, applies_to,
  is_active, sort_order, created_at, updated_at`;

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid service charge id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseServiceChargeBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `UPDATE service_charges SET name = $1, charge_type = $2,
           value_percent = $3, value_paisa = $4, applies_to = $5,
           is_active = $6, sort_order = $7, updated_at = now()
         WHERE id = $8 RETURNING ${COLS}`,
        [
          parsed.name, parsed.charge_type, parsed.value_percent,
          parsed.value_paisa, parsed.applies_to, parsed.is_active,
          parsed.sort_order, id,
        ],
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "settings.service_charge.update", "service_charge", id, {
        name: parsed.name,
      });
      return res.rows[0];
    });
    if (!row) return notFound("Service charge not found");
    return NextResponse.json({ serviceCharge: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid service charge id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM service_charges WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "settings.service_charge.delete", "service_charge", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Service charge not found");
  return NextResponse.json({ ok: true });
}
