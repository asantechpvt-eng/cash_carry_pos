// Token numbers (Invoice Studio, 027) — the counter-pickup number
// printed on the receipt and shown on the KDS / orders board
// ("TOKEN NO. 42"). One sequence per (tenant, branch, trading day),
// allocated by an atomic upsert inside the order-create transaction —
// the exact mechanism that has backed order_number since 004
// (order_counters): the row lock the upsert takes IS the
// serialisation, so two tills selling at the same moment can never
// be handed the same token, and a rolled-back order creation takes
// its token with it (no gaps can be observed on paper that the day
// never sold). The trading day is the caller's — computed with the
// same Asia/Karachi calendar-day boundary as the order number beside it —
// so a new trading day starts a fresh row and the sequence restarts
// at 1 on its own.
import type { PoolClient } from "pg";

/** Allocate the next token for (tenant, branch, trading day). */
export async function allocateTokenNo(
  client: PoolClient,
  tenantId: string,
  branchId: string,
  tradingDay: string,
): Promise<number> {
  const counter = await client.query<{ last_number: number }>(
    `INSERT INTO token_counters (tenant_id, branch_id, trading_day, last_number)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (tenant_id, branch_id, trading_day)
     DO UPDATE SET last_number = token_counters.last_number + 1
     RETURNING last_number`,
    [tenantId, branchId, tradingDay],
  );
  return counter.rows[0].last_number;
}
