// (Owner Dec 30, 2026 — Day Close breakdown truth) The CURRENT
// session's full drawer breakdown per (branch, counter): every
// component line of the Day Close "Cash drawer" section for the
// session the drawer actually holds right now.
//
// Why this exists: the 193 fix made the Day Close HEADLINE
// ("Cash you should have") read the current session's expected
// (fetchDayDrawerBuckets / fetchRangeDrawerBuckets), but the
// breakdown lines under it stayed day-wide — Opening float was
// the last session's float while Cash sale was the WHOLE day's
// cash sale, so the printed lines added up to float + the day
// counted twice (live: 850 + 865 = 1,715 against a headline of
// 865), and Counted cash / Difference still showed the PREVIOUS
// session's close (850 / 0) while the current session stood
// open and uncounted.
//
// The components here are the current session's own, assembled
// with Counter History's exact bucketing (session windows,
// money target rows, series split) — the same figures Counter
// History shows for that session row, so the Day Close lines,
// the headline and Counter History tie to the paisa:
//   float + cash sale (net of the session's manual-return
//   refunds) + cash received + receiving − Head Office out
//   − expenses − supplier payments − safe drops − bank
//   deposits = expected (the bucket's figure).
import type { PoolClient } from "pg";
import type {
  DayCloseSaleRow,
} from "@/lib/retail-day-close";
import { cashYouShouldHavePaisa } from "@/lib/retail-day-close-easy";
import {
  cashCountOriginForRuntime,
  fetchCashCounts,
  fetchRangeDrawerBuckets,
  type DayDrawerBucket,
} from "@/lib/retail-cash-counts-store";
import {
  assignSessionWindow,
  counterHistoryMoneyBySession,
  counterHistoryMovementBuckets,
  counterHistorySaleBuckets,
  counterSessionKey,
  moneyTargetRowIds,
  type CounterHistoryMovementBucket,
  type CounterHistoryMoneyBucket,
  type CounterHistorySaleBucket,
  type CounterSessionHistoryRow,
  type CounterSessionWindow,
} from "@/lib/retail-counter-history";
import {
  fetchDrawerAttribution,
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import { fetchCashMovements } from "@/lib/retail-cash-movements-store";
import { splitLegsFromStored } from "@/lib/retail-split";
import { shiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface SessionReceivingType {
  type_name: string;
  total_paisa: number;
  count: number;
}

export interface SessionDrawerBreakdown {
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  row_id: string | null;
  /** The current session is still open (never counted). */
  open: boolean;
  float_paisa: number;
  /** This session's cash sale, net of its own manual-return
   *  refunds — the drawer definition, as the Z slip prints it. */
  cash_sale_paisa: number;
  money_received_paisa: number;
  receiving_paisa: number;
  owner_cash_out_paisa: number;
  expenses_paisa: number;
  supplier_payments_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
  /** The bucket's expected (193 truth): the stored close figure
   *  on a closed session, the live drawer expected on an open
   *  one. The components above sum to exactly this. */
  expected_paisa: number;
  /** The CURRENT session's counted cash — null while it is
   *  open. Never an earlier session's count. */
  counted_paisa: number | null;
  /** counted − expected of the CURRENT session; null while it
   *  is open. */
  variance_paisa: number | null;
  /** This session's cash receiving split by type (the same
   *  names the day view uses), summing to receiving_paisa. */
  receiving_by_type: SessionReceivingType[];
}

interface AssembledSession {
  id: string;
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  origin: string;
  opened_at: string | null;
  float_paisa: number;
  cash_sales_paisa: number;
  manual_return_refunds_paisa: number;
  customer_receipts_paisa: number;
  receiving_paisa: number;
  head_office_out_paisa: number;
  expenses_paisa: number;
  supplier_payments_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
}

const EMPTY_SALE: CounterHistorySaleBucket = {
  bills: 0,
  net_sales_paisa: 0,
  cash_sales_paisa: 0,
  card_sales_paisa: 0,
  credit_sales_paisa: 0,
  jazzcash_sales_paisa: 0,
  easypaisa_sales_paisa: 0,
  bank_transfer_sales_paisa: 0,
  cash_on_delivery_sales_paisa: 0,
};
const EMPTY_MONEY: CounterHistoryMoneyBucket = {
  expenses_paisa: 0,
  supplier_payments_paisa: 0,
  customer_receipts_paisa: 0,
  manual_return_refunds_paisa: 0,
};
const EMPTY_MOVEMENT: CounterHistoryMovementBucket = {
  receiving_paisa: 0,
  head_office_out_paisa: 0,
  safe_drops_paisa: 0,
  bank_deposits_paisa: 0,
};

function componentsSum(s: {
  float_paisa: number;
  cash_sales_paisa: number;
  manual_return_refunds_paisa: number;
  customer_receipts_paisa: number;
  receiving_paisa: number;
  head_office_out_paisa: number;
  expenses_paisa: number;
  supplier_payments_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
}): number {
  return cashYouShouldHavePaisa({
    floatPaisa: s.float_paisa,
    cashSalePaisa: s.cash_sales_paisa - s.manual_return_refunds_paisa,
    moneyReceivedPaisa: s.customer_receipts_paisa,
    receivingPaisa: s.receiving_paisa,
    ownerCashOutPaisa: s.head_office_out_paisa,
    expensesPaisa: s.expenses_paisa,
    supplierPaymentsPaisa: s.supplier_payments_paisa,
    safeDropsPaisa: s.safe_drops_paisa,
    bankDepositsPaisa: s.bank_deposits_paisa,
  });
}

/**
 * One business date's per-session components, keyed by the
 * cash-count row id — Counter History's own assembly (the
 * dashboard route's mapping + the money-target merge), so a
 * figure read here is the figure Counter History prints for
 * that session.
 */
async function fetchDaySessionComponents(
  client: PoolClient,
  businessDate: string,
  branchId: string | null,
): Promise<{
  byRowId: Map<string, AssembledSession>;
  receivingByRowId: Map<string, SessionReceivingType[]>;
}> {
  const shift = await fetchShiftSettings(client);
  const counts = await fetchCashCounts(client, businessDate);

  // The day's sales with their stamps + series (the Z report's
  // row query — the drawer definition's own inputs).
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

  const drawerData = await fetchDrawerAttribution(
    client,
    businessDate,
    businessDate,
    branchId,
  );
  const movements = await fetchCashMovements(client, businessDate, {});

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
  const movementRows = movements.map((m) => ({
    branch_id: (m.branch_id as string | null) ?? null,
    counter_no: num(m.counter_no),
    business_date: businessDate,
    kind: m.kind as string,
    amount_paisa: num(m.amount_paisa),
    payment_method: (m.payment_method as string | null) ?? null,
    created_at: m.created_at
      ? new Date(m.created_at as string).toISOString()
      : null,
  }));
  const movementBuckets = counterHistoryMovementBuckets(movementRows, windows);

  // Assemble one record per count row (the dashboard route's
  // mapping): sales split by series + window, money/movements
  // by their session bucket.
  const assembled: AssembledSession[] = counts.map((c) => {
    const id = c.id as string;
    const branch = (c.branch_id as string | null) ?? null;
    const counterNo = num(c.counter_no);
    const origin = (c.origin as string | null) === "offline" ? "offline" : "live";
    const sales =
      saleBuckets.get(`session:${id}`) ??
      saleBuckets.get(counterSessionKey(branch, counterNo, businessDate, origin)) ??
      EMPTY_SALE;
    const money = moneyBuckets.get(`session:${id}`) ?? EMPTY_MONEY;
    const mv = movementBuckets.get(`session:${id}`) ?? EMPTY_MOVEMENT;
    return {
      id,
      branch_id: branch,
      counter_no: counterNo,
      business_date: businessDate,
      origin,
      opened_at: c.opened_at
        ? new Date(c.opened_at as string).toISOString()
        : null,
      float_paisa: num(c.float_paisa ?? 0),
      cash_sales_paisa: sales.cash_sales_paisa,
      manual_return_refunds_paisa: money.manual_return_refunds_paisa,
      customer_receipts_paisa: money.customer_receipts_paisa,
      receiving_paisa: mv.receiving_paisa,
      head_office_out_paisa: mv.head_office_out_paisa,
      expenses_paisa: money.expenses_paisa,
      supplier_payments_paisa: money.supplier_payments_paisa,
      safe_drops_paisa: mv.safe_drops_paisa,
      bank_deposits_paisa: mv.bank_deposits_paisa,
    };
  });

  // Day-level money/movement buckets land on the ONE target row
  // of each (branch, counter, date) — this runtime's own
  // session (moneyTargetRowIds, the dashboard's merge), so the
  // day's money is carried exactly once, by the same row
  // Counter History charges it to.
  const runtimeOrigin = cashCountOriginForRuntime();
  const targets = moneyTargetRowIds(
    assembled.map(
      (a) =>
        ({
          id: a.id,
          branch_id: a.branch_id,
          counter_no: a.counter_no,
          business_date: a.business_date,
          origin: a.origin as "live" | "offline",
          opened_at: a.opened_at,
          closed_at: null,
        }) as unknown as CounterSessionHistoryRow,
    ),
    runtimeOrigin,
  );
  for (const a of assembled) {
    if (!targets.has(a.id)) continue;
    const plainKey = counterSessionKey(a.branch_id, a.counter_no, businessDate);
    const dayMoney = moneyBuckets.get(plainKey) ?? EMPTY_MONEY;
    const dayMv = movementBuckets.get(plainKey) ?? EMPTY_MOVEMENT;
    a.expenses_paisa += dayMoney.expenses_paisa;
    a.supplier_payments_paisa += dayMoney.supplier_payments_paisa;
    a.customer_receipts_paisa += dayMoney.customer_receipts_paisa;
    a.manual_return_refunds_paisa += dayMoney.manual_return_refunds_paisa;
    a.receiving_paisa += dayMv.receiving_paisa;
    a.head_office_out_paisa += dayMv.head_office_out_paisa;
    a.safe_drops_paisa += dayMv.safe_drops_paisa;
    a.bank_deposits_paisa += dayMv.bank_deposits_paisa;
  }

  // Receiving by type per session row: each cash receiving
  // movement lands on the session its stamp belongs to (the
  // movement bucketing's own rule), else on the triple's money
  // target row — the same rows the totals land on above.
  const windowsByTriple = new Map<string, CounterSessionWindow[]>();
  for (const w of windows) {
    const key = `${w.branch_id ?? ""}::${w.counter_no}::${businessDate}`;
    const list = windowsByTriple.get(key) ?? [];
    list.push(w);
    windowsByTriple.set(key, list);
  }
  const targetByTriple = new Map<string, string>();
  for (const a of assembled) {
    if (!targets.has(a.id)) continue;
    targetByTriple.set(
      `${a.branch_id ?? ""}::${a.counter_no}::${businessDate}`,
      a.id,
    );
  }
  const receivingByRowId = new Map<string, Map<string, SessionReceivingType>>();
  for (const m of movements) {
    if (m.kind !== "receiving") continue;
    if (((m.payment_method as string | null) ?? "cash") !== "cash") continue;
    const branch = (m.branch_id as string | null) ?? null;
    const counterNo = num(m.counter_no);
    const triple = `${branch ?? ""}::${counterNo}::${businessDate}`;
    const tripleWindows = windowsByTriple.get(triple) ?? [];
    let rowId: string | null = null;
    if (tripleWindows.length > 1) {
      const assigned = assignSessionWindow(
        tripleWindows,
        m.created_at ? new Date(m.created_at as string).toISOString() : null,
      );
      if (!assigned) continue;
      rowId = assigned.id;
    } else {
      rowId = targetByTriple.get(triple) ?? null;
    }
    if (!rowId) continue;
    const typeName =
      m.h_office_account_id !== null && m.h_office_account_id !== undefined
        ? `Head Office — ${(m.h_office_name as string | null) ?? ""}`.trim()
        : (m.head_code as string | null) === "3000"
          ? "ACC Account"
          : ((m.head_name as string | null) ?? "Other Income");
    let byType = receivingByRowId.get(rowId);
    if (!byType) {
      byType = new Map();
      receivingByRowId.set(rowId, byType);
    }
    const cur = byType.get(typeName) ?? { type_name: typeName, total_paisa: 0, count: 0 };
    cur.total_paisa += num(m.amount_paisa);
    cur.count += 1;
    byType.set(typeName, cur);
  }

  const byRowId = new Map<string, AssembledSession>();
  for (const a of assembled) byRowId.set(a.id, a);
  return {
    byRowId,
    receivingByRowId: new Map(
      [...receivingByRowId].map(([id, byType]) => [
        id,
        [...byType.values()].sort((x, y) => y.total_paisa - x.total_paisa),
      ]),
    ),
  };
}

/**
 * The current-session breakdown for every (branch, counter)
 * bucket of a date range — the range buckets of
 * fetchRangeDrawerBuckets, each with its own session's
 * component lines. Keyed by drawerCounterKey(branch, counter),
 * the same keys the Day Close routes use.
 */
export async function fetchRangeDrawerBreakdowns(
  client: PoolClient,
  from: string,
  to: string,
  branchId?: string | null,
): Promise<Map<string, SessionDrawerBreakdown>> {
  const buckets = await fetchRangeDrawerBuckets(
    client,
    from,
    to,
    branchId ?? null,
  );
  const dates = [...new Set([...buckets.values()].map((b) => b.business_date))];
  const byDate = new Map<
    string,
    Awaited<ReturnType<typeof fetchDaySessionComponents>>
  >();
  for (const d of dates) {
    byDate.set(d, await fetchDaySessionComponents(client, d, branchId ?? null));
  }

  const out = new Map<string, SessionDrawerBreakdown>();
  for (const [key, bucket] of buckets) {
    out.set(key, breakdownForBucket(bucket, byDate.get(bucket.business_date)));
  }
  return out;
}

function breakdownForBucket(
  bucket: DayDrawerBucket,
  day:
    | {
        byRowId: Map<string, AssembledSession>;
        receivingByRowId: Map<string, SessionReceivingType[]>;
      }
    | undefined,
): SessionDrawerBreakdown {
  const base: SessionDrawerBreakdown = {
    branch_id: bucket.branch_id,
    counter_no: bucket.counter_no,
    business_date: bucket.business_date,
    row_id: bucket.row_id,
    open: bucket.open,
    float_paisa: bucket.float_paisa,
    cash_sale_paisa: 0,
    money_received_paisa: 0,
    receiving_paisa: 0,
    owner_cash_out_paisa: 0,
    expenses_paisa: 0,
    supplier_payments_paisa: 0,
    safe_drops_paisa: 0,
    bank_deposits_paisa: 0,
    expected_paisa: bucket.expected_paisa,
    counted_paisa: bucket.counted_paisa,
    variance_paisa:
      bucket.counted_paisa === null
        ? null
        : bucket.counted_paisa - bucket.expected_paisa,
    receiving_by_type: [],
  };
  if (!day || !bucket.row_id) return base;
  let row = day.byRowId.get(bucket.row_id);
  // True duplicate rows of one session (same opened_at) share
  // one window: the bucketing charges the first of them. If the
  // picked row carries nothing but a sibling of the same
  // session does, read the sibling's figures — one session, one
  // hisaab (Counter History dedupes the same way).
  if (row && componentsSum(row) === row.float_paisa) {
    const sibling = [...day.byRowId.values()].find(
      (a) =>
        a.id !== row!.id &&
        a.branch_id === row!.branch_id &&
        a.counter_no === row!.counter_no &&
        a.origin === row!.origin &&
        a.opened_at === row!.opened_at &&
        componentsSum(a) !== a.float_paisa,
    );
    if (sibling) row = sibling;
  }
  if (!row) return base;
  return {
    ...base,
    float_paisa: row.float_paisa,
    cash_sale_paisa: row.cash_sales_paisa - row.manual_return_refunds_paisa,
    money_received_paisa: row.customer_receipts_paisa,
    receiving_paisa: row.receiving_paisa,
    owner_cash_out_paisa: row.head_office_out_paisa,
    expenses_paisa: row.expenses_paisa,
    supplier_payments_paisa: row.supplier_payments_paisa,
    safe_drops_paisa: row.safe_drops_paisa,
    bank_deposits_paisa: row.bank_deposits_paisa,
    receiving_by_type: day.receivingByRowId.get(row.id) ?? [],
  };
}

/** One date's breakdowns (the branch Day Close's shape). */
export async function fetchDayDrawerBreakdowns(
  client: PoolClient,
  businessDate: string,
  branchId?: string | null,
): Promise<Map<string, SessionDrawerBreakdown>> {
  return fetchRangeDrawerBreakdowns(client, businessDate, businessDate, branchId);
}
