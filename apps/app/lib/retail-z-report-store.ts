// DB access for the printed Z report (165, Phase 2). All queries
// run inside the caller's withTenant transaction.
//
// The Z slip is the printed day-close: the SAME sales aggregation
// the day-close screen shows (lib/retail-day-close.ts, same row
// query as GET /api/retail/day-close) plus the cash chain for every
// counter in scope — float, cash sales, safe drops, expected,
// counted, variance, bank deposit, cash retained. Every figure on
// the slip is a plain sum of the figures below it, so the slip
// always ties exactly with the day-close screen and the cash count.
import type { PoolClient } from "pg";
import {
  summarizeDayClose,
  type DayCloseManualReturnRow,
  type DayCloseSaleRow,
  type DayCloseSummary,
} from "@/lib/retail-day-close";
import {
  fetchDrawerAttribution,
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import {
  fetchCashCounts,
  fetchCounterDrawerExpected,
  pickCurrentSessionRow,
} from "@/lib/retail-cash-counts-store";
import {
  counterHistoryMoneyBySession,
  counterHistoryMovementBuckets,
  counterHistorySaleBuckets,
  counterSessionKey,
  sessionDrawerExpectedPaisa,
  type CounterSessionWindow,
} from "@/lib/retail-counter-history";
import {
  fetchCashMovements,
  fetchCounterBankDepositsPaisa,
  fetchCounterSafeDropsPaisa,
} from "@/lib/retail-cash-movements-store";
import {
  computeCashRetainedPaisa,
  computeExpectedDrawerPaisa,
} from "@/lib/retail-cash-movements";
import { splitLegsFromStored } from "@/lib/retail-split";
import { shiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface ZReportCounter {
  counter_no: number;
  branch_id: string | null;
  branch_name: string | null;
  float_paisa: number;
  cash_sales_paisa: number;
  safe_drops_paisa: number;
  expected_paisa: number;
  counted_paisa: number | null;
  variance_paisa: number | null;
  bank_deposits_paisa: number;
  cash_retained_paisa: number | null;
  counted_by_name: string | null;
  /** (Owner Dec 31, 2026) Shift Auto Close tag. */
  auto_closed?: boolean;
}

export interface ZReport {
  business_name: string | null;
  business_date: string;
  summary: DayCloseSummary;
  counters: ZReportCounter[];
  movements: Record<string, unknown>[];
}

export async function fetchZReport(
  client: PoolClient,
  tenantId: string,
  businessDate: string,
  scope: { branchId: string | null; counterNo: number | null; cashierUserId: string | null },
): Promise<ZReport> {
  const nameRes = await client.query<{ name: string | null }>(
    "SELECT name FROM tenants WHERE id = $1",
    [tenantId],
  );
  const businessName = nameRes.rows[0]?.name ?? null;

  const shift = await fetchShiftSettings(client);
  const conditions: string[] = [
    `${shiftDateSql("s.created_at", shift)} = $1::date`,
  ];
  const values: unknown[] = [businessDate];
  if (scope.branchId !== null) {
    values.push(scope.branchId);
    conditions.push(`s.branch_id = $${values.length}`);
  }
  if (scope.cashierUserId !== null) {
    values.push(scope.cashierUserId);
    conditions.push(`s.cashier_user_id = $${values.length}`);
  }
  if (scope.counterNo !== null) {
    values.push(scope.counterNo);
    conditions.push(`s.counter_no = $${values.length}`);
  }
  const res = await client.query(
    `SELECT s.id, s.branch_id, b.name AS branch_name,
            s.counter_no, s.cashier_user_id,
            u.full_name AS cashier_name,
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
       LEFT JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.cashier_user_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY s.created_at ASC, s.id ASC`,
    values,
  );
  const rows: DayCloseSaleRow[] = res.rows.map((r) => ({
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: (r.branch_name as string | null) ?? null,
    counter_no: num(r.counter_no),
    cashier_user_id: r.cashier_user_id as string,
    cashier_name: (r.cashier_name as string | null) ?? null,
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
  // (Mix3 A) Same manual/cross refunds the Day Close screen
  // subtracts — the Z slip summary must tie to it to the paisa.
  // The old row query also missed every returned_* field, so a
  // return day printed gross cash sales on the slip.
  const drawerData = await fetchDrawerAttribution(
    client,
    businessDate,
    businessDate,
    scope.branchId,
  );
  const manualReturns: DayCloseManualReturnRow[] = drawerData.manualReturns
    .filter(
      (mr) =>
        (scope.counterNo === null || mr.counter_no === scope.counterNo) &&
        (scope.cashierUserId === null ||
          mr.cashier_user_id === scope.cashierUserId),
    )
    .map((mr) => ({
      cashier_user_id: mr.cashier_user_id,
      cashier_name: mr.cashier_name,
      total_paisa: mr.total_paisa,
      refund_paisa: mr.refund_paisa,
      counter_no: mr.counter_no,
      branch_id: mr.branch_id,
      cash_only: mr.cash_only === true,
    }));
  const summary = summarizeDayClose(rows, manualReturns);
  // (Owner Dec 30, 2026) The same rows with their stamps, for
  // the per-session window split below (Counter History's own
  // bucketing — one hisaab, no second formula).
  const windowSales = res.rows.map((r, i) => ({
    ...rows[i],
    business_date: businessDate,
    invoice_series: (r.invoice_series as string | null) ?? "live",
    created_at: r.created_at
      ? new Date(r.created_at as string).toISOString()
      : null,
  }));

  const counts = await fetchCashCounts(client, businessDate);
  const movements = await fetchCashMovements(client, businessDate, {
    branchId: scope.branchId,
    counterNo: scope.counterNo,
  });

  // One drawer section per counter that sold, counted or moved cash
  // today (in scope). A counter with no sales, no count and no
  // movements has nothing to print.
  const counterKeys = new Map<string, { counter_no: number; branch_id: string | null; branch_name: string | null }>();
  const addKey = (counterNo: number, branchId: string | null, branchName: string | null) => {
    const k = `${branchId ?? ""}::${counterNo}`;
    if (!counterKeys.has(k)) counterKeys.set(k, { counter_no: counterNo, branch_id: branchId, branch_name: branchName });
  };
  for (const c of summary.counters) addKey(c.counter_no, c.branch_id, c.branch_name);
  for (const c of counts) {
    if (scope.counterNo !== null && num(c.counter_no) !== scope.counterNo) continue;
    if (scope.branchId !== null && (c.branch_id as string | null) !== scope.branchId) continue;
    addKey(num(c.counter_no), (c.branch_id as string | null) ?? null, null);
  }
  for (const m of movements) {
    addKey(num(m.counter_no), (m.branch_id as string | null) ?? null, null);
  }

  // (Owner Dec 30, 2026) Per-cycle session rows: the drawer
  // block of a counter is its CURRENT session's block — the
  // pick rule in retail-cash-counts-store (an open session
  // wins, else the latest real session). Before this, the
  // block read the FIRST count row of the day, so on a
  // close + reopen day the Z slip printed the OLD session's
  // counted / expected / float while the drawer held the new
  // session's cash. With more than one session in the bucket,
  // the block's figures are that session's own window figures
  // — Counter History's bucketing, so the slip ties to the
  // session record exactly.
  const windows: CounterSessionWindow[] = counts.map((c) => ({
    id: c.id as string,
    branch_id: (c.branch_id as string | null) ?? null,
    counter_no: num(c.counter_no),
    business_date: businessDate,
    origin: (c.origin as string | null) ?? "live",
    opened_at: c.opened_at ? new Date(c.opened_at as string).toISOString() : null,
    closed_at: c.closed_at ? new Date(c.closed_at as string).toISOString() : null,
    created_at: c.created_at ? new Date(c.created_at as string).toISOString() : null,
  }));
  const saleBuckets = counterHistorySaleBuckets(windowSales, windows);
  const moneyBuckets = counterHistoryMoneyBySession(
    drawerData.entries,
    drawerData.sessions,
    drawerData.actorSaleCounters,
    counts.map((c) => ({
      branch_id: (c.branch_id as string | null) ?? null,
      counter_no: num(c.counter_no),
      business_date: businessDate,
    })),
    windows,
  );
  const movementBuckets = counterHistoryMovementBuckets(
    movements.map((m) => ({
      branch_id: (m.branch_id as string | null) ?? null,
      counter_no: num(m.counter_no),
      business_date: businessDate,
      kind: m.kind as string,
      amount_paisa: num(m.amount_paisa),
      payment_method: (m.payment_method as string | null) ?? null,
      created_at: m.created_at
        ? new Date(m.created_at as string).toISOString()
        : null,
    })),
    windows,
  );

  const counters: ZReportCounter[] = [];
  for (const k of counterKeys.values()) {
    const bucketRows = counts.filter(
      (c) => num(c.counter_no) === k.counter_no && ((c.branch_id as string | null) ?? null) === k.branch_id,
    );
    const countRow = pickCurrentSessionRow(bucketRows);
    const floatPaisa = countRow ? num(countRow.float_paisa) : 0;
    const counted =
      countRow && countRow.counted_cash_paisa !== null && countRow.counted_cash_paisa !== undefined
        ? num(countRow.counted_cash_paisa)
        : null;
    const closeDeposit = countRow ? num(countRow.deposit_paisa ?? 0) : 0;
    const nextFloat =
      countRow && countRow.next_float_paisa !== null && countRow.next_float_paisa !== undefined
        ? num(countRow.next_float_paisa)
        : null;
    if (countRow && bucketRows.length > 1) {
      // The current session's own window figures (see above).
      // Bucket fallbacks mirror Counter History: when this
      // session's own series had a single window, its figures
      // sit on the plain day key, not a `session:` key.
      const originKey = counterSessionKey(
        k.branch_id,
        k.counter_no,
        businessDate,
        (countRow.origin as string | null) ?? "live",
      );
      const plainKey = counterSessionKey(k.branch_id, k.counter_no, businessDate);
      const saleBucket =
        saleBuckets.get(`session:${countRow.id as string}`) ??
        saleBuckets.get(originKey);
      const moneyBucket =
        moneyBuckets.get(`session:${countRow.id as string}`) ??
        moneyBuckets.get(plainKey);
      const mvBucket =
        movementBuckets.get(`session:${countRow.id as string}`) ??
        movementBuckets.get(plainKey);
      const sessionRow = {
        status: (counted === null ? "open" : "closed") as "open" | "closed",
        expected_cash_paisa:
          countRow.expected_cash_paisa === null || countRow.expected_cash_paisa === undefined
            ? null
            : num(countRow.expected_cash_paisa),
        opening_float_paisa: floatPaisa,
        cash_sales_paisa: saleBucket?.cash_sales_paisa ?? 0,
        manual_return_refunds_paisa: moneyBucket?.manual_return_refunds_paisa ?? 0,
        customer_receipts_paisa: moneyBucket?.customer_receipts_paisa ?? 0,
        receiving_paisa: mvBucket?.receiving_paisa ?? 0,
        head_office_out_paisa: mvBucket?.head_office_out_paisa ?? 0,
        expenses_paisa: moneyBucket?.expenses_paisa ?? 0,
        supplier_payments_paisa: moneyBucket?.supplier_payments_paisa ?? 0,
        safe_drops_paisa: mvBucket?.safe_drops_paisa ?? 0,
        bank_deposits_paisa: mvBucket?.bank_deposits_paisa ?? 0,
      };
      const expected = sessionDrawerExpectedPaisa(sessionRow);
      counters.push({
        counter_no: k.counter_no,
        branch_id: k.branch_id,
        branch_name: k.branch_name,
        float_paisa: floatPaisa,
        cash_sales_paisa:
          sessionRow.cash_sales_paisa - sessionRow.manual_return_refunds_paisa,
        safe_drops_paisa: sessionRow.safe_drops_paisa,
        expected_paisa: expected,
        counted_paisa: counted,
        variance_paisa: counted === null ? null : counted - expected,
        bank_deposits_paisa: sessionRow.bank_deposits_paisa,
        cash_retained_paisa: counted === null ? null : (nextFloat ?? computeCashRetainedPaisa(counted, closeDeposit)),
        counted_by_name: (countRow.counted_by_name as string | null) ?? null,
        auto_closed: countRow.auto_closed === true,
      });
      continue;
    }
    const drops = await fetchCounterSafeDropsPaisa(client, businessDate, k.counter_no, k.branch_id);
    const deposits = await fetchCounterBankDepositsPaisa(client, businessDate, k.counter_no, k.branch_id);
    // (213) Expected ties to Shift Close: the stored close figure
    // when counted, else the live drawer definition.
    const drawer = await fetchCounterDrawerExpected(client, businessDate, k.counter_no, k.branch_id);
    const storedExpected =
      countRow && countRow.expected_cash_paisa !== null && countRow.expected_cash_paisa !== undefined
        ? num(countRow.expected_cash_paisa)
        : null;
    const expected = counted !== null && storedExpected !== null ? storedExpected : drawer.expected_paisa;
    counters.push({
      counter_no: k.counter_no,
      branch_id: k.branch_id,
      branch_name: k.branch_name,
      float_paisa: floatPaisa,
      // Net cash sales by the drawer definition (refunds out,
      // cross void/return refunds charged to the paying drawer)
      // — the gross completed-cash figure disagreed with the
      // expected chain on any return/void day.
      cash_sales_paisa: drawer.cash_sale_paisa,
      safe_drops_paisa: drops,
      expected_paisa: expected,
      counted_paisa: counted,
      variance_paisa: counted === null ? null : counted - expected,
      bank_deposits_paisa: deposits,
      cash_retained_paisa: counted === null ? null : (nextFloat ?? computeCashRetainedPaisa(counted, closeDeposit)),
      counted_by_name: countRow ? ((countRow.counted_by_name as string | null) ?? null) : null,
      auto_closed: countRow ? countRow.auto_closed === true : false,
    });
  }
  counters.sort((a, b) => a.counter_no - b.counter_no);

  return { business_name: businessName, business_date: businessDate, summary, counters, movements };
}
