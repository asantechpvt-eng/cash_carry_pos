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
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";

const COLUMNS =
  "id, branch_id, name, is_default, is_active, sort_order, created_at, updated_at";

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/kds/stations/[id] — rename / re-default / activate a station.
export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid station id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = optString(body.name, 80);
    if (!name) return badRequest("name must be a non-empty string");
    fields.name = name;
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  if (body.isDefault !== undefined) {
    const v = optBool(body.isDefault);
    if (v === undefined) return badRequest("isDefault must be a boolean");
    fields.is_default = v;
  }
  if (body.sortOrder !== undefined) {
    const v = optInt(body.sortOrder, 0, -10000, 10000);
    if (v === null) return badRequest("sortOrder must be an integer");
    fields.sort_order = v;
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");

  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        "SELECT branch_id, is_active FROM kitchen_stations WHERE id = $1",
        [id],
      );
      if (existing.rowCount === 0) return null;
      if (fields.is_default === true) {
        await client.query(
          "UPDATE kitchen_stations SET is_default = false, updated_at = now() WHERE branch_id = $1 AND is_default = true AND id <> $2",
          [existing.rows[0].branch_id, id],
        );
      }
      const { sets, values } = buildUpdate(fields);
      values.push(id);
      const res = await client.query(
        `UPDATE kitchen_stations SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $${values.length} RETURNING ${COLUMNS}`,
        values,
      );
      await audit(client, session, "kds.station.update", "kitchen_station", id, fields);
      return res.rows[0];
    });
    if (!row) return notFound("Station not found");
    return NextResponse.json({ station: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE /api/kds/stations/[id] — deactivate (history keeps its name).
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid station id");
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE kitchen_stations SET is_active = false, is_default = false, updated_at = now()
        WHERE id = $1 RETURNING ${COLUMNS}`,
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "kds.station.deactivate", "kitchen_station", id);
    }
    return res.rows[0] ?? null;
  });
  if (!row) return notFound("Station not found");
  return NextResponse.json({ station: row });
}
