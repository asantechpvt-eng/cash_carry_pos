// DB access for retail gift coupons (190, Candela completion
// T7 — Candela J24). All queries run inside the caller's
// withTenant transaction, so RLS confines every row to the
// caller's tenant. The pure rules live in lib/retail-coupons.ts.
import type { PoolClient } from "pg";
import {
  isCouponActiveAt,
  type CouponInput,
  type CouponType,
  type RetailCoupon,
} from "@/lib/retail-coupons";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function toCoupon(row: Record<string, unknown>): RetailCoupon {
  return {
    id: row.id as string,
    code: row.code as string,
    type: row.type as CouponType,
    percent: row.percent === null || row.percent === undefined ? null : num(row.percent),
    amount_paisa:
      row.amount_paisa === null || row.amount_paisa === undefined ? null : num(row.amount_paisa),
    min_bill_paisa: num(row.min_bill_paisa ?? 0),
    starts_at: row.starts_at ? new Date(row.starts_at as string).toISOString() : null,
    ends_at: row.ends_at ? new Date(row.ends_at as string).toISOString() : null,
    usage_cap:
      row.usage_cap === null || row.usage_cap === undefined ? null : num(row.usage_cap),
    used_count: num(row.used_count ?? 0),
    is_active: row.is_active === true,
  };
}

const COUPON_COLS =
  "id, code, type, percent, amount_paisa, min_bill_paisa, starts_at, ends_at, usage_cap, used_count, is_active, created_at, updated_at";

export async function fetchAllCoupons(client: PoolClient): Promise<RetailCoupon[]> {
  const res = await client.query(`SELECT ${COUPON_COLS} FROM retail_coupons ORDER BY code`);
  return res.rows.map((r) => toCoupon(r));
}

/** Coupons active at `now` (switch + window) — the counter
 *  preview's set. Exhausted coupons ride along so the counter
 *  can say "fully used" instead of "not found"; the sale
 *  transaction re-checks everything either way. */
export async function fetchActiveCoupons(
  client: PoolClient,
  now: Date,
): Promise<RetailCoupon[]> {
  const all = await fetchAllCoupons(client);
  return all.filter((c) => isCouponActiveAt(c, now));
}

/** One coupon by its typed code (case-insensitive, trimmed —
 *  the unique index's own normalisation). Null when no such
 *  code exists in this tenant. */
export async function fetchCouponByCode(
  client: PoolClient,
  code: string,
): Promise<RetailCoupon | null> {
  const res = await client.query(
    `SELECT ${COUPON_COLS} FROM retail_coupons WHERE lower(btrim(code)) = lower(btrim($1)) LIMIT 1`,
    [code],
  );
  return res.rowCount ? toCoupon(res.rows[0]) : null;
}

export async function insertCoupon(
  client: PoolClient,
  tenantId: string,
  input: CouponInput,
): Promise<RetailCoupon> {
  const res = await client.query(
    `INSERT INTO retail_coupons
       (tenant_id, code, type, percent, amount_paisa, min_bill_paisa,
        starts_at, ends_at, usage_cap, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${COUPON_COLS}`,
    [
      tenantId,
      input.code,
      input.type,
      input.percent,
      input.amount_paisa,
      input.min_bill_paisa,
      input.starts_at,
      input.ends_at,
      input.usage_cap,
      input.is_active,
    ],
  );
  return toCoupon(res.rows[0]);
}

export async function updateCoupon(
  client: PoolClient,
  couponId: string,
  patch: Partial<CouponInput>,
): Promise<RetailCoupon | null> {
  const sets: string[] = [];
  const values: unknown[] = [];
  const push = (col: string, value: unknown) => {
    values.push(value);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.code !== undefined) push("code", patch.code);
  if (patch.type !== undefined) push("type", patch.type);
  if (patch.percent !== undefined) push("percent", patch.percent);
  if (patch.amount_paisa !== undefined) push("amount_paisa", patch.amount_paisa);
  if (patch.min_bill_paisa !== undefined) push("min_bill_paisa", patch.min_bill_paisa);
  if (patch.starts_at !== undefined) push("starts_at", patch.starts_at);
  if (patch.ends_at !== undefined) push("ends_at", patch.ends_at);
  if (patch.usage_cap !== undefined) push("usage_cap", patch.usage_cap);
  if (patch.is_active !== undefined) push("is_active", patch.is_active);
  if (sets.length === 0) return null;
  values.push(couponId);
  const res = await client.query(
    `UPDATE retail_coupons SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${values.length} RETURNING ${COUPON_COLS}`,
    values,
  );
  return res.rowCount ? toCoupon(res.rows[0]) : null;
}

export async function deleteCoupon(client: PoolClient, couponId: string): Promise<boolean> {
  const res = await client.query("DELETE FROM retail_coupons WHERE id = $1", [couponId]);
  return (res.rowCount ?? 0) > 0;
}

/**
 * Redeem one use of a coupon inside the sale transaction. The
 * UPDATE carries the cap as its own guard, so two counters
 * redeeming the last use at once can never both succeed: the
 * second affects 0 rows and the sale is refused with the plain
 * "fully used" message (the transaction rolls back, so the
 * winner's increment is the only one that lands). Returns
 * false when the cap is already reached.
 */
export async function redeemCoupon(client: PoolClient, couponId: string): Promise<boolean> {
  const res = await client.query(
    `UPDATE retail_coupons
        SET used_count = used_count + 1, updated_at = now()
      WHERE id = $1 AND (usage_cap IS NULL OR used_count < usage_cap)`,
    [couponId],
  );
  return (res.rowCount ?? 0) > 0;
}
