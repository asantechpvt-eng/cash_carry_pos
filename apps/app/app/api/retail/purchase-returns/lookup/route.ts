import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { lookupReturnProducts } from "@/lib/retail-returns-store";

// GET /api/retail/purchase-returns/lookup?code=|q=|id=&branch=
// (Dec 13, 2026 scan return) Scan/manual product lookup for the
// Purchase Return screen — same roles/permission as creating a
// return. code = exact barcode/SKU/alt/unit barcode; q = manual
// name/code search; id = pre-selected product. Unknown code is a
// plain 404 "Product not found".
const ROLES = ["owner", "supervisor", "purchaser", "stock_keeper", "cashier"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const sp = new URL(req.url).searchParams;
  const code = sp.get("code");
  const q = sp.get("q");
  const id = sp.get("id");
  const branch = sp.get("branch");
  if (id && !isUuid(id)) return badRequest("id must be a valid id");
  if (branch && branch !== "all" && !isUuid(branch)) return badRequest("branch must be a valid id");
  if (!code && !q && !id) return badRequest("Scan a product first");
  const outcome = await withTenant(session.tenantId, (client) =>
    lookupReturnProducts(client, session, {
      code,
      q,
      id,
      branchId: branch && branch !== "all" ? branch : null,
    }),
  );
  if ("error" in outcome) {
    return outcome.notFound ? notFound(outcome.error) : error(400, outcome.error);
  }
  return NextResponse.json(outcome);
}
