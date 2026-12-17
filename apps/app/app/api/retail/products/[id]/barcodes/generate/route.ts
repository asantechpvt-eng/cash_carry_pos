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
import { requirePermissions } from "@/lib/retail-permissions";
import { generateProductBarcodes } from "@/lib/retail-assembly-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/retail/products/[id]/barcodes/generate (owner Dec 8,
// 2026 — multiple barcode generation, Candela parity): mint
// barcodes for one product and save them so printed labels scan
// immediately. Body { mode: "same" | "unique", count }.
// Owner/supervisor only, same gate as adding an alternate barcode.
const WRITE_ROLES = ["owner", "supervisor", "cashier", "stock_keeper", "purchaser", "salesman"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "products");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermissions(session, ["products_manage", "labels"]);
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid product id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      generateProductBarcodes(client, session.tenantId, id, body.mode, body.count),
    );
    if (!outcome.ok) {
      if (outcome.status === 404) return notFound(outcome.error);
      if (outcome.status === 409) return error(409, outcome.error);
      return badRequest(outcome.error);
    }
    return NextResponse.json(outcome.value, { status: 201 });
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return error(409, "A generated barcode clashed — try again");
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
