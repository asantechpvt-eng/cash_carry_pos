import { NextResponse } from "next/server";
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
import { fetchBom, saveBom } from "@/lib/retail-assembly-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/products/[id]/bom (Candela C3, 171) — the bill of
// materials of one assembly product. Behind requireFeature
// ("retail_catalog") + the products module; owner/supervisor write.
//
//   GET -> { bom: [{ component_product_id, component_name,
//           component_sku, qty, stock_qty }] }
//   PUT -> { lines: [{ componentProductId, qty }] } replaces the
//           whole BOM (empty array clears it). The product must be
//           an active assembly product (400 otherwise).
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser"] as const;

type Ctx = { params: Promise<{ id: string }> };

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
  const bom = await withTenant(session.tenantId, async (client) => {
    const exists = await client.query("SELECT id FROM products WHERE id = $1", [id]);
    if (exists.rowCount === 0) return null;
    return fetchBom(client, id);
  });
  if (bom === null) return notFound("Product not found");
  return NextResponse.json({ bom });
}

export async function PUT(req: Request, { params }: Ctx) {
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
  if (!body || !Array.isArray(body.lines)) {
    return badRequest("lines must be an array of { componentProductId, qty }");
  }
  const lines = body.lines as { componentProductId?: unknown; qty?: unknown }[];
  for (const line of lines) {
    if (typeof line.componentProductId !== "string" || !isUuid(line.componentProductId)) {
      return badRequest("Every component must be a product id");
    }
    if (typeof line.qty !== "number") {
      return badRequest("Every component quantity must be a number");
    }
  }
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      saveBom(client, session.tenantId, id, lines as { componentProductId: string; qty: number }[]),
    );
    if (!outcome.ok) {
      if (outcome.status === 404) return notFound(outcome.error);
      return badRequest(outcome.error);
    }
    return NextResponse.json({ bom: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
