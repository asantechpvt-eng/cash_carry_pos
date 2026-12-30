import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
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
import { paymentModeLabel } from "@/lib/cash-flow-label";
import { fetchBankBalances } from "@/lib/retail-money-movement-store";
import { listBanks } from "@/lib/retail-banks";
import { fetchBillProfit } from "@/lib/retail-bill-profit-store";
import { fetchTotalPayablePaisa } from "@/lib/retail-supplier-ledger-store";
import {
  businessShiftDateSql,
  currentShiftDate,
  shiftDateSql,
} from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  fetchDrawerAttribution,
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { drawerCounterKey } from "@/lib/retail-drawer-attribution";
import { fetchRangeDrawerBuckets } from "@/lib/retail-cash-counts-store";
import { fetchRangeDrawerBreakdowns } from "@/lib/retail-day-drawer-breakdown";

// GET /api/retail/day-close/owner?from=YYYY-MM-DD&to=YYYY-MM-DD&branch=<id|all>
// — Owner Shift Close (owner Dec 9, 2026 ~19:44: "ak day close ham ny
// owner k liye b bnana hai"): the whole shop's day on one screen.
// Owner/supervisor ONLY — a cashier never sees it (403 here, no menu
// entry), even with the day_close tick; the cashier Shift Close is
// untouched. Branch lock holds: the owner picks all/one branch, a
// supervisor stays bound to their own (resolveReportScope, the same
// scope rule every report uses).
//
// Every figure is the SAME figure its home screen shows, by
// construction: sale/payment buckets come from summarizeDayClose
// (the cashier Shift Close core) over the range's rows; gross profit
// is fetchBillProfit's totals (Bill Wise Gross Profit / A-01 rule);
// bank balances are fetchBankBalances (A-21/A-27 rows, Card Bank and
// bank channels apart); supplier payable is fetchTotalPayablePaisa
// (A-05); khata receivable is the signed credit-ledger sum (Customer
// Ledger). Nothing is recomputed a second way here.
const ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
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

  const params = new URL(req.url).searchParams;
  const branchParam = params.get("branch");

  // (231, owner Dec 10) From/To are SHIFT dates; Today = current shift.
  const { meta, shift } = await withTenant(session.tenantId, async (client) => ({
    meta: await fetchReportScopeMeta(client, session.tenantId, session.userId),
    shift: await fetchShiftSettings(client),
  }));
  const today = currentShiftDate(new Date(), shift);
  const from = params.get("from") ?? today;
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return badRequest("from/to must be in YYYY-MM-DD format");
  }
  if (from > to) return badRequest("from must not be after to");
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

  const result = await withTenant(session.tenantId, async (client) => {
    const branchCond = (col: string, vals: unknown[]) => {
      if (branchId === null) return "";
      vals.push(branchId);
      return ` AND ${col} = $${vals.length}`;
    };

    // Sale rows for the range -> the Shift Close core aggregation.
    const saleVals: unknown[] = [from, to];
    const saleRes = await client.query(
      `SELECT s.branch_id, b.name AS branch_name, s.counter_no,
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
    const rows: DayCloseSaleRow[] = saleRes.rows.map((r) => ({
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
    }));
    // Manual (bill-less) returns attributed to their actor's
    // counter (Dec 15 audit) — branch view includes its own
    // refunds; owner/unattributed refunds stay consolidated-only
    // and are labelled in the drawer attribution breakdown.
    const drawerData = await fetchDrawerAttribution(client, from, to, branchId);
    const manualReturns: DayCloseManualReturnRow[] = drawerData.manualReturns.map(
      (mr) => ({
        cashier_user_id: mr.cashier_user_id,
        cashier_name: mr.cashier_name,
        total_paisa: mr.total_paisa,
        refund_paisa: mr.refund_paisa,
        counter_no: mr.counter_no,
        branch_id: mr.branch_id,
        cash_only: mr.cash_only === true,
      }),
    );
    const summary = summarizeDayClose(rows, manualReturns);

    // Expenses in range (active). Cash expenses feed the drawer
    // formula EXCLUDING Cash Shortage hits (207: the shortage
    // expense IS the variance; counting it would hide the short).
    const expVals: unknown[] = [from, to];
    const expRes = await client.query(
      `SELECT paid_from,
              COALESCE(SUM(amount_paisa), 0) AS total, count(*)::int AS n,
              COALESCE(SUM(amount_paisa) FILTER (WHERE source_cash_count_id IS NULL), 0) AS drawer_total,
              COALESCE(SUM(amount_paisa) FILTER (WHERE source_cash_count_id IS NOT NULL), 0) AS shortage_total
         FROM expenses
        WHERE expense_date >= $1::date AND expense_date <= $2::date
          AND status = 'active'${branchCond("branch_id", expVals)}
        GROUP BY paid_from`,
      expVals,
    );
    let expensesTotal = 0;
    let expensesCount = 0;
    let cashExpensesDrawer = 0;
    let cashShortagePaisa = 0;
    const expensesByPaidFrom: Record<string, number> = {};
    for (const r of expRes.rows) {
      expensesTotal += num(r.total);
      expensesCount += num(r.n);
      expensesByPaidFrom[r.paid_from as string] = num(r.total);
      if (r.paid_from === "cash") cashExpensesDrawer = num(r.drawer_total);
      cashShortagePaisa += num(r.shortage_total);
    }

    // Ledger money in range, by method: supplier payments out,
    // customer receipts in (the ledger rows themselves, so the
    // figures tie to Supplier/Customer Ledger exactly).
    const ledgerByMethod = async (table: string) => {
      const vals: unknown[] = [from, to];
      const res = await client.query(
        `SELECT COALESCE(payment_method, 'cash') AS method,
                COALESCE(-SUM(amount_paisa), 0) AS total, count(*)::int AS n
           FROM ${table}
          WHERE kind = 'payment'
            AND ${shiftDateSql("created_at", shift)} >= $1::date
            AND ${shiftDateSql("created_at", shift)} <= $2::date${branchCond("branch_id", vals)}
          GROUP BY COALESCE(payment_method, 'cash')`,
        vals,
      );
      const byMethod: Record<string, number> = {};
      let total = 0;
      let count = 0;
      for (const r of res.rows) {
        byMethod[r.method as string] = num(r.total);
        total += num(r.total);
        count += num(r.n);
      }
      return { byMethod, total, count };
    };
    const supplierPayments = await ledgerByMethod("supplier_transactions");
    const customerReceipts = await ledgerByMethod("credit_transactions");

    // Drawer: opening float of the FIRST day in range, safe drops +
    // bank deposits in range, latest counted close per counter.
    const floatVals: unknown[] = [from];
    const floatRes = await client.query(
      `SELECT branch_id, counter_no, float_paisa AS total FROM (
         SELECT DISTINCT ON (branch_id, counter_no)
                branch_id, counter_no, float_paisa, created_at
           FROM retail_cash_counts
          WHERE business_date = $1::date${branchCond("branch_id", floatVals)}
          ORDER BY branch_id, counter_no, created_at DESC
       ) latest`,
      floatVals,
    );
    const floatByCounter = new Map<string, number>(
      floatRes.rows.map((r) => [
        drawerCounterKey((r.branch_id as string | null) ?? null, num(r.counter_no)),
        num(r.total),
      ]),
    );
    const movVals: unknown[] = [from, to];
    const movRes = await client.query(
      `SELECT branch_id, counter_no, kind, payment_method, COALESCE(SUM(amount_paisa), 0) AS total
         FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} >= $1::date AND ${businessShiftDateSql("business_date", "created_at", shift)} <= $2::date
          AND source_cash_count_id IS NULL${branchCond("branch_id", movVals)}
        GROUP BY branch_id, counter_no, kind, payment_method`,
      movVals,
    );
    let safeDropsPaisa = 0;
    let bankDepositsPaisa = 0;
    // (223, owner Dec 10) Till receiving in range — Day Close
    // shows it and the drawer adds it, same value as My Today.
    let receivingPaisa = 0;
    let ownerCashOutPaisa = 0;
    const movementsByCounter = new Map<string, { receiving: number; ownerOut: number; drops: number; deposits: number }>();
    for (const r of movRes.rows) {
      const cn = drawerCounterKey((r.branch_id as string | null) ?? null, num(r.counter_no));
      const mc = movementsByCounter.get(cn) ?? { receiving: 0, ownerOut: 0, drops: 0, deposits: 0 };
      if (r.kind === "safe_drop") { safeDropsPaisa += num(r.total); mc.drops += num(r.total); }
      if (r.kind === "bank_deposit") { bankDepositsPaisa += num(r.total); mc.deposits += num(r.total); }
      if (r.kind === "receiving" && r.payment_method === "cash") { receivingPaisa += num(r.total); mc.receiving += num(r.total); }
      if (r.kind === "owner_cash_out" && r.payment_method === "cash") { ownerCashOutPaisa += num(r.total); mc.ownerOut += num(r.total); }
      movementsByCounter.set(cn, mc);
    }
    // (225, owner Dec 10) Receiving by TYPE — the drawer
    // section's split now comes from the current sessions'
    // breakdowns (see the drawer object below), so the split
    // sums to the session Receiving line exactly; the old
    // range-wide query is gone.
    // (226, owner Dec 10 ~04:02) Har entry exact naam — ACC Day
    // Close bhi generic row nahi dikhata.
    const entryVals: unknown[] = [from, to];
    const entriesRes = await client.query(
      `SELECT * FROM (
         SELECT e.created_at, 'expense' AS kind, a.name AS title,
                e.paid_to AS party, e.paid_by, e.note, e.paid_from AS method,
                -e.amount_paisa AS amount_paisa, h.name AS h_office_name
           FROM expenses e JOIN accounts a ON a.id = e.account_id
           LEFT JOIN h_office_accounts h ON h.id = e.h_office_account_id
          WHERE e.expense_date >= $1::date AND e.expense_date <= $2::date
            AND e.status = 'active' AND e.source_cash_count_id IS NULL${branchCond("e.branch_id", entryVals)}
         UNION ALL
         SELECT m.created_at, m.kind,
                CASE WHEN m.kind = 'owner_cash_out' THEN 'Head Office'
                     WHEN m.h_office_account_id IS NOT NULL THEN 'Head Office'
                     WHEN a.code = '3000' THEN 'ACC Account'
                     ELSE COALESCE(a.name, 'Other Income') END,
                m.party_name, NULL AS paid_by, m.note, COALESCE(m.payment_method, 'cash') AS payment_method,
                CASE WHEN m.kind = 'owner_cash_out' THEN -m.amount_paisa
                     ELSE m.amount_paisa END,
                NULL AS h_office_name
           FROM retail_cash_movements m
           LEFT JOIN accounts a ON a.id = m.account_head_id
          WHERE ${businessShiftDateSql("m.business_date", "m.created_at", shift)} >= $1::date AND ${businessShiftDateSql("m.business_date", "m.created_at", shift)} <= $2::date
            AND m.kind IN ('receiving', 'owner_cash_out')
            AND m.source_cash_count_id IS NULL${branchCond("m.branch_id", entryVals)}
         UNION ALL
         SELECT t.created_at, 'customer_receipt', c.name, t.capital_person, NULL, t.note,
                COALESCE(t.payment_method, 'cash'), -t.amount_paisa, NULL AS h_office_name
           FROM credit_transactions t JOIN customers c ON c.id = t.customer_id
          WHERE t.kind = 'payment'
            AND ${shiftDateSql("t.created_at", shift)} >= $1::date
            AND ${shiftDateSql("t.created_at", shift)} <= $2::date${branchCond("t.branch_id", entryVals)}
         UNION ALL
         SELECT t.created_at, 'supplier_payment', sup.name, t.capital_person, NULL, t.note,
                COALESCE(t.payment_method, 'cash'), t.amount_paisa, NULL AS h_office_name
           FROM supplier_transactions t JOIN suppliers sup ON sup.id = t.supplier_id
          WHERE t.kind = 'payment'
            AND ${shiftDateSql("t.created_at", shift)} >= $1::date
            AND ${shiftDateSql("t.created_at", shift)} <= $2::date${branchCond("t.branch_id", entryVals)}

       ) entries ORDER BY created_at`,
      entryVals,
    );
    const moneyEntries = entriesRes.rows.map((r) => ({
      kind: r.kind as string,
      title: r.title as string,
      party: (r.party as string | null) ?? null,
      paid_by: (r.paid_by as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      method: (r.method as string | null) ?? null,
      mode_label: paymentModeLabel((r.method as string | null) ?? null),
      h_office_name: (r.h_office_name as string | null) ?? null,
      amount_paisa: num(r.amount_paisa),
    }));
    const countVals: unknown[] = [from, to];
    const countsRes = await client.query(
      `SELECT c.id, c.branch_id, c.counter_no, c.business_date, c.counted_cash_paisa,
              c.expected_cash_paisa, c.variance_paisa, c.float_paisa,
              c.deposit_paisa, c.next_float_paisa,
              u.full_name AS counted_by_name, b.name AS branch_name
         FROM retail_cash_counts c
         LEFT JOIN users u ON u.id = c.counted_by
         LEFT JOIN branches b ON b.id = c.branch_id
        WHERE c.business_date >= $1::date AND c.business_date <= $2::date
          AND c.counted_cash_paisa IS NOT NULL${branchId !== null ? " AND (c.branch_id = $3 OR c.branch_id IS NULL)" : ""}
        ORDER BY c.business_date DESC, c.created_at DESC`,
      branchId !== null ? [...countVals, branchId] : countVals,
    );
    // (Owner Dec 31, 2026 — Day Close breakdown truth) The
    // current session per (branch, counter) over the range, with
    // its own component lines. Fetched before the closes list so
    // the list and the counted/difference lines can read ONLY
    // the current sessions: before this, the closes list and
    // Counted cash showed the latest counted row of the range —
    // on a close + reopen day that was the PREVIOUS session's
    // count (live: Counted Rs 850 / Difference Rs 0 under a
    // should-have of Rs 865 for a session still open).
    const rangeDrawerBuckets = await fetchRangeDrawerBuckets(
      client,
      from,
      to,
      branchId,
    );
    const rangeBreakdowns = await fetchRangeDrawerBreakdowns(
      client,
      from,
      to,
      branchId,
    );
    const currentCountRowIds = new Set(
      [...rangeDrawerBuckets.values()]
        .map((b) => b.row_id)
        .filter((id): id is string => id !== null),
    );
    const seen = new Set<string>();
    const closes: Record<string, unknown>[] = [];
    for (const r of countsRes.rows) {
      // Only the CURRENT session's own close is listed — an
      // earlier session's close belongs to that session's record
      // (Counter History), never under today's drawer.
      if (!currentCountRowIds.has(r.id as string)) continue;
      const key = `${(r.branch_id as string | null) ?? ""}::${num(r.counter_no)}::${String(r.business_date).slice(0, 10)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const counted = num(r.counted_cash_paisa);
      const variance =
        r.variance_paisa === null ? null : num(r.variance_paisa);
      closes.push({
        branch_id: (r.branch_id as string | null) ?? null,
        branch_name: (r.branch_name as string | null) ?? null,
        counter_no: num(r.counter_no),
        business_date: String(r.business_date).slice(0, 10),
        counted_cash_paisa: counted,
        expected_cash_paisa:
          r.expected_cash_paisa === null ? null : num(r.expected_cash_paisa),
        variance_paisa: variance,
        deposit_paisa: num(r.deposit_paisa ?? 0),
        next_float_paisa:
          r.next_float_paisa === null ? null : num(r.next_float_paisa),
        counted_by_name: (r.counted_by_name as string | null) ?? null,
      });
    }

    const prVals: unknown[] = [from, to];
    const prRes = await client.query(
      `SELECT COALESCE(SUM(total_claim_paisa), 0) AS total, count(*)::int AS n
         FROM retail_purchase_returns
        WHERE status = 'sent' AND sent_at IS NOT NULL
          AND ${shiftDateSql("sent_at", shift)} >= $1::date
          AND ${shiftDateSql("sent_at", shift)} <= $2::date${branchCond("branch_id", prVals)}`,
      prVals,
    );
    const purchaseReturnsPaisa = num(prRes.rows[0]?.total);
    const purchaseReturnsCount = num(prRes.rows[0]?.n);
    const cashSalePaisa = summary.consolidated.cash_paisa;
    // (Owner Dec 30, 2026 — Day Close drawer truth) Per-cycle
    // session rows: a counter's drawer figure is its CURRENT
    // session's expected (latest date in range, current
    // session of that date) — never the range's first float
    // plus the whole range's cash sale, which counts the
    // earlier sessions' sales twice (they were counted into
    // the float at each close). The range sales totals stay
    // range-wide; only the should-have is session-based.
    // (Dec 31) The buckets + breakdowns are fetched above,
    // before the closes list.
    // (Dec 15 audit) Branch tie labelled: Σ counter drawers +
    // owner/unattributed = cash_you_should_have_paisa exact.
    // A counter WITH session rows reads its current session's
    // expected; a counter that sold without any session keeps
    // the range recipe below.
    const drawerAttribution = (() => {
        // Branch-qualified drawers (mix audit Dec 17): same
        // counter number in two branches = two drawers, never one.
        const counterNos = new Set<string>([
          ...summary.counters.map((c) => drawerCounterKey(c.branch_id, c.counter_no)),
          ...drawerData.attribution.countersByBranch.keys(),
          ...movementsByCounter.keys(),
          ...floatByCounter.keys(),
          ...rangeDrawerBuckets.keys(),
        ]);
        const counters = [...counterNos]
          .sort()
          .map((key) => {
            const sep = key.indexOf("::");
            const branchId = key.slice(0, sep) === "" ? null : key.slice(0, sep);
            const cn = Number(key.slice(sep + 2));
            const cashSale = summary.counters
              .filter((c) => c.counter_no === cn && (c.branch_id ?? null) === branchId)
              .reduce((sum, c) => sum + c.cash_paisa, 0);
            const attr = drawerData.attribution.countersByBranch.get(key);
            const mc = movementsByCounter.get(key);
            const bucket = rangeDrawerBuckets.get(key);
            // (Owner Dec 31, 2026) With a session breakdown, the
            // counter's component lines are its CURRENT
            // session's own — the day recipe below survives only
            // for a counter that sold without any session.
            const bd = rangeBreakdowns.get(key);
            return {
              counter_no: cn,
              branch_id: branchId,
              branch_name:
                meta.branches.find((b) => b.id === branchId)?.name ?? null,
              float_paisa: bd?.float_paisa ?? bucket?.float_paisa ?? floatByCounter.get(key) ?? 0,
              cash_sale_paisa: bd?.cash_sale_paisa ?? cashSale,
              money_received_paisa: bd?.money_received_paisa ?? attr?.customer_receipts_paisa ?? 0,
              receiving_paisa: bd?.receiving_paisa ?? mc?.receiving ?? 0,
              owner_cash_out_paisa: bd?.owner_cash_out_paisa ?? mc?.ownerOut ?? 0,
              expenses_paisa: bd?.expenses_paisa ?? attr?.expenses_paisa ?? 0,
              supplier_payments_paisa: bd?.supplier_payments_paisa ?? attr?.supplier_payments_paisa ?? 0,
              safe_drops_paisa: bd?.safe_drops_paisa ?? mc?.drops ?? 0,
              bank_deposits_paisa: bd?.bank_deposits_paisa ?? mc?.deposits ?? 0,
              drawer_paisa: bucket
                ? bucket.expected_paisa
                : cashYouShouldHavePaisa({
                    floatPaisa: floatByCounter.get(key) ?? 0,
                    cashSalePaisa: cashSale,
                    moneyReceivedPaisa: attr?.customer_receipts_paisa ?? 0,
                    receivingPaisa: mc?.receiving ?? 0,
                    ownerCashOutPaisa: mc?.ownerOut ?? 0,
                    expensesPaisa: attr?.expenses_paisa ?? 0,
                    safeDropsPaisa: mc?.drops ?? 0,
                    supplierPaymentsPaisa: attr?.supplier_payments_paisa ?? 0,
                    bankDepositsPaisa: mc?.deposits ?? 0,
                  }),
            };
          });
        const un = drawerData.attribution.unattributed;
        return {
          counters,
          unattributed: {
            label: "Owner / unattributed",
            money_received_paisa: un.customer_receipts_paisa,
            expenses_paisa: un.expenses_paisa,
            supplier_payments_paisa: un.supplier_payments_paisa,
            manual_return_refunds_paisa: un.manual_return_refunds_paisa,
            drawer_paisa: un.net_paisa,
          },
        };
    })();
    // (Owner Dec 31, 2026 — Day Close breakdown truth) The
    // drawer section's lines are the CURRENT sessions'
    // components, summed over counters + the unattributed
    // line, so the printed chain adds up to the should-have
    // exactly: float + cash sale + received + receiving
    // − Head Office − expenses − supplier payments
    // − manual return refunds − drops − deposits
    // = Σ counters' current-session drawers + unattributed.
    // Before this the lines were range-wide (the whole day's
    // cash sale under the last session's float), so the chain
    // demanded the day twice while the headline did not.
    // Counted / Difference follow the same rule: they exist
    // only when EVERY counter's current session is itself
    // counted — an open session has no count, and an earlier
    // session's count is never shown in its place.
    const ctrSum = (pick: (c: (typeof drawerAttribution.counters)[number]) => number) =>
      drawerAttribution.counters.reduce((sum, c) => sum + pick(c), 0);
    const unattr = drawerData.attribution.unattributed;
    const countedBreakdowns = drawerAttribution.counters.map((c) =>
      rangeBreakdowns.get(drawerCounterKey(c.branch_id, c.counter_no)),
    );
    const countedComplete =
      countedBreakdowns.length > 0 &&
      countedBreakdowns.every((bd) => bd !== undefined && bd.counted_paisa !== null);
    const countedTotal = countedComplete
      ? countedBreakdowns.reduce((sum, bd) => sum + (bd?.counted_paisa ?? 0), 0)
      : null;
    const varianceTotal = countedComplete
      ? countedBreakdowns.reduce((sum, bd) => sum + (bd?.variance_paisa ?? 0), 0)
      : null;
    // Receiving by type follows the sessions too — but only
    // when every counter that received has a session
    // breakdown; otherwise the section falls back to the one
    // plain Receiving line (the UI renders the single line
    // when this list is empty), never a day-wide split that
    // would break the chain.
    const receivingSplitComplete = drawerAttribution.counters.every(
      (c) =>
        c.receiving_paisa === 0 ||
        rangeBreakdowns.has(drawerCounterKey(c.branch_id, c.counter_no)),
    );
    const sessionReceivingByType = (() => {
      if (!receivingSplitComplete) return [];
      const byType = new Map<string, { type_name: string; total_paisa: number; count: number }>();
      for (const bd of rangeBreakdowns.values()) {
        for (const t of bd.receiving_by_type) {
          const cur = byType.get(t.type_name) ?? { type_name: t.type_name, total_paisa: 0, count: 0 };
          cur.total_paisa += t.total_paisa;
          cur.count += t.count;
          byType.set(t.type_name, cur);
        }
      }
      return [...byType.values()].sort((a, b) => b.total_paisa - a.total_paisa);
    })();
    const drawer = {
      float_paisa: ctrSum((c) => c.float_paisa),
      cash_sale_paisa: ctrSum((c) => c.cash_sale_paisa),
      money_received_paisa:
        ctrSum((c) => c.money_received_paisa) + unattr.customer_receipts_paisa,
      receiving_paisa: ctrSum((c) => c.receiving_paisa),
      receiving_by_type: sessionReceivingByType,
      purchase_returns_paisa: purchaseReturnsPaisa,
      purchase_returns_count: purchaseReturnsCount,
      money_entries: moneyEntries,
      owner_cash_out_paisa: ctrSum((c) => c.owner_cash_out_paisa),
      cash_expenses_paisa:
        ctrSum((c) => c.expenses_paisa) + unattr.expenses_paisa,
      cash_supplier_payments_paisa:
        ctrSum((c) => c.supplier_payments_paisa) + unattr.supplier_payments_paisa,
      manual_return_refunds_paisa: unattr.manual_return_refunds_paisa,
      safe_drops_paisa: ctrSum((c) => c.safe_drops_paisa),
      bank_deposits_paisa: ctrSum((c) => c.bank_deposits_paisa),
      // (Owner Dec 30, 2026) The should-have IS the drawer
      // tie: Σ counters' current-session drawers + the
      // unattributed line (see drawerAttribution above).
      cash_you_should_have_paisa:
        drawerAttribution.counters.reduce((sum, c) => sum + c.drawer_paisa, 0) +
        drawerAttribution.unattributed.drawer_paisa,
      cash_shortage_paisa: cashShortagePaisa,
      counted_paisa: countedTotal,
      variance_paisa: varianceTotal,
      closes,
      attribution: drawerAttribution,
    };

    // Cash Extra + other income in range (owner Dec 9 ~20:19:
    // "jo extra cash agr ho gya to wo b report mn ana chahey or
    // profit hit ho ga shyd extra cash sy" — yes: Cash Extra is a
    // other-income income row + journal Dr Cash / Cr Other Income
    // (4040), the same basis A-01 and Month Close add to profit).
    const extraVals: unknown[] = [from, to];
    const extraRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa) FILTER (WHERE source_cash_count_id IS NOT NULL), 0) AS cash_extra,
              COALESCE(SUM(amount_paisa), 0) AS other_income
         FROM retail_manual_profits
        WHERE profit_date >= $1::date AND profit_date <= $2::date${branchCond("branch_id", extraVals)}`,
      extraVals,
    );
    const cashExtraPaisa = num(extraRes.rows[0]?.cash_extra);
    const otherIncomePaisa = num(extraRes.rows[0]?.other_income);

    // Bank balances now (all-time position, channels apart).
    const banks = await listBanks(client);
    const balances = await fetchBankBalances(client);
    const channelBalance = (bankId: string, channel: "card" | "bank") =>
      balances.find((x) => x.bank_id === bankId && x.channel === channel)
        ?.balance_paisa ?? 0;
    const bankRows = banks
      .filter((b) => b.is_active)
      .map((b) => ({
        id: b.id,
        name: b.name,
        is_card_bank: b.is_card_bank,
        balance_paisa: channelBalance(b.id, b.is_card_bank ? "card" : "bank"),
      }));

    // Position now: khata receivable + supplier payable.
    const khataRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS total FROM credit_transactions`,
    );
    const khataReceivablePaisa = num(khataRes.rows[0]?.total);
    const supplierPayablePaisa = await fetchTotalPayablePaisa(client);

    // Gross profit for the range (Bill Wise Gross Profit totals).
    const profit = await fetchBillProfit(client, {
      from,
      to,
      branchId,
      page: 1,
      pageSize: 1,
    });

    // (223) Headline expected cash moves with counter money:
    // cash sale − cash expenses + till receiving.
    summary.consolidated.expected_cash_paisa =
      cashSalePaisa - cashExpensesDrawer + receivingPaisa - ownerCashOutPaisa
        + (customerReceipts.byMethod.cash ?? 0) - (supplierPayments.byMethod.cash ?? 0);
    return {
      summary,
      receiving: { total_paisa: receivingPaisa, owner_cash_out_paisa: ownerCashOutPaisa },
      expenses: {
        total_paisa: expensesTotal,
        count: expensesCount,
        by_paid_from: expensesByPaidFrom,
      },
      supplier_payments: supplierPayments,
      customer_receipts: customerReceipts,
      drawer,
      banks: bankRows,
      khata_receivable_paisa: khataReceivablePaisa,
      supplier_payable_paisa: supplierPayablePaisa,
      profit: profit.totals,
      cash_extra_paisa: cashExtraPaisa,
      other_income_paisa: otherIncomePaisa,
    };
  });

  const tillCounterNo = await withTenant(session.tenantId, (client) =>
    ensureTillCounterNo(client, session.tenantId, session.userId));
  return NextResponse.json({
    till_counter_no: tillCounterNo,
    from,
    to,
    today,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
    consolidated: result.summary.consolidated,
    branches: result.summary.branches,
    counters: result.summary.counters,
    cashiers: result.summary.cashiers,
    expenses: result.expenses,
    receiving: result.receiving,
    supplier_payments: result.supplier_payments,
    customer_receipts: result.customer_receipts,
    drawer: result.drawer,
    banks: result.banks,
    khata_receivable_paisa: result.khata_receivable_paisa,
    supplier_payable_paisa: result.supplier_payable_paisa,
    profit: result.profit,
    cash_extra_paisa: result.cash_extra_paisa,
    other_income_paisa: result.other_income_paisa,
  });
}
