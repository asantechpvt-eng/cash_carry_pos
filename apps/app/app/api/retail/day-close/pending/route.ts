import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  forbidden,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  summarizeDayClose,
  type DayCloseManualReturnRow,
  type DayCloseSaleRow,
} from "@/lib/retail-day-close";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { splitLegsFromStored } from "@/lib/retail-split";
import { cashYouShouldHavePaisa } from "@/lib/retail-day-close-easy";
import {
  PENDING_DAY_CLOSE_LOOKBACK_DAYS,
  addDaysIso,
  pendingDayCloses,
  pendingDaySettle,
  type PendingBucket,
  type PendingDay,
  type PendingDayFigures,
} from "@/lib/retail-pending-day-close";
import {
  businessShiftDateSql,
  currentShiftDate,
  shiftDateSql,
  type ShiftSettings,
} from "@/lib/retail-shift-time";
import {
  fetchCounterDrawerExpected,
  submitCashCount,
} from "@/lib/retail-cash-counts-store";
import { CashVarianceHitError } from "@/lib/retail-cash-variance-hit-store";
import { HeldBillsPendingError } from "@/lib/retail-held-receipts";
import { pgErrorResponse } from "@/lib/pg-errors";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import {
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";

// GET /api/retail/day-close/pending?branch=<id|all>
// — Pending Shift Closes (owner Dec 10 ~14:00: kal day close miss ho
// gaya, kitne din pending hain aur har din ka hisaab saaf dikhe,
// confusion khatam). A day before today with money activity and
// no counted day-close row is pending; settle oldest first via
// the normal Shift Close popup for that date.
//
// Owner/supervisor only, branch lock like Day Close (owner
// picks all/one branch, supervisor bound to their own). Figures
// are the SAME cores the Shift Close screens use: sale buckets from
// summarizeDayClose, cash expected from cashYouShouldHavePaisa —
// a pending day's figures tie to that day's Shift Close page.
const ROLES = ["owner", "supervisor"] as const;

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

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;

  const branchParam = new URL(req.url).searchParams.get("branch");

  // (231, owner Dec 10) Pending shifts are SHIFT dates, oldest first.
  const { meta, shift, tillCounterNo } = await withTenant(session.tenantId, async (client) => ({
    meta: await fetchReportScopeMeta(client, session.tenantId, session.userId),
    shift: await fetchShiftSettings(client),
    tillCounterNo: await ensureTillCounterNo(client, session.tenantId, session.userId),
  }));
  const today = currentShiftDate(new Date(), shift);
  const yesterday = addDaysIso(today, -1);
  const from = addDaysIso(today, -PENDING_DAY_CLOSE_LOOKBACK_DAYS);
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
  ) {
    return badRequest("Unknown branch");
  }
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: null,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = scoped.scope.branchId;

  const pending = await withTenant(session.tenantId, async (client) =>
    computePendingDays(client, { branchId, shift, from, yesterday, today }),
  );

  return NextResponse.json({
    today,
    pending_count: pending.length,
    pending,
    till_counter_no: tillCounterNo,
    branch_filter: branchId ?? "all",
  });
}


/**
 * The pending-days computation, shared by GET (list) and POST
 * (bulk clear) so the clear settles EXACTLY the days the banner
 * shows — same cores, same coverage rule (pendingDaySettle).
 */
async function computePendingDays(
  client: PoolClient,
  args: {
    branchId: string | null;
    shift: ShiftSettings;
    from: string;
    yesterday: string;
    today: string;
  },
): Promise<PendingDay[]> {
  const { branchId, shift, from, yesterday, today } = args;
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
  const dateOf = (v: unknown) =>
    v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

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
  // Still-open sessions (an activity-only day settles by
  // closing that session).
  const openRes = await client.query(
    `SELECT business_date, branch_id, counter_no FROM retail_cash_counts
      WHERE business_date >= $1::date AND business_date <= $2::date
        AND counted_cash_paisa IS NULL AND opened_at IS NOT NULL
      ORDER BY business_date ASC, created_at ASC`,
    [from, yesterday],
  );
  for (const r of openRes.rows) {
    acc(dateOf(r.business_date)).openSessions.push({
      branch_id: (r.branch_id as string | null) ?? null,
      counter_no: num(r.counter_no),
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
    activity.push({
      date,
      bills: summary.consolidated.bills,
      total_sale_paisa: summary.consolidated.total_paisa,
      cash_sale_paisa: summary.consolidated.cash_paisa,
      expenses_paisa: a.expensesPaisa,
      float_paisa: a.floatPaisa,
      unsettled_counters: cov?.unsettled ?? [],
      settle_counter_no: cov?.settle?.counter_no ?? null,
      settle_branch_id: cov?.settle?.branch_id ?? null,
      cash_expected_paisa: cashYouShouldHavePaisa({
        floatPaisa: a.floatPaisa,
        cashSalePaisa: summary.consolidated.cash_paisa,
        moneyReceivedPaisa: a.moneyReceivedPaisa,
        receivingPaisa: a.receivingPaisa,
        ownerCashOutPaisa: a.ownerCashOutPaisa,
        expensesPaisa: a.expensesPaisa,
        safeDropsPaisa: a.safeDropsPaisa,
        supplierPaymentsPaisa: a.supplierPaymentsPaisa,
        bankDepositsPaisa: a.bankDepositsPaisa,
      }),
    });
  }
  return pendingDayCloses({ today, activity, closedDates });
}
// POST /api/retail/day-close/pending — clear ALL pending days
// in scope in one go (owner Dec 26, 2026: "Ap sari shifty
// clear kro" — the days still pending were pre-go-live TESTING
// days; settling them one by one, oldest first, was the only
// road, and a negative-expected day could not settle at all).
//
// OWNER ONLY. Every unsettled bucket of every pending day is
// closed through submitCashCount — the same chokepoint the
// Shift Close popup uses — at counted = that bucket's own
// expected figure, so the variance is 0 and no shortage/extra
// hit is created. A negative-expected bucket counts Rs 0
// (counted cash can never be negative; its expected snapshot
// stays honestly negative — migration 263 — and the variance
// follows the locked counted − expected formula, exactly the
// close the owner tried by hand on Sun, 13 Dec). Every bucket
// settles in its own SAVEPOINT inside the one transaction
// (owner Dec 27, 2026): one bucket's failure rolls back only
// itself and is reported by day name with its reason — it can
// never again block every other day. An activity-only day
// (no sale, no open session) settles on the owner's till
// bucket carrying the day's own expected figure — never a
// silent skip. The response reports how many days/buckets
// cleared, the failures, and the pending count afterwards,
// recomputed with the same GET computation.
/** Plain-English reason one clear-all bucket could not settle,
 *  named per day in the response (owner Dec 27, 2026: a failed
 *  clear must say WHICH day and WHY, never fail whole in
 *  silence). Known error shapes keep their own wording; a raw
 *  database error is summarised, never dumped. */
function clearAllFailureReason(e: unknown): string {
  if (e instanceof CashVarianceHitError) {
    return String(e.payload.error ?? "The cash difference for this day could not be recorded.");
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
    return "A linked record for this day could not be written. Nothing for this day was changed.";
  }
  return "This day could not be settled. Nothing for this day was changed.";
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body || body.clearAll !== true) {
    return badRequest("Send { clearAll: true } to clear every pending day.");
  }
  const branchParam = new URL(req.url).searchParams.get("branch");
  const { meta, shift } = await withTenant(session.tenantId, async (client) => ({
    meta: await fetchReportScopeMeta(client, session.tenantId, session.userId),
    shift: await fetchShiftSettings(client),
  }));
  const today = currentShiftDate(new Date(), shift);
  const yesterday = addDaysIso(today, -1);
  const from = addDaysIso(today, -PENDING_DAY_CLOSE_LOOKBACK_DAYS);
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
  ) {
    return badRequest("Unknown branch");
  }
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: null,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = scoped.scope.branchId;

  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const days = await computePendingDays(client, {
        branchId,
        shift,
        from,
        yesterday,
        today,
      });
      let clearedBuckets = 0;
      let clearedDays = 0;
      // Fallback bucket counter (owner Dec 27, 2026): an
      // activity-only day — money moved (expenses / payments /
      // receiving) but NO bill was sold and NO session was ever
      // opened — has no selling bucket and no open session, so
      // pendingDaySettle gives it no settle target at all. The
      // old loop turned that into ZERO buckets and silently
      // skipped the day while reporting success (the owner's
      // 20 Dec −Rs 50,001 and 22 Dec −Rs 6,845 days: pending
      // count stayed 2 forever, by every route). Such a day
      // closes on the owner's own till counter, unscoped — a
      // no-sale day is closed by ANY counted close for the
      // date (the coverage rule), and the close carries the
      // DAY's own expected figure the banner showed, so the
      // snapshot and the variance hit match the screen exact.
      const fallbackCounterNo = await ensureTillCounterNo(
        client,
        session.tenantId,
        session.userId,
      ).catch(() => null);
      // Per-bucket isolation (owner Dec 27, 2026): the clear
      // used to run as one all-or-nothing transaction — ONE
      // bucket that could not settle (his two negative-expected
      // days, 20 Dec −Rs 50,001 and 22 Dec −Rs 6,845) rolled
      // EVERY day back, so "Clear all" failed whole and no day
      // moved, by any route. Each bucket now settles inside
      // its own SAVEPOINT: a failure rolls back only that
      // bucket, is recorded with its plain reason, and the
      // rest still clear. The response names the days that
      // could not clear and why — never a silent whole-fail.
      const failures: { date: string; counter_no: number; error: string }[] = [];
      for (const day of days) {
        const buckets: PendingBucket[] =
          day.unsettled_counters && day.unsettled_counters.length > 0
            ? day.unsettled_counters
            : day.settle_counter_no != null
              ? [
                  {
                    branch_id: day.settle_branch_id ?? null,
                    counter_no: day.settle_counter_no,
                  },
                ]
              : [];
        // Activity-only day with no bucket of its own: fall
        // back to the owner's till bucket (above). No fallback
        // available = a named failure, NEVER a silent skip.
        const fallbackDay = buckets.length === 0;
        if (fallbackDay && fallbackCounterNo != null) {
          buckets.push({ branch_id: null, counter_no: fallbackCounterNo });
        }
        if (fallbackDay && fallbackCounterNo == null) {
          failures.push({
            date: day.date,
            counter_no: 0,
            error: "This day had money activity but no sale and no open session, and no till counter is set for your user — it cannot be settled automatically.",
          });
        }
        let dayFailed = fallbackDay && fallbackCounterNo == null;
        for (const bucket of buckets) {
          await client.query("SAVEPOINT pending_clear_bucket");
          try {
            const drawer = await fetchCounterDrawerExpected(
              client,
              day.date,
              bucket.counter_no,
              bucket.branch_id,
            );
            // A fallback bucket carries the DAY's expected
            // figure (the one the banner showed); a real bucket
            // carries its own drawer's figure. Counted follows
            // the same figure, variance 0 — except a negative
            // figure counts Rs 0 (counted cash is never
            // negative; the variance follows counted − expected).
            const settleExpected = fallbackDay
              ? day.cash_expected_paisa
              : drawer.expected_paisa;
            await submitCashCount(
              client,
              session.tenantId,
              session.userId,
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
            );
            await client.query("RELEASE SAVEPOINT pending_clear_bucket");
            clearedBuckets++;
          } catch (e) {
            await client.query("ROLLBACK TO SAVEPOINT pending_clear_bucket").catch(() => {});
            await client.query("RELEASE SAVEPOINT pending_clear_bucket").catch(() => {});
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
      const after = await computePendingDays(client, {
        branchId,
        shift,
        from,
        yesterday,
        today,
      });
      await audit(
        client,
        session,
        "retail.day_close.pending_clear_all",
        "retail_cash_count",
        null,
        {
          cleared_days: clearedDays,
          cleared_buckets: clearedBuckets,
          dates: days.map((d) => d.date),
          pending_count_after: after.length,
          failures,
        },
      );
      return {
        cleared_days: clearedDays,
        cleared_buckets: clearedBuckets,
        pending_count_after: after.length,
        pending_after: after.map((d) => d.date),
        failures,
      };
    });
    return NextResponse.json(outcome, { status: 201 });
  } catch (err) {
    if (err instanceof CashVarianceHitError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    if (err instanceof HeldBillsPendingError) {
      return NextResponse.json(err.payload, { status: err.status });
    }
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
