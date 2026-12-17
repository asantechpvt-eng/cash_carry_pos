import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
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
import { assemble, fetchAssemblies } from "@/lib/retail-assembly-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/assembly (Candela C3, 171) — assemble a finished
// product from its bill of materials. Behind requireFeature
// ("retail_catalog") + the stock module; owner/supervisor write.
//
//   GET  -> { assemblies: [{ id, assembly_no, product_id,
//           product_name, product_sku, qty, unit_cost_paisa,
//           total_cost_paisa, status, note, created_by_name,
//           created_at, reversed_at }] }
//   POST -> { productId, qty, note?, locationId? } assembles one
//           batch: components are consumed FEFO, the finished
//           product is produced at the rolled-up cost. A short
//           component refuses the whole assembly (400).
const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"] as const;
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
  const assemblies = await withTenant(session.tenantId, (client) => fetchAssemblies(client));
  return NextResponse.json({ assemblies });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (typeof body.productId !== "string" || !isUuid(body.productId)) {
    return badRequest("productId must be a product id");
  }
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      assemble(client, session, {
        productId: body.productId as string,
        qty: body.qty,
        note: body.note,
        locationId: body.locationId,
      }),
    );
    if (!outcome.ok) {
      if (outcome.status === 404) return notFound(outcome.error);
      return badRequest(outcome.error);
    }
    return NextResponse.json({ assembly: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
