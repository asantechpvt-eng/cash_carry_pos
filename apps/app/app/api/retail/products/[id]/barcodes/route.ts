import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  addProductBarcode,
  deleteProductBarcode,
  fetchProductBarcodes,
} from "@/lib/retail-assembly-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/products/[id]/barcodes (Candela C3, 171) — the
// alternate barcodes of one product. Behind requireFeature
// ("retail_catalog") + the products module; owner/supervisor write.
//
//   GET    -> { barcodes: [{ id, barcode, label }] }
//   POST   -> { barcode, label? } adds one (201); a barcode already
//             used anywhere in the tenant is a 409 naming the owner
//   DELETE -> { id } removes one (the barcode string is never
//             referenced by a sale, so deletion is always safe)
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

type Ctx = { params: Promise<{ id: string }> };

async function productExists(client: PoolClient, id: string) {
  const res = await client.query("SELECT id FROM products WHERE id = $1", [id]);
  return (res.rowCount ?? 0) > 0;
}

export async function GET(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const barcodes = await withTenant(session.tenantId, async (client) => {
    if (!(await productExists(client, id))) return null;
    return fetchProductBarcodes(client, id);
  });
  if (barcodes === null) return notFound("Product not found");
  return NextResponse.json({ barcodes });
}

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      addProductBarcode(client, session.tenantId, id, body.barcode, body.label),
    );
    if (!outcome.ok) {
      if (outcome.status === 404) return notFound(outcome.error);
      if (outcome.status === 409) return error(409, outcome.error);
      return badRequest(outcome.error);
    }
    return NextResponse.json({ barcode: outcome.value }, { status: 201 });
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return error(409, "That barcode is already used on another product");
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function DELETE(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "products_manage");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const body = await readJson(req);
  if (!body || typeof body.id !== "string" || !isUuid(body.id)) {
    return badRequest("id is required");
  }
  const outcome = await withTenant(session.tenantId, (client) =>
    deleteProductBarcode(client, id, body.id as string),
  );
  if (!outcome.ok) {
    if (outcome.status === 404) return notFound(outcome.error);
    return badRequest(outcome.error);
  }
  return NextResponse.json({ ok: true });
}
