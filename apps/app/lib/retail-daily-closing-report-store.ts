// DB access for the Daily Closing Report (owner Dec 31, 2026).
// Every counted retail_cash_counts row in the range is one
// closing — manual or auto, shift close or day close — with the
// figures the close itself stored (opening float, expected,
// counted, variance).
//
// (Owner Dec 31, 2026 — live-drive fix) The Sale column is the
// SESSION's own net sale, never the whole day's: the first live
// drive showed two closings of one counter on one day each
// carrying the full day sale (Rs 470 + Rs 470 = Rs 940 against a
// real day sale of Rs 470). The sale now comes from Counter
// History's own bucketing (counterHistorySaleBuckets over the
// day's session windows — the same assembly the Day Close
// drawer breakdown reads), so each row carries only the bills
// stamped inside its own [opened_at, closed_at) window, the
// rows of a day sum to the day's net sale exactly, and the
// report ties with Day Close and Counter History to the paisa.
// Runs inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  buildDailyClosingRows,
  type DailyClosingInputRow,
  type DailyClosingRow,
} from "@/lib/retail-daily-closing-report";
import type { DayCloseSaleRow } from "@/lib/retail-day-close";
import { fetchCashCounts } from "@/lib/retail-cash-counts-store";
import {
  counterHistorySaleBuckets,
  counterSessionKey,
  type CounterHistorySaleBucket,
  type CounterSessionWindow,
} from "@/lib/retail-counter-history";
import {
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import { splitLegsFromStored } from "@/lib/retail-split";
import {
  shiftDateSql,
  type ShiftSettings,
} from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** One business date's sale buckets, keyed exactly as Counter
 *  History keys them: `session:<count row id>` when the day has
 *  more than one session window for a bucket, else the plain
 *  (branch, counter, date, origin) session key. The inputs are
 *  the drawer definition's own (the Day Close sale-row query +
 *  the day's cash-count windows) — no second formula. */
async function fetchDaySaleBuckets(
  client: PoolClient,
  businessDate: string,
  shift: ShiftSettings,
): Promise<Map<string, CounterHistorySaleBucket>> {
  const counts = await fetchCashCounts(client, businessDate);
  const saleRes = await client.query(
    `SELECT s.branch_id, s.counter_no, s.cashier_user_id,
            s.status, s.payment_method, s.payment_status,
            s.subtotal_paisa, s.discount_paisa, s.total_paisa,
            s.amount_received_paisa, s.split_legs,
            s.returned_paisa, s.returned_refund_paisa,
            s.returned_credit_paisa, s.returned_gross_paisa,
            s.returned_discount_paisa, s.return_offset_paisa,
            s.created_at, s.invoice_series,
            ${returnedRefundElsewhereSql(shift)},
            ${voidRefundElsewhereSql(shift)}
       FROM retail_sales s
      WHERE ${shiftDateSql("s.created_at", shift)} = $1::date
      ORDER BY s.created_at ASC, s.id ASC`,
    [businessDate],
  );
  const saleRows: DayCloseSaleRow[] = saleRes.rows.map((r) => ({
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: null,
    counter_no: num(r.counter_no),
    cashier_user_id: r.cashier_user_id as string,
    cashier_name: null,
    status: r.status as string,
    payment_method: r.payment_method as string,
    payment_status: (r.payment_status as string | null) ?? null,
    subtotal_paisa: num(r.subtotal_paisa),
    discount_paisa: num(r.discount_paisa),
    total_paisa: num(r.total_paisa),
    amount_received_paisa: num(r.amount_received_paisa),
    split_legs: splitLegsFromStored(r.split_legs),
    returned_paisa: num(r.returned_paisa),
    returned_refund_paisa: num(r.returned_refund_paisa),
    returned_refund_elsewhere_paisa: num(r.returned_refund_elsewhere_paisa ?? 0),
    void_refund_elsewhere_paisa: num(r.void_refund_elsewhere_paisa ?? 0),
    returned_credit_paisa: num(r.returned_credit_paisa),
    returned_gross_paisa: num(r.returned_gross_paisa),
    returned_discount_paisa: num(r.returned_discount_paisa),
    return_offset_paisa: num(r.return_offset_paisa),
  }));
  const windowSales = saleRes.rows.map((r, i) => ({
    ...saleRows[i],
    business_date: businessDate,
    invoice_series: (r.invoice_series as string | null) ?? "live",
    created_at: r.created_at
      ? new Date(r.created_at as string).toISOString()
      : null,
  }));
  const windows: CounterSessionWindow[] = counts.map((c) => ({
    id: c.id as string,
    branch_id: (c.branch_id as string | null) ?? null,
    counter_no: num(c.counter_no),
    business_date: businessDate,
    origin: (c.origin as string | null) ?? "live",
    opened_at: c.opened_at
      ? new Date(c.opened_at as string).toISOString()
      : null,
    closed_at: c.closed_at
      ? new Date(c.closed_at as string).toISOString()
      : null,
    created_at: c.created_at
      ? new Date(c.created_at as string).toISOString()
      : null,
  }));
  return counterHistorySaleBuckets(windowSales, windows);
}

/** A closing row's own net sale from the day's buckets: its
 *  session bucket when the day split by window, else its
 *  bucket's day key (the single-session day, or the day-close
 *  row of a bucket that never had a session of its own). */
function sessionSalePaisa(
  buckets: Map<string, CounterHistorySaleBucket>,
  row: {
    id: string;
    branch_id: string | null;
    counter_no: number;
    business_date: string;
    origin: string | null;
  },
): number {
  const bucket =
    buckets.get(`session:${row.id}`) ??
    buckets.get(
      counterSessionKey(
        row.branch_id,
        row.counter_no,
        row.business_date,
        row.origin === "offline" ? "offline" : "live",
      ),
    );
  return bucket?.net_sales_paisa ?? 0;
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
            c.auto_closed, c.day_auto_closed, c.origin
       FROM retail_cash_counts c
       LEFT JOIN branches b ON b.id = c.branch_id
       LEFT JOIN users ou ON ou.id = c.opened_by
       LEFT JOIN users cu ON cu.id = c.counted_by
      WHERE c.counted_cash_paisa IS NOT NULL
        AND c.business_date >= $1::date AND c.business_date <= $2::date${branchCond}
      ORDER BY c.business_date ASC, c.closed_at ASC, c.counter_no ASC`,
    vals,
  );

  // Per-date session sale buckets — loaded once per date that
  // actually has a closing in the range.
  const bucketsByDate = new Map<string, Map<string, CounterHistorySaleBucket>>();
  for (const r of res.rows) {
    const date = String(r.business_date).slice(0, 10);
    if (!bucketsByDate.has(date)) {
      bucketsByDate.set(date, await fetchDaySaleBuckets(client, date, shift));
    }
  }

  const inputs: DailyClosingInputRow[] = res.rows.map((r) => {
    const businessDate = String(r.business_date).slice(0, 10);
    const rowRef = {
      id: r.id as string,
      branch_id: (r.branch_id as string | null) ?? null,
      counter_no: num(r.counter_no),
      business_date: businessDate,
      origin: (r.origin as string | null) ?? null,
    };
    return {
      ...rowRef,
      branch_name: (r.branch_name as string | null) ?? null,
      opened_by_name: (r.opened_by_name as string | null) ?? null,
      counted_by_name: (r.counted_by_name as string | null) ?? null,
      opened_at: r.opened_at ? new Date(r.opened_at as string).toISOString() : null,
      closed_at: r.closed_at ? new Date(r.closed_at as string).toISOString() : null,
      opening_float_paisa: num(r.float_paisa),
      sale_paisa: sessionSalePaisa(
        bucketsByDate.get(businessDate) ?? new Map(),
        rowRef,
      ),
      expected_paisa:
        r.expected_cash_paisa === null ? null : num(r.expected_cash_paisa),
      counted_paisa:
        r.counted_cash_paisa === null ? null : num(r.counted_cash_paisa),
      variance_paisa: r.variance_paisa === null ? null : num(r.variance_paisa),
      auto_closed: r.auto_closed === true,
      day_auto_closed: r.day_auto_closed === true,
    };
  });
  return buildDailyClosingRows(inputs);
}
