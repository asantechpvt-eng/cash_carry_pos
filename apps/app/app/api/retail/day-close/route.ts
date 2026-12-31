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
import { paymentModeLabel } from "@/lib/cash-flow-label";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import {
  businessShiftDateSql,
  currentShiftDate,
  shiftDateSql,
} from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { cashCountOriginForRuntime, fetchClosedSessionWindow, fetchDayDrawerBuckets, fetchSessionBoundary } from "@/lib/retail-cash-counts-store";
import { fetchDayDrawerBreakdowns } from "@/lib/retail-day-drawer-breakdown";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { pickTillCounterNo } from "@/lib/retail-device-counter";
import {
  fetchDrawerAttribution,
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import {
  actorCountersForDate,
  attributeDrawerEntry,
  drawerCounterKey,
} from "@/lib/retail-drawer-attribution";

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
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const requestedCounterNo = counterParam === null ? null : Number(counterParam);
  if (requestedCounterNo !== null && (requestedCounterNo < 1 || requestedCounterNo > 99)) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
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
  const tillCounterNo = await withTenant(session.tenantId, (client) =>
    ensureTillCounterNo(client, session.tenantId, session.userId),
  );
  // My Today identity (owner Dec 17): counter param device ka ho
  // sakta hai (Counter 1 save) — user ki apni till jeet-ti hai.
  // Sirf explicit manage=1 (Day Close page par counter select)
  // requested counter dikhata hai. Counter param hi na ho to
  // owner/supervisor ka all-counters view waisa hi rehta hai.
  const effectiveCounterNo =
    requestedCounterNo === null
      ? null
      : pickTillCounterNo({
          identityCounterNo: tillCounterNo,
          requestedCounterNo,
          role,
          manageCounter: params.get("manage") === "1",
        });
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: effectiveCounterNo,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;

  const result = await withTenant(session.tenantId, async (client) => {
    // (231, owner Dec 10) "Today" is the SHIFT date (07:00-03:00):
    // after midnight up to 03:00 still belongs to yesterday's shift.
    const shift = await fetchShiftSettings(client);
    const date = dateParam ?? currentShiftDate(new Date(), shift);
    // (Owner Dec 30, 2026 — the Rs 55 double count) A single
    // counter's view is that counter's CURRENT session view
    // (My Today): when the counter closed and reopened inside
    // this business date, only bills rung at/after the reopen
    // belong to the open session — the closed session's bills
    // were settled in its close and carried forward as float.
    // Branch / whole-day views stay day-wide and tie exact.
    // The boundary is computed BEFORE the drawer attribution so
    // the attributed money (expenses / supplier payments /
    // customer receipts / manual refunds) is session-windowed
    // too — before this, the attribution ran day-wide and a
    // CLOSED session's expense/payment sat in the new session's
    // My Today even when its bills no longer did (owner Dec 30
    // live: reopened at counted 93,906, one bill of Rs 132, My
    // Today showed the whole day — net 94,038, 99 bills).
    const sessionBoundary =
      scope.counterNo !== null
        ? await fetchSessionBoundary(client, date, scope.counterNo, scope.branchId)
        : null;
    // (Owner Dec 31, 2026 — Shift Close result state) The
    // boundary above exists only while a session is OPEN. The
    // moment the session closes, the counter view must keep
    // reading THAT session — its own sales, money and
    // movements inside [opened_at, closed_at) — or the result
    // screen mixes the closed session's float and stored
    // expected with the whole day's sales and the earlier
    // sessions' money and its lines stop adding up (live:
    // float 865 + day cash sale 880 against should-have 880).
    // fetchClosedSessionWindow returns null whenever an open
    // row owns the view, so the open state is untouched.
    const closedWindow =
      scope.counterNo !== null && sessionBoundary === null
        ? await fetchClosedSessionWindow(client, date, scope.counterNo, scope.branchId)
        : null;
    const windowStart = sessionBoundary ?? closedWindow?.start ?? null;
    const windowEnd = closedWindow?.end ?? null;
    // (Dec 15 audit group 2) Drawer attribution: cash expenses /
    // supplier payments / customer receipts / manual refunds
    // belong to the counter their actor was working, never to
    // every counter in the branch. A counter user's My Today is
    // their COUNTER's drawer: its sales (whoever punched them —
    // a split bill's cash leg punched by the owner at this
    // counter is in this drawer), its attributed entries, its
    // movements and its session float.
    const drawerData = await fetchDrawerAttribution(
      client,
      date,
      date,
      scope.branchId,
      windowStart !== null || windowEnd !== null
        ? { windowStart, windowEnd }
        : undefined,
    );
    const scopedSessions =
      scope.branchId === null
        ? drawerData.sessions
        : drawerData.sessions.filter(
            (x) => x.branch_id === scope.branchId || x.branch_id === null,
          );
    const scopedSaleCounters =
      scope.branchId === null
        ? drawerData.actorSaleCounters
        : drawerData.actorSaleCounters.filter(
            (x) => x.branch_id === scope.branchId || x.branch_id === null,
          );
    // My Today is bound to the user's OWN till identity (mix
    // audit Dec 17): a counter user who touched two counters
    // must not see both drawers merged — their till is theirs.
    const myCounters = scope.cashierScoped
      ? tillCounterNo !== null && tillCounterNo >= 1 && tillCounterNo <= 79
        ? [tillCounterNo]
        : actorCountersForDate(
            session.userId,
            date,
            scopedSessions,
            scopedSaleCounters,
          )
      : [];
    // Counters whose drawer this view covers. Cashier: their own
    // counter(s), narrowed to the requested one when it is theirs
    // (the till popup passes it); no session/sales yet = the
    // requested counter. Owner/supervisor: the requested counter
    // or every counter (branch total).
    const viewCounters: number[] | null = scope.cashierScoped
      ? scope.counterNo !== null &&
        (myCounters.length === 0 || myCounters.includes(scope.counterNo))
        ? [scope.counterNo]
        : myCounters
      : scope.counterNo !== null
        ? [scope.counterNo]
        : null;
    const conditions: string[] = [
      `${shiftDateSql("s.created_at", shift)} = $1::date`,
    ];
    const values: unknown[] = [date];
    if (windowStart) {
      values.push(windowStart);
      conditions.push(`s.created_at >= $${values.length}::timestamptz`);
    }
    if (windowEnd) {
      values.push(windowEnd);
      conditions.push(`s.created_at < $${values.length}::timestamptz`);
    }
    if (scope.branchId !== null) {
      values.push(scope.branchId);
      conditions.push(`s.branch_id = $${values.length}`);
    }
    if (scope.cashierScoped) {
      if (viewCounters !== null && viewCounters.length > 0) {
        values.push(viewCounters);
        conditions.push(`s.counter_no = ANY($${values.length}::int[])`);
      } else if (scope.cashierUserId !== null) {
        values.push(scope.cashierUserId);
        conditions.push(`s.cashier_user_id = $${values.length}`);
      }
    } else if (scope.counterNo !== null) {
      values.push(scope.counterNo);
      conditions.push(`s.counter_no = $${values.length}`);
    }
    const res = await client.query(
      `SELECT s.id, s.branch_id, b.name AS branch_name,
              s.counter_no, s.cashier_user_id,
              u.full_name AS cashier_name,
              s.status, s.payment_method, s.payment_status,
              s.subtotal_paisa, s.discount_paisa, s.total_paisa,
              s.amount_received_paisa,
              s.returned_paisa, s.returned_refund_paisa,
              s.returned_credit_paisa, s.returned_gross_paisa,
              s.returned_discount_paisa, s.return_offset_paisa,
              s.split_legs, s.created_at,
              ${returnedRefundElsewhereSql(shift)},
              ${voidRefundElsewhereSql(shift)},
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
      // (189) Mixed bills settle only total − offset.
      return_offset_paisa: num(r.return_offset_paisa),
      // (Dec 3, split clarity) Per-tender legs for split sales.
      split_legs: splitLegsFromStored(r.split_legs),
    }));
    // Manual (bill-less) returns, attributed to their actor's
    // counter (Dec 15 audit): a branch/counter view includes the
    // refunds that left THAT drawer; owner/unattributed refunds
    // stay on the consolidated bucket only, labelled in the
    // attribution breakdown — never charged to every counter.
    const manualReturns: DayCloseManualReturnRow[] = drawerData.manualReturns
      .filter((mr) =>
        viewCounters === null
          ? true
          : mr.counter_no !== null && viewCounters.includes(mr.counter_no),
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
    // Easy day-close figures: the plain top→bottom summary and
    // the ONE final line "Cash you should have". (Dec 15 audit)
    // Expenses / supplier payments / customer receipts are the
    // view's ATTRIBUTED totals: a counter view counts only its
    // counter's entries, a branch view counts the branch total
    // (= Σ counters + owner/unattributed, breakdown below).
    const inView = (counterNo: number | null) =>
      viewCounters === null ||
      (counterNo !== null && viewCounters.includes(counterNo));
    const viewEntries = drawerData.entries.filter((e) =>
      inView(attributeDrawerEntry(e, scopedSessions, scopedSaleCounters)),
    );
    const sumKind = (kind: string) =>
      viewEntries
        .filter((e) => e.kind === kind)
        .reduce((sum, e) => sum + Math.abs(e.amount_paisa), 0);
    const countKind = (kind: string) =>
      viewEntries.filter((e) => e.kind === kind).length;
    const expensesPaisa = sumKind("expense");
    const moneyReceivedPaisa = sumKind("customer_receipt");
    const supplierPaymentsPaisa = sumKind("supplier_payment");
    const easyConditions = () => {
      const conds: string[] = [];
      const vals: unknown[] = [date];
      if (scope.branchId !== null) {
        vals.push(scope.branchId);
        conds.push(`branch_id = $${vals.length}`);
      }
      if (viewCounters !== null) {
        vals.push(viewCounters.length > 0 ? viewCounters : [-1]);
        conds.push(`counter_no = ANY($${vals.length}::int[])`);
      }
      return { conds, vals };
    };
    const movQ = easyConditions();
    if (windowStart) {
      movQ.vals.push(windowStart);
      movQ.conds.push(`created_at >= $${movQ.vals.length}::timestamptz`);
    }
    if (windowEnd) {
      movQ.vals.push(windowEnd);
      movQ.conds.push(`created_at < $${movQ.vals.length}::timestamptz`);
    }
    const movRes = await client.query(
      `SELECT branch_id, counter_no, kind, payment_method, COALESCE(SUM(amount_paisa), 0) AS total
         FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date
          AND source_cash_count_id IS NULL
          ${movQ.conds.length ? `AND ${movQ.conds.join(" AND ")}` : ""}
        GROUP BY branch_id, counter_no, kind, payment_method`,
      movQ.vals,
    );
    let safeDropsPaisa = 0;
    let bankDepositsPaisa = 0;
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
                h.name AS h_office_name, e.created_by, NULL::int AS counter_no,
                lower(ro.name) AS created_by_role, COALESCE(e.till_counter_no, uu.till_counter_no) AS till_counter_no,
                (e.till_counter_no IS NOT NULL) AS till_counter_stamped
           FROM expenses e JOIN accounts a ON a.id = e.account_id
           LEFT JOIN users uu ON uu.id = e.created_by
           LEFT JOIN roles ro ON ro.id = uu.role_id
           LEFT JOIN h_office_accounts h ON h.id = e.h_office_account_id
          WHERE e.expense_date = $1::date AND e.status = 'active'
            AND e.source_cash_count_id IS NULL${branchCondE("e.branch_id")}
         UNION ALL
         SELECT m.created_at, m.kind,
                CASE WHEN m.kind = 'owner_cash_out' THEN 'Head Office'
                     WHEN m.h_office_account_id IS NOT NULL THEN 'Head Office'
                     WHEN a.code = '3000' THEN 'ACC Account'
                     ELSE COALESCE(a.name, 'Other Income') END,
                m.party_name, NULL AS paid_by, m.note, COALESCE(m.payment_method, 'cash') AS payment_method,
                CASE WHEN m.kind = 'owner_cash_out' THEN -m.amount_paisa
                     ELSE m.amount_paisa END,
                NULL AS h_office_name, m.created_by, m.counter_no,
                NULL AS created_by_role, NULL::int AS till_counter_no, false AS till_counter_stamped
           FROM retail_cash_movements m
           LEFT JOIN accounts a ON a.id = m.account_head_id
          WHERE ${businessShiftDateSql("m.business_date", "m.created_at", shift)} = $1::date
            AND m.kind IN ('receiving', 'owner_cash_out')
            AND m.source_cash_count_id IS NULL${branchCondE("m.branch_id")}
         UNION ALL
         SELECT t.created_at, 'customer_receipt', c.name, t.capital_person, NULL, t.note,
                COALESCE(t.payment_method, 'cash'), -t.amount_paisa, NULL AS h_office_name, t.created_by, NULL::int AS counter_no,
                lower(ro.name) AS created_by_role, COALESCE(t.till_counter_no, uu.till_counter_no) AS till_counter_no,
                (t.till_counter_no IS NOT NULL) AS till_counter_stamped
           FROM credit_transactions t JOIN customers c ON c.id = t.customer_id
           LEFT JOIN users uu ON uu.id = t.created_by
           LEFT JOIN roles ro ON ro.id = uu.role_id
          WHERE t.kind = 'payment'
            AND ${shiftDateSql("t.created_at", shift)} = $1::date${branchCondE("t.branch_id")}
         UNION ALL
         SELECT t.created_at, 'supplier_payment', sup.name, t.capital_person, NULL, t.note,
                COALESCE(t.payment_method, 'cash'), t.amount_paisa, NULL AS h_office_name, t.created_by, NULL::int AS counter_no,
                lower(ro.name) AS created_by_role, COALESCE(t.till_counter_no, uu.till_counter_no) AS till_counter_no,
                (t.till_counter_no IS NOT NULL) AS till_counter_stamped
           FROM supplier_transactions t JOIN suppliers sup ON sup.id = t.supplier_id
           LEFT JOIN users uu ON uu.id = t.created_by
           LEFT JOIN roles ro ON ro.id = uu.role_id
          WHERE t.kind = 'payment'
            AND ${shiftDateSql("t.created_at", shift)} = $1::date${branchCondE("t.branch_id")}

       ) entries ORDER BY created_at`,
      entryVals,
    );
    // (Dec 15 audit) The cash in/out list ties the drawer: only
    // this view's attributed entries, and NO purchase returns —
    // a sent/cancelled purchase return moves no drawer cash (a
    // cancelled Rs 300,000 return sat in My Today as -300,000).
    // The purchase-return figure below is read separately.
    const moneyEntries = entriesRes.rows
      .filter((r) => {
        // (Owner Dec 31, 2026 — Shift Close result state) The
        // cash in/out LIST follows the same session window as
        // the totals: in the just-closed state only the closed
        // session's own entries are listed — an earlier
        // session's expense must not sit under the closed
        // session's figures. Open state unchanged (no end).
        if (closedWindow) {
          const at = r.created_at
            ? new Date(r.created_at as string).toISOString()
            : null;
          if (at === null) return false;
          if (closedWindow.start !== null && at < closedWindow.start) return false;
          if (at >= closedWindow.end) return false;
        }
        const kind = r.kind as string;
        if (kind === "receiving" || kind === "owner_cash_out") {
          return inView(num(r.counter_no));
        }
        // Non-cash entries (bank/card) stay listed for the branch
        // view; a counter view lists only its counter's entries.
        return inView(
          attributeDrawerEntry(
            {
              kind: kind as "expense" | "supplier_payment" | "customer_receipt",
              amount_paisa: Math.abs(num(r.amount_paisa)),
              created_by: (r.created_by as string | null) ?? null,
              created_by_role: (r.created_by_role as string | null) ?? null,
              till_counter_no: r.till_counter_no === null || r.till_counter_no === undefined ? null : num(r.till_counter_no),
              till_counter_stamped: r.till_counter_stamped === true,
              business_date: date,
              created_at: r.created_at
                ? new Date(r.created_at as string).toISOString()
                : null,
            },
            scopedSessions,
            scopedSaleCounters,
          ),
        );
      })
      .map((r) => ({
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
    const floatQ = easyConditions();
    // Origin scope (owner Dec 24, migration 261): Day Close
    // shows THIS runtime's own session float — the other
    // origin's bucket is a separate drawer.
    floatQ.vals.push(cashCountOriginForRuntime());
    floatQ.conds.push(`origin = $${floatQ.vals.length}`);
    const floatRes = await client.query(
      `SELECT branch_id, counter_no, float_paisa AS total FROM (
         SELECT DISTINCT ON (branch_id, counter_no)
                branch_id, counter_no, float_paisa, created_at
           FROM retail_cash_counts
          WHERE business_date = $1::date
            ${floatQ.conds.length ? `AND ${floatQ.conds.join(" AND ")}` : ""}
          ORDER BY branch_id, counter_no, created_at DESC
       ) latest`,
      floatQ.vals,
    );
    const floatByCounter = new Map<string, number>(
      floatRes.rows.map((r) => [
        drawerCounterKey((r.branch_id as string | null) ?? null, num(r.counter_no)),
        num(r.total),
      ]),
    );
    // (Owner Dec 30, 2026 — Day Close drawer truth) Per-cycle
    // session rows: a counter's drawer figure is its CURRENT
    // session's expected — the stored close figure when the
    // last session is closed, the live drawer expected while
    // it is open. The old headline added the LAST session's
    // opening float to the WHOLE DAY's cash sale: the day's
    // earlier sales sat inside that float already (they were
    // counted into it at the previous close), so "Cash you
    // should have" demanded the day twice (owner live:
    // 93,906 + 94,038 = 187,834 against Rs 94,038 in the
    // drawer). The day's sales totals stay day-wide (owner:
    // din ki sales ka total theek hai) — only the should-have
    // figure is session-based. The float line follows the
    // same pick: the current session's own float, never a
    // stray later row's.
    const drawerBuckets = await fetchDayDrawerBuckets(client, date, {
      branchId: scope.branchId,
    });
    // (Owner Dec 31, 2026 — Day Close breakdown truth) The
    // current sessions' component lines, for the branch view's
    // drawer chain: the chain's lines must be the sessions'
    // own so they add up to the should-have (see the easy
    // block below). Counter views keep their boundary-scoped
    // figures and never read these.
    const drawerBreakdowns =
      viewCounters === null
        ? await fetchDayDrawerBreakdowns(client, date, scope.branchId)
        : new Map();
    for (const [key, bucket] of drawerBuckets) {
      if (
        viewCounters === null ||
        floatByCounter.has(key) ||
        viewCounters.includes(bucket.counter_no)
      ) {
        floatByCounter.set(key, bucket.float_paisa);
      }
    }
    const floatPaisa = [...floatByCounter.values()].reduce((a, b) => a + b, 0);
    // Purchase returns sent today — a payable figure, NOT drawer
    // cash; shown separately, never in the cash in/out list.
    const prVals: unknown[] = [date];
    const prBranch =
      scope.branchId !== null
        ? ` AND branch_id = $${prVals.push(scope.branchId)}`
        : "";
    const prOwn =
      scope.cashierScoped && scope.cashierUserId !== null
        ? ` AND COALESCE(sent_by, created_by) = $${prVals.push(scope.cashierUserId)}`
        : "";
    const prRes = await client.query(
      `SELECT COALESCE(SUM(total_claim_paisa), 0) AS total, count(*)::int AS n
         FROM retail_purchase_returns
        WHERE status = 'sent' AND sent_at IS NOT NULL
          AND ${shiftDateSql("sent_at", shift)} = $1::date${prBranch}${prOwn}`,
      prVals,
    );
    // The day's recorded closes (latest counted row per counter)
    // — the screen shows "Shift closed ✓" from these.
    const countsRes = await client.query(
      `SELECT c.branch_id, c.counter_no, c.counted_cash_paisa, c.expected_cash_paisa,
              c.variance_paisa, c.float_paisa, u.full_name AS counted_by_name,
              c.denominations_paisa, c.note, c.created_at,
              c.deposit_paisa, c.next_float_paisa, c.opened_at, c.closed_at,
              ou.full_name AS opened_by_name
         FROM retail_cash_counts c
         LEFT JOIN users u ON u.id = c.counted_by
         LEFT JOIN users ou ON ou.id = c.opened_by
        WHERE c.business_date = $1::date AND c.counted_cash_paisa IS NOT NULL
          ${scope.branchId !== null ? "AND (c.branch_id = $2 OR c.branch_id IS NULL)" : ""}
          AND c.origin = $${scope.branchId !== null ? 3 : 2}
        ORDER BY c.created_at DESC`,
      scope.branchId !== null
        ? [date, scope.branchId, cashCountOriginForRuntime()]
        : [date, cashCountOriginForRuntime()],
    );
    // (Owner Dec 29, 2026; completed Dec 31, 2026) A counted
    // row never makes a counter "closed" while that counter's
    // real session is OPEN again: MAIN's stray Rs 0 close on
    // Branch 2 sat in this list, the Shift Close popup picked
    // it by counter number and announced "Session OFF" over
    // Counter 1's live Branch 1 session — and the same trap
    // fired on the SAME bucket after a close → reopen cycle,
    // where the old close's result (with its "Count again"
    // button) covered the new session's fresh close form. A
    // counter with an open session row on ANY bucket is NOT
    // closed — all its counted rows are hidden here until the
    // live session itself closes (the close always lands on
    // that open row, see submitCashCount). The counted rows
    // stay fully visible in Counter History and the Daily
    // Closing Report, where they belong.
    const openRowsRes = await client.query(
      `SELECT branch_id, counter_no FROM retail_cash_counts
        WHERE business_date = $1::date AND counted_cash_paisa IS NULL
          AND opened_at IS NOT NULL AND origin = $2`,
      [date, cashCountOriginForRuntime()],
    );
    const openBucketByCounter = new Map<number, Set<string>>();
    for (const r of openRowsRes.rows) {
      const cn = num(r.counter_no);
      let set = openBucketByCounter.get(cn);
      if (!set) { set = new Set(); openBucketByCounter.set(cn, set); }
      set.add(drawerCounterKey((r.branch_id as string | null) ?? null, cn));
    }
    const latestCounts: Record<string, unknown>[] = [];
    const seenCounters = new Set<string>();
    for (const r of countsRes.rows) {
      const cn = num(r.counter_no);
      // Other counters' counted/expected/variance never leak
      // into a cashier's My Today (mix audit Dec 17).
      if (viewCounters !== null && !viewCounters.includes(cn)) continue;
      const key = drawerCounterKey((r.branch_id as string | null) ?? null, cn);
      const openBuckets = openBucketByCounter.get(cn);
      if (openBuckets && openBuckets.size > 0) continue;
      if (seenCounters.has(key)) continue;
      seenCounters.add(key);
      latestCounts.push({
        counter_no: cn,
        branch_id: (r.branch_id as string | null) ?? null,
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
    // (Dec 15 audit) Branch tie, labelled: every counter's
    // drawer + the owner/unattributed line = the branch
    // "Cash you should have", to the paisa. (Owner Dec 30,
    // 2026) A counter WITH session rows reads its CURRENT
    // session's expected (drawerBuckets — see above); a
    // counter that sold without any session keeps the day
    // recipe: own float + own cash sale (split leg in) + own
    // receipts/receiving − own expenses/supplier/Head Office/
    // drops/deposits. Unattributed = entries whose actor
    // worked no counter (owner office entries, manual refunds).
    const attribution = (() => {
        // Branch-qualified drawers (mix audit Dec 17): same
        // counter number in two branches = two drawers, never one.
        const counterNos = new Set<string>([
          ...summary.counters.map((c) => drawerCounterKey(c.branch_id, c.counter_no)),
          ...drawerData.attribution.countersByBranch.keys(),
          ...movementsByCounter.keys(),
          ...floatByCounter.keys(),
          ...drawerBuckets.keys(),
        ]);
        const counters = [...counterNos]
          .filter((key) => {
            const cn = Number(key.slice(key.indexOf("::") + 2));
            return viewCounters === null || viewCounters.includes(cn);
          })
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
            const bucket = drawerBuckets.get(key);
            // (Owner Dec 31, 2026) Branch view: the counter's
            // component lines are its CURRENT session's own
            // (drawerBreakdowns is empty in a counter view,
            // whose figures are boundary-scoped already).
            const bd = drawerBreakdowns.get(key);
            const drawerPaisa = bucket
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
                });
            return {
              counter_no: cn,
              branch_id: branchId,
              branch_name:
                meta.branches.find((b) => b.id === branchId)?.name ?? null,
              float_paisa: bd?.float_paisa ?? floatByCounter.get(key) ?? 0,
              cash_sale_paisa: bd?.cash_sale_paisa ?? cashSale,
              money_received_paisa: bd?.money_received_paisa ?? attr?.customer_receipts_paisa ?? 0,
              receiving_paisa: bd?.receiving_paisa ?? mc?.receiving ?? 0,
              owner_cash_out_paisa: bd?.owner_cash_out_paisa ?? mc?.ownerOut ?? 0,
              expenses_paisa: bd?.expenses_paisa ?? attr?.expenses_paisa ?? 0,
              supplier_payments_paisa: bd?.supplier_payments_paisa ?? attr?.supplier_payments_paisa ?? 0,
              safe_drops_paisa: bd?.safe_drops_paisa ?? mc?.drops ?? 0,
              bank_deposits_paisa: bd?.bank_deposits_paisa ?? mc?.deposits ?? 0,
              drawer_paisa: drawerPaisa,
            };
          });
        const un =
          viewCounters === null
            ? drawerData.attribution.unattributed
            : {
                customer_receipts_paisa: 0,
                expenses_paisa: 0,
                supplier_payments_paisa: 0,
                manual_return_refunds_paisa: 0,
                net_paisa: 0,
              };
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
    // (Owner Dec 31, 2026 — Day Close breakdown truth) Branch
    // view: the drawer chain's lines are the CURRENT sessions'
    // components (Σ attribution counters, whose components the
    // breakdowns above replaced, + the unattributed line), so
    // the chain adds up to the should-have below. Before this
    // the branch chain mixed the current sessions' float with
    // the WHOLE day's cash sale and day-wide money — the same
    // double-count the owner page showed. A counter view (My
    // Today) is boundary-scoped already and keeps its figures.
    const branchChain =
      viewCounters === null
        ? {
            expenses_paisa:
              attribution.counters.reduce((s, c) => s + c.expenses_paisa, 0) +
              attribution.unattributed.expenses_paisa,
            money_received_paisa:
              attribution.counters.reduce((s, c) => s + c.money_received_paisa, 0) +
              attribution.unattributed.money_received_paisa,
            supplier_payments_paisa:
              attribution.counters.reduce((s, c) => s + c.supplier_payments_paisa, 0) +
              attribution.unattributed.supplier_payments_paisa,
            receiving_paisa:
              attribution.counters.reduce((s, c) => s + c.receiving_paisa, 0),
            owner_cash_out_paisa:
              attribution.counters.reduce((s, c) => s + c.owner_cash_out_paisa, 0),
            safe_drops_paisa:
              attribution.counters.reduce((s, c) => s + c.safe_drops_paisa, 0),
            bank_deposits_paisa:
              attribution.counters.reduce((s, c) => s + c.bank_deposits_paisa, 0),
            float_paisa:
              attribution.counters.reduce((s, c) => s + c.float_paisa, 0),
            cash_sale_paisa:
              attribution.counters.reduce((s, c) => s + c.cash_sale_paisa, 0),
            manual_return_refunds_paisa:
              attribution.unattributed.manual_return_refunds_paisa,
          }
        : null;
    const easy = {
      expenses_paisa: branchChain?.expenses_paisa ?? expensesPaisa,
      expenses_count: countKind("expense"),
      money_received_paisa: branchChain?.money_received_paisa ?? moneyReceivedPaisa,
      money_received_count: countKind("customer_receipt"),
      receiving_paisa: branchChain?.receiving_paisa ?? receivingPaisa,
      receiving_count: num(receivingCountRes.rows[0]?.n),
      receiving_by_type: receivingByType,
      purchase_returns_paisa: num(prRes.rows[0]?.total),
      purchase_returns_count: num(prRes.rows[0]?.n),
      money_entries: moneyEntries,
      owner_cash_out_paisa: branchChain?.owner_cash_out_paisa ?? ownerCashOutPaisa,
      supplier_payments_paisa: branchChain?.supplier_payments_paisa ?? supplierPaymentsPaisa,
      supplier_payments_count: countKind("supplier_payment"),
      float_paisa: branchChain?.float_paisa ?? floatPaisa,
      cash_sale_paisa: branchChain?.cash_sale_paisa,
      manual_return_refunds_paisa: branchChain?.manual_return_refunds_paisa,
      safe_drops_paisa: branchChain?.safe_drops_paisa ?? safeDropsPaisa,
      bank_deposits_paisa: branchChain?.bank_deposits_paisa ?? bankDepositsPaisa,
      // (Owner Dec 30, 2026) The should-have IS the drawer
      // tie below: Σ counters' current-session drawers +
      // the unattributed line (branch view). A counter view
      // reads its own counter's drawer only — the same figure
      // My Today / Shift Close show for that session.
      cash_you_should_have_paisa:
        attribution.counters.reduce((sum, c) => sum + c.drawer_paisa, 0) +
        (viewCounters === null ? attribution.unattributed.drawer_paisa : 0),
      attribution,
      blind_close_enabled: wave2.retail_blind_close_enabled === true,
      counts: latestCounts,
    };
    // (223) The headline expected cash is the drawer's cash truth:
    // cash sale − cash expenses + till receiving. Before this it
    // was cash sale alone, so an expense added at the counter
    // visibly did nothing to expected cash (owner Dec 10 report).
    summary.consolidated.expected_cash_paisa =
      summary.consolidated.cash_paisa - expensesPaisa + receivingPaisa - ownerCashOutPaisa
        + moneyReceivedPaisa - supplierPaymentsPaisa;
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
    till_counter_no: tillCounterNo,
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
