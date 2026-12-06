// DB access for the salesman recovery follow-up view (064, Wave 2
// e5). Reads the credit customers with their salesman assignment and
// hands them to the pure grouping in lib/retail-recovery.ts.
import type { PoolClient } from "pg";
import { computeAging } from "@/lib/retail-credit";
import type { RecoveryCustomer } from "@/lib/retail-recovery";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchRecoveryCustomers(client: PoolClient): Promise<RecoveryCustomer[]> {
  const customers = await client.query(
    `SELECT c.id, c.name, c.retail_salesman_id, u.full_name AS salesman_name
       FROM customers c
       LEFT JOIN users u ON u.id = c.retail_salesman_id
      WHERE c.merged_into_id IS NULL AND c.is_active = true
      ORDER BY c.name`,
  );
  const out: RecoveryCustomer[] = [];
  const now = new Date();
  for (const c of customers.rows) {
    const entries = await client.query(
      `SELECT kind, amount_paisa, created_at FROM credit_transactions
        WHERE customer_id = $1 ORDER BY created_at, id`,
      [c.id],
    );
    const rows = entries.rows.map((e) => ({
      kind: e.kind as string,
      amount_paisa: num(e.amount_paisa),
      created_at: (e.created_at instanceof Date
        ? e.created_at.toISOString()
        : String(e.created_at)) as string,
    }));
    const aging = computeAging(rows, now);
    let lastPayment: string | null = null;
    for (const e of rows) {
      if (e.kind === "payment") {
        if (!lastPayment || e.created_at > lastPayment) lastPayment = e.created_at;
      }
    }
    out.push({
      id: c.id as string,
      name: c.name as string,
      outstanding_paisa: aging.outstandingPaisa,
      aging: aging.buckets,
      last_payment_at: lastPayment,
      retail_salesman_id: (c.retail_salesman_id as string | null) ?? null,
      salesman_name: (c.salesman_name as string | null) ?? null,
    });
  }
  return out;
}
