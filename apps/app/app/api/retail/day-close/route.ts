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
import { fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { theftRadarThresholds } from "@/lib/reports-full";
import { splitLegsFromStored } from "@/lib/retail-split";
import { cashYouShouldHavePaisa } from "@/lib/retail-day-close-easy";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import {
  businessShiftDateSql,
  currentShiftDate,
  shiftDateSql,
} from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";

// GET /api/retail/day-close?date=YYYY-MM-DD&branch=<id|all>&counter=<n>
// — the retail day close (Retail POS C2): per-branch, per-counter
// and per-cashier totals for one calendar day, the consolidated
// summary, the Theft Radar limits the UI flags against, and the
// day's sales list for review/voiding.
//
// Three views of the SAME day's retail_sales aggregation
// (lib/retail-day-close.ts, Phase B/D2): branches[] (per-branch,
// each with its counters), counters[] (per-counter, qualified by
// branch — counter 1 at Branch A is a different till from counter
// 1 at Branch B), and consolidated. Every level is a plain sum of
// the level below it, so the sums tie exactly. No new money tables.
//
// Roles + visibility (Phase B/D2, spec §3.3/§6):
//   * owner/supervisor — all branches + the consolidated total
//     (there is no distinct "manager" role in this codebase;
//     supervisor IS the manager — lib/staff-roles.ts). May narrow
//     to one branch (?branch=<id>) or one counter (?counter=<n>).
//   * cashier — bakery / department_store only, and only their OWN
//     branch + their OWN sales (branch + cashier_user_id enforced
//     in SQL below, so a cashier session can never see another
//     branch/counter's rows). Plain-retail cashiers keep the old
//     rule: the API refuses them, exactly as before.
//   * Cash counts / blind close, PIN voids, hold/recall, discount
//     — reuse retail as-is (see the cash-counts sub-route).
//
// The day is the Asia/Karachi calendar day of created_at — the same
// expression GET /api/retail/sales uses, so this report always
// reconciles with the sales list: a sale is in exactly one of them
// iff it is in the other. Aggregation itself is pure
// (lib/retail-day-close.ts): this route only fetches the day's rows
// from retail_sales and hands them over — figures are never
// recomputed in SQL, so the API can never disagree with the tested
// aggregation. The scope predicates below filter the ROWS before
// aggregation, so a scoped view's totals are that slice's exact
// totals, never a subtraction from the chain total.
//
// Payment buckets: cash / card / credit / split — a split sale's
// legs (retail_sales.split_legs, 175) attribute to their own
// method buckets (Dec 3) and split_paisa is the memo of split
// bills' settled total; expected_cash_paisa is the cash total
// including split cash legs. A
// PARTIAL cash sale counts only its amount_received_paisa in the
// cash bucket (145): the remainder is debt on the credit ledger,
// not cash in hand. (DoE money train A) That remainder counts in
// the credit bucket instead (net of returns) — it is no longer
// counted nowhere. The UI labels match these names exactly.
const ROLES = ["owner", "supervisor", "cashier"] as const;
// (D2) Bakery / department-store cashiers may read their own
// day-close. Retail cashiers may too since Dec 11, 2026: the
// counter's My Today + Shift Close popups fetch this endpoint, and
// a retail cashier opening either saw only "Not allowed for your
// role" — the close POST already allowed cashiers, so the popups
// could never load. A cashier still sees ONLY their own slice:
// resolveReportScope binds them to their own branch + own sales
// and every query below enforces it in SQL. The /retail/day-close
// PAGE nav for retail cashiers stays hidden (D2 nav pin, untouched).
const CHAIN_ROLES = ["owner", "supervisor", "cashier"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SALES_LIST_LIMIT = 200;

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

  const params = new URL(req.url).searchParams;
  const dateParam = params.get("date");
  if (dateParam !== null && !DATE_RE.test(dateParam)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const branchParam = params.get("branch");
  const counterParam = params.get("counter");
  // Search (Nov 2026): ?q= matches cashier / branch / payment
  // method / counter / status across the WHOLE day's sales before
  // the 200-row review cap — see the filter below.
  const q = (params.get("q") ?? "").trim().slice(0, 120);
  if (counterParam !== null && !/^\d+$/.test(counterParam)) {
    return badRequest("counter must be a whole number of 1 or more");
  }
  const requestedCounterNo = counterParam === null ? null : Number(counterParam);
  if (requestedCounterNo !== null && requestedCounterNo < 1) {
    return badRequest("counter must be a whole number of 1 or more");
  }

  // Tenant facts the role + scope decisions need: business type,
  // the caller's own branch, and the branch list (for validation
  // and for the picker's all_branches).
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );

  const isChain =
    meta.businessType === "bakery" ||
    meta.businessType === "department_store";
  const denied = await requireRole(
    session,
    isChain ? [...CHAIN_ROLES] : [...ROLES],
  );
  if (denied) return denied;
  const permDenied = await requirePermission(session, "day_close");
  if (permDenied) return permDenied;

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
    requestedCounterNo,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;

  const result = await withTenant(session.tenantId, async (client) => {
    // (231, owner Dec 10) "Today" is the SHIFT date (07:00-03:00):
    // after midnight up to 03:00 still belongs to yesterday's shift.
    const shift = await fetchShiftSettings(client);
    const date = dateParam ?? currentShiftDate(new Date(), shift);
    const conditions: string[] = [
      `${shiftDateSql("s.created_at", shift)} = $1::date`,
    ];
    const values: unknown[] = [date];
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
              s.status, s.payment_method,
              s.subtotal_paisa, s.discount_paisa, s.total_paisa,
              s.amount_received_paisa,
              s.returned_paisa, s.returned_refund_paisa,
              s.returned_credit_paisa, s.returned_gross_paisa,
              s.returned_discount_paisa, s.return_offset_paisa,
              s.split_legs, s.created_at,
              (SELECT count(*) FROM retail_sale_items i
                WHERE i.sale_id = s.id)::int AS item_count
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
      subtotal_paisa: num(r.subtotal_paisa),
      discount_paisa: num(r.discount_paisa),
      total_paisa: num(r.total_paisa),
      amount_received_paisa: num(r.amount_received_paisa),
      returned_paisa: num(r.returned_paisa),
      returned_refund_paisa: num(r.returned_refund_paisa),
      returned_credit_paisa: num(r.returned_credit_paisa),
      returned_gross_paisa: num(r.returned_gross_paisa),
      returned_discount_paisa: num(r.returned_discount_paisa),
      // (189) Mixed bills settle only total − offset.
      return_offset_paisa: num(r.return_offset_paisa),
      // (Dec 3, split clarity) Per-tender legs for split sales.
      split_legs: splitLegsFromStored(r.split_legs),
    }));
    // (192) The day's manual (bill-less) returns — sale_id NULL,
    // so they never ride a sale row. They count on the
    // consolidated + cashier buckets (the cash refund leaves
    // expected cash). A branch/counter-narrowed view EXCLUDES
    // them: a bill-less return has no branch/counter to
    // attribute it to, and tenant-wide refunds inside one
    // branch's slice would overstate that slice's outflow. The
    // cashier scope still applies (created_by is the cashier).
    let manualReturns: DayCloseManualReturnRow[] = [];
    if (scope.branchId === null && scope.counterNo === null) {
      const mrConditions: string[] = [
        "r.sale_id IS NULL",
        `${shiftDateSql("r.created_at", shift)} = $1::date`,
      ];
      const mrValues: unknown[] = [date];
      if (scope.cashierUserId !== null) {
        mrValues.push(scope.cashierUserId);
        mrConditions.push(`r.created_by = $${mrValues.length}`);
      }
      const mrRes = await client.query(
        `SELECT r.created_by AS cashier_user_id,
                u.full_name AS cashier_name,
                r.total_paisa, r.refund_paisa
           FROM retail_sale_returns r
           LEFT JOIN users u ON u.id = r.created_by
          WHERE ${mrConditions.join(" AND ")}`,
        mrValues,
      );
      manualReturns = mrRes.rows.map((r) => ({
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        total_paisa: num(r.total_paisa),
        refund_paisa: num(r.refund_paisa),
      }));
    }
    const summary = summarizeDayClose(rows, manualReturns);
    // Search (?q=, Nov 2026): the review list is capped at the 200
    // most recent, so the search runs over the WHOLE day's rows
    // before the slice — otherwise an older matching sale would be
    // invisible. The summary above always covers the full day.
    const needle = q.toLowerCase();
    const searchedRows =
      needle === ""
        ? res.rows
        : res.rows.filter((r) =>
            [
              (r.cashier_name as string | null) ?? "",
              (r.branch_name as string | null) ?? "",
              r.payment_method as string,
              r.status as string,
              `counter ${num(r.counter_no)}`,
              String(num(r.counter_no)),
            ]
              .join(" ")
              .toLowerCase()
              .includes(needle),
          );
    // The review list is newest first and capped; the aggregation
    // above always covers the FULL day regardless of the cap.
    const sales = searchedRows
      .slice(-SALES_LIST_LIMIT)
      .reverse()
      .map((r) => ({
        id: r.id as string,
        created_at:
          r.created_at instanceof Date
            ? r.created_at.toISOString()
            : String(r.created_at),
        branch_id: (r.branch_id as string | null) ?? null,
        branch_name: (r.branch_name as string | null) ?? null,
        counter_no: num(r.counter_no),
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        status: r.status as string,
        payment_method: r.payment_method as string,
        subtotal_paisa: num(r.subtotal_paisa),
        discount_paisa: num(r.discount_paisa),
        total_paisa: num(r.total_paisa),
        item_count: num(r.item_count),
      }));
    const thresholds = await theftRadarThresholds(client, session.tenantId);
    // Easy day-close figures (owner Dec 3 ~18:40): the plain
    // top→bottom summary — money received, expenses, float, safe
    // drops, bank deposits, and the ONE final line "Cash you
    // should have". Expenses/received carry no counter in the
    // data, so they are the day's totals (branch-scoped when a
    // branch is picked; cashier-scoped to the cashier's own rows
    // in a cashier view). Float/drops/deposits follow the
    // branch + counter filters like the sales above.
    const easyConditions = (withCounter: boolean, withCashier: boolean) => {
      const conds: string[] = [];
      const vals: unknown[] = [date];
      if (scope.branchId !== null) {
        vals.push(scope.branchId);
        conds.push(`branch_id = $${vals.length}`);
      }
      if (withCounter && scope.counterNo !== null) {
        vals.push(scope.counterNo);
        conds.push(`counter_no = $${vals.length}`);
      }
      if (withCashier && scope.cashierUserId !== null) {
        vals.push(scope.cashierUserId);
        conds.push(`created_by = $${vals.length}`);
      }
      return { conds, vals };
    };
    const expQ = easyConditions(false, true);
    // (207) Exclude Cash Shortage hits (source_cash_count_id set):
    // the shortage expense IS the variance — counting it in
    // "Cash you should have" would hide the shortfall it records.
    const expRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS total, count(*)::int AS n
         FROM expenses
        WHERE expense_date = $1::date AND status = 'active'
          AND source_cash_count_id IS NULL AND paid_from = 'cash'
          ${expQ.conds.length ? `AND ${expQ.conds.join(" AND ")}` : ""}`,
      expQ.vals,
    );
    // (213) Money received = CASH receipts only (a bank receipt
    // never enters the drawer), branch-scoped like the close.
    const recConds: string[] = [];
    const recVals: unknown[] = [date];
    if (scope.branchId !== null) {
      recVals.push(scope.branchId);
      recConds.push(`branch_id = $${recVals.length}`);
    }
    if (scope.cashierUserId !== null) {
      recVals.push(scope.cashierUserId);
      recConds.push(`created_by = $${recVals.length}`);
    }
    const recRes = await client.query(
      `SELECT COALESCE(-SUM(amount_paisa), 0) AS total, count(*)::int AS n
         FROM credit_transactions
        WHERE kind = 'payment'
          AND COALESCE(payment_method, 'cash') = 'cash'
          AND ${shiftDateSql("created_at", shift)} = $1::date
          ${recConds.length ? `AND ${recConds.join(" AND ")}` : ""}`,
      recVals,
    );
    // (213) Cash supplier payments leave the drawer too.
    const supRes = await client.query(
      `SELECT COALESCE(-SUM(amount_paisa), 0) AS total, count(*)::int AS n
         FROM supplier_transactions
        WHERE kind = 'payment'
          AND COALESCE(payment_method, 'cash') = 'cash'
          AND ${shiftDateSql("created_at", shift)} = $1::date
          ${recConds.length ? `AND ${recConds.join(" AND ")}` : ""}`,
      recVals,
    );
    const movQ = easyConditions(true, false);
    const movRes = await client.query(
      `SELECT kind, payment_method, COALESCE(SUM(amount_paisa), 0) AS total
         FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date
          AND source_cash_count_id IS NULL
          ${movQ.conds.length ? `AND ${movQ.conds.join(" AND ")}` : ""}
        GROUP BY kind, payment_method`,
      movQ.vals,
    );
    let safeDropsPaisa = 0;
    let bankDepositsPaisa = 0;
    // (223, owner Dec 10) Till receiving — cash in at the counter
    // without a bill/khata. Same movement chain + scope as drops.
    let receivingPaisa = 0;
    let ownerCashOutPaisa = 0;
    for (const r of movRes.rows) {
      if (r.kind === "safe_drop") safeDropsPaisa = num(r.total);
      if (r.kind === "bank_deposit") bankDepositsPaisa = num(r.total);
      if (r.kind === "receiving" && r.payment_method === "cash") receivingPaisa = num(r.total);
      if (r.kind === "owner_cash_out" && r.payment_method === "cash") ownerCashOutPaisa = num(r.total);
    }
    const receivingCountRes = await client.query(
      `SELECT count(*)::int AS n FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date AND kind = 'receiving'
          AND source_cash_count_id IS NULL
          ${movQ.conds.length ? `AND ${movQ.conds.join(" AND ")}` : ""}`,
      movQ.vals,
    );
    // (225, owner Dec 10) Receiving by TYPE for My Today — kis
    // cheez ki receiving hai, har type apni line, total wahi.
    const receivingByTypeRes = await client.query(
      `SELECT CASE WHEN h.id IS NOT NULL THEN 'Head Office — ' || h.name
                   WHEN a.code = '3000' THEN 'ACC Account'
                   ELSE COALESCE(a.name, 'Other Income') END AS type_name,
              COALESCE(SUM(g.total), 0) AS total, SUM(g.n)::int AS n
         FROM (SELECT account_head_id, h_office_account_id, SUM(amount_paisa) AS total,
                      count(*)::int AS n
                 FROM retail_cash_movements
                WHERE ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date AND kind = 'receiving' AND payment_method = 'cash'
                  AND source_cash_count_id IS NULL
                  ${movQ.conds.length ? `AND ${movQ.conds.join(" AND ")}` : ""}
                GROUP BY account_head_id, h_office_account_id) g
         LEFT JOIN accounts a ON a.id = g.account_head_id
         LEFT JOIN h_office_accounts h ON h.id = g.h_office_account_id
        GROUP BY 1 ORDER BY total DESC`,
      movQ.vals,
    );
    const receivingByType = receivingByTypeRes.rows.map((r) => ({
      type_name: r.type_name as string,
      total_paisa: num(r.total),
      count: num(r.n),
    }));
    // (226, owner Dec 10 ~04:02) Har entry exact naam ke saath —
    // generic Expense/Receiving row nahi: expense head + paid to,
    // receiving type + received from, Head Office taken by,
    // customer/supplier naam. My Today + Shift Close dono yahi list.
    const entryVals: unknown[] = [date];
    const branchCondE = (col: string) => {
      if (scope.branchId === null) return "";
      entryVals.push(scope.branchId);
      return ` AND ${col} = $${entryVals.length}`;
    };
    const entriesRes = await client.query(
      `SELECT * FROM (
         SELECT e.created_at, 'expense' AS kind,
                a.name AS title, e.paid_to AS party, e.paid_by, e.note,
                e.paid_from AS method, -e.amount_paisa AS amount_paisa,
                h.name AS h_office_name
           FROM expenses e JOIN accounts a ON a.id = e.account_id
           LEFT JOIN h_office_accounts h ON h.id = e.h_office_account_id
          WHERE e.expense_date = $1::date AND e.status = 'active'
            AND e.source_cash_count_id IS NULL${branchCondE("e.branch_id")}
         UNION ALL
         SELECT m.created_at, m.kind,
                CASE WHEN m.kind = 'owner_cash_out' THEN 'Head Office'
                     WHEN m.h_office_account_id IS NOT NULL THEN 'Head Office'
                     WHEN a.code = '3000' THEN 'ACC Account'
                     ELSE COALESCE(a.name, 'Other Income') END,
                m.party_name, NULL AS paid_by, m.note, m.payment_method,
                CASE WHEN m.kind = 'owner_cash_out' THEN -m.amount_paisa
                     ELSE m.amount_paisa END,
                NULL AS h_office_name
           FROM retail_cash_movements m
           LEFT JOIN accounts a ON a.id = m.account_head_id
          WHERE ${businessShiftDateSql("m.business_date", "m.created_at", shift)} = $1::date
            AND m.kind IN ('receiving', 'owner_cash_out')
            AND m.source_cash_count_id IS NULL${branchCondE("m.branch_id")}
         UNION ALL
         SELECT t.created_at, 'customer_receipt', c.name, t.capital_person, NULL, t.note,
                COALESCE(t.payment_method, 'cash'), -t.amount_paisa, NULL AS h_office_name
           FROM credit_transactions t JOIN customers c ON c.id = t.customer_id
          WHERE t.kind = 'payment'
            AND ${shiftDateSql("t.created_at", shift)} = $1::date${branchCondE("t.branch_id")}
         UNION ALL
         SELECT t.created_at, 'supplier_payment', sup.name, t.capital_person, NULL, t.note,
                COALESCE(t.payment_method, 'cash'), t.amount_paisa, NULL AS h_office_name
           FROM supplier_transactions t JOIN suppliers sup ON sup.id = t.supplier_id
          WHERE t.kind = 'payment'
            AND ${shiftDateSql("t.created_at", shift)} = $1::date${branchCondE("t.branch_id")}
         UNION ALL
         -- (228, owner Dec 10 full-sweep) Purchase return exact
         -- naam ke saath — cash par asar nahi (payable kam hota
         -- hai), lekin din ki return activity My Today / Day
         -- Close mein dikhni chahiye.
         SELECT r.sent_at, 'purchase_return', 'Purchase Return', r.supplier_name, NULL,
                r.return_no || COALESCE(' — ' || r.reason, ''), NULL, r.total_claim_paisa, NULL AS h_office_name
           FROM retail_purchase_returns r
          WHERE r.status = 'sent' AND r.sent_at IS NOT NULL
            AND ${shiftDateSql("r.sent_at", shift)} = $1::date${branchCondE("r.branch_id")}
         UNION ALL
         SELECT r.cancelled_at, 'purchase_return_cancelled', 'Purchase Return cancelled', r.supplier_name, NULL,
                r.return_no || COALESCE(' — ' || r.cancel_reason, ''), NULL, -r.total_claim_paisa, NULL AS h_office_name
           FROM retail_purchase_returns r
          WHERE r.status = 'cancelled' AND r.cancelled_at IS NOT NULL
            AND ${shiftDateSql("r.cancelled_at", shift)} = $1::date${branchCondE("r.branch_id")}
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
      h_office_name: (r.h_office_name as string | null) ?? null,
      amount_paisa: num(r.amount_paisa),
    }));
    const floatQ = easyConditions(true, false);
    const floatRes = await client.query(
      `SELECT COALESCE(SUM(float_paisa), 0) AS total
         FROM retail_cash_counts
        WHERE business_date = $1::date
          ${floatQ.conds.length ? `AND ${floatQ.conds.join(" AND ")}` : ""}`,
      floatQ.vals,
    );
    const floatPaisa = num(floatRes.rows[0]?.total);
    const expensesPaisa = num(expRes.rows[0]?.total);
    const moneyReceivedPaisa = num(recRes.rows[0]?.total);
    // The day's recorded closes (latest counted row per counter)
    // — the screen shows "Shift closed ✓" from these.
    const countsRes = await client.query(
      `SELECT c.counter_no, c.counted_cash_paisa, c.expected_cash_paisa,
              c.variance_paisa, c.float_paisa, u.full_name AS counted_by_name,
              c.denominations_paisa, c.note, c.created_at,
              c.deposit_paisa, c.next_float_paisa, c.opened_at, c.closed_at,
              ou.full_name AS opened_by_name
         FROM retail_cash_counts c
         LEFT JOIN users u ON u.id = c.counted_by
         LEFT JOIN users ou ON ou.id = c.opened_by
        WHERE c.business_date = $1::date AND c.counted_cash_paisa IS NOT NULL
          ${scope.branchId !== null ? "AND (c.branch_id = $2 OR c.branch_id IS NULL)" : ""}
        ORDER BY c.created_at DESC`,
      scope.branchId !== null ? [date, scope.branchId] : [date],
    );
    const latestCounts: Record<string, unknown>[] = [];
    const seenCounters = new Set<number>();
    for (const r of countsRes.rows) {
      const cn = num(r.counter_no);
      if (seenCounters.has(cn)) continue;
      seenCounters.add(cn);
      latestCounts.push({
        counter_no: cn,
        counted_cash_paisa: num(r.counted_cash_paisa),
        expected_cash_paisa: r.expected_cash_paisa === null ? null : num(r.expected_cash_paisa),
        variance_paisa: r.variance_paisa === null ? null : num(r.variance_paisa),
        float_paisa: num(r.float_paisa),
        counted_by_name: (r.counted_by_name as string | null) ?? null,
        // (200, Cash Drawer Note) The denomination breakdown + note
        // + time, so the saved drawer note is visible on reopen.
        deposit_paisa: num(r.deposit_paisa ?? 0),
        next_float_paisa: r.next_float_paisa === null ? null : num(r.next_float_paisa),
        opened_by_name: (r.opened_by_name as string | null) ?? null,
        opened_at: r.opened_at ? String(r.opened_at) : null,
        closed_at: r.closed_at ? String(r.closed_at) : null,
        denominations_paisa: (r.denominations_paisa as Record<string, number> | null) ?? null,
        note: (r.note as string | null) ?? null,
        created_at:
          r.created_at instanceof Date
            ? r.created_at.toISOString()
            : String(r.created_at ?? ""),
      });
    }
    const wave2 = await fetchRetailWave2Settings(client);
    const easy = {
      expenses_paisa: expensesPaisa,
      expenses_count: num(expRes.rows[0]?.n),
      money_received_paisa: moneyReceivedPaisa,
      money_received_count: num(recRes.rows[0]?.n),
      receiving_paisa: receivingPaisa,
      receiving_count: num(receivingCountRes.rows[0]?.n),
      receiving_by_type: receivingByType,
      purchase_returns_paisa: moneyEntries
        .filter((e) => e.kind === "purchase_return")
        .reduce((sum, e) => sum + e.amount_paisa, 0),
      purchase_returns_count: moneyEntries.filter(
        (e) => e.kind === "purchase_return",
      ).length,
      money_entries: moneyEntries,
      owner_cash_out_paisa: ownerCashOutPaisa,
      supplier_payments_paisa: num(supRes.rows[0]?.total),
      supplier_payments_count: num(supRes.rows[0]?.n),
      float_paisa: floatPaisa,
      safe_drops_paisa: safeDropsPaisa,
      bank_deposits_paisa: bankDepositsPaisa,
      cash_you_should_have_paisa: cashYouShouldHavePaisa({
        floatPaisa,
        cashSalePaisa: summary.consolidated.cash_paisa,
        moneyReceivedPaisa,
        receivingPaisa,
        ownerCashOutPaisa,
        expensesPaisa,
        safeDropsPaisa,
        supplierPaymentsPaisa: num(supRes.rows[0]?.total),
        bankDepositsPaisa,
      }),
      blind_close_enabled: wave2.retail_blind_close_enabled === true,
      counts: latestCounts,
    };
    // (223) The headline expected cash is the drawer's cash truth:
    // cash sale − cash expenses + till receiving. Before this it
    // was cash sale alone, so an expense added at the counter
    // visibly did nothing to expected cash (owner Dec 10 report).
    summary.consolidated.expected_cash_paisa =
      summary.consolidated.cash_paisa - expensesPaisa + receivingPaisa - ownerCashOutPaisa
        + moneyReceivedPaisa - num(supRes.rows[0]?.total);
    return { date, shift, summary, sales, salesTruncated: searchedRows.length > SALES_LIST_LIMIT, thresholds, easy };
  });

  return NextResponse.json({
    date: result.date,
    shift: result.shift,
    branches: result.summary.branches,
    counters: result.summary.counters,
    cashiers: result.summary.cashiers,
    consolidated: result.summary.consolidated,
    easy: result.easy,
    thresholds: result.thresholds,
    sales: result.sales,
    sales_truncated: result.salesTruncated,
    branch_filter: scope.branchId ?? "all",
    counter_filter: scope.counterNo,
    scope: {
      role: (role ?? "").toLowerCase(),
      branch_id: scope.branchId,
      cashier_user_id: scope.cashierUserId,
      cashier_scoped: scope.cashierScoped,
      branch_locked: scope.branchLocked,
    },
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}
