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
  if (!isUuid(id)) return badRequest("Invalid reason id");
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
      values.push(id);
      const res = await client.query(
        `UPDATE discount_reasons SET ${sets.join(", ")}, updated_at = now()
         WHERE id = $${values.length}
         RETURNING id, name, is_active, sort_order, created_at, updated_at`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "menu.discount_reason.update", "discount_reason", id, fields);
      return res.rows[0];
    });
    if (!row) return notFound("Reason not found");
    return NextResponse.json({ reason: row });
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
  if (!isUuid(id)) return badRequest("Invalid reason id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM discount_reasons WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "menu.discount_reason.delete", "discount_reason", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Reason not found");
  return NextResponse.json({ ok: true });
}
