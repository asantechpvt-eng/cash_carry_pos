import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  readJson,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import { isPoStatus, parsePoBody } from "@/lib/retail-purchase-orders";
import { createPo, fetchPoList } from "@/lib/retail-purchase-orders-store";
import { isIsoDate } from "@/lib/retail-date-filter";
import { pgErrorResponse } from "@/lib/pg-errors";

// Retail purchase orders (167, Phase 1 stock truth). A PO records
// what was ordered from a supplier BEFORE goods arrive; receiving
// one raises a GRN through the existing GRN machinery, so stock
// lands through exactly one path. Behind retail_catalog (035 gate
// first). FULL ACCESS for now (owner decision, Phase 1): no role
// gate — roles come later, separately; every write is audit-logged.

// GET /api/retail/purchase-orders?status=<draft|approved|ordered|partially_received|received|cancelled>&q=<po_no or supplier>&from=YYYY-MM-DD&to=YYYY-MM-DD
// (Dec 17, 2026 date filter: from/to are optional shift-date bounds
// on created_at — absent means All time, the old view.)
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, ["purchase", "stock_view"]);
  if (permDenied) return permDenied;
  const url = new URL(req.url);
  const statusParam = url.searchParams.get("status");
  const status = statusParam && isPoStatus(statusParam) ? statusParam : null;
  if (statusParam && !status) return badRequest("Unknown purchase order status");
  const q = url.searchParams.get("q")?.trim() || null;
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (
    (from !== null && !isIsoDate(from)) ||
    (to !== null && !isIsoDate(to)) ||
    (from !== null && to !== null && from > to)
  ) {
    return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }
  const pos = await withTenant(session.tenantId, (client) =>
    fetchPoList(client, { status, search: q, from, to }),
  );
  return NextResponse.json({ purchase_orders: pos });
}

// POST /api/retail/purchase-orders — create a DRAFT order:
//   { supplierName, supplierId?, branchId?, note?,
//     items: [{ productId, qty, costPaisa, batchNo?, expiryDate }] }
// expiryDate is OPTIONAL on every line (owner Dec 7, 2026); a
// given date must be today or later (same rule as a GRN —
// lib/retail-purchase-orders.parsePoBody enforces it).
// Creating a draft changes NO stock. The response carries the
// assigned per-tenant po_no ("PO-<n>").
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parsePoBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createPo(client, session, parsed),
    );
    if ("error" in outcome) return badRequest(outcome.error);
    return NextResponse.json({ purchase_order: outcome.po }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
