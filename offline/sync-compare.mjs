// Same-data check (owner Dec 26, 2026): after a sync run the
// owner must SEE whether this computer and the live server hold
// the same data — products, prices, stock, sales, purchases,
// ledgers, everything — not just be told "finished". This
// module counts the same record groups on the local database
// that the live server counts for its tenant
// (apps/app/app/api/offline-sync/counts/route.ts — the group
// keys MUST stay equal; a test below pins them), and diffs the
// two sides. Counts plus money/quantity totals: equal counts
// with different totals still show as different, so a price
// that changed on one side only cannot hide behind a count.

export const SYNC_COMPARE_GROUPS = [
  { key: "products", label: "Products & Prices", count: "SELECT count(*)::bigint AS v FROM products", sum: "SELECT COALESCE(sum(retail_price_paisa), 0)::bigint AS v FROM products" },
  { key: "productUnits", label: "Product Units", count: "SELECT count(*)::bigint AS v FROM product_units", sum: null },
  { key: "barcodes", label: "Barcodes", count: "SELECT count(*)::bigint AS v FROM product_barcodes", sum: null },
  { key: "branchPrices", label: "Branch Prices", count: "SELECT count(*)::bigint AS v FROM retail_branch_prices", sum: null },
  { key: "stockBatches", label: "Stock", count: "SELECT count(*)::bigint AS v FROM stock_batches", sum: "SELECT COALESCE(sum(qty_on_hand), 0)::numeric AS v FROM stock_batches" },
  { key: "customers", label: "Customers", count: "SELECT count(*)::bigint AS v FROM customers", sum: null },
  { key: "suppliers", label: "Suppliers", count: "SELECT count(*)::bigint AS v FROM suppliers", sum: null },
  { key: "users", label: "Users & Permissions", count: "SELECT count(*)::bigint AS v FROM users", sum: null },
  { key: "sales", label: "Sales / Bills", count: "SELECT count(*)::bigint AS v FROM retail_sales WHERE status = 'completed'", sum: "SELECT COALESCE(sum(total_paisa), 0)::bigint AS v FROM retail_sales WHERE status = 'completed'" },
  { key: "saleItems", label: "Bill Lines", count: "SELECT count(*)::bigint AS v FROM retail_sale_items", sum: null },
  { key: "saleReturns", label: "Sale Returns", count: "SELECT count(*)::bigint AS v FROM retail_sale_returns", sum: null },
  { key: "grns", label: "Purchases / GRNs", count: "SELECT count(*)::bigint AS v FROM retail_grns", sum: null },
  { key: "purchaseReturns", label: "Purchase Returns", count: "SELECT count(*)::bigint AS v FROM retail_purchase_returns", sum: null },
  { key: "expenses", label: "Expenses", count: "SELECT count(*)::bigint AS v FROM expenses", sum: null },
  { key: "creditTransactions", label: "Customer Ledger Entries", count: "SELECT count(*)::bigint AS v FROM credit_transactions", sum: null },
  { key: "supplierTransactions", label: "Supplier Ledger Entries", count: "SELECT count(*)::bigint AS v FROM supplier_transactions", sum: null },
  { key: "cashCounts", label: "Day Close / Sessions", count: "SELECT count(*)::bigint AS v FROM retail_cash_counts", sum: null },
  { key: "heldReceipts", label: "Held Bills", count: "SELECT count(*)::bigint AS v FROM retail_held_receipts", sum: null },
];

/** Count every group on the LOCAL database. A group whose
 *  table is missing reports null (shown as "could not check"),
 *  never a fake zero. */
export async function computeLocalCounts(client) {
  const out = {};
  for (const g of SYNC_COMPARE_GROUPS) {
    const count = await client
      .query(g.count)
      .then((r) => Number(r.rows[0]?.v ?? 0))
      .catch(() => null);
    const sum = g.sum
      ? await client
          .query(g.sum)
          .then((r) => Number(r.rows[0]?.v ?? 0))
          .catch(() => null)
      : null;
    out[g.key] = { count, sum };
  }
  return out;
}

/** Ask the live server for its counts (device-token auth, the
 *  same credential as push/pull). Any failure returns null —
 *  the check is then reported as not run, never as "same". */
export async function fetchLiveCounts(base, deviceToken, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`${base}/api/offline-sync/counts`, {
      headers: { Authorization: `Bearer ${deviceToken}` },
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.ok === false || !body.groups) return null;
    return body.groups;
  } catch {
    return null;
  }
}

const SUM_TOLERANCE = 0.001;

function sumsDiffer(a, b) {
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) > SUM_TOLERANCE;
}

/** Diff the two sides group by group.
 *  status: "same" | "offline-more" (records on this computer
 *  that live does not have) | "live-more" (records on live
 *  this computer does not have) | "different" (same count,
 *  totals differ) | "unknown" (a side could not be counted). */
export function compareCounts(local, live) {
  const rows = SYNC_COMPARE_GROUPS.map((g) => {
    const l = local?.[g.key] ?? { count: null, sum: null };
    const r = live?.[g.key] ?? { count: null, sum: null };
    let status = "unknown";
    if (l.count != null && r.count != null) {
      if (l.count === r.count) {
        status = sumsDiffer(l.sum, r.sum) ? "different" : "same";
      } else if (l.count > r.count) {
        status = "offline-more";
      } else {
        status = "live-more";
      }
    }
    return {
      key: g.key,
      label: g.label,
      offline: l.count,
      live: r.count,
      offlineSum: l.sum,
      liveSum: r.sum,
      status,
    };
  });
  return {
    rows,
    // Fully same: every group checked and equal.
    same: rows.every((row) => row.status === "same"),
    // Something this computer has is missing (or priced
    // differently) on live — a Send Again can fix exactly this.
    missingOnLive: rows.some(
      (row) => row.status === "offline-more" || row.status === "different",
    ),
    // Live holds records this computer lacks — a pull (Sync
    // Now / Import All) brings them down.
    extraOnLive: rows.some((row) => row.status === "live-more"),
    checked: rows.some((row) => row.status !== "unknown"),
  };
}

export function buildCompareResult(local, live) {
  if (!local || !live) return null;
  const diff = compareCounts(local, live);
  if (!diff.checked) return null;
  return { at: new Date().toISOString(), ...diff };
}
