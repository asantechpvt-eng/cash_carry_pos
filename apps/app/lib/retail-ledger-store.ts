// DB access for the retail Customer Ledger page (Xona parity
// Phase 4). The Customer Ledger is a VIEW over the credit ledger
// (039) — it reads credit_transactions and never writes. The
// all-time figures come from lib/retail-credit-store.ts
// (fetchCreditCustomers: outstanding = signed SUM, FIFO aging,
// limits); this module only adds the per-customer ACTIVITY inside
// a date range, so the page's Sales / Manual Pending / Manual Paid
// cards can be filtered while Remaining Balance stays all-time and
// reconciles exactly with the Credit Ledger.
import type { PoolClient } from "pg";
import type { RangeBounds } from "@/lib/retail-ledgers";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface CustomerLedgerActivity {
  salesPaisa: number;
  manualPaisa: number;
  paidPaisa: number;
}

/** Per-customer activity inside the bounds (null bounds = all
 *  time). Payments are reported as a positive "paid" figure; the
 *  caller adds them to the all-time summary from
 *  fetchCreditCustomers. Customers with no activity in the range
 *  are absent from the map — treat as all-zero. */
export async function fetchCustomerLedgerActivity(
  client: PoolClient,
  bounds: RangeBounds | null,
  branchId: string | null = null,
): Promise<Map<string, CustomerLedgerActivity>> {
  const byCustomer = new Map<string, CustomerLedgerActivity>();
  const params: unknown[] = [branchId];
  let where = "";
  if (bounds) {
    params.push(bounds.from.toISOString(), bounds.to.toISOString());
    where = "AND t.created_at >= $2 AND t.created_at < $3";
  }
  const res = await client.query(
    `SELECT t.customer_id, t.kind, SUM(t.amount_paisa) AS total
       FROM credit_transactions t
       LEFT JOIN retail_sales s ON s.id = t.sale_id
      WHERE ($1::uuid IS NULL OR COALESCE(s.branch_id, t.branch_id) = $1) ${where}
      GROUP BY t.customer_id, t.kind`,
    params,
  );
  for (const row of res.rows) {
    const id = row.customer_id as string;
    const entry = byCustomer.get(id) ?? {
      salesPaisa: 0,
      manualPaisa: 0,
      paidPaisa: 0,
    };
    const total = num(row.total);
    if (row.kind === "credit_sale") entry.salesPaisa += total;
    else if (row.kind === "opening" || row.kind === "adjustment") {
      entry.manualPaisa += total;
    } else if (row.kind === "payment") entry.paidPaisa += -total;
    byCustomer.set(id, entry);
  }
  return byCustomer;
}
