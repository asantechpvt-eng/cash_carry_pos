import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  createOpeningStock,
  fetchOpeningStockList,
} from "@/lib/retail-assembly-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// /api/retail/opening-stock (Candela C3, 171) — the dedicated
// opening-stock entry, separate from GRN. Behind requireFeature
// ("retail_catalog") + the stock module; owner/supervisor write.
//
//   GET  -> { openingStock: [{ id, reference, note, created_by_name,
//           created_at, line_count, total_qty, total_cost_paisa }] }
//   POST -> { lines: [{ productId, qty, costPaisa, batchNo?,
//           expiryDate? }], note?, locationId? } creates the entry
//           AND applies it to stock_batches in one transaction
//           (GRN merge rule: same product + batch + expiry sums).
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
  const openingStock = await withTenant(session.tenantId, (client) =>
    fetchOpeningStockList(client),
  );
  return NextResponse.json({ openingStock });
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
  if (!body || !Array.isArray(body.lines)) {
    return badRequest("lines must be an array of { productId, qty, costPaisa, batchNo?, expiryDate? }");
  }
  for (const line of body.lines as { productId?: unknown }[]) {
    if (typeof line.productId !== "string") {
      return badRequest("Every line needs a productId");
    }
  }
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createOpeningStock(client, session, {
        lines: body.lines as never,
        note: body.note,
        locationId: body.locationId,
      }),
    );
    if (!outcome.ok) return badRequest(outcome.error);
    return NextResponse.json({ openingStock: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
