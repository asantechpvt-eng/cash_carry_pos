import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optInt,
  optString,
  readJson,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";
import { FLOOR_COLS } from "@/lib/floor-table-routes";

type Ctx = { params: Promise<{ id: string; floorId: string }> };

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id, floorId } = await params;
  if (!isUuid(id) || !isUuid(floorId)) return badRequest("Invalid id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const v = optString(body.name, 120);
    if (!v) return badRequest("name must be a non-empty string");
    fields.name = v;
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  if (body.sortOrder !== undefined) {
    const v = optInt(body.sortOrder, 0, -10000, 10000);
    if (v === null) return badRequest("sortOrder must be an integer");
    fields.sort_order = v;
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const { sets, values } = buildUpdate(fields);
      values.push(floorId, id);
      const res = await client.query(
        `UPDATE floors SET ${sets.join(", ")}, updated_at = now()
         WHERE id = $${values.length - 1} AND branch_id = $${values.length}
         RETURNING ${FLOOR_COLS}`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "settings.floor.update", "floor", floorId, fields);
      return res.rows[0];
    });
    if (!row) return notFound("Floor not found");
    return NextResponse.json({ floor: row });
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
  const { id, floorId } = await params;
  if (!isUuid(id) || !isUuid(floorId)) return badRequest("Invalid id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM floors WHERE id = $1 AND branch_id = $2 RETURNING id",
      [floorId, id],
    );
    if (res.rowCount) {
      await audit(client, session, "settings.floor.delete", "floor", floorId);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Floor not found");
  return NextResponse.json({ ok: true });
}
