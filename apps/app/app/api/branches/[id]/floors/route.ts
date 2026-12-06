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
import { FLOOR_COLS, branchExists } from "@/lib/floor-table-routes";

type Ctx = { params: Promise<{ id: string }> };

// GET/POST /api/branches/:id/floors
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
      `SELECT ${FLOOR_COLS} FROM floors WHERE branch_id = $1 ORDER BY sort_order, name`,
      [id],
    );
    return res.rows;
  });
  if (!result) return notFound("Branch not found");
  return NextResponse.json({ floors: result });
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
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Floor name is required");
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return badRequest("sortOrder must be an integer");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      if (!(await branchExists(client, id))) return null;
      const res = await client.query(
        `INSERT INTO floors (tenant_id, branch_id, name, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5) RETURNING ${FLOOR_COLS}`,
        [session.tenantId, id, name, optBool(body.isActive) ?? true, sortOrder],
      );
      await audit(client, session, "settings.floor.create", "floor", res.rows[0].id, { name, branch_id: id });
      return res.rows[0];
    });
    if (!row) return notFound("Branch not found");
    return NextResponse.json({ floor: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
