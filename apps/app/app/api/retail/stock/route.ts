import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  fetchLowStockThreshold,
  fetchStock,
  fetchStockSalesProfit,
} from "@/lib/retail-stock-store";
import { computeStockKpis } from "@/lib/retail-stock";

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
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const { stock, summary } = await withTenant(session.tenantId, async (client) => {
    const threshold = await fetchLowStockThreshold(client, session.tenantId);
    const stock = await fetchStock(client, undefined, threshold);
    const profit = await fetchStockSalesProfit(client);
    const kpis = computeStockKpis(stock, profit.gross_profit_estimate_paisa);
    return {
      stock,
      summary: {
        ...kpis,
        // Back-compat: the batch-cost total under its old name.
        stock_value_paisa: kpis.purchase_price_paisa,
        low_stock_threshold: threshold,
        total_sales_paisa: profit.total_sales_paisa,
        completed_bills: profit.completed_bills,
      },
    };
  });
  return NextResponse.json({ stock, summary });
}
