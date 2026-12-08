import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchProductMovement } from "@/lib/retail-stock-truth-store";
import { pgErrorResponse } from "@/lib/pg-errors";
import {
  branchBatchWhereClause,
  resolveBranchStockScope,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";

// GET /api/retail/stock/movement?product_id=<uuid>[&branch=<id|all>] —
// every stock movement for one product, newest first: GRN receipts
// (a PO receipt is labelled with its PO number), sales, voided sales
// (stock returned), adjustments, transfers in/out, purchase
// returns, karkhana use + production. Quantities are signed
// (+ in, − out). Behind retail_catalog. FULL ACCESS for now (owner
// decision, Phase 1): module gate via requireRetailModule (roles OFF today = full access).
//
// (Dec 8, 2026 — branch-wise stock) ?branch=<id|all> narrows the
// movements to one branch: a branch cashier sees only their own
// branch, head office sees all or one branch by request. The
// "Current stock" figure is scoped the same way, so it always
// matches the Stock screen's per-branch total. A NULL branch /
// location on a legacy row counts as the Main Branch (Branch 1).
// An unknown branch is a plain 400 ("Unknown branch").
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const url = new URL(req.url);
  const productId = url.searchParams.get("product_id");
  if (!productId || !isUuid(productId)) {
    return badRequest("product_id is required");
  }
  const parsedBranch = parseRetailBranchParam(url.searchParams.get("branch"));
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const meta = await fetchReportScopeMeta(
        client,
        session.tenantId,
        session.userId,
      );
      if (
        requestedBranchId !== null &&
        !meta.branches.some((b) => b.id === requestedBranchId)
      ) {
        return { error: "Unknown branch", status: 400 } as const;
      }
      const role = await sessionRole(session);
      const scoped = resolveReportScope({
        role,
        businessType: meta.businessType,
        userBranchId: meta.userBranchId,
        mainBranchId: meta.mainBranchId,
        userId: session.userId,
        requestedBranchId,
        requestedAll: url.searchParams.get("branch") === "all",
      });
      if ("error" in scoped) {
        return { error: scoped.error, status: 403 } as const;
      }
      const branchId = effectiveListBranchId({
        businessType: meta.businessType,
        scope: scoped.scope,
      });
      const product = await client.query(
        "SELECT id, name, sku, base_unit FROM products WHERE id = $1",
        [productId],
      );
      if (product.rowCount === 0) return null;
      // The Main Branch (oldest branch) is where legacy NULL-branch
      // rows belong — the movement legs map NULL to it.
      const mainRow = await client.query(
        "SELECT id FROM branches WHERE is_active = true ORDER BY created_at LIMIT 1",
      );
      const mainBranchId = (mainRow.rows[0]?.id as string | null) ?? null;
      const movements = await fetchProductMovement(client, productId, 100, {
        branchId,
        mainBranchId,
      });
      // Current stock (owner Dec 7, 2026) — the product's present
      // on-hand right now, scoped to the same branch, so the column
      // always matches the Stock screen's per-branch total.
      const stockScope = await resolveBranchStockScope(
        client,
        session.tenantId,
        branchId,
      );
      const clause =
        stockScope.scoped ? branchBatchWhereClause(stockScope, 2) : null;
      const stock = await client.query(
        `SELECT COALESCE(SUM(qty_on_hand), 0) AS stock FROM stock_batches
          WHERE product_id = $1${clause ? clause.sql : ""}`,
        clause ? [productId, ...clause.params] : [productId],
      );
      return {
        product: {
          ...product.rows[0],
          current_stock: Number(stock.rows[0]?.stock ?? 0),
        },
        movements,
        branch_filter: branchId ?? "all",
        all_branches: meta.branches
          .filter((b) => b.is_active)
          .map((b) => ({ id: b.id, name: b.name })),
      };
    });
    if (!data) return notFound("Product not found");
    if ("error" in data) {
      return NextResponse.json(
        { error: data.error },
        { status: data.status },
      );
    }
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
