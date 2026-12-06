import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";

// GET /api/kds/routing?branchId= — every category with its station for the
// branch (null station = falls back to the parent's route, then the
// branch's default station).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (!branchId || !isUuid(branchId)) return badRequest("branchId is required");
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT c.id AS category_id, c.name AS category_name, c.parent_id,
              cs.station_id
         FROM menu_categories c
         LEFT JOIN category_stations cs
           ON cs.category_id = c.id AND cs.branch_id = $1
        ORDER BY c.sort_order, c.name`,
      [branchId],
    );
    return res.rows;
  });
  return NextResponse.json({ routing: rows });
}

// PUT /api/kds/routing { branchId, categoryId, stationId|null }
// Set (or clear, with null) the station a category routes to in a branch.
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "kds");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.categoryId)) return badRequest("categoryId is required");
  const stationId = body.stationId ?? null;
  if (stationId !== null && !isUuid(stationId)) {
    return badRequest("stationId must be a station id or null");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const category = await client.query(
      "SELECT id FROM menu_categories WHERE id = $1",
      [body.categoryId],
    );
    if (category.rowCount === 0) return { ok: false, error: "Category not found" } as const;
    if (stationId === null) {
      await client.query(
        "DELETE FROM category_stations WHERE branch_id = $1 AND category_id = $2",
        [body.branchId, body.categoryId],
      );
    } else {
      const station = await client.query(
        "SELECT id FROM kitchen_stations WHERE id = $1 AND branch_id = $2",
        [stationId, body.branchId],
      );
      if (station.rowCount === 0) {
        return { ok: false, error: "Station not found in this branch" } as const;
      }
      await client.query(
        `INSERT INTO category_stations (tenant_id, branch_id, category_id, station_id)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, branch_id, category_id)
         DO UPDATE SET station_id = EXCLUDED.station_id, updated_at = now()`,
        [session.tenantId, body.branchId, body.categoryId, stationId],
      );
    }
    await audit(client, session, "kds.routing.update", "menu_category", body.categoryId as string, {
      branch_id: body.branchId,
      station_id: stationId,
    });
    return { ok: true } as const;
  });
  if (!result.ok) return badRequest(result.error);
  return NextResponse.json({ ok: true });
}
