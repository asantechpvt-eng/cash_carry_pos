import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireRole,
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
} from "@/lib/api";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };
const COLS = "id, name, type, is_active, is_credit, sort_order, created_at, updated_at";
const TYPES = ["cash", "card", "wallet", "bank", "other"];

export async function PUT(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid payment method id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const v = optString(body.name, 120);
    if (!v) return badRequest("name must be a non-empty string");
    fields.name = v;
  }
  if (body.type !== undefined) {
    if (!TYPES.includes(body.type as string)) {
      return badRequest(`type must be one of: ${TYPES.join(", ")}`);
    }
    fields.type = body.type;
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  if (body.isCredit !== undefined) {
    const v = optBool(body.isCredit);
    if (v === undefined) return badRequest("isCredit must be a boolean");
    fields.is_credit = v;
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
        `UPDATE payment_methods SET ${sets.join(", ")}, updated_at = now()
         WHERE id = $${values.length} RETURNING ${COLS}`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "settings.payment_method.update", "payment_method", id, fields);
      return res.rows[0];
    });
    if (!row) return notFound("Payment method not found");
    return NextResponse.json({ paymentMethod: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"], { pin: true });
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid payment method id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      "DELETE FROM payment_methods WHERE id = $1 RETURNING id",
      [id],
    );
    if (res.rowCount) {
      await audit(client, session, "settings.payment_method.delete", "payment_method", id);
    }
    return res.rowCount ?? 0;
  });
  if (!deleted) return notFound("Payment method not found");
  return NextResponse.json({ ok: true });
}
