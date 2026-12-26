import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { matchesCategory } from "@/lib/retail-categories";
import {
  fetchLowStockThreshold,
  fetchStock,
  fetchStockMatchingIds,
  fetchStockPage,
  fetchStockQuantities,
  fetchStockSalesProfit,
  fetchSupplierProductIds,
} from "@/lib/retail-stock-store";
import {
  computeStockKpis,
  filterStockRows,
  parseRetailBranchParam,
  STOCK_FILTERS,
  type StockFilter,
} from "@/lib/retail-stock";
import { resolveBranchStockScope } from "@/lib/branch-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";

// GET /api/retail/stock — per-product stock summary for every product
// in the tenant's catalog (products with no batches appear with a
// total of 0): total qty from stock_batches, batch count, nearest
// expiry, stock value at batch cost, and the low-stock flag.
// Low stock = total qty <= the tenant's low-stock level (default 5
// base units — migration 140, editable in Retail Settings; tenants
// that never set one classify exactly as before). Gated on
// retail_catalog for consistency with the GRN routes (see the note
// there).
//
// (Dec 8, 2026 — branch-wise stock) ?branch=<id|all> narrows the
// rows to one branch's stock: a branch cashier sees only their own
// branch (their user row's branch), head office sees all branches
// or one branch by request. The KPIs (incl. the sales-profit KPI)
// are computed from the SAME narrowed rows, so a Branch 2 view
// never shows Branch 1 stock or profit. Response carries
// branch_filter + all_branches for the picker. An unknown branch is
// a plain 400 ("Unknown branch"), never a silent whole list.
//
// Summary — the 7 Xona Stock Management KPI cards, all computed from
// the same rows the table renders (lib/retail-stock.computeStockKpis),
// so a card and its filtered list always agree:
//   total_products         — catalog products (all rows, incl. 0-qty)
//   low_stock_count        — products at/below the tenant threshold
//   out_of_stock_count     — products with qty 0
//   expired_count          — products with an expired batch on hand
//   expired_batch_count    — expired batches on hand (all products)
//   purchase_price_paisa   — Σ qty × batch cost (what stock cost)
//   stock_retail_value_paisa — Σ qty × current retail price (what it
//                            would sell for)
//   total_sales_profit_paisa — all-time gross profit ESTIMATE for
//                            completed sales (total − Σ base_qty ×
//                            CURRENT product cost; 037 stores no
//                            sale-time cost snapshot — see
//                            lib/retail-dashboard)
// `stock_value_paisa` is kept as the batch-cost total (its old
// meaning) for existing readers; `purchase_price_paisa` is the same
// figure under the Xona card name.
const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"] as const;

export async function GET(req: Request) {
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
  // Stock Nimbus filter (owner Dec 7, 2026): the item + supplier
  // pickers on the Stock screen filter server-side, so the list the
  // screen renders is exactly the filtered set (status/department/
  // text search stay client-side, as before). No date range: stock
  // is a point-in-time snapshot; dates belong to Movement.
  // (speed-46810, owner Dec 8) Paged mode: q (name/SKU/barcode),
  // filter (the status tabs), department and limit/offset move
  // server-side too — the unpaged list is 22 MB / 10–18 s at
  // 46,810 products. The KPI cards still cover the item/supplier
  // filtered set (as before); the tab counts + total cover the
  // fully filtered set; `stock` is the page. Without limit the
  // full list loads exactly as before.
  const url = new URL(req.url);
  const productId = url.searchParams.get("product_id");
  if (productId !== null && !isUuid(productId)) {
    return badRequest("product_id must be a valid id");
  }
  const supplierId = url.searchParams.get("supplier_id");
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplier_id must be a valid id");
  }
  // Category filter (owner Dec 8, 2026): same rule as the
  // Products list — absent = all, "" = uncategorised, a name =
  // exact trimmed match. Applied server-side so the list (and the
  // KPI cards, computed from the same rows) is exactly the
  // filtered set, at 46,810 products too.
  const category = url.searchParams.get("category");
  if (category !== null && category.length > 120) {
    return badRequest("category must be at most 120 characters");
  }
  // Branch (Dec 8, 2026): ?branch=<id|all> narrows the rows to one
  // branch's stock — applied BEFORE the item/supplier filters above,
  // so the filters only ever narrow the branch's own rows.
  const parsedBranch = parseRetailBranchParam(url.searchParams.get("branch"));
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
  ) {
    return badRequest("Unknown branch");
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
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = effectiveListBranchId({
    businessType: meta.businessType,
    scope: scoped.scope,
  });
  const qParam = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const filterParam = (url.searchParams.get("filter") ?? "all") as StockFilter;
  if (!STOCK_FILTERS.some((f) => f.key === filterParam)) {
    return badRequest("filter must be one of: all, in_stock, low, out, expired");
  }
  const departmentParam = url.searchParams.get("department");
  if (
    departmentParam !== null &&
    departmentParam !== "all" &&
    departmentParam !== "general" &&
    !isUuid(departmentParam)
  ) {
    return badRequest("department must be 'all', 'general' or a valid id");
  }
  const limitRaw = url.searchParams.get("limit");
  const offsetRaw = url.searchParams.get("offset");
  let limit: number | undefined;
  if (limitRaw !== null) {
    limit = Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      return badRequest("limit must be a whole number between 1 and 500");
    }
  }
  let offset = 0;
  if (offsetRaw !== null) {
    offset = Number(offsetRaw);
    if (!Number.isInteger(offset) || offset < 0) {
      return badRequest("offset must be a whole number >= 0");
    }
  }
  const { stock, summary, total, filterCounts, ids } = await withTenant(session.tenantId, async (client) => {
    const threshold = await fetchLowStockThreshold(client, session.tenantId);
    const stockScope = await resolveBranchStockScope(
      client,
      session.tenantId,
      branchId,
    );
    if (url.searchParams.get("light") === "1") {
      const quantities = await fetchStockQuantities(client, stockScope);
      return {
        stock: quantities,
        summary: null,
        total: quantities.length,
        filterCounts: null,
      };
    }
    // (bulk select, owner Dec 9, 2026) ?ids=1 — every product id
    // matching the current filter set, for "Select all N
    // matching" on the Stock screen. Same branch scope + filters
    // as the paged list, ids only.
    if (url.searchParams.get("ids") === "1") {
      const supplierIds =
        supplierId !== null
          ? await fetchSupplierProductIds(client, supplierId)
          : null;
      const ids = await fetchStockMatchingIds(client, {
        tenantId: session.tenantId,
        threshold,
        scope: stockScope,
        productId,
        supplierProductIds: supplierIds,
        category,
        filter: filterParam,
        department: departmentParam,
        q: qParam,
      });
      return { stock: [], summary: null, total: ids.length, filterCounts: null, ids };
    }
    // (speed round 2, owner Dec 8 "Hr ak ak tab foran khulni chaye")
    // Paged mode in SQL: KPIs + tab counts + page computed in the
    // database instead of aggregating the whole catalog in JS on
    // every Stock open. Same sets, same figures (fetchStockPage).
    if (limit !== undefined) {
      const supplierIds =
        supplierId !== null
          ? await fetchSupplierProductIds(client, supplierId)
          : null;
      const paged = await fetchStockPage(client, {
        tenantId: session.tenantId,
        threshold,
        scope: stockScope,
        productId,
        supplierProductIds: supplierIds,
        category,
        filter: filterParam,
        department: departmentParam,
        q: qParam,
        limit,
        offset,
      });
      const profit = await fetchStockSalesProfit(client, branchId);
      return {
        stock: paged.stock,
        summary: {
          ...paged.kpis,
          total_sales_profit_paisa: profit.gross_profit_estimate_paisa,
          stock_value_paisa: paged.kpis.purchase_price_paisa,
          low_stock_threshold: threshold,
          total_sales_paisa: profit.total_sales_paisa,
          completed_bills: profit.completed_bills,
        },
        total: paged.total,
        filterCounts: paged.filterCounts,
      };
    }
    let stock = await fetchStock(client, undefined, threshold, stockScope);
    if (productId !== null) {
      stock = stock.filter((r) => r.product_id === productId);
    }
    if (supplierId !== null) {
      const ids = await fetchSupplierProductIds(client, supplierId);
      stock = stock.filter((r) => ids.has(r.product_id));
    }
    if (category !== null) {
      stock = stock.filter((r) => matchesCategory(r.category, category));
    }
    const profit = await fetchStockSalesProfit(client, branchId);
    // The KPI cards are computed from the same (filtered) rows the
    // table renders, so cards and list always agree — with no filter
    // params this is exactly the old unfiltered summary.
    const kpis = computeStockKpis(stock, profit.gross_profit_estimate_paisa);
    const summary = {
      ...kpis,
      // Back-compat: the batch-cost total under its old name.
      stock_value_paisa: kpis.purchase_price_paisa,
      low_stock_threshold: threshold,
      total_sales_paisa: profit.total_sales_paisa,
      completed_bills: profit.completed_bills,
    };
    // Status tab + department + text search (same rules the
    // screen applied client-side). The tab counts cover this
    // set, so the tab bar never disagrees with the list.
    let listed = filterStockRows(stock, filterParam, threshold);
    if (departmentParam !== null && departmentParam !== "all") {
      listed =
        departmentParam === "general"
          ? listed.filter((r) => r.department_id === null)
          : listed.filter((r) => r.department_id === departmentParam);
    }
    if (qParam) {
      listed = listed.filter(
        (r) =>
          r.name.toLowerCase().includes(qParam) ||
          r.sku.toLowerCase().includes(qParam) ||
          (r.barcode ?? "").toLowerCase().includes(qParam),
      );
    }
    const filterCounts = {} as Record<StockFilter, number>;
    for (const f of STOCK_FILTERS) {
      filterCounts[f.key] = filterStockRows(stock, f.key, threshold).length;
    }
    const total = listed.length;
    const page = limit === undefined ? listed : listed.slice(offset, offset + limit);
    return { stock: page, summary, total, filterCounts };
  });
  return NextResponse.json({
    stock,
    summary,
    total,
    filterCounts,
    ...(ids ? { ids } : {}),
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}
