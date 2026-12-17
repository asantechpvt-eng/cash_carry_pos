// DB access for retail other income (Phase 5, migration 142).
// Append-only in practice: list + insert only, no update/delete —
// the record the owner entered stays exactly as entered.
import type { PoolClient } from "pg";
import type { ManualProfitInput, ManualProfitRecord } from "@/lib/retail-manual-profits";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchManualProfits(
  client: PoolClient,
  args: { from: string; to: string },
  branchId: string | null = null,
): Promise<ManualProfitRecord[]> {
  const res = await client.query(
    `SELECT m.id, m.profit_date::text AS profit_date, m.source, m.note,
            m.amount_paisa, u.full_name AS created_by_name,
            m.created_at::text AS created_at
       FROM retail_manual_profits m
       LEFT JOIN users u ON u.id = m.created_by
      WHERE m.profit_date >= $1::date AND m.profit_date <= $2::date
        AND ($3::uuid IS NULL OR m.branch_id = $3)
      ORDER BY m.profit_date DESC, m.created_at DESC
      LIMIT 500`,
    [args.from, args.to, branchId],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    profit_date: r.profit_date as string,
    source: r.source as string,
    note: (r.note as string | null) ?? null,
    amount_paisa: num(r.amount_paisa),
    created_by_name: (r.created_by_name as string | null) ?? null,
    created_at: r.created_at as string,
  }));
}

export async function insertManualProfit(
  client: PoolClient,
  args: { input: ManualProfitInput; tenantId: string; branchId: string | null; userId: string },
): Promise<ManualProfitRecord> {
  const res = await client.query(
    `INSERT INTO retail_manual_profits
       (tenant_id, branch_id, profit_date, source, note, amount_paisa, created_by)
     VALUES ($1, $2, $3::date, $4, $5, $6, $7)
     RETURNING id, profit_date::text AS profit_date, source, note,
               amount_paisa, created_at::text AS created_at`,
    [
      args.tenantId,
      args.branchId,
      args.input.profit_date,
      args.input.source,
      args.input.note,
      args.input.amount_paisa,
      args.userId,
    ],
  );
  const r = res.rows[0];
  return {
    id: r.id as string,
    profit_date: r.profit_date as string,
    source: r.source as string,
    note: (r.note as string | null) ?? null,
    amount_paisa: num(r.amount_paisa),
    created_by_name: null,
    created_at: r.created_at as string,
  };
}
