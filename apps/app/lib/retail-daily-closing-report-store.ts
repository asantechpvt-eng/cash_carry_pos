// DB access for the Daily Closing Report (owner Dec 31, 2026).
// Every counted retail_cash_counts row in the range is one
// closing — manual or auto, shift close or day close — with the
// figures the close itself stored (opening float, expected,
// counted, variance). The day's net sale per bucket comes from
// the same completed bills the other reports count, bucketed by
// shift date + counter + branch, the Counter History triple.
// Runs inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  buildDailyClosingRows,
  type DailyClosingInputRow,
  type DailyClosingRow,
} from "@/lib/retail-daily-closing-report";
import { shiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchDailyClosingRows(
  client: PoolClient,
  from: string,
  to: string,
  opts?: { branchId?: string | null },
): Promise<DailyClosingRow[]> {
  const shift = await fetchShiftSettings(client);
  const vals: unknown[] = [from, to];
  let branchCond = "";
  if (opts?.branchId) {
    vals.push(opts.branchId);
    branchCond = ` AND c.branch_id = $${vals.length}`;
  }
  const res = await client.query(
    `SELECT c.id, c.business_date::text AS business_date,
            c.branch_id, b.name AS branch_name, c.counter_no,
            ou.full_name AS opened_by_name,
            cu.full_name AS counted_by_name,
            c.opened_at, c.closed_at, c.created_at,
            c.float_paisa, c.expected_cash_paisa,
            c.counted_cash_paisa, c.variance_paisa,
            c.auto_closed, c.day_auto_closed,
            COALESCE(s.sale_paisa, 0) AS sale_paisa
       FROM retail_cash_counts c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users ou ON ou.id = c.opened_by
       LEFT JOIN users cu ON cu.id = c.counted_by
       LEFT JOIN LATERAL (
         SELECT COALESCE(SUM(s2.total_paisa), 0) AS sale_paisa
           FROM retail_sales s2
          WHERE s2.status = 'completed'
            AND ${shiftDateSql("s2.created_at", shift)} = c.business_date
            AND s2.counter_no = c.counter_no
            AND s2.branch_id IS NOT DISTINCT FROM c.branch_id
       ) s ON true
      WHERE c.counted_cash_paisa IS NOT NULL
        AND c.business_date >= $1::date AND c.business_date <= $2::date${branchCond}
      ORDER BY c.business_date ASC, c.closed_at ASC, c.counter_no ASC`,
    vals,
  );
  const inputs: DailyClosingInputRow[] = res.rows.map((r) => ({
    id: r.id as string,
    business_date: String(r.business_date).slice(0, 10),
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: (r.branch_name as string | null) ?? null,
    counter_no: num(r.counter_no),
    opened_by_name: (r.opened_by_name as string | null) ?? null,
    counted_by_name: (r.counted_by_name as string | null) ?? null,
    opened_at: r.opened_at ? new Date(r.opened_at as string).toISOString() : null,
    closed_at: r.closed_at ? new Date(r.closed_at as string).toISOString() : null,
    opening_float_paisa: num(r.float_paisa),
    sale_paisa: num(r.sale_paisa ?? 0),
    expected_paisa:
      r.expected_cash_paisa === null ? null : num(r.expected_cash_paisa),
    counted_paisa:
      r.counted_cash_paisa === null ? null : num(r.counted_cash_paisa),
    variance_paisa: r.variance_paisa === null ? null : num(r.variance_paisa),
    auto_closed: r.auto_closed === true,
    day_auto_closed: r.day_auto_closed === true,
  }));
  return buildDailyClosingRows(inputs);
}
