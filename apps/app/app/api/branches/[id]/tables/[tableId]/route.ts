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
import { TABLE_COLS } from "@/lib/floor-table-routes";

type Ctx = { params: Promise<{ id: string; tableId: string }> };

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id, tableId } = await params;
  if (!isUuid(id) || !isUuid(tableId)) return badRequest("Invalid id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const v = optString(body.name, 60);
    if (!v) return badRequest("name must be a non-empty string");
    fields.name = v;
  }
  if (body.seats !== undefined) {
    const v = optInt(body.seats, 4, 1, 100);
    if (v === null) return badRequest("seats must be 1-100");
    fields.seats = v;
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
  const touchesFloor = body.floorId !== undefined;
  if (touchesFloor) {
    if (body.floorId !== null && !isUuid(body.floorId)) {
      return badRequest("floorId must be a floor id or null");
    }
    fields.floor_id = body.floorId;
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      if (touchesFloor && body.floorId) {
        const f = await client.query(
          "SELECT id FROM floors WHERE id = $1 AND branch_id = $2",
          [body.floorId, id],
        );
        if (f.rowCount === 0) return "floor" as const;
      }
      const { sets, values } = buildUpdate(fields);
      values.push(tableId, id);
      const res = await client.query(
        `UPDATE dining_tables SET ${sets.join(", ")}, updated_at = now()
         WHERE id = $${values.length - 1} AND branch_id = $${values.length}
         RETURNING ${TABLE_COLS}`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "settings.table.update", "dining_table", tableId, fields);
      return res.rows[0];
    });
    if (row === "floor") return badRequest("Floor not found in this branch");
    if (!row) return notFound("Table not found");
    return NextResponse.json({ table: row });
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
  const { id, tableId } = await params;
  if (!isUuid(id) || !isUuid(tableId)) return badRequest("Invalid id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM dining_tables WHERE id = $1 AND branch_id = $2 RETURNING id",
      [tableId, id],
    );
    if (res.rowCount) {
      await audit(client, session, "settings.table.delete", "dining_table", tableId);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Table not found");
  return NextResponse.json({ ok: true });
}
