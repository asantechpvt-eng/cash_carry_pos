import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optBool,
  optString,
} from "@/lib/api";
import { readJson } from "@/lib/api";
import { inventoryGate } from "@/lib/inventory-extras";
import { buildUpdate, pgErrorResponse } from "@/lib/pg-errors";
import { error } from "@/lib/api";
import {
  DUPLICATE_SUPPLIER_MESSAGE,
  isDuplicateSupplier,
  normalizeSupplierName,
} from "@/lib/retail-suppliers";

type Ctx = { params: Promise<{ id: string }> };
const COLS =
  "id, name, contact_name, phone, email, address, notes, is_active, created_at, updated_at";

// PUT /api/inventory/suppliers/[id] — edit fields, or deactivate /
// reactivate with { isActive }. There is deliberately no hard delete:
// a supplier with purchase orders keeps its history readable forever,
// and even an unreferenced supplier is only ever deactivated.
export async function PUT(req: Request, { params }: Ctx) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid supplier id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const fields: Record<string, unknown> = {};
  if (body.name !== undefined) {
    const v = optString(body.name, 120);
    if (!v) return badRequest("name must be a non-empty string");
    fields.name = v;
  }
  for (const [bodyKey, col] of [
    ["contactName", "contact_name"],
    ["phone", "phone"],
    ["email", "email"],
    ["address", "address"],
    ["notes", "notes"],
  ] as const) {
    if (body[bodyKey] !== undefined) {
      const v = optString(body[bodyKey], 500);
      if (v === undefined) return badRequest(`${bodyKey} must be a string`);
      fields[col] = v;
    }
  }
  if (body.isActive !== undefined) {
    const v = optBool(body.isActive);
    if (v === undefined) return badRequest("isActive must be a boolean");
    fields.is_active = v;
  }
  if (Object.keys(fields).length === 0) return badRequest("Nothing to update");
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      // (Dec 15 audit) Duplicate guard on edit too — the edited
      // supplier itself is excluded, so saving it unchanged works.
      if (fields.name !== undefined || fields.phone !== undefined) {
        const current = await client.query(
          "SELECT name, phone FROM suppliers WHERE id = $1",
          [id],
        );
        if (current.rowCount === 0) return null;
        const nextName = (fields.name as string | undefined) ?? current.rows[0].name;
        const nextPhone =
          (fields.phone as string | null | undefined) ?? current.rows[0].phone;
        const candidates = await client.query(
          `SELECT id, name, phone FROM suppliers
            WHERE is_active = true AND id <> $2
              AND lower(regexp_replace(trim(name), '\\s+', ' ', 'g')) = $1`,
          [normalizeSupplierName(nextName), id],
        );
        if (
          candidates.rows.some((row) =>
            isDuplicateSupplier(
              { name: nextName, phone: nextPhone },
              row as { name: string; phone: string | null },
            ),
          )
        ) {
          return { duplicate: true as const };
        }
      }
      const { sets, values } = buildUpdate(fields);
      values.push(id);
      const res = await client.query(
        `UPDATE suppliers SET ${sets.join(", ")}, updated_at = now()
          WHERE id = $${values.length} RETURNING ${COLS}`,
        values,
      );
      if (res.rowCount === 0) return null;
      await audit(client, session, "inventory.supplier.update", "supplier", id, fields);
      return res.rows[0];
    });
    if (!row) return notFound("Supplier not found");
    if ("duplicate" in row) return error(409, DUPLICATE_SUPPLIER_MESSAGE);
    return NextResponse.json({ supplier: row });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

// DELETE /api/inventory/suppliers/[id] — deactivate (same contract as
// ingredients: soft only, history kept).
export async function DELETE(_req: Request, { params }: Ctx) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid supplier id");
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE suppliers SET is_active = false, updated_at = now()
        WHERE id = $1 RETURNING ${COLS}`,
      [id],
    );
    if (res.rowCount === 0) return null;
    await audit(client, session, "inventory.supplier.deactivate", "supplier", id, {});
    return res.rows[0];
  });
  if (!row) return notFound("Supplier not found");
  return NextResponse.json({ supplier: row });
}
