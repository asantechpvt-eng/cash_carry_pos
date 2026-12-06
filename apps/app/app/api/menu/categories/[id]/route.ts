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
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";

const COLUMNS =
  "id, parent_id, name, is_active, sort_order, created_at, updated_at";

type Ctx = { params: Promise<{ id: string }> };

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  // Role gate (RBAC completion): menu writes are owner/supervisor
  // only; menu reads stay open for the till and waiter.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid category id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const name = optString(body.name);
    if (!name) return badRequest("name must be a non-empty string");
    fields.name = name;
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
  const touchesParent = body.parentId !== undefined;
  if (touchesParent && body.parentId !== null && !isUuid(body.parentId)) {
    return badRequest("parentId must be a category id or null");
  }
  if (touchesParent) fields.parent_id = body.parentId;
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const existing = await client.query(
        "SELECT id FROM menu_categories WHERE id = $1",
        [id],
      );
      if (existing.rowCount === 0) return { status: 404 } as const;

      if (touchesParent) {
        const parentId = body.parentId as string | null;
        if (parentId === id) {
          return { status: 400, error: "A category cannot be its own parent" } as const;
        }
        if (parentId) {
          const parent = await client.query(
            "SELECT parent_id FROM menu_categories WHERE id = $1",
            [parentId],
          );
          if (parent.rowCount === 0) {
            return { status: 400, error: "Parent category not found" } as const;
          }
          if (parent.rows[0].parent_id !== null) {
            return {
              status: 400,
              error: "Sub-categories can only sit under a top-level category",
            } as const;
          }
          const children = await client.query(
            "SELECT count(*)::int AS n FROM menu_categories WHERE parent_id = $1",
            [id],
          );
          if (children.rows[0].n > 0) {
            return {
              status: 400,
              error: "This category has sub-categories and cannot become one itself",
            } as const;
          }
        }
      }

      const { sets, values } = buildUpdate(fields);
      values.push(id);
      const res = await client.query(
        `UPDATE menu_categories SET ${sets.join(", ")}, updated_at = now()
         WHERE id = $${values.length} RETURNING ${COLUMNS}`,
        values,
      );
      await audit(client, session, "menu.category.update", "menu_category", id, fields);
      return { status: 200, row: res.rows[0] } as const;
    });
    if (result.status === 404) return notFound("Category not found");
    if (result.status === 400) return badRequest(result.error);
    return NextResponse.json({ category: result.row });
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
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid category id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM menu_categories WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "menu.category.delete", "menu_category", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Category not found");
  return NextResponse.json({ ok: true });
}
