import type { PoolClient } from "pg";
import {
  summarizeDayClose,
  type DayCloseManualReturnRow,
  type DayCloseSaleRow,
} from "@/lib/retail-day-close";
import { splitLegsFromStored } from "@/lib/retail-split";
import { cashYouShouldHavePaisa } from "@/lib/retail-day-close-easy";
import {
  PENDING_DAY_CLOSE_LOOKBACK_DAYS,
  addDaysIso,
  pendingBucketKey,
  pendingDayAutoCloseBuckets,
  pendingDayCloses,
  pendingDaySettle,
  pendingFloorDate,
  type PendingBucket,
  type PendingClearBucket,
  type PendingDay,
  type PendingDayFigures,
} from "@/lib/retail-pending-day-close";
import { fetchShiftAutoCloseEnabled } from "@/lib/retail-shift-settings-store";
import {
  businessShiftDateSql,
  shiftDateSql,
  type ShiftSettings,
} from "@/lib/retail-shift-time";
import {
  CashCloseGuardError,
  autoCloseForgottenShifts,
  cashCountOriginForRuntime,
  fetchCounterDrawerExpected,
  forceSettleCashBucket,
  submitCashCount,
  type AutoClosedShift,
} from "@/lib/retail-cash-counts-store";
import { CashVarianceHitError } from "@/lib/retail-cash-variance-hit-store";
import { HeldBillsPendingError } from "@/lib/retail-held-receipts";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import {
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";

// Pending Shift Closes — the DB layer (moved out of the route,
// owner Dec 28, 2026, so the whole pending-day machine — list,
// bulk clear, owner force clear — is one tested unit and the
// route stays a thin auth/scope shell).
//
// THE SOLID GUARANTEE (owner Dec 28, 2026: "aisi situation aani
// hi nahi chahiye ke din kisi wajah se clear na ho"): every
// pending day, of ANY age and ANY shape — no session row, a
// session of another counter or branch, a negative expected
// figure, held bills in the way, a day from months ago — has
// THREE working roads out, and a failure on any road is named
// with its day and its reason, never a silent skip and never a
// false success:
//   1. the normal Settle popup (Shift Close for that date),
//   2. Clear all pending days (bulk, per-bucket SAVEPOINT),
//   3. the owner's special Force clear for that one day
//      (forceClearPendingDay below): tries the normal close
//      first, and when the normal close refuses for ANY
//      technical reason, writes the counted close directly at
//      the day's own figure — the day always closes.

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

interface DayAcc {
  sales: DayCloseSaleRow[];
  manualReturns: DayCloseManualReturnRow[];
  expensesPaisa: number;
  moneyReceivedPaisa: number;
  supplierPaymentsPaisa: number;
  receivingPaisa: number;
  ownerCashOutPaisa: number;
  safeDropsPaisa: number;
  bankDepositsPaisa: number;
  floatPaisa: number;
  activity: boolean;
  /** Tills that sold that day, keyed by branch::counter. */
  counters: Map<string, PendingBucket>;
  /** Still-open sessions of the day (settle target for a day
   *  with money activity but no sales). */
  openSessions: PendingBucket[];
}

function emptyAcc(): DayAcc {
  return {
    sales: [],
    manualReturns: [],
    expensesPaisa: 0,
    moneyReceivedPaisa: 0,
    supplierPaymentsPaisa: 0,
    receivingPaisa: 0,
    ownerCashOutPaisa: 0,
    safeDropsPaisa: 0,
    bankDepositsPaisa: 0,
    floatPaisa: 0,
    activity: false,
    counters: new Map(),
    openSessions: [],
  };
}

function dateOf(v: unknown): string {
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

/**
 * The earliest date before today that is still unclosed, or
 * null when every older day is closed (owner Dec 28, 2026).
 * Set-based DISTINCT probes only — bucket sets and activity
 * dates, never figure rows — so scanning the whole history
 * stays cheap. The filters mirror computePendingDays exactly
 * (same sources, same branch scope, same coverage rule via
 * pendingDaySettle), so the date this returns is a date the
 * full computation will also call pending.
 */
export async function findPendingFloorDate(
  client: PoolClient,
  args: { branchId: string | null; shift: ShiftSettings; today: string },
): Promise<string | null> {
  const { branchId, shift, today } = args;
  const branchCond = (col: string, vals: unknown[]) => {
    if (branchId === null) return "";
    vals.push(branchId);
    return ` AND ${col} = $${vals.length}`;
  };
  interface FloorDay {
    hasActivity: boolean;
    selling: Map<string, PendingBucket>;
    counted: PendingBucket[];
    countedAny: PendingBucket[];
    openSessions: PendingBucket[];
  }
  const days = new Map<string, FloorDay>();
  const acc = (date: string) => {
    let a = days.get(date);
    if (!a) {
      a = { hasActivity: false, selling: new Map(), counted: [], countedAny: [], openSessions: [] };
      days.set(date, a);
    }
    return a;
  };
  const bucketOf = (r: Record<string, unknown>): PendingBucket => ({
    branch_id: (r.branch_id as string | null) ?? null,
    counter_no: num(r.counter_no),
  });

  // Selling buckets + sale activity dates (non-void bills only,
  // the same rule as the full computation).
  {
    const vals: unknown[] = [today];
    const res = await client.query(
      `SELECT DISTINCT ${shiftDateSql("s.created_at", shift)} AS d, s.branch_id, s.counter_no
         FROM retail_sales s
        WHERE s.status <> 'void'
          AND ${shiftDateSql("s.created_at", shift)} < $1::date${branchCond("s.branch_id", vals)}`,
      vals,
    );
    for (const r of res.rows) {
      const a = acc(dateOf(r.d));
      a.hasActivity = true;
      const b = bucketOf(r);
      a.selling.set(`${b.branch_id ?? ""}::${b.counter_no}`, b);
    }
  }
  // Counted buckets (coverage), with the scoped view's
  // NULL-branch mapping mirrored from the full computation.
  {
    const vals: unknown[] = [today];
    const res = await client.query(
      `SELECT DISTINCT business_date AS d, branch_id, counter_no
         FROM retail_cash_counts
        WHERE counted_cash_paisa IS NOT NULL
          AND business_date < $1::date${branchId !== null ? ` AND (branch_id = $${vals.push(branchId)} OR branch_id IS NULL)` : ""}`,
      vals,
    );
    for (const r of res.rows) {
      const a = acc(dateOf(r.d));
      a.counted.push(bucketOf(r));
      if (branchId !== null && !r.branch_id) {
        a.counted.push({ branch_id: branchId, counter_no: num(r.counter_no) });
      }
    }
  }
  // Counted buckets in ANY branch scope (owner Dec 28, 2026):
  // an activity-only day is closed by a counted close for its
  // date wherever that close is stamped — the floor probe must
  // apply the same scope-blind rule as the full computation,
  // or an ancient day closed on a foreign branch would widen
  // the window for a day the list itself calls closed.
  {
    const res = await client.query(
      `SELECT DISTINCT business_date AS d, branch_id, counter_no
         FROM retail_cash_counts
        WHERE counted_cash_paisa IS NOT NULL
          AND business_date < $1::date`,
      [today],
    );
    for (const r of res.rows) {
      acc(dateOf(r.d)).countedAny.push(bucketOf(r));
    }
  }
  // Still-open sessions.
  {
    const res = await client.query(
      `SELECT DISTINCT business_date AS d, branch_id, counter_no
         FROM retail_cash_counts
        WHERE counted_cash_paisa IS NULL AND opened_at IS NOT NULL
          AND business_date < $1::date`,
      [today],
    );
    for (const r of res.rows) {
      acc(dateOf(r.d)).openSessions.push(bucketOf(r));
    }
  }
  // Remaining activity sources (dates only): manual returns
  // (whole-shop scope), cross-day returns, cross-day void
  // refunds, cash expenses, cash payments, cash till movements.
  const markDates = async (sql: string, vals: unknown[]) => {
    const res = await client.query(sql, vals);
    for (const r of res.rows) acc(dateOf(r.d)).hasActivity = true;
  };
  if (branchId === null) {
    await markDates(
      `SELECT DISTINCT ${shiftDateSql("r.created_at", shift)} AS d
         FROM retail_sale_returns r
        WHERE r.sale_id IS NULL
          AND ${shiftDateSql("r.created_at", shift)} < $1::date`,
      [today],
    );
  }
  {
    const vals: unknown[] = [today];
    await markDates(
      `SELECT DISTINCT ${shiftDateSql("r.created_at", shift)} AS d
         FROM retail_sale_returns r
         JOIN retail_sales s ON s.id = r.sale_id
         LEFT JOIN users u ON u.id = r.created_by
        WHERE r.refund_paisa > 0
          AND ${shiftDateSql("r.created_at", shift)} < $1::date
          AND (${shiftDateSql("r.created_at", shift)} <> ${shiftDateSql("s.created_at", shift)}
               OR COALESCE(r.till_counter_no, u.till_counter_no) IS DISTINCT FROM s.counter_no
               OR r.branch_id IS DISTINCT FROM s.branch_id)${branchCond("r.branch_id", vals)}`,
      vals,
    );
  }
  {
    const vals: unknown[] = [today];
    await markDates(
      `SELECT DISTINCT ${shiftDateSql("s.voided_at", shift)} AS d
         FROM retail_sales s
        WHERE s.status = 'void' AND s.voided_at IS NOT NULL
          AND s.void_cash_refund_paisa > 0
          AND ${shiftDateSql("s.voided_at", shift)} < $1::date
          AND (${shiftDateSql("s.voided_at", shift)} <> ${shiftDateSql("s.created_at", shift)}
               OR s.void_till_counter_no IS DISTINCT FROM s.counter_no
               OR s.void_branch_id IS DISTINCT FROM s.branch_id)${branchCond("s.void_branch_id", vals)}`,
      vals,
    );
  }
  {
    const vals: unknown[] = [today];
    await markDates(
      `SELECT DISTINCT expense_date AS d FROM expenses
        WHERE expense_date < $1::date
          AND status = 'active' AND source_cash_count_id IS NULL
          AND paid_from = 'cash'${branchCond("branch_id", vals)}`,
      vals,
    );
  }
  for (const table of ["credit_transactions", "supplier_transactions"]) {
    const vals: unknown[] = [today];
    await markDates(
      `SELECT DISTINCT ${shiftDateSql("created_at", shift)} AS d FROM ${table}
        WHERE kind = 'payment'
          AND COALESCE(payment_method, 'cash') = 'cash'
          AND ${shiftDateSql("created_at", shift)} < $1::date${branchCond("branch_id", vals)}`,
      vals,
    );
  }
  {
    const vals: unknown[] = [today];
    await markDates(
      `SELECT DISTINCT ${businessShiftDateSql("business_date", "created_at", shift)} AS d
         FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} < $1::date
          AND source_cash_count_id IS NULL
          AND kind IN ('receiving', 'owner_cash_out')
          AND payment_method = 'cash'${branchCond("branch_id", vals)}`,
      vals,
    );
  }
  return pendingFloorDate(
    [...days.entries()].map(([date, a]) => ({
      date,
      hasActivity: a.hasActivity,
      selling: [...a.selling.values()],
      counted: a.counted,
      countedAnyScope: a.countedAny,
      openSessions: a.openSessions,
    })),
  );
}

/**
 * The pending-days computation, shared by GET (list), POST
 * clear-all and POST force-clear so every road settles EXACTLY
 * the days the banner shows — same cores, same coverage rule
 * (pendingDaySettle). `from` is the caller's MINIMUM window
 * start (31 days): findPendingFloorDate widens it back to the
 * earliest still-unclosed day, however old (owner Dec 28,
 * 2026), so age alone can never hide a pending day.
 */
export async function computePendingDays(
  client: PoolClient,
  args: {
    branchId: string | null;
    shift: ShiftSettings;
    from: string;
    yesterday: string;
    today: string;
  },
): Promise<PendingDay[]> {
  const { branchId, shift, yesterday, today } = args;
  const floorDate = await findPendingFloorDate(client, { branchId, shift, today });
  const from = floorDate && floorDate < args.from ? floorDate : args.from;
  const branchCond = (col: string, vals: unknown[]) => {
    if (branchId === null) return "";
    vals.push(branchId);
    return ` AND ${col} = $${vals.length}`;
  };
  const days = new Map<string, DayAcc>();
  const acc = (date: string) => {
    let a = days.get(date);
    if (!a) {
      a = emptyAcc();
      days.set(date, a);
    }
    return a;
  };

  // Sales rows in the window -> Shift Close core per day.
  const saleVals: unknown[] = [from, yesterday];
  const saleRes = await client.query(
    `SELECT ${shiftDateSql("s.created_at", shift)} AS sale_date,
            s.branch_id, b.name AS branch_name, s.counter_no,
            s.cashier_user_id, u.full_name AS cashier_name,
            s.status, s.payment_method, s.payment_status, s.subtotal_paisa,
            s.discount_paisa, s.total_paisa, s.amount_received_paisa,
            s.returned_paisa, s.returned_refund_paisa,
            s.returned_credit_paisa, s.returned_gross_paisa,
            s.returned_discount_paisa, s.return_offset_paisa,
            s.split_legs,
            ${returnedRefundElsewhereSql(shift)},
            ${voidRefundElsewhereSql(shift)}
       FROM retail_sales s
       LEFT JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users u ON u.id = s.cashier_user_id
      WHERE ${shiftDateSql("s.created_at", shift)} >= $1::date
        AND ${shiftDateSql("s.created_at", shift)} <= $2::date${branchCond("s.branch_id", saleVals)}
      ORDER BY s.created_at ASC, s.id ASC`,
    saleVals,
  );
  for (const r of saleRes.rows) {
    const a = acc(dateOf(r.sale_date));
    // A void-only day has no hisaab to settle (owner sense:
    // "Sale Rs 0" pending rows are confusion) — only a real
    // bill makes the day pending.
    if (r.status !== "void") {
      a.activity = true;
      const bucket: PendingBucket = {
        branch_id: (r.branch_id as string | null) ?? null,
        counter_no: num(r.counter_no),
      };
      a.counters.set(
        `${bucket.branch_id ?? ""}::${bucket.counter_no}`,
        bucket,
      );
    }
    a.sales.push({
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
      returned_paisa: num(r.returned_paisa),
      returned_refund_paisa: num(r.returned_refund_paisa),
      returned_refund_elsewhere_paisa: num(r.returned_refund_elsewhere_paisa ?? 0),
    void_refund_elsewhere_paisa: num(r.void_refund_elsewhere_paisa ?? 0),
      returned_credit_paisa: num(r.returned_credit_paisa),
      returned_gross_paisa: num(r.returned_gross_paisa),
      returned_discount_paisa: num(r.returned_discount_paisa),
      return_offset_paisa: num(r.return_offset_paisa),
      split_legs: splitLegsFromStored(r.split_legs),
    });
  }

  // Manual (bill-less) returns: whole-shop scope only, the same
  // rule the Shift Close page uses (they carry no branch).
  if (branchId === null) {
    const mrRes = await client.query(
      `SELECT ${shiftDateSql("r.created_at", shift)} AS ret_date,
              r.created_by AS cashier_user_id,
              u.full_name AS cashier_name, r.total_paisa, r.refund_paisa
         FROM retail_sale_returns r
         LEFT JOIN users u ON u.id = r.created_by
        WHERE r.sale_id IS NULL
          AND ${shiftDateSql("r.created_at", shift)} >= $1::date
          AND ${shiftDateSql("r.created_at", shift)} <= $2::date`,
      [from, yesterday],
    );
    for (const r of mrRes.rows) {
      const a = acc(dateOf(r.ret_date));
      a.activity = true;
      a.manualReturns.push({
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        total_paisa: num(r.total_paisa),
        refund_paisa: num(r.refund_paisa),
      });
    }
  }

  // (Mixfix A1) Bill-return refunds paid on a different day /
  // counter / branch than the sale leave the PAYING day's
  // drawer (cash-only rows; the sale day excludes them via
  // returned_refund_elsewhere_paisa above).
  {
    const vals: unknown[] = [from, yesterday];
    const crossRes = await client.query(
      `SELECT ${shiftDateSql("r.created_at", shift)} AS ret_date,
              r.created_by AS cashier_user_id,
              u.full_name AS cashier_name, r.total_paisa, r.refund_paisa
         FROM retail_sale_returns r
         LEFT JOIN users u ON u.id = r.created_by
         JOIN retail_sales s ON s.id = r.sale_id
        WHERE r.refund_paisa > 0
          AND ${shiftDateSql("r.created_at", shift)} >= $1::date
          AND ${shiftDateSql("r.created_at", shift)} <= $2::date
          AND (${shiftDateSql("r.created_at", shift)} <> ${shiftDateSql("s.created_at", shift)}
               OR COALESCE(r.till_counter_no, u.till_counter_no) IS DISTINCT FROM s.counter_no
               OR r.branch_id IS DISTINCT FROM s.branch_id)${branchCond("r.branch_id", vals)}`,
      vals,
    );
    for (const r of crossRes.rows) {
      const a = acc(dateOf(r.ret_date));
      a.activity = true;
      a.manualReturns.push({
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        total_paisa: num(r.total_paisa),
        refund_paisa: num(r.refund_paisa),
        cash_only: true,
      });
    }
  }

  // (248, mix3 A) Cross-day/counter/branch void refunds leave
  // the PAYING day's drawer (cash-only rows; the sale day
  // keeps the cash via void_refund_elsewhere_paisa above).
  {
    const vals: unknown[] = [from, yesterday];
    const voidRes = await client.query(
      `SELECT ${shiftDateSql("s.voided_at", shift)} AS ret_date,
              COALESCE(s.voided_by, s.cashier_user_id) AS cashier_user_id,
              u.full_name AS cashier_name, s.total_paisa,
              s.void_cash_refund_paisa AS refund_paisa
         FROM retail_sales s
         LEFT JOIN users u ON u.id = COALESCE(s.voided_by, s.cashier_user_id)
        WHERE s.status = 'void' AND s.voided_at IS NOT NULL
          AND s.void_cash_refund_paisa > 0
          AND ${shiftDateSql("s.voided_at", shift)} >= $1::date
          AND ${shiftDateSql("s.voided_at", shift)} <= $2::date
          AND (${shiftDateSql("s.voided_at", shift)} <> ${shiftDateSql("s.created_at", shift)}
               OR s.void_till_counter_no IS DISTINCT FROM s.counter_no
               OR s.void_branch_id IS DISTINCT FROM s.branch_id)${branchCond("s.void_branch_id", vals)}`,
      vals,
    );
    for (const r of voidRes.rows) {
      const a = acc(dateOf(r.ret_date));
      a.activity = true;
      a.manualReturns.push({
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        total_paisa: num(r.total_paisa),
        refund_paisa: num(r.refund_paisa),
        cash_only: true,
      });
    }
  }

  // Cash expenses (drawer truth; Cash Shortage hits excluded —
  // the variance is not an expense of the day it records).
  const expVals: unknown[] = [from, yesterday];
  const expRes = await client.query(
    `SELECT expense_date, COALESCE(SUM(amount_paisa), 0) AS total
       FROM expenses
      WHERE expense_date >= $1::date AND expense_date <= $2::date
        AND status = 'active' AND source_cash_count_id IS NULL
        AND paid_from = 'cash'${branchCond("branch_id", expVals)}
      GROUP BY expense_date`,
    expVals,
  );
  for (const r of expRes.rows) {
    const a = acc(dateOf(r.expense_date));
    a.activity = true;
    a.expensesPaisa = num(r.total);
  }

  // Cash customer receipts + cash supplier payments.
  for (const [table, key] of [
    ["credit_transactions", "moneyReceivedPaisa"],
    ["supplier_transactions", "supplierPaymentsPaisa"],
  ] as const) {
    const vals: unknown[] = [from, yesterday];
    const res = await client.query(
      `SELECT ${shiftDateSql("created_at", shift)} AS d,
              COALESCE(-SUM(amount_paisa), 0) AS total
         FROM ${table}
        WHERE kind = 'payment'
          AND COALESCE(payment_method, 'cash') = 'cash'
          AND ${shiftDateSql("created_at", shift)} >= $1::date
          AND ${shiftDateSql("created_at", shift)} <= $2::date${branchCond("branch_id", vals)}
        GROUP BY 1`,
      vals,
    );
    for (const r of res.rows) {
      const a = acc(dateOf(r.d));
      a.activity = true;
      a[key] = num(r.total);
    }
  }

  // Till movements: receiving / Head Office / safe drops /
  // bank deposits (close-linked deposits excluded, same rule
  // as the Shift Close page — the close records them itself).
  const movVals: unknown[] = [from, yesterday];
  const movRes = await client.query(
    `SELECT ${businessShiftDateSql("business_date", "created_at", shift)} AS business_date, kind, payment_method,
            COALESCE(SUM(amount_paisa), 0) AS total
       FROM retail_cash_movements
      WHERE ${businessShiftDateSql("business_date", "created_at", shift)} >= $1::date AND ${businessShiftDateSql("business_date", "created_at", shift)} <= $2::date
        AND source_cash_count_id IS NULL${branchCond("branch_id", movVals)}
      GROUP BY 1, kind, payment_method`,
    movVals,
  );
  for (const r of movRes.rows) {
    const a = acc(dateOf(r.business_date));
    if (r.kind === "safe_drop") a.safeDropsPaisa = num(r.total);
    if (r.kind === "bank_deposit") a.bankDepositsPaisa = num(r.total);
    if (r.kind === "receiving" && r.payment_method === "cash") {
      a.receivingPaisa = num(r.total);
      a.activity = true;
    }
    if (r.kind === "owner_cash_out" && r.payment_method === "cash") {
      a.ownerCashOutPaisa = num(r.total);
      a.activity = true;
    }
  }

  // Opening float recorded for the day + which days already
  // have a counted close in scope.
  const floatVals: unknown[] = [from, yesterday];
  const floatRes = await client.query(
    `SELECT business_date, COALESCE(SUM(float_paisa), 0) AS total FROM (
       SELECT DISTINCT ON (business_date, branch_id, counter_no)
              business_date, float_paisa, created_at
         FROM retail_cash_counts
        WHERE business_date >= $1::date AND business_date <= $2::date${branchCond("branch_id", floatVals)}
        ORDER BY business_date, branch_id, counter_no, created_at DESC
     ) latest GROUP BY business_date`,
    floatVals,
  );
  for (const r of floatRes.rows) {
    acc(dateOf(r.business_date)).floatPaisa = num(r.total);
  }
  const closedVals: unknown[] = [from, yesterday];
  const closedRes = await client.query(
    `SELECT DISTINCT business_date, branch_id, counter_no FROM retail_cash_counts
      WHERE business_date >= $1::date AND business_date <= $2::date
        AND counted_cash_paisa IS NOT NULL${branchId !== null ? ` AND (branch_id = $${closedVals.push(branchId)} OR branch_id IS NULL)` : ""}`,
    closedVals,
  );
  // A day is closed only when EVERY till that sold that day
  // has counted (mix audit Dec 17): one counter's close must
  // not hide another counter's pending day. Coverage + the
  // settle target come from pendingDaySettle (owner Dec 26:
  // the popup used to open on the viewer's own till, so the
  // selling counter never got closed and the day — and every
  // day behind it — stayed pending forever).
  const countedByDate = new Map<string, PendingBucket[]>();
  for (const r of closedRes.rows) {
    const d = dateOf(r.business_date);
    let list = countedByDate.get(d);
    if (!list) { list = []; countedByDate.set(d, list); }
    list.push({
      branch_id: (r.branch_id as string | null) ?? null,
      counter_no: num(r.counter_no),
    });
    // Legacy NULL-branch counted row covers its counter in
    // the scoped branch view.
    if (branchId !== null && !r.branch_id) {
      list.push({ branch_id: branchId, counter_no: num(r.counter_no) });
    }
  }
  // Counted closes for the window in ANY branch scope (owner
  // Dec 28, 2026): the scope-blind coverage set for days with
  // no selling buckets — see pendingDaySettle. Without this a
  // close stamped on another branch (a synced row, an
  // all-branches close) left the day pending in this scope
  // forever while force-clear in the wider scope called the
  // same day already closed.
  const countedAnyByDate = new Map<string, PendingBucket[]>();
  {
    const anyRes = await client.query(
      `SELECT DISTINCT business_date, branch_id, counter_no FROM retail_cash_counts
        WHERE business_date >= $1::date AND business_date <= $2::date
          AND counted_cash_paisa IS NOT NULL`,
      [from, yesterday],
    );
    for (const r of anyRes.rows) {
      const d = dateOf(r.business_date);
      let list = countedAnyByDate.get(d);
      if (!list) { list = []; countedAnyByDate.set(d, list); }
      list.push({
        branch_id: (r.branch_id as string | null) ?? null,
        counter_no: num(r.counter_no),
      });
    }
  }
  // Still-open sessions (an activity-only day settles by
  // closing that session). A still-open session also makes
  // the day pending on its own (owner Dec 28, 2026): a shift
  // that was opened and never closed is a stuck day even when
  // no money moved — the owner sees it here and can clear it
  // by any of the three roads, like every other pending day.
  const openRes = await client.query(
    `SELECT id, business_date, branch_id, counter_no FROM retail_cash_counts
      WHERE business_date >= $1::date AND business_date <= $2::date
        AND counted_cash_paisa IS NULL AND opened_at IS NOT NULL
      ORDER BY business_date ASC, created_at ASC`,
    [from, yesterday],
  );
  for (const r of openRes.rows) {
    const a = acc(dateOf(r.business_date));
    a.activity = true;
    a.openSessions.push({
      branch_id: (r.branch_id as string | null) ?? null,
      counter_no: num(r.counter_no),
      // (Owner Dec 29, 2026) The open session's own row id:
      // when this bucket becomes the settle target, the popup
      // closes exactly this row.
      count_id: (r.id as string | null) ?? null,
    });
  }
  const closedDates: string[] = [];
  const coverageByDate = new Map<
    string,
    ReturnType<typeof pendingDaySettle>
  >();
  for (const [date, a] of days) {
    const cov = pendingDaySettle({
      selling: [...a.counters.values()],
      counted: countedByDate.get(date) ?? [],
      countedAnyScope: countedAnyByDate.get(date) ?? [],
      openSessions: a.openSessions,
    });
    coverageByDate.set(date, cov);
    if (cov.closed) closedDates.push(date);
  }

  const activity: PendingDayFigures[] = [];
  for (const [date, a] of days) {
    if (!a.activity) continue;
    const summary = summarizeDayClose(a.sales, a.manualReturns);
    const cov = coverageByDate.get(date);
    // (Owner Dec 29, 2026) The owner's one-popup clear works on
    // named buckets: every unsettled selling bucket plus every
    // still-open session row (the stuck shift itself), each with
    // its own drawer's "cash you should have" — so the popup the
    // owner sees and the rows the clear writes are the same
    // list, computed here once.
    const clearBuckets: PendingClearBucket[] = [];
    {
      const byKey = new Map<string, PendingBucket>();
      for (const b of cov?.unsettled ?? []) byKey.set(pendingBucketKey(b), b);
      for (const b of cov?.stuckSessions ?? []) byKey.set(pendingBucketKey(b), b);
      for (const b of byKey.values()) {
        const drawer = await fetchCounterDrawerExpected(
          client,
          date,
          b.counter_no,
          b.branch_id,
        );
        // (Owner Dec 30, 2026) The bucket's own tenders from
        // the day's bills (the same rows this list counted) —
        // the clear popup shows Sale / Cash / Card beside the
        // cash figure, so the day's real sale is on the screen
        // before anyone counts.
        const bucketSales = a.sales.filter(
          (s) =>
            s.counter_no === b.counter_no &&
            (s.branch_id ?? null) === (b.branch_id ?? null),
        );
        const bucketSummary = summarizeDayClose(bucketSales, []).consolidated;
        clearBuckets.push({
          counter_no: b.counter_no,
          branch_id: b.branch_id,
          count_id: b.count_id ?? null,
          expected_paisa: drawer.expected_paisa,
          float_paisa: drawer.float_paisa,
          total_sale_paisa: bucketSummary.total_paisa,
          cash_sale_paisa: bucketSummary.cash_paisa,
          card_sale_paisa:
            bucketSummary.card_paisa +
            bucketSummary.bank_transfer_paisa +
            bucketSummary.jazzcash_paisa +
            bucketSummary.easypaisa_paisa,
        });
      }
      clearBuckets.sort((x, y) => x.counter_no - y.counter_no);
    }
    const dayExpected = cashYouShouldHavePaisa({
      floatPaisa: a.floatPaisa,
      cashSalePaisa: summary.consolidated.cash_paisa,
      moneyReceivedPaisa: a.moneyReceivedPaisa,
      receivingPaisa: a.receivingPaisa,
      ownerCashOutPaisa: a.ownerCashOutPaisa,
      expensesPaisa: a.expensesPaisa,
      safeDropsPaisa: a.safeDropsPaisa,
      supplierPaymentsPaisa: a.supplierPaymentsPaisa,
      bankDepositsPaisa: a.bankDepositsPaisa,
    });
    activity.push({
      date,
      bills: summary.consolidated.bills,
      total_sale_paisa: summary.consolidated.total_paisa,
      cash_sale_paisa: summary.consolidated.cash_paisa,
      expenses_paisa: a.expensesPaisa,
      float_paisa: a.floatPaisa,
      unsettled_counters: cov?.unsettled ?? [],
      stuck_sessions: cov?.stuckSessions ?? [],
      clear_buckets: clearBuckets,
      settle_counter_no: cov?.settle?.counter_no ?? null,
      settle_branch_id: cov?.settle?.branch_id ?? null,
      settle_count_id: cov?.settle?.count_id ?? null,
      cash_expected_paisa: dayExpected,
      // (Owner Dec 31, 2026) The screen figure never shows
      // minus cash: the raw day-level figure went to
      // −Rs 91,728 on the owner's MAIN because the day's whole
      // supplier payments and expenses outweigh its cash sale
      // in the day books, while the counter's own drawer figure
      // (the clear buckets above) is the one a close counts.
      // Floor the DISPLAY at Rs 0 and say why, in plain words,
      // on the same screen.
      cash_expected_display_paisa: Math.max(0, dayExpected),
      cash_expected_note:
        dayExpected < 0
          ? "This day's recorded cash payments and expenses are more than the cash it took, so the whole-day figure would be below Rs 0 — a drawer cannot hold minus cash. Each counter's own Shift Close figure (in the clear popup) is the figure to count."
          : null,
    });
  }
  return pendingDayCloses({ today, activity, closedDates });
}


export interface AutoClosePendingDaysOutcome {
  /** Shifts settled by the shift sweep (autoCloseForgottenShifts). */
  shifts: AutoClosedShift[];
  /** Past days this sweep closed completely (date strings). */
  days: string[];
  /** Buckets written for those days. */
  buckets: number;
  /** Pending days left after the sweep (recomputed truth). */
  pending_count_after: number;
}

/**
 * The FULL Auto Close sweep (owner Dec 31, 2026 — migration
 * 267, default ON): after a day ends, nothing that was left
 * open stays pending.
 *   1. Forgotten SHIFTS settle first (autoCloseForgottenShifts)
 *      at their own "Cash you should have", tagged Auto closed.
 *   2. Then every day that is STILL pending — all its shifts
 *      closed but the day itself open (a selling bucket that
 *      never had a session row, an activity-only day) — settles
 *      bucket by bucket through forceSettleCashBucket at the
 *      same figures the pending list itself computes
 *      (pendingDayAutoCloseBuckets over the day's clear
 *      buckets), each row stamped auto_closed + day_auto_closed
 *      so the Daily Closing Report tags it as an Auto day close.
 * Counted = expected by construction (floored at Rs 0), so the
 * variance follows the locked counted − expected formula and
 * the next session's opening carries from the counted figure
 * exactly as a manual close's does — no formula is changed and
 * no journal hit is posted (the force-settle road's standing
 * rule). A day is only reported closed when the recomputed
 * pending list no longer holds it — never a false success.
 * Explicit OFF in Settings: the sweep does nothing at all.
 * Runs inside the caller's transaction; the session read, the
 * pending-days read and the dashboard read call it first, so
 * the first screen after login already shows the truth.
 */
export async function autoClosePendingDays(
  client: PoolClient,
  args: {
    tenantId: string;
    userId: string;
    shift: ShiftSettings;
    today: string;
  },
): Promise<AutoClosePendingDaysOutcome> {
  const { tenantId, userId, shift, today } = args;
  const empty: AutoClosePendingDaysOutcome = {
    shifts: [],
    days: [],
    buckets: 0,
    pending_count_after: 0,
  };
  if (!(await fetchShiftAutoCloseEnabled(client))) return empty;
  const shifts = await autoCloseForgottenShifts(client, tenantId, {
    today,
    actorUserId: userId,
  });
  // Cheap gate first: the set-based floor probe answers whether
  // ANY past day is still unclosed, so a clean shop never pays
  // for the full pending computation on every read.
  const floor = await findPendingFloorDate(client, {
    branchId: null,
    shift,
    today,
  });
  if (!floor) {
    return { ...empty, shifts };
  }
  const yesterday = addDaysIso(today, -1);
  const from = addDaysIso(today, -PENDING_DAY_CLOSE_LOOKBACK_DAYS);
  const pending = await computePendingDays(client, {
    branchId: null,
    shift,
    from,
    yesterday,
    today,
  });
  if (pending.length === 0) return { ...empty, shifts };
  const fallbackCounterNo = await ensureTillCounterNo(
    client,
    tenantId,
    userId,
  ).catch(() => null);
  const closedDays: string[] = [];
  let bucketsWritten = 0;
  for (const day of pending) {
    const plan = pendingDayAutoCloseBuckets(day, fallbackCounterNo);
    if (plan.noFallback) continue;
    let dayFailed = false;
    for (const bucket of plan.buckets) {
      try {
        await forceSettleCashBucket(client, tenantId, userId, {
          businessDate: day.date,
          counterNo: bucket.counter_no,
          branchId: bucket.branch_id,
          expectedPaisa: bucket.expected_paisa,
          floatPaisa: bucket.float_paisa,
          note: "Auto closed — this day was left pending after its shifts closed, and Auto Close is ON in Settings. Closed at the cash it should have.",
          countId: bucket.count_id,
          autoClosed: true,
          dayAutoClosed: true,
        });
        bucketsWritten++;
      } catch (e) {
        dayFailed = true;
        logClearFailure("auto-close pending day", day.date, bucket.counter_no, e);
      }
    }
    if (!dayFailed) closedDays.push(day.date);
  }
  const after = await computePendingDays(client, {
    branchId: null,
    shift,
    from,
    yesterday,
    today,
  });
  const stillPending = new Set(after.map((d) => d.date));
  return {
    shifts,
    days: closedDays.filter((d) => !stillPending.has(d)),
    buckets: bucketsWritten,
    pending_count_after: after.length,
  };
}

/** Plain-English reason one clear bucket could not settle,
 *  named per day in the response (owner Dec 27, 2026: a failed
 *  clear must say WHICH day and WHY, never fail whole in
 *  silence). Known error shapes keep their own wording. A raw
 *  database error keeps its code AND its constraint name in
 *  the reason (owner Dec 28, 2026): the old wording hid both
 *  behind "a linked record could not be written", so the
 *  owner's real days failed on a constraint nobody could name
 *  from the screen — the next failure must name the record
 *  that blocked it. The full error is also logged at the
 *  catch sites below. */
export function clearAllFailureReason(e: unknown): string {
  if (e instanceof CashVarianceHitError) {
    return String(e.payload.error ?? "The cash difference for this day could not be recorded.");
  }
  if (e instanceof CashCloseGuardError) {
    return String(e.payload.error ?? "This close was not recorded.");
  }
  if (e instanceof HeldBillsPendingError) {
    return String(
      (e as { payload?: { error?: unknown } }).payload?.error ??
        "Held bills are still pending — retrieve or clear them first, then clear the days.",
    );
  }
  const code = (e as { code?: string } | null)?.code;
  if (code === "23514") {
    return "A figure was outside its allowed range — this app copy is missing the negative-expected update. Update the app, then clear again.";
  }
  if (code === "23503" || code === "23505" || code === "23502") {
    const constraint = (e as { constraint?: string } | null)?.constraint;
    const blockedBy = constraint
      ? ` (blocked by: ${constraint})`
      : ` (database code ${code})`;
    return `A linked record for this day could not be written${blockedBy}. Nothing for this day was changed.`;
  }
  return "This day could not be settled. Nothing for this day was changed.";
}

/** The raw error behind a failed clear bucket, logged in full
 *  (owner Dec 28, 2026) — the banner carries the plain reason,
 *  the server log carries the code, constraint and message, so
 *  a failure on the owner's real data can always be diagnosed
 *  after the fact instead of guessed at. */
function logClearFailure(where: string, date: string, counterNo: number, e: unknown): void {
  const err = e as { code?: string; constraint?: string; table?: string; message?: string } | null;
  console.error(
    `[pending-clear] ${where} failed for ${date} counter ${counterNo}: ` +
      `code=${err?.code ?? "-"} constraint=${err?.constraint ?? "-"} ` +
      `table=${err?.table ?? "-"} message=${err?.message ?? String(e)}`,
  );
}

/**
 * The buckets one pending day must close, shared by clear-all
 * and force-clear: every unsettled selling bucket, else the
 * day's settle target (its still-open session), else — an
 * activity-only day with no bucket of its own — the owner's
 * till bucket carrying the DAY's figure (fallbackDay). No
 * fallback available is reported, never silently skipped.
 */
function pendingDayBuckets(
  day: PendingDay,
  fallbackCounterNo: number | null,
): { buckets: PendingBucket[]; fallbackDay: boolean; noFallback: boolean } {
  const buckets: PendingBucket[] =
    day.unsettled_counters && day.unsettled_counters.length > 0
      ? [...day.unsettled_counters]
      : day.settle_counter_no != null
        ? [
            {
              branch_id: day.settle_branch_id ?? null,
              counter_no: day.settle_counter_no,
              count_id: day.settle_count_id ?? null,
            },
          ]
        : [];
  // (Owner Dec 31, 2026) A still-open (stuck) session of the
  // day is a settle target in its own right, WITH its row id:
  // a bucket close that ignores the open row lands on the
  // counted neighbour and leaves the shift open — the day then
  // stays pending behind a "successful" clear (the Dec 27
  // clear-all trap). Every stuck row is named here so the
  // close lands on THAT row.
  for (const s of day.stuck_sessions ?? []) {
    const key = `${s.branch_id ?? ""}::${s.counter_no}`;
    if (!buckets.some((b) => `${b.branch_id ?? ""}::${b.counter_no}` === key)) {
      buckets.push({ branch_id: s.branch_id, counter_no: s.counter_no, count_id: s.count_id ?? null });
    } else if (s.count_id) {
      const existingBucket = buckets.find((b) => `${b.branch_id ?? ""}::${b.counter_no}` === key);
      if (existingBucket && !existingBucket.count_id) existingBucket.count_id = s.count_id;
    }
  }
  const fallbackDay = buckets.length === 0;
  if (fallbackDay && fallbackCounterNo != null) {
    buckets.push({ branch_id: null, counter_no: fallbackCounterNo });
  }
  return { buckets, fallbackDay, noFallback: fallbackDay && fallbackCounterNo == null };
}

export interface PendingClearFailure {
  date: string;
  counter_no: number;
  error: string;
}

export interface ClearAllPendingOutcome {
  cleared_days: number;
  cleared_buckets: number;
  pending_count_after: number;
  pending_after: string[];
  failures: PendingClearFailure[];
  dates: string[];
}

/**
 * Clear ALL pending days in scope in one go (owner Dec 26,
 * 2026: "Ap sari shifty clear kro"). Every unsettled bucket of
 * every pending day is closed through submitCashCount — the
 * same chokepoint the Shift Close popup uses — at counted =
 * that bucket's own expected figure, so the variance is 0 and
 * no shortage/extra hit is created. A negative-expected bucket
 * counts Rs 0 (counted cash can never be negative; its
 * expected snapshot stays honestly negative — migration 263 —
 * and the variance follows the locked counted − expected
 * formula). Every bucket settles in its own SAVEPOINT inside
 * the one transaction (owner Dec 27, 2026): one bucket's
 * failure rolls back only itself and is reported by day name
 * with its reason — it can never block every other day. An
 * activity-only day settles on the owner's till bucket
 * carrying the day's own expected figure — never a silent
 * skip. The outcome reports the pending count afterwards,
 * recomputed with the same computation.
 */
export async function clearAllPendingDays(
  client: PoolClient,
  args: {
    tenantId: string;
    userId: string;
    branchId: string | null;
    shift: ShiftSettings;
    from: string;
    yesterday: string;
    today: string;
  },
): Promise<ClearAllPendingOutcome> {
  const { tenantId, userId, branchId, shift, from, yesterday, today } = args;
  let days = await computePendingDays(client, { branchId, shift, from, yesterday, today });
  // (Owner Dec 29, 2026) "Clear all" means ALL: pressed from a
  // branch scope it must still settle days that are pending
  // only in the wider scope (their selling bucket sits on
  // another branch) — the same union rule as the per-day force
  // clear. A scoped pass that silently skipped such a day
  // reported success while the day stayed pending.
  if (branchId) {
    const wider = await computePendingDays(client, { branchId: null, shift, from, yesterday, today });
    const seen = new Set(days.map((d) => d.date));
    days = [...days, ...wider.filter((d) => !seen.has(d.date))];
  }
  let clearedBuckets = 0;
  let clearedDays = 0;
  const fallbackCounterNo = await ensureTillCounterNo(
    client,
    tenantId,
    userId,
  ).catch(() => null);
  const failures: PendingClearFailure[] = [];
  for (const day of days) {
    const { buckets, fallbackDay, noFallback } = pendingDayBuckets(day, fallbackCounterNo);
    if (noFallback) {
      failures.push({
        date: day.date,
        counter_no: 0,
        error: "This day had money activity but no sale and no open session, and no till counter is set for your user — it cannot be settled automatically.",
      });
    }
    let dayFailed = noFallback;
    for (const bucket of buckets) {
      await client.query("SAVEPOINT pending_clear_bucket");
      try {
        const drawer = await fetchCounterDrawerExpected(
          client,
          day.date,
          bucket.counter_no,
          bucket.branch_id,
        );
        // A fallback bucket carries the DAY's expected figure
        // (the one the banner showed); a real bucket carries
        // its own drawer's figure. Counted follows the same
        // figure, variance 0 — except a negative figure counts
        // Rs 0 (counted cash is never negative; the variance
        // follows counted − expected).
        const settleExpected = fallbackDay
          ? day.cash_expected_paisa
          : drawer.expected_paisa;
        await submitCashCount(
          client,
          tenantId,
          userId,
          {
            counter_no: bucket.counter_no,
            business_date: day.date,
            branch_id: bucket.branch_id,
            float_paisa: drawer.float_paisa,
            counted_cash_paisa: Math.max(settleExpected, 0),
            note: "Pending days cleared in bulk by the owner (testing days, Dec 26, 2026).",
            denominations_paisa: null,
          },
          settleExpected,
          null,
          {
            noAdoptCountedBranch: true,
            ...(bucket.count_id ? { targetCountId: bucket.count_id } : {}),
          },
        );
        await client.query("RELEASE SAVEPOINT pending_clear_bucket");
        clearedBuckets++;
      } catch (e) {
        await client.query("ROLLBACK TO SAVEPOINT pending_clear_bucket").catch(() => {});
        await client.query("RELEASE SAVEPOINT pending_clear_bucket").catch(() => {});
        logClearFailure("clear-all", day.date, bucket.counter_no, e);
        dayFailed = true;
        failures.push({
          date: day.date,
          counter_no: bucket.counter_no,
          error: clearAllFailureReason(e),
        });
      }
    }
    if (!dayFailed) clearedDays++;
  }
  // The after-count is the truth the button reports: with a
  // branch scope it is the wider count, so "all clear" is only
  // ever said when nothing is pending anywhere.
  const after = await computePendingDays(client, { branchId: null, shift, from, yesterday, today });
  return {
    cleared_days: clearedDays,
    cleared_buckets: clearedBuckets,
    pending_count_after: after.length,
    pending_after: after.map((d) => d.date),
    failures,
    dates: days.map((d) => d.date),
  };
}

export interface ForceClearBucketOutcome {
  counter_no: number;
  branch_id: string | null;
  /** "normal" = the standard close accepted it; "force" = the
   *  normal close refused (reason kept) and the counted close
   *  was written directly at the day's own figure. */
  via: "normal" | "force";
  reason?: string;
}

export interface ForceClearPendingOutcome {
  date: string;
  cleared: boolean;
  buckets: ForceClearBucketOutcome[];
  pending_count_after: number;
  error?: string;
}

/**
 * The owner's special clear for ONE pending day (owner
 * Dec 28, 2026 — the third road of the solid guarantee). For
 * every bucket of the day it first tries the NORMAL close
 * (submitCashCount, the same chokepoint as Settle and
 * clear-all). When the normal close refuses for ANY reason —
 * the held-bills guard, a variance hit that cannot post into
 * a closed accounting period, a legacy constraint — that
 * bucket is rolled back and the counted close is written
 * DIRECTLY at the bucket's own expected figure via
 * forceSettleCashBucket, with the refusal reason recorded in
 * the outcome (and in the route's audit entry). A day that is
 * not pending answers so by name. After the writes the day is
 * recomputed: `cleared` is true only when the day is really
 * gone from the pending list — never a false success.
 */
export async function forceClearPendingDay(
  client: PoolClient,
  args: {
    tenantId: string;
    userId: string;
    branchId: string | null;
    shift: ShiftSettings;
    date: string;
    from: string;
    yesterday: string;
    today: string;
  },
): Promise<ForceClearPendingOutcome> {
  const { tenantId, userId, branchId, shift, date, from, yesterday, today } = args;
  // (Owner Dec 29, 2026) The owner names ONE day: when that day
  // is not pending in the caller's branch scope but IS pending
  // in the all-branches scope, the force clear works on the
  // wider scope — the same day the pending list shows. "That
  // day is not pending — it is already closed" is only ever
  // answered when the day is closed in EVERY scope; a scope
  // the day never touched can no longer contradict the list.
  // (Owner Dec 31, 2026) The lookup uses the caller's REAL
  // window — the exact inputs the pending LIST was computed
  // with — never a synthetic one-day window: two windows can
  // bucket the same bills differently (shift-date edges, floor
  // widening), and the clear then answered "already closed"
  // about a day the list in front of the owner called pending.
  // One computation, one truth, for list and clear alike.
  let effectiveBranchId = branchId;
  let dayWindow = { branchId: effectiveBranchId, shift, from, yesterday, today };
  let found = await computePendingDays(client, dayWindow);
  let day = found.find((d) => d.date === date);
  if (!day && effectiveBranchId !== null) {
    effectiveBranchId = null;
    dayWindow = { branchId: effectiveBranchId, shift, from, yesterday, today };
    found = await computePendingDays(client, dayWindow);
    day = found.find((d) => d.date === date);
  }
  const recount = async () =>
    (await computePendingDays(client, { branchId: effectiveBranchId, shift, from, yesterday, today })).length;
  if (!day) {
    return {
      date,
      cleared: false,
      buckets: [],
      pending_count_after: await recount(),
      error: "That day is not pending — it is already closed.",
    };
  }
  const fallbackCounterNo = await ensureTillCounterNo(
    client,
    tenantId,
    userId,
  ).catch(() => null);
  const { buckets, fallbackDay, noFallback } = pendingDayBuckets(day, fallbackCounterNo);
  if (noFallback) {
    return {
      date,
      cleared: false,
      buckets: [],
      pending_count_after: await recount(),
      error: "This day had money activity but no sale and no open session, and no till counter is set for your user — it cannot be settled automatically.",
    };
  }
  const outcomes: ForceClearBucketOutcome[] = [];
  for (const bucket of buckets) {
    const drawer = await fetchCounterDrawerExpected(
      client,
      day.date,
      bucket.counter_no,
      bucket.branch_id,
    );
    const settleExpected = fallbackDay
      ? day.cash_expected_paisa
      : drawer.expected_paisa;
    await client.query("SAVEPOINT pending_force_bucket");
    try {
      await submitCashCount(
        client,
        tenantId,
        userId,
        {
          counter_no: bucket.counter_no,
          business_date: day.date,
          branch_id: bucket.branch_id,
          float_paisa: drawer.float_paisa,
          counted_cash_paisa: Math.max(settleExpected, 0),
          note: "Pending day force-cleared by the owner — normal close accepted it.",
          denominations_paisa: null,
        },
        settleExpected,
        null,
        {
          noAdoptCountedBranch: true,
          ...(bucket.count_id ? { targetCountId: bucket.count_id } : {}),
        },
      );
      await client.query("RELEASE SAVEPOINT pending_force_bucket");
      outcomes.push({
        counter_no: bucket.counter_no,
        branch_id: bucket.branch_id,
        via: "normal",
      });
    } catch (e) {
      await client.query("ROLLBACK TO SAVEPOINT pending_force_bucket").catch(() => {});
      await client.query("RELEASE SAVEPOINT pending_force_bucket").catch(() => {});
      logClearFailure("force-clear normal close", day.date, bucket.counter_no, e);
      const reason = clearAllFailureReason(e);
      await forceSettleCashBucket(client, tenantId, userId, {
        businessDate: day.date,
        counterNo: bucket.counter_no,
        branchId: bucket.branch_id,
        expectedPaisa: settleExpected,
        floatPaisa: drawer.float_paisa,
        note: "Pending day force-cleared by the owner — the normal close was blocked, so this close was written directly at the cash it should have.",
      });
      outcomes.push({
        counter_no: bucket.counter_no,
        branch_id: bucket.branch_id,
        via: "force",
        reason,
      });
    }
  }
  const after = await computePendingDays(client, dayWindow);
  const stillPending = after.some((d) => d.date === date);
  return {
    date,
    cleared: !stillPending,
    buckets: outcomes,
    pending_count_after: await recount(),
    ...(stillPending
      ? { error: "This day is still pending after the force clear — nothing was hidden; please report this day." }
      : {}),
  };
}

export interface OwnerClearBucketOutcome {
  counter_no: number;
  branch_id: string | null;
  via: "normal" | "force";
  counted_paisa: number;
  reason?: string;
}

export interface OwnerClearPendingOutcome {
  date: string;
  cleared: boolean;
  buckets: OwnerClearBucketOutcome[];
  pending_count_after: number;
  error?: string;
}

/**
 * The owner's ONE simple clear for a stuck day, run from MAIN
 * (owner Dec 29, 2026 — "owner ko access do ke owner b clear kr
 * sky; shift open close ko easy kro, pacheeda na kro"). The
 * owner never has to visit the counter's machine: this finds
 * the day's real stuck rows WHEREVER they sit — any branch, any
 * counter, an open session hiding beside a counted row in the
 * same bucket — and settles those exact rows, at the counted
 * figure the OWNER typed in the popup (or the drawer's own
 * "cash you should have" when he leaves the field as shown),
 * with his reason written on the close and in the audit.
 *
 * Per bucket the NORMAL close is tried first (targeted at the
 * open row itself when there is one); when it refuses for any
 * technical reason the counted close is written directly onto
 * that same row. Duplicate open rows of a settled bucket are
 * swept with it — a day never stays half-cleared behind a
 * parallel row. `cleared` is true only when the recomputed
 * pending list no longer holds the day — never a false success.
 */
export async function ownerClearPendingDay(
  client: PoolClient,
  args: {
    tenantId: string;
    userId: string;
    branchId: string | null;
    shift: ShiftSettings;
    date: string;
    from: string;
    yesterday: string;
    today: string;
    counted?: { counter_no: number; branch_id: string | null; counted_paisa: number }[];
    reason?: string | null;
  },
): Promise<OwnerClearPendingOutcome> {
  const { tenantId, userId, shift, date, from, yesterday, today } = args;
  const reason = (args.reason ?? "").trim().slice(0, 300);
  // (Owner Dec 31, 2026) Same rule as the force clear: the day
  // is looked up with the caller's REAL list window, so the
  // clear can never contradict the pending list on screen.
  let effectiveBranchId = args.branchId;
  let dayWindow = { branchId: effectiveBranchId, shift, from, yesterday, today };
  let found = await computePendingDays(client, dayWindow);
  let day = found.find((d) => d.date === date);
  if (!day && effectiveBranchId !== null) {
    effectiveBranchId = null;
    dayWindow = { branchId: effectiveBranchId, shift, from, yesterday, today };
    found = await computePendingDays(client, dayWindow);
    day = found.find((d) => d.date === date);
  }
  const recount = async () =>
    (await computePendingDays(client, { branchId: effectiveBranchId, shift, from, yesterday, today })).length;
  if (!day) {
    return {
      date,
      cleared: false,
      buckets: [],
      pending_count_after: await recount(),
      error: "That day is not pending — it is already closed.",
    };
  }
  const ownerCounted = new Map<string, number>();
  for (const c of args.counted ?? []) {
    ownerCounted.set(`${c.branch_id ?? ""}::${c.counter_no}`, c.counted_paisa);
  }
  let buckets: PendingClearBucket[] = day.clear_buckets ?? [];
  let fallbackDay = false;
  if (buckets.length === 0) {
    // Activity-only day: no bucket of its own — the clear lands
    // on the owner's till bucket at the day's own figure, the
    // same fallback clear-all and force-clear use.
    const fallbackCounterNo = await ensureTillCounterNo(client, tenantId, userId).catch(() => null);
    if (fallbackCounterNo == null) {
      return {
        date,
        cleared: false,
        buckets: [],
        pending_count_after: await recount(),
        error: "This day had money activity but no sale and no open session, and no till counter is set for your user — it cannot be settled automatically.",
      };
    }
    fallbackDay = true;
    buckets = [{
      counter_no: fallbackCounterNo,
      branch_id: null,
      count_id: null,
      expected_paisa: day.cash_expected_paisa,
      float_paisa: day.float_paisa,
    }];
  }
  const noteBase = reason
    ? `Cleared by the owner from MAIN — ${reason}`
    : "Cleared by the owner from MAIN in one click.";
  const outcomes: OwnerClearBucketOutcome[] = [];
  const settledCounters = new Set<number>();
  for (const bucket of buckets) {
    const key = `${bucket.branch_id ?? ""}::${bucket.counter_no}`;
    const typed = ownerCounted.get(key);
    const counted = Math.max(typed != null ? Math.round(typed) : bucket.expected_paisa, 0);
    settledCounters.add(bucket.counter_no);
    await client.query("SAVEPOINT owner_clear_bucket");
    try {
      await submitCashCount(
        client,
        tenantId,
        userId,
        {
          counter_no: bucket.counter_no,
          business_date: day.date,
          branch_id: bucket.branch_id,
          float_paisa: bucket.float_paisa,
          counted_cash_paisa: counted,
          note: noteBase,
          denominations_paisa: null,
        },
        bucket.expected_paisa,
        null,
        {
          noAdoptCountedBranch: true,
          ...(bucket.count_id ? { targetCountId: bucket.count_id } : {}),
        },
      );
      await client.query("RELEASE SAVEPOINT owner_clear_bucket");
      outcomes.push({ counter_no: bucket.counter_no, branch_id: bucket.branch_id, via: "normal", counted_paisa: counted });
    } catch (e) {
      await client.query("ROLLBACK TO SAVEPOINT owner_clear_bucket").catch(() => {});
      await client.query("RELEASE SAVEPOINT owner_clear_bucket").catch(() => {});
      logClearFailure("owner-clear normal close", day.date, bucket.counter_no, e);
      const why = clearAllFailureReason(e);
      await forceSettleCashBucket(client, tenantId, userId, {
        businessDate: day.date,
        counterNo: bucket.counter_no,
        branchId: bucket.branch_id,
        countId: bucket.count_id,
        expectedPaisa: bucket.expected_paisa,
        countedPaisa: counted,
        floatPaisa: bucket.float_paisa,
        note: `${noteBase} The normal close was blocked (${why}), so this close was written directly.`,
      });
      outcomes.push({ counter_no: bucket.counter_no, branch_id: bucket.branch_id, via: "force", counted_paisa: counted, reason: why });
    }
  }
  // Parallel open rows of a settled counter (duplicate session
  // rows of the same bucket, branch-compatible) clear with the
  // day at their own drawer figure — a stuck twin row must not
  // keep the counter blocked after its day was cleared.
  for (const counterNo of settledCounters) {
    const openRows = await client.query(
      `SELECT id, branch_id FROM retail_cash_counts
        WHERE business_date = $1::date AND counter_no = $2
          AND origin = $3 AND opened_at IS NOT NULL
          AND counted_cash_paisa IS NULL
        ORDER BY created_at ASC`,
      [day.date, counterNo, cashCountOriginForRuntime()],
    );
    for (const row of openRows.rows as Record<string, unknown>[]) {
      const rowBranch = (row.branch_id as string | null) ?? null;
      const drawer = await fetchCounterDrawerExpected(client, day.date, counterNo, rowBranch);
      await forceSettleCashBucket(client, tenantId, userId, {
        businessDate: day.date,
        counterNo,
        branchId: rowBranch,
        countId: row.id as string,
        expectedPaisa: drawer.expected_paisa,
        floatPaisa: drawer.float_paisa,
        note: `${noteBase} (Parallel open shift row of the same day, cleared with it.)`,
      });
    }
  }
  void fallbackDay;
  const after = await computePendingDays(client, dayWindow);
  const stillPending = after.some((d) => d.date === date);
  return {
    date,
    cleared: !stillPending,
    buckets: outcomes,
    pending_count_after: await recount(),
    ...(stillPending
      ? { error: "This day is still pending after the clear — nothing was hidden; please report this day." }
      : {}),
  };
}
