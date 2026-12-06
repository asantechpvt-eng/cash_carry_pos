import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  optBool,
  optString,
  readJson,
  reqString,
} from "@/lib/api";
import {
  inventoryGate,
  supplierCreateGate,
  suppliersReadGate,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

const COLS =
  "id, name, contact_name, phone, email, address, notes, is_active, created_at, updated_at";

// GET /api/inventory/suppliers[?includeInactive=true] — who stock is
// bought from. Suppliers are deactivated, never deleted: purchase
// orders reference them forever. The LIST read is the one shared
// read in the inventory family (suppliersReadGate): the retail GRN
// wizard reads it too. Writes below stay on the full inventoryGate.
export async function GET(req: Request) {
  const { session, denied } = await suppliersReadGate();
  if (denied) return denied;
  const includeInactive =
    new URL(req.url).searchParams.get("includeInactive") === "true";
  const rows = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${COLS} FROM suppliers
        ${includeInactive ? "" : "WHERE is_active = true"}
        ORDER BY is_active DESC, name`,
    );
    return res.rows;
  });
  return NextResponse.json({ suppliers: rows });
}

// POST /api/inventory/suppliers — add a supplier. CREATE is open
// to the purchaser as well (supplierCreateGate — the inline
// "+ New supplier…" in the purchase forms); reads/edits/deletes
// keep the owner/supervisor inventoryGate.
export async function POST(req: Request) {
  const { session, denied } = await supplierCreateGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const name = reqString(body.name, 120);
  if (!name) return badRequest("Supplier name is required");
  const fields: Record<string, unknown> = {};
  for (const [bodyKey, col] of [
    ["contactName", "contact_name"],
    ["phone", "phone"],
    ["email", "email"],
    ["address", "address"],
    ["notes", "notes"],
  ] as const) {
    const v = optString(body[bodyKey], 500);
    if (v === undefined) return badRequest(`${bodyKey} must be a string`);
    fields[col] = v;
  }
  try {
    const row = await withTenant(session.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO suppliers
           (tenant_id, name, contact_name, phone, email, address, notes, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${COLS}`,
        [
          session.tenantId, name, fields.contact_name, fields.phone,
          fields.email, fields.address, fields.notes,
          optBool(body.isActive) ?? true,
        ],
      );
      await audit(client, session, "inventory.supplier.create", "supplier", res.rows[0].id, { name });
      return res.rows[0];
    });
    return NextResponse.json({ supplier: row }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
