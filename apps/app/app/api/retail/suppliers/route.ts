import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import {
  DUPLICATE_SUPPLIER_MESSAGE,
  isDuplicateSupplier,
  normalizeSupplierName,
  parseSupplierCreate,
} from "@/lib/retail-suppliers";
import { error } from "@/lib/api";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/suppliers (Xona full-parity, Nov 2026) — the retail
// Suppliers directory over the ONE `suppliers` master table. Every
// route is behind requireFeature("retail_catalog"), whose check runs
// the business-type gate FIRST (035): a restaurant tenant gets a
// 403 here whatever its tenant_features rows say.
//
// Why a retail route instead of POST /api/inventory/suppliers:
// that route's create gate requires the "inventory" feature, which
// the business-type gate forces OFF for retail tenants — retail
// could read the list (suppliersReadGate carves retail out) but
// never add a supplier through it. This route is its retail twin:
// same table, same columns, same audit shape, owner/supervisor
// only (matching the inventory read gate for retail).
const ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "accountant", "cashier"] as const;

const COLS =
  "id, name, contact_name, phone, whatsapp, email, address, city, ntn, notes, is_active, created_at, updated_at";

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "suppliers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["supplier_payment", "purchase", "reports_view"]);
  if (permDenied) return permDenied;
  const includeInactive =
    new URL(req.url).searchParams.get("includeInactive") === "true";
  const suppliers = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `SELECT ${COLS} FROM suppliers
        ${includeInactive ? "" : "WHERE is_active = true"}
        ORDER BY is_active DESC, name`,
    );
    return res.rows;
  });
  return NextResponse.json({ suppliers });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "suppliers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseSupplierCreate(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const s = parsed.supplier;
  try {
    const supplier = await withTenant(session.tenantId, async (client) => {
      const candidates = await client.query(
        `SELECT id, name, phone, whatsapp FROM suppliers
          WHERE is_active = true
            AND lower(regexp_replace(trim(name), '\\s+', ' ', 'g')) = $1`,
        [normalizeSupplierName(s.name)],
      );
      if (
        candidates.rows.some((row) =>
          isDuplicateSupplier(s, row as { name: string; phone: string | null; whatsapp: string | null }),
        )
      ) {
        return { duplicate: true as const };
      }
      const res = await client.query(
        `INSERT INTO suppliers
           (tenant_id, name, contact_name, phone, whatsapp, email, address, city, ntn, notes, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${COLS}`,
        [
          session.tenantId,
          s.name,
          s.contactName,
          s.phone,
          s.whatsapp,
          s.email,
          s.address,
          s.city,
          s.ntn,
          s.notes,
          true,
        ],
      );
      await audit(client, session, "inventory.supplier.create", "supplier", res.rows[0].id, {
        name: s.name,
      });
      return res.rows[0];
    });
    if ("duplicate" in supplier) {
      return error(409, DUPLICATE_SUPPLIER_MESSAGE);
    }
    return NextResponse.json({ supplier }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
