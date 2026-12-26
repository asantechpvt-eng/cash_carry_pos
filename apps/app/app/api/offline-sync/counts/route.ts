import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { deviceAuthorized } from "../push/route";

// Offline POS same-data check (owner Dec 26, 2026): the owner
// could not tell whether offline and live actually held the
// same data — a sync run said "finished" while most records
// never arrived. This read-only endpoint returns this tenant's
// record counts and money/quantity totals for the exact groups
// the desktop worker counts on its own database
// (offline/sync-compare.mjs — the group keys MUST stay equal;
// a worker test pins them). The Sync popup then shows Offline
// vs Live side by side, so "same" is a checked fact, not a
// claim. Auth: same device token as push/pull. Never cached.

const NO_STORE = { "Cache-Control": "no-store" };

// key -> [count SQL, totals SQL|null]. Identifiers are fixed
// strings from this list only, never request input.
export const SYNC_COUNT_GROUPS: Record<string, { count: string; sum: string | null }> = {
  products: {
    count: "SELECT count(*)::bigint AS v FROM products WHERE tenant_id = $1",
    sum: "SELECT COALESCE(sum(retail_price_paisa), 0)::bigint AS v FROM products WHERE tenant_id = $1",
  },
  productUnits: {
    count: "SELECT count(*)::bigint AS v FROM product_units WHERE tenant_id = $1",
    sum: null,
  },
  barcodes: {
    count: "SELECT count(*)::bigint AS v FROM product_barcodes WHERE tenant_id = $1",
    sum: null,
  },
  branchPrices: {
    count: "SELECT count(*)::bigint AS v FROM retail_branch_prices WHERE tenant_id = $1",
    sum: null,
  },
  stockBatches: {
    count: "SELECT count(*)::bigint AS v FROM stock_batches WHERE tenant_id = $1",
    sum: "SELECT COALESCE(sum(qty_on_hand), 0)::numeric AS v FROM stock_batches WHERE tenant_id = $1",
  },
  customers: {
    count: "SELECT count(*)::bigint AS v FROM customers WHERE tenant_id = $1",
    sum: null,
  },
  suppliers: {
    count: "SELECT count(*)::bigint AS v FROM suppliers WHERE tenant_id = $1",
    sum: null,
  },
  users: {
    count: "SELECT count(*)::bigint AS v FROM users WHERE tenant_id = $1",
    sum: null,
  },
  sales: {
    count: "SELECT count(*)::bigint AS v FROM retail_sales WHERE tenant_id = $1 AND status = 'completed'",
    sum: "SELECT COALESCE(sum(total_paisa), 0)::bigint AS v FROM retail_sales WHERE tenant_id = $1 AND status = 'completed'",
  },
  saleItems: {
    count: "SELECT count(*)::bigint AS v FROM retail_sale_items WHERE tenant_id = $1",
    sum: null,
  },
  saleReturns: {
    count: "SELECT count(*)::bigint AS v FROM retail_sale_returns WHERE tenant_id = $1",
    sum: null,
  },
  grns: {
    count: "SELECT count(*)::bigint AS v FROM retail_grns WHERE tenant_id = $1",
    sum: null,
  },
  purchaseReturns: {
    count: "SELECT count(*)::bigint AS v FROM retail_purchase_returns WHERE tenant_id = $1",
    sum: null,
  },
  expenses: {
    count: "SELECT count(*)::bigint AS v FROM expenses WHERE tenant_id = $1",
    sum: null,
  },
  creditTransactions: {
    count: "SELECT count(*)::bigint AS v FROM credit_transactions WHERE tenant_id = $1",
    sum: null,
  },
  supplierTransactions: {
    count: "SELECT count(*)::bigint AS v FROM supplier_transactions WHERE tenant_id = $1",
    sum: null,
  },
  cashCounts: {
    count: "SELECT count(*)::bigint AS v FROM retail_cash_counts WHERE tenant_id = $1",
    sum: null,
  },
  heldReceipts: {
    count: "SELECT count(*)::bigint AS v FROM retail_held_receipts WHERE tenant_id = $1",
    sum: null,
  },
};

export async function GET(req: Request) {
  if (!(await deviceAuthorized(req))) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }
  const tenantId = process.env.OFFLINE_SYNC_TENANT_ID || "";
  if (!tenantId) {
    return NextResponse.json(
      { ok: false, error: "sync-not-configured-on-server" },
      { status: 503, headers: NO_STORE },
    );
  }
  const groups = await withTenant(tenantId, async (client) => {
    const out: Record<string, { count: number | null; sum: number | null }> = {};
    for (const [key, spec] of Object.entries(SYNC_COUNT_GROUPS)) {
      // One missing table on an older tenant database must not
      // fail the whole check — that group reports null and the
      // popup shows it as "could not check".
      const count = await client
        .query(spec.count, [tenantId])
        .then((r) => Number(r.rows[0]?.v ?? 0))
        .catch(() => null);
      const sum = spec.sum
        ? await client
            .query(spec.sum, [tenantId])
            .then((r) => Number(r.rows[0]?.v ?? 0))
            .catch(() => null)
        : null;
      out[key] = { count, sum };
    }
    return out;
  });
  return NextResponse.json(
    { ok: true, at: new Date().toISOString(), groups },
    { headers: NO_STORE },
  );
}
