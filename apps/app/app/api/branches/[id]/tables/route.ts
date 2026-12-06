import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optInt,
  readJson,
  reqString,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";
import { TABLE_COLS, branchExists } from "@/lib/floor-table-routes";

type Ctx = { params: Promise<{ id: string }> };

// GET/POST /api/branches/:id/tables
export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid branch id");
  const result = await withTenant(session.tenantId, async (client) => {
    if (!(await branchExists(client, id))) return null;
    const res = await client.query(
      `SELECT ${TABLE_COLS} FROM dining_tables WHERE branch_id = $1 ORDER BY sort_order, name`,
      [id],
    );
    return res.rows;
  });
  if (!result) return notFound("Branch not found");
  return NextResponse.json({ tables: result });
}

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid branch id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 60);
  if (!name) return badRequest("Table name is required (e.g. \"T1\")");
  const seats = optInt(body.seats, 4, 1, 100);
  if (seats === null) return badRequest("seats must be 1-100");
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return badRequest("sortOrder must be an integer");
  const floorId = body.floorId ?? null;
  if (floorId !== null && !isUuid(floorId)) {
    return badRequest("floorId must be a floor id or null");
  }
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      if (!(await branchExists(client, id))) return "branch" as const;
      if (floorId) {
        const f = await client.query(
          "SELECT id FROM floors WHERE id = $1 AND branch_id = $2",
          [floorId, id],
        );
        if (f.rowCount === 0) return "floor" as const;
      }
      const res = await client.query(
        `INSERT INTO dining_tables (tenant_id, branch_id, floor_id, name, seats, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${TABLE_COLS}`,
        [session.tenantId, id, floorId, name, seats, optBool(body.isActive) ?? true, sortOrder],
      );
      await audit(client, session, "settings.table.create", "dining_table", res.rows[0].id, { name, branch_id: id });
      return res.rows[0];
    });
    if (row === "branch") return notFound("Branch not found");
    if (row === "floor") return badRequest("Floor not found in this branch");
    return NextResponse.json({ table: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
