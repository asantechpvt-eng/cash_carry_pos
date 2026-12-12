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
import { requirePermission } from "@/lib/retail-permissions";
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
//
// Item History (owner Dec 8, 2026): the same response also carries
// `batches` (on hand, FEFO order) and `receipts` (every posted GRN
// line for the item, with vendor + date + qty + cost) — the
// history view shows stock, vendor receipts and range totals from
// this one call; the date range is applied client-side, and the
// current stock stays point-in-time no matter the range. Both are
// scoped to the same branch as the movements (a branch cashier
// never sees another branch's batches or receipts).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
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
      // Item History (owner Dec 8, 2026 — "complete history"): the
      // batches on hand (FEFO order) and every GRN receipt line
      // for this item, with vendor + date + qty + cost — so the
      // history view can show stock, vendor receipts and totals
      // without another round trip. Both are all-time; the client
      // applies the (optional) date range to the figures. Both are
      // scoped to the same branch as the movements and the stock
      // figure (same clause for batches; the GRN leg's branch
      // rule — NULL branch counts as the Main Branch — for
      // receipts), so a branch cashier never sees another
      // branch's batches or receipts.
      const batches = await client.query(
        `SELECT id, batch_no, qty_on_hand, cost_paisa, expiry_date,
                mfg_date::text AS mfg_date,
                bin_code, markdown_percent, received_at
           FROM stock_batches
          WHERE product_id = $1 AND qty_on_hand > 0${clause ? clause.sql : ""}
          ORDER BY COALESCE(expiry_date, '9999-12-31'), created_at`,
        clause ? [productId, ...clause.params] : [productId],
      );
      const receipts = await client.query(
        `SELECT g.id AS grn_id, i.id AS grn_item_id, g.grn_no,
                g.supplier_id, g.supplier_name,
                COALESCE(g.posted_at, g.received_at, g.created_at) AS at,
                i.qty, i.cost_paisa, i.batch_no, i.expiry_date
           FROM retail_grn_items i
           JOIN retail_grns g ON g.id = i.grn_id
          WHERE g.status = 'posted' AND i.product_id = $1
            AND ($2::uuid IS NULL OR g.branch_id = $2 OR (g.branch_id IS NULL AND $2 = $3))
          ORDER BY at DESC`,
        [productId, branchId, mainBranchId],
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
        batches: batches.rows.map((b) => ({
          id: b.id,
          batch_no: b.batch_no,
          qty_on_hand: Number(b.qty_on_hand),
          cost_paisa: Number(b.cost_paisa),
          expiry_date: b.expiry_date,
          mfg_date: (b.mfg_date as string | null) ?? null,
          bin_code: b.bin_code,
          markdown_percent:
            b.markdown_percent === null ? null : Number(b.markdown_percent),
          received_at: b.received_at,
        })),
        receipts: receipts.rows.map((r) => ({
          grn_id: r.grn_id,
          grn_item_id: r.grn_item_id,
          grn_no: r.grn_no,
          supplier_id: r.supplier_id,
          supplier_name: r.supplier_name,
          at: r.at instanceof Date ? r.at.toISOString() : r.at,
          qty: Number(r.qty),
          cost_paisa: Number(r.cost_paisa),
          batch_no: r.batch_no,
          expiry_date: r.expiry_date,
        })),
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
