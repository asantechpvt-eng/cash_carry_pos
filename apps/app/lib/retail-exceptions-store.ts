// DB access for the cashier exception report (165, Phase 2).
// One row per cashier per day: voids, discounts, supervisor
// overrides. All queries run inside the caller's withTenant
// transaction.
//
// Sources (no new tables):
//   * voids — retail_sales with status='void'. The void date is
//     the shift day of voided_at (248; updated_at fallback for
//     pre-248 rows). Amount is
//     the voided bill's total. Attributed to the sale's cashier.
//   * discounts — completed sales with discount_paisa > 0, by the
//     sale's cashier and the sale's Karachi day. Voided sales are
//     excluded (a voided sale's discount is not money given away).
//   * overrides — audit_log rows with action 'retail.sale.void':
//     every void needs a supervisor password, so each void IS a
//     supervisor override. Attributed to the approver
//     (details->>'approved_by') and the audit row's day. Amount is
//     the voided total from the same audit details.
import type { PoolClient } from "pg";
import { shiftDateSql } from "@/lib/retail-shift-time";

export interface CashierExceptionRow {
  cashier_user_id: string;
  cashier_name: string | null;
  business_date: string;
  voids_count: number;
  voids_paisa: number;
  discounts_count: number;
  discounts_paisa: number;
  overrides_count: number;
  overrides_paisa: number;
}

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function dateStr(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

export async function fetchCashierExceptions(
  client: PoolClient,
  fromDate: string,
  toDate: string,
  cashierId: string | null,
  branchId: string | null = null,
): Promise<CashierExceptionRow[]> {
  const byKey = new Map<string, CashierExceptionRow>();
  const key = (userId: string, date: string) => `${userId}::${date}`;
  const rowFor = (userId: string, name: string | null, date: string): CashierExceptionRow => {
    const k = key(userId, date);
    let row = byKey.get(k);
    if (!row) {
      row = {
        cashier_user_id: userId,
        cashier_name: name,
        business_date: date,
        voids_count: 0,
        voids_paisa: 0,
        discounts_count: 0,
        discounts_paisa: 0,
        overrides_count: 0,
        overrides_paisa: 0,
      };
      byKey.set(k, row);
    }
    if (row.cashier_name === null && name !== null) row.cashier_name = name;
    return row;
  };

  // Voids.
  {
    const params: unknown[] = [fromDate, toDate, branchId];
    let cashierFilter = "";
    if (cashierId) {
      params.push(cashierId);
      cashierFilter = ` AND s.cashier_user_id = $${params.length}`;
    }
    const res = await client.query(
      `SELECT s.cashier_user_id, u.full_name AS cashier_name,
              ${shiftDateSql("COALESCE(s.voided_at, s.updated_at)")} AS business_date,
              COUNT(*)::int AS voids_count,
              COALESCE(SUM(s.total_paisa), 0) AS voids_paisa
         FROM retail_sales s
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE s.status = 'void'
          AND ${shiftDateSql("COALESCE(s.voided_at, s.updated_at)")} BETWEEN $1::date AND $2::date
          AND ($3::uuid IS NULL OR s.branch_id = $3)
          ${cashierFilter}
        GROUP BY s.cashier_user_id, u.full_name, business_date`,
      params,
    );
    for (const r of res.rows) {
      const row = rowFor(r.cashier_user_id as string, (r.cashier_name as string | null) ?? null, dateStr(r.business_date));
      row.voids_count = num(r.voids_count);
      row.voids_paisa = num(r.voids_paisa);
    }
  }

  // Discounts on completed sales.
  {
    const params: unknown[] = [fromDate, toDate, branchId];
    let cashierFilter = "";
    if (cashierId) {
      params.push(cashierId);
      cashierFilter = ` AND s.cashier_user_id = $${params.length}`;
    }
    const res = await client.query(
      `SELECT s.cashier_user_id, u.full_name AS cashier_name,
              ${shiftDateSql("s.created_at")} AS business_date,
              COUNT(*)::int AS discounts_count,
              COALESCE(SUM(s.discount_paisa), 0) AS discounts_paisa
         FROM retail_sales s
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE s.status = 'completed' AND s.discount_paisa > 0
          AND ${shiftDateSql("s.created_at")} BETWEEN $1::date AND $2::date
          AND ($3::uuid IS NULL OR s.branch_id = $3)
          ${cashierFilter}
        GROUP BY s.cashier_user_id, u.full_name, business_date`,
      params,
    );
    for (const r of res.rows) {
      const row = rowFor(r.cashier_user_id as string, (r.cashier_name as string | null) ?? null, dateStr(r.business_date));
      row.discounts_count = num(r.discounts_count);
      row.discounts_paisa = num(r.discounts_paisa);
    }
  }

  // Supervisor overrides (PIN voids, from the audit trail).
  {
    const params: unknown[] = [fromDate, toDate, branchId];
    let approverFilter = "";
    if (cashierId) {
      params.push(cashierId);
      approverFilter = ` AND a.details->>'approved_by' = $${params.length}`;
    }
    const res = await client.query(
      `SELECT a.details->>'approved_by' AS approver_id, u.full_name AS approver_name,
              ${shiftDateSql("a.created_at")} AS business_date,
              COUNT(*)::int AS overrides_count,
              COALESCE(SUM((a.details->>'total_paisa')::bigint), 0) AS overrides_paisa
         FROM audit_log a
         LEFT JOIN users u ON u.id = (a.details->>'approved_by')::uuid
        WHERE a.action = 'retail.sale.void'
          AND ${shiftDateSql("a.created_at")} BETWEEN $1::date AND $2::date
          AND ($3::uuid IS NULL OR a.branch_id = $3
               OR (a.branch_id IS NULL AND EXISTS (
                     SELECT 1 FROM users au WHERE au.id = a.actor_user_id AND au.branch_id = $3)))
          ${approverFilter}
        GROUP BY approver_id, u.full_name, business_date`,
      params,
    );
    for (const r of res.rows) {
      const approverId = (r.approver_id as string | null) ?? null;
      if (!approverId) continue;
      const row = rowFor(approverId, (r.approver_name as string | null) ?? null, dateStr(r.business_date));
      row.overrides_count = num(r.overrides_count);
      row.overrides_paisa = num(r.overrides_paisa);
    }
  }

  return [...byKey.values()].sort((a, b) =>
    a.business_date === b.business_date
      ? (a.cashier_name ?? "").localeCompare(b.cashier_name ?? "")
      : b.business_date.localeCompare(a.business_date),
  );
}
