import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optBool,
  optInt,
  readJson,
  reqString,
  requireSession,
  unauthorized,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";

const COLUMNS =
  "id, branch_id, name, is_default, is_active, sort_order, created_at, updated_at";

// GET /api/kds/stations?branchId= — kitchen stations of a branch (or all).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = branchId
      ? await client.query(
          `SELECT ${COLUMNS} FROM kitchen_stations WHERE branch_id = $1 ORDER BY sort_order, name`,
          [branchId],
        )
      : await client.query(
          `SELECT ${COLUMNS} FROM kitchen_stations ORDER BY branch_id, sort_order, name`,
        );
    return res.rows;
  });
  return NextResponse.json({ stations: rows });
}

// POST /api/kds/stations — create a station. isDefault unsets the branch's
// previous default in the same transaction (one default per branch).
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const name = reqString(body.name, 80);
  if (!name) return badRequest("Station name is required");
  const isDefault = optBool(body.isDefault) ?? false;
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return badRequest("sortOrder must be an integer");

  const row = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [body.branchId],
    );
    if (branch.rowCount === 0) return null;
    if (isDefault) {
      await client.query(
        "UPDATE kitchen_stations SET is_default = false, updated_at = now() WHERE branch_id = $1 AND is_default = true",
        [body.branchId],
      );
    }
    const res = await client.query(
      `INSERT INTO kitchen_stations (tenant_id, branch_id, name, is_default, sort_order)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      [session.tenantId, body.branchId, name, isDefault, sortOrder],
    );
    await audit(client, session, "kds.station.create", "kitchen_station", res.rows[0].id, {
      name,
      branch_id: body.branchId,
    });
    return res.rows[0];
  });
  if (!row) return badRequest("Branch not found");
  return NextResponse.json({ station: row }, { status: 201 });
}
