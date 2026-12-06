// DB access for retail loyalty points (063, Wave 2 b6). All queries
// run inside the caller's withTenant transaction. The balance is
// SUM(points) over the customer's ledger rows — no stored balance.
import type { PoolClient } from "pg";
import { loyaltyBalance } from "@/lib/retail-loyalty";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchLoyaltyBalance(client: PoolClient, customerId: string): Promise<number> {
  const res = await client.query(
    "SELECT points FROM retail_loyalty_transactions WHERE customer_id = $1",
    [customerId],
  );
  return loyaltyBalance(res.rows.map((r) => ({ points: num(r.points) })));
}

export async function fetchLoyaltyBalances(
  client: PoolClient,
  customerIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (customerIds.length === 0) return out;
  const res = await client.query(
    `SELECT customer_id, COALESCE(SUM(points), 0) AS balance
       FROM retail_loyalty_transactions
      WHERE customer_id = ANY($1) GROUP BY customer_id`,
    [customerIds],
  );
  for (const row of res.rows) out.set(row.customer_id as string, num(row.balance));
  return out;
}

export interface LoyaltyHistoryRow {
  id: string;
  type: string;
  points: number;
  paisa_value: number;
  sale_id: string | null;
  created_at: string;
}

export async function fetchLoyaltyHistory(
  client: PoolClient,
  customerId: string,
  limit = 100,
): Promise<LoyaltyHistoryRow[]> {
  const res = await client.query(
    `SELECT id, type, points, paisa_value, sale_id, created_at
       FROM retail_loyalty_transactions
      WHERE customer_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [customerId, limit],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    type: r.type as string,
    points: num(r.points),
    paisa_value: num(r.paisa_value),
    sale_id: (r.sale_id as string) ?? null,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
  }));
}

export async function insertLoyaltyTx(
  client: PoolClient,
  args: {
    tenantId: string;
    customerId: string;
    saleId: string | null;
    type: "earn" | "redeem" | "adjust";
    points: number;
    paisaValue: number;
    createdBy: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO retail_loyalty_transactions
       (tenant_id, customer_id, sale_id, type, points, paisa_value, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [args.tenantId, args.customerId, args.saleId, args.type, args.points, args.paisaValue, args.createdBy],
  );
}
