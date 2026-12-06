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
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";

const COLUMNS =
  "id, parent_id, name, is_active, sort_order, created_at, updated_at";

// GET /api/menu/categories — full category tree data (flat, with parent_id);
// sub-categories are rows whose parent_id points at a top-level category.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${COLUMNS} FROM menu_categories ORDER BY sort_order, name`,
    );
    return res.rows;
  });
  return NextResponse.json({ categories: rows });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const name = reqString(body.name);
  if (!name) return badRequest("Category name is required");
  const parentId = body.parentId ?? null;
  if (parentId !== null && !isUuid(parentId)) {
    return badRequest("parentId must be a category id or null");
  }
  const isActive = optBool(body.isActive) ?? true;
  const sortOrder = optInt(body.sortOrder, 0, -10000, 10000);
  if (sortOrder === null) return badRequest("sortOrder must be an integer");

  try {
    const row = await withTenant(session.tenantId, async (client) => {
      if (parentId) {
        const parent = await client.query(
          "SELECT parent_id FROM menu_categories WHERE id = $1",
          [parentId],
        );
        if (parent.rowCount === 0) {
          return { ok: false, error: "Parent category not found" } as const;
        }
        if (parent.rows[0].parent_id !== null) {
          return {
            ok: false,
            error: "Sub-categories can only sit under a top-level category",
          } as const;
        }
      }
      const res = await client.query(
        `INSERT INTO menu_categories (tenant_id, parent_id, name, is_active, sort_order)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
        [session.tenantId, parentId, name, isActive, sortOrder],
      );
      await audit(client, session, "menu.category.create", "menu_category", res.rows[0].id, { name });
      return { ok: true, row: res.rows[0] } as const;
    });
    if (!row.ok) return badRequest(row.error);
    return NextResponse.json({ category: row.row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
