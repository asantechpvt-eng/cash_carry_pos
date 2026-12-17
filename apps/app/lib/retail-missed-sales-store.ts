// DB access for retail missed sales (186, Candela completion
// T3) — shared by the missed-sales API (counter POST + reports
// GET). Queries run inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import type {
  MissedSaleInput,
  MissedSaleRow,
} from "@/lib/retail-missed-sales";
import { shiftDateSql } from "@/lib/retail-shift-time";

/** Record one missed sale. The cashier is the session user; the
 *  name is snapshotted so the report stays readable even if the
 *  account is later removed. A productId that does not belong to
 *  this tenant is dropped to null (the typed name still records
 *  the ask — a miss must never fail on a stale id). */
export async function insertMissedSale(
  client: PoolClient,
  args: {
    tenantId: string;
    input: MissedSaleInput;
    branchId: string | null;
    cashierId: string;
    cashierName: string | null;
  },
): Promise<MissedSaleRow> {
  let productId = args.input.productId;
  if (productId) {
    const found = await client.query(
      "SELECT id FROM products WHERE id = $1",
      [productId],
    );
    if (!found.rows[0]) productId = null;
  }
  const res = await client.query(
    `INSERT INTO retail_missed_sales
       (tenant_id, branch_id, product_id, product_name, qty, note,
        cashier_id, cashier_name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, product_id, product_name, qty, note,
               cashier_name, branch_id, created_at`,
    [
      args.tenantId,
      args.branchId,
      productId,
      args.input.productName,
      args.input.qty,
      args.input.note,
      args.cashierId,
      args.cashierName,
    ],
  );
  const r = res.rows[0];
  return {
    id: r.id as string,
    product_id: (r.product_id as string | null) ?? null,
    product_name: r.product_name as string,
    qty: String(r.qty),
    note: (r.note as string | null) ?? null,
    cashier_name: (r.cashier_name as string | null) ?? null,
    branch_id: (r.branch_id as string | null) ?? null,
    created_at: (r.created_at as Date).toISOString(),
  };
}

/** Missed sales in a Karachi-date range, newest first — the
 *  report list. `from`/`to` are YYYY-MM-DD business dates; the
 *  range is applied on the Karachi calendar day of created_at. */
export async function listMissedSales(
  client: PoolClient,
  args: { from: string; to: string; limit?: number; branchId?: string | null },
): Promise<MissedSaleRow[]> {
  const limit = Math.min(Math.max(args.limit ?? 500, 1), 1000);
  const res = await client.query(
    `SELECT id, product_id, product_name, qty, note, cashier_name,
            branch_id, created_at
       FROM retail_missed_sales
      WHERE ${shiftDateSql("created_at")} >= $1::date
        AND ${shiftDateSql("created_at")} <= $2::date
        AND ($4::uuid IS NULL OR branch_id = $4)
      ORDER BY created_at DESC
      LIMIT $3`,
    [args.from, args.to, limit, args.branchId ?? null],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    product_id: (r.product_id as string | null) ?? null,
    product_name: r.product_name as string,
    qty: String(r.qty),
    note: (r.note as string | null) ?? null,
    cashier_name: (r.cashier_name as string | null) ?? null,
    branch_id: (r.branch_id as string | null) ?? null,
    created_at: (r.created_at as Date).toISOString(),
  }));
}

/** Top missed products in a range — the purchasing signal
 *  (grouped by the typed name, case-insensitive). */
export async function topMissedSales(
  client: PoolClient,
  args: { from: string; to: string; limit?: number; branchId?: string | null },
): Promise<{ product_name: string; times: number; total_qty: string }[]> {
  const limit = Math.min(Math.max(args.limit ?? 10, 1), 50);
  const res = await client.query(
    `SELECT MIN(product_name) AS product_name,
            COUNT(*)::int AS times,
            SUM(qty) AS total_qty
       FROM retail_missed_sales
      WHERE ${shiftDateSql("created_at")} >= $1::date
        AND ${shiftDateSql("created_at")} <= $2::date
        AND ($4::uuid IS NULL OR branch_id = $4)
      GROUP BY lower(product_name)
      ORDER BY times DESC, total_qty DESC
      LIMIT $3`,
    [args.from, args.to, limit, args.branchId ?? null],
  );
  return res.rows.map((r) => ({
    product_name: r.product_name as string,
    times: r.times as number,
    total_qty: String(r.total_qty),
  }));
}
