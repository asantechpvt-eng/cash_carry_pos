// DB access for retail cash counts (062, Wave 2 k3). All queries run
// inside the caller's withTenant transaction. Expected cash for a
// counter/day = the recorded float + that counter's completed pure
// CASH sales for the business date (Asia/Karachi calendar day of
// retail_sales.created_at — the day-close definition).
import type { PoolClient } from "pg";
import {
  computeCashVariancePaisa,
  resolveSubmitFloatPaisa,
  type CashCountInput,
} from "@/lib/retail-cash-counts";
import {
  summarizeDayClose,
  type DayCloseManualReturnRow,
  type DayCloseSaleRow,
} from "@/lib/retail-day-close";
import {
  cashSessionState,
  cashYouShouldHavePaisa,
} from "@/lib/retail-day-close-easy";
import { splitLegsFromStored } from "@/lib/retail-split";
import { syncCashVarianceHit } from "@/lib/retail-cash-variance-hit-store";
import {
  businessShiftDateSql,
  shiftDateSql,
} from "@/lib/retail-shift-time";
import { fetchShiftSettings, fetchShiftAutoCloseEnabled } from "@/lib/retail-shift-settings-store";
import {
  fetchDrawerAttribution,
  returnedRefundElsewhereSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import { drawerCounterKey } from "@/lib/retail-drawer-attribution";
import { assertNoHeldBillsForShiftClose } from "@/lib/retail-held-receipts";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** (Owner Dec 30, 2026) A counted close was refused BEFORE any
 *  figure was written, because booking its difference would
 *  have written a wrong Cash Extra / Cash Shortage. Carries a
 *  plain-English reason the routes surface as-is. */
export class CashCloseGuardError extends Error {
  status: number;
  payload: Record<string, unknown>;
  constructor(status: number, payload: Record<string, unknown>) {
    super(String(payload.error ?? "This close was not recorded"));
    this.status = status;
    this.payload = payload;
  }
}

function rsText(paisa: number): string {
  return `Rs ${(paisa / 100).toLocaleString("en-PK")}`;
}

/**
 * (Owner Dec 30, 2026) The day's REAL tenders for one bucket,
 *  computed the way the pending-day list computes them — from
 *  every recorded bill of the day for that counter (no invoice
 *  series filter), plus how many of those bills this runtime's
 *  own drawer figures include. The two sets disagree exactly
 *  when a bill reached this computer by sync in the other
 *  session's series: the list shows the sale, the drawer close
 *  sees nothing, and a counted close then books the whole
 *  amount as Cash Extra / Shortage against an empty drawer.
 */
async function fetchBucketDayTenders(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  branchId: string | null,
): Promise<{ bills: number; totalPaisa: number; cashPaisa: number; nonCashPaisa: number; drawerBills: number }> {
  const shift = await fetchShiftSettings(client);
  const conds: string[] = [
    `${shiftDateSql("s.created_at", shift)} = $1::date`,
    "s.counter_no = $2",
  ];
  const vals: unknown[] = [businessDate, counterNo];
  if (branchId) {
    vals.push(branchId);
    conds.push(`s.branch_id = $${vals.length}`);
  }
  const res = await client.query(
    `SELECT s.branch_id, s.counter_no, s.cashier_user_id, s.status,
            s.payment_method, s.payment_status, s.subtotal_paisa,
            s.discount_paisa, s.total_paisa, s.amount_received_paisa,
            s.returned_paisa, s.returned_refund_paisa,
            s.returned_credit_paisa, s.returned_gross_paisa,
            s.returned_discount_paisa, s.return_offset_paisa,
            s.split_legs, s.invoice_series,
            ${returnedRefundElsewhereSql(shift)},
            ${voidRefundElsewhereSql(shift)}
       FROM retail_sales s
      WHERE ${conds.join(" AND ")}`,
    vals,
  );
  const rows: DayCloseSaleRow[] = res.rows.map((r) => ({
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
  const summary = summarizeDayClose(rows, []).consolidated;
  const series = invoiceSeriesForRuntime();
  const drawerBills = res.rows.filter(
    (r) => r.status !== "void" && ((r.invoice_series as string | null) ?? "live") === series,
  ).length;
  return {
    bills: summary.bills,
    totalPaisa: summary.total_paisa,
    cashPaisa: summary.cash_paisa,
    nonCashPaisa: summary.total_paisa - summary.cash_paisa,
    drawerBills,
  };
}

/** Session origin for THIS runtime (owner Dec 24, 2026,
 *  migration 261): live and offline till sessions are separate
 *  buckets that never merge. The offline desktop app (its
 *  server carries OFFLINE_VERSION) runs 'offline' sessions;
 *  the live server runs 'live' sessions. Own-session reads and
 *  writes below are scoped to this origin; listings that show
 *  the record (Counter History, Day Close) read every origin
 *  and tag each row with it. Sync receivers stamp 'offline'
 *  explicitly — they run on the live server but write the
 *  offline computer's sessions. */
export function cashCountOriginForRuntime(): "live" | "offline" {
  return process.env.OFFLINE_VERSION ? "offline" : "live";
}

/** Invoice series for THIS runtime (sync audit Dec 24, GAP-C1):
 *  the same rule as invoiceSeriesForRuntime in
 *  lib/retail-sale-store.ts — the offline desktop app numbers
 *  its bills in the 'offline' series, the live server in the
 *  'live' series. Drawer expected/cap sales figures must count
 *  ONLY this runtime's series: the other runtime's bills land
 *  in this database through sync, and counting them here would
 *  double-count sales across the two sessions and inflate the
 *  drawer cap with the other drawer's cash. Defined locally so
 *  this module does not import the sale store. */
export function invoiceSeriesForRuntime(): "live" | "offline" {
  return process.env.OFFLINE_VERSION ? "offline" : "live";
}

function shape(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const key of ["float_paisa", "counted_cash_paisa", "expected_cash_paisa", "variance_paisa", "deposit_paisa", "next_float_paisa"]) {
    if (out[key] !== null && out[key] !== undefined) out[key] = num(out[key]);
  }
  out.business_date =
    out.business_date instanceof Date
      ? out.business_date.toISOString().slice(0, 10)
      : String(out.business_date).slice(0, 10);
  return out;
}

/**
 * (Mixfix A7, Dec 17) Serialize every writer of one drawer
 * bucket (tenant/date/counter/branch) for the caller's
 * transaction: session open, close, blind count, reopen and
 * cash movements all take this same advisory lock, so a double
 * close cannot double-deposit and two safe drops cannot both
 * pass the drawer cap against the same cash. Re-entrant within
 * one transaction (close -> linked deposit). Same key
 * openCashSession already used.
 */
export async function lockCashSessionBucket(
  client: PoolClient,
  tenantId: string,
  businessDate: string,
  counterNo: number,
  branchId: string | null,
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `cash-session:${tenantId}:${businessDate}:${counterNo}:${branchId ?? ""}`,
  ]);
}

export async function fetchCashCounts(
  client: PoolClient,
  businessDate: string,
  // (178, DoE Train B) Per-branch scope: a branch id lists only
  // that branch's counts; null/omitted lists the whole chain (the
  // old behaviour — a single-branch shop sees the same rows).
  branchId?: string | null,
  // (Mix audit Dec 17, B5) One till only (cashier reads own
  // counts, never every counter's expected/variance).
  counterNo?: number | null,
): Promise<Record<string, unknown>[]> {
  const res = await client.query(
    `SELECT c.*, u.full_name AS counted_by_name
       FROM retail_cash_counts c
       LEFT JOIN users u ON u.id = c.counted_by
      WHERE c.business_date = $1::date
        AND ($2::uuid IS NULL OR c.branch_id = $2)
        AND ($3::int IS NULL OR c.counter_no = $3)
      ORDER BY c.counter_no, c.created_at`,
    [businessDate, branchId ?? null, counterNo ?? null],
  );
  return res.rows.map((r) => shape(r));
}

/** Cash takings (completed, payment_method='cash') for one counter
 *  on one business date — the day-close expected-cash definition.
 *  Cash in hand is what the customer handed over, capped at the bill
 *  total (a partial sale's received amount is below the total, so
 *  only that part counts; change handed back is not cash in hand).
 *  Phase 2 (165): the same definition the day-close buckets use
 *  (lib/retail-day-close.ts cashInHand), so the cash count, the
 *  safe-drop cap and the Z slip never disagree with day-close over
 *  a partial cash sale. amount_received_paisa is NULL on rows
 *  written before the 145 backfill — COALESCE falls back to the
 *  total, the pre-145 behaviour. */
export async function fetchCounterCashSalesPaisa(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  // (178, DoE Train B) A count's expected cash is its own
  // branch's cash sales — without this, two branches sharing a
  // counter number mixed each other's takings into one figure.
  // Null keeps the old chain-wide figure (legacy unscoped counts).
  branchId?: string | null,
): Promise<number> {
  const shift = await fetchShiftSettings(client);
  const series = invoiceSeriesForRuntime();
  const res = await client.query(
    `SELECT COALESCE(SUM(LEAST(COALESCE(amount_received_paisa, total_paisa), total_paisa)), 0) AS cash_paisa
       FROM retail_sales
      WHERE status = 'completed' AND payment_method = 'cash'
        AND counter_no = $2
        ${branchId ? `AND branch_id = $3` : ""}
        AND invoice_series = $${branchId ? 4 : 3}
        AND ${shiftDateSql("created_at", shift)} = $1::date`,
    branchId
      ? [businessDate, counterNo, branchId, series]
      : [businessDate, counterNo, series],
  );
  // (Dec 3, split clarity) A split bill's cash leg is cash in
  // the drawer too — day-close counts it in cash_paisa, so the
  // count's expected cash must include it or the drawer always
  // reads over on a split day.
  const splitRes = await client.query(
    `SELECT COALESCE(SUM((leg->>'amountPaisa')::bigint), 0) AS split_cash_paisa
       FROM retail_sales s
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(s.split_legs) = 'array' THEN s.split_legs ELSE '[]'::jsonb END
       ) AS leg
      WHERE s.status = 'completed' AND s.payment_method = 'split'
        AND leg->>'method' = 'cash'
        AND s.counter_no = $2
        ${branchId ? `AND s.branch_id = $3` : ""}
        AND s.invoice_series = $${branchId ? 4 : 3}
        AND ${shiftDateSql("s.created_at", shift)} = $1::date`,
    branchId
      ? [businessDate, counterNo, branchId, series]
      : [businessDate, counterNo, series],
  );
  return num(res.rows[0]?.cash_paisa) + num(splitRes.rows[0]?.split_cash_paisa);
}

/** Sum of safe drops for one counter/day — the same query as
 *  fetchCounterSafeDropsPaisa in lib/retail-cash-movements-store.ts,
 *  kept local here so the two store modules do not import each
 *  other (the movements store already imports
 *  fetchCounterCashSalesPaisa from this file). */
async function fetchSafeDropsPaisa(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  // (178, DoE Train B) Same branch scope as the cash sales above —
  // safe drops carry branch_id (165), so a branch's expected cash
  // subtracts only its own drops.
  branchId?: string | null,
  // (Owner Dec 30, 2026) Session boundary of a same-day REOPEN:
  // only drops at/after the current session opened count toward
  // this session's drawer — the earlier session's drops were
  // already settled in its close.
  boundary?: string | null,
): Promise<number> {
  const shift = await fetchShiftSettings(client);
  const vals: unknown[] = [businessDate, counterNo];
  let branchCond = "";
  if (branchId) { vals.push(branchId); branchCond = `AND branch_id = $${vals.length}`; }
  let boundaryCond = "";
  if (boundary) { vals.push(boundary); boundaryCond = `AND created_at >= $${vals.length}::timestamptz`; }
  const res = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS drops_paisa
       FROM retail_cash_movements
      WHERE kind = 'safe_drop' AND counter_no = $2
        ${branchCond}
        AND ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date
        ${boundaryCond}`,
    vals,
  );
  return num(res.rows[0]?.drops_paisa);
}

/**
 * (Owner Dec 30, 2026 — the Rs 55 double count) The boundary of
 * the CURRENT session of a bucket that was closed and REOPENED
 * inside one business date: the open row's opened_at, when an
 * earlier counted close for the same bucket+date exists. Bills
 * and drawer movements before that moment belong to the closed
 * session — its close already counted them, and its counted
 * cash carried forward as this session's float. Counting them
 * again here made "Cash you should have" float + the SAME sale
 * twice (owner closed at counted Rs 55 = the one bill, reopened,
 * and My Today demanded Rs 110 against Rs 55 in the drawer).
 * Returns null for a day's first/only session (the normal case:
 * the whole business date is the session).
 */
export async function fetchSessionBoundary(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  branchId?: string | null,
): Promise<string | null> {
  // (Owner Dec 30, 2026 — LIVE gadbad) The open row was looked up
  // with branch_id IS NOT DISTINCT FROM the caller's branch, so
  // whenever the caller's view was branch-wide (branch param
  // absent / "all" — the My Today popup does not always carry a
  // branch) the lookup matched only NULL-branch rows, found
  // nothing, and returned null: My Today then showed the WHOLE
  // day's sales (99 bills, net = float + sale) on top of the new
  // session's float — "Cash you should have" demanded the day
  // twice. A counter's open session is a physical fact, not a
  // view scope: find it by (date, counter, origin) — the exact
  // branch's row first when a branch is given, otherwise the
  // counter's one open row — and read the prior close from THAT
  // row's own bucket. Two open rows for one counter number in
  // different branches with no branch to choose by stay
  // ambiguous (null), exactly as before.
  const res = await client.query(
    `SELECT opened_at, branch_id FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2
        AND origin = $3 AND counted_cash_paisa IS NULL
        AND opened_at IS NOT NULL
      ORDER BY created_at DESC`,
    [businessDate, counterNo, cashCountOriginForRuntime()],
  );
  if (res.rows.length === 0) return null;
  let chosen: { opened_at: unknown; branch_id: string | null } | null = null;
  if (branchId !== null && branchId !== undefined) {
    chosen =
      res.rows.find(
        (r) => ((r.branch_id as string | null) ?? null) === branchId,
      ) ?? null;
  }
  if (!chosen && res.rows.length === 1) {
    chosen = res.rows[0] as { opened_at: unknown; branch_id: string | null };
  }
  if (!chosen) return null;
  const openedAtRaw = (chosen.opened_at as string | Date | null | undefined) ?? null;
  if (!openedAtRaw) return null;
  const openedAt = openedAtRaw instanceof Date
    ? openedAtRaw.toISOString()
    : new Date(openedAtRaw).toISOString();
  const prior = await client.query(
    `SELECT 1 FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2
        AND branch_id IS NOT DISTINCT FROM $3
        AND origin = $4 AND counted_cash_paisa IS NOT NULL
        AND created_at < $5::timestamptz
      LIMIT 1`,
    [businessDate, counterNo, chosen.branch_id ?? null, cashCountOriginForRuntime(), openedAt],
  );
  return prior.rowCount ? String(openedAt) : null;
}

export interface ClosedSessionWindow {
  /** Inclusive window start (the session's opened_at), or null
   *  when the closed session is its bucket's FIRST of the day:
   *  its window is the whole day up to the close — the same
   *  rule fetchSessionBoundary applies to an open first
   *  session (null boundary = whole business date). */
  start: string | null;
  /** Exclusive window end: the moment the session closed. */
  end: string;
}

/**
 * (Owner Dec 31, 2026 — Shift Close result state) The window of
 * a counter's CURRENT session when that session is already
 * CLOSED: [opened_at, closed_at) of the bucket's current
 * session row (pickCurrentSessionRow — the latest real
 * session). While a session is OPEN the day-close counter view
 * is scoped by fetchSessionBoundary; the moment it closes,
 * that boundary disappears (no open row), and the view fell
 * back to the WHOLE DAY — the result screen then mixed the
 * closed session's float and stored expected with the day's
 * cumulative sales and the earlier sessions' money, so its
 * lines no longer added up (live: float 865 + day cash sale
 * 880 against a should-have of 880). With this window the
 * result state reads the just-closed session's own figures —
 * the same hisaab its close recorded — in every state.
 *
 * Returns null (day view, exactly as before) when: no rows,
 * any session of the bucket is still open (the boundary owns
 * that state), the current row is not a real session (a
 * counted-only row has no window), it never recorded a close
 * time, or the counter's rows span several branch buckets and
 * no branch was named to choose by (the boundary's ambiguity
 * rule).
 */
export function closedSessionWindowFromRows(
  rows: readonly Record<string, unknown>[],
  branchId: string | null,
): ClosedSessionWindow | null {
  const norm = rows.map((r) => ({
    branch_id: (r.branch_id as string | null) ?? null,
    counted_cash_paisa:
      r.counted_cash_paisa === null || r.counted_cash_paisa === undefined
        ? null
        : num(r.counted_cash_paisa),
    opened_at: r.opened_at ?? null,
    closed_at: r.closed_at ?? null,
    created_at: r.created_at ?? null,
  }));
  let bucket = norm;
  if (branchId !== null) {
    bucket = norm.filter((r) => r.branch_id === branchId);
  } else {
    const buckets = new Set(norm.map((r) => r.branch_id ?? ""));
    if (buckets.size > 1) return null;
  }
  if (bucket.length === 0) return null;
  // A session still open owns the view (fetchSessionBoundary).
  if (bucket.some((r) => r.counted_cash_paisa === null && !!r.opened_at)) {
    return null;
  }
  const picked = pickCurrentSessionRow(bucket);
  if (!picked) return null;
  if (
    picked.counted_cash_paisa === null ||
    !picked.opened_at ||
    !picked.closed_at
  ) {
    return null;
  }
  const openedAt = cashCountStamp(picked.opened_at);
  const closedAt = cashCountStamp(picked.closed_at);
  if (!openedAt || !closedAt) return null;
  // An earlier counted close in the same bucket means the day
  // before this session opened belongs to that earlier
  // session — the window starts at this session's opening.
  // Otherwise this is the day's first session and its window
  // runs from the start of the business date (start = null),
  // exactly like the open-session boundary rule.
  const prior = bucket.some(
    (r) =>
      r !== picked &&
      r.counted_cash_paisa !== null &&
      cashCountStamp(r.created_at) < openedAt,
  );
  return { start: prior ? openedAt : null, end: closedAt };
}

export async function fetchClosedSessionWindow(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  branchId?: string | null,
): Promise<ClosedSessionWindow | null> {
  const res = await client.query(
    `SELECT branch_id, counted_cash_paisa, opened_at, closed_at, created_at
       FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2 AND origin = $3
      ORDER BY created_at ASC`,
    [businessDate, counterNo, cashCountOriginForRuntime()],
  );
  return closedSessionWindowFromRows(
    res.rows as Record<string, unknown>[],
    branchId ?? null,
  );
}

/**
 * Submit a cash count. When a float-only row already exists for the
 * counter/date (counted_cash_paisa NULL), it is updated in place —
 * the float recorded at opening carries into the close. When the
 * submit carries a counted amount, expected + variance are
 * snapshotted onto the row at that moment and returned (the reveal).
 * (178, DoE Train B) The float-only lookup is per BRANCH: the old
 * (date, counter) lookup let branch B's count silently update
 * branch A's float-only row when both used counter 1. Expected
 * cash is the branch's own cash sales minus its own safe drops.
 */
/**
 * (Dec 12, 2026 — owner: after Day Close the punching screen
 * stays open) The branch a branch-less close belongs to. The
 * owner Day Close page closes with branch "all", so the close
 * route resolves no branch (NULL) — but the session that must
 * close is the one actually open today for this counter. A
 * NULL-branch counted row leaves the morning's Branch-1 open
 * row untouched, and fetchCashSession prefers the exact-branch
 * row, so the counter still reads "open" and the opening-float
 * gate never appears. Resolve to the latest row for this
 * (date, counter): an open row first (the live session), else
 * the latest counted row (a re-close lands on the same row,
 * never a second counted row). NULL when no row exists at all
 * — the old behaviour, unchanged. When several branches share
 * the counter, the MAIN branch's open session wins (the owner's
 * own till is Branch 1; the counter's header defaults there) —
 * else the latest open row.
 */
export async function resolveCloseBranchId(
  client: PoolClient,
  tenantId: string,
  businessDate: string,
  counterNo: number,
): Promise<string | null> {
  // Tenant filter on BOTH queries, like every other main-branch
  // lookup (branch-stock.ts): the staging drive caught the
  // unfiltered version resolving "main" to another tenant's
  // branch, so the close landed on a NULL-branch row instead of
  // the Branch-1 session and the counter stayed open.
  const main = await client.query<{ id: string }>(
    `SELECT id FROM branches WHERE tenant_id = $1
       ORDER BY created_at, name LIMIT 1`,
    [tenantId],
  );
  const mainBranchId = main.rows[0]?.id ?? null;
  const res = await client.query<{ branch_id: string | null }>(
    // IS NOT DISTINCT FROM, never plain =: for a NULL-branch row
    // (branch_id = main) is NULL, and Postgres sorts NULL first
    // in DESC order — the staging drive caught the close landing
    // on the NULL row instead of the Branch-1 session that way.
    `SELECT branch_id FROM retail_cash_counts
       WHERE tenant_id = $1 AND business_date = $2::date AND counter_no = $3
         AND origin = $5
       ORDER BY (counted_cash_paisa IS NULL) DESC,
                (branch_id IS NOT DISTINCT FROM $4) DESC, created_at DESC
       LIMIT 1`,
    [tenantId, businessDate, counterNo, mainBranchId, cashCountOriginForRuntime()],
  );
  return res.rows[0]?.branch_id ?? null;
}

/**
 * (Owner Dec 28, 2026 — pending-scope fix) The OPEN-session
 * variant of resolveCloseBranchId, for the pending-day roads
 * (clear-all / force-clear). resolveCloseBranchId falls back
 * to the latest COUNTED row when no session is open, adopting
 * that row's branch — right for a Day Close re-close, wrong
 * for a pending settle: the counted row it adopted could sit
 * on a FOREIGN branch (a synced close, an all-branches close),
 * so the settle rewrote that foreign row and the pending
 * list's own scope never gained a covering row — the day
 * stayed pending on every road while each road reported its
 * own success. This variant adopts ONLY an open session's
 * branch (the session the settle is really closing); when no
 * session is open it returns NULL and the caller writes a
 * fresh NULL-branch counted row, which covers an
 * activity-only day in every scope.
 */
/**
 * (Owner Dec 29, 2026 — the session-identity rule) THE open
 * session row of one counter for one day in this runtime's
 * origin, whichever branch bucket it sits on: a counter has
 * exactly ONE live session per day, so every close, every
 * settle and every state display must resolve to this row.
 * Preference mirrors resolveCloseBranchId: the main branch's
 * open session first, else the latest open row. Null when the
 * counter has no open session that day.
 */
export async function fetchOpenSessionRow(
  client: PoolClient,
  tenantId: string,
  businessDate: string,
  counterNo: number,
): Promise<{ id: string; branch_id: string | null } | null> {
  const main = await client.query<{ id: string }>(
    `SELECT id FROM branches WHERE tenant_id = $1
       ORDER BY created_at, name LIMIT 1`,
    [tenantId],
  );
  const mainBranchId = main.rows[0]?.id ?? null;
  const res = await client.query<{ id: string; branch_id: string | null }>(
    `SELECT id, branch_id FROM retail_cash_counts
       WHERE tenant_id = $1 AND business_date = $2::date AND counter_no = $3
         AND origin = $5 AND counted_cash_paisa IS NULL
         AND opened_at IS NOT NULL
       ORDER BY (branch_id IS NOT DISTINCT FROM $4) DESC, created_at DESC
       LIMIT 1`,
    [tenantId, businessDate, counterNo, mainBranchId, cashCountOriginForRuntime()],
  );
  return res.rows[0] ?? null;
}

export async function resolveOpenSessionBranchId(
  client: PoolClient,
  tenantId: string,
  businessDate: string,
  counterNo: number,
): Promise<string | null> {
  const row = await fetchOpenSessionRow(client, tenantId, businessDate, counterNo);
  return row?.branch_id ?? null;
}

export async function submitCashCount(
  client: PoolClient,
  tenantId: string,
  userId: string,
  input: CashCountInput,
  // (Day-close-easy) The easy Shift Close button snapshots its own
  // expected figure ("Cash you should have" — float + cash sale +
  // money received − expenses − safe drops, computed by the close
  // route from the same figures the screen shows). When provided
  // it replaces the blind-count expected below; the blind submit
  // never passes it, so blind behaviour is unchanged.
  expectedOverridePaisa?: number | null,
  // (213, session close) The close disposition: counted cash split
  // into bank deposit + cash kept as tomorrow's float.
  disposition?: {
    depositPaisa: number;
    depositBankId: string | null;
    nextFloatPaisa: number;
  } | null,
  // (Mixfix A5) Float guard: only an owner/supervisor correction
  // may rewrite the session float at close; a blind submit never
  // touches an open session's float. Defaults preserve.
  // (Owner Dec 27, 2026) targetCountId: the previous-shift closing
  // step names the EXACT stale row it is closing. A bucket lookup
  // (latest row wins) can land the save on a different row than
  // the one on screen — the closing "saved" but the shown shift
  // stayed open forever. When the id is given and matches this
  // date+counter, that row is the one updated.
  opts?: {
    floatCorrectionAllowed?: boolean;
    preserveOpenFloat?: boolean;
    targetCountId?: string | null;
    /** (Owner Dec 28, 2026) Pending-day roads only: a
     *  branch-less counted submit adopts ONLY an open
     *  session's branch, never an already-counted row's —
     *  see resolveOpenSessionBranchId. */
    noAdoptCountedBranch?: boolean;
  },
): Promise<Record<string, unknown>> {
  // (Dec 12) A branch-less close (owner Day Close, "All
  // branches") lands on the branch whose session is actually
  // open today for this counter — see resolveCloseBranchId.
  // The close route resolves the same way BEFORE computing the
  // drawer figures, so the expected figure comes from that
  // session's drawer; this backstop covers direct callers
  // (blind close) the same way. Float-only opens (counted null)
  // keep the old behaviour.
  // (Owner Dec 19, 2026) Koi bhi bill pending mein para ho to
  // Shift Close nahi hogi: a counted submit IS the shift close
  // (easy close, blind close, pending-day settle and the drawer
  // note all land here), so the guard lives at this one
  // chokepoint — no close path or direct API call can bypass
  // it. A float-only submit (session open) is not a close and
  // stays allowed. Held bills are never auto-deleted; the
  // cashier clears them first (Alt+T), then closes.
  if (input.counted_cash_paisa !== null) {
    await assertNoHeldBillsForShiftClose(client, tenantId);
  }
  let branchId =
    input.counted_cash_paisa !== null && input.branch_id === null
      ? opts?.noAdoptCountedBranch
        ? await resolveOpenSessionBranchId(client, tenantId, input.business_date, input.counter_no)
        : await resolveCloseBranchId(client, tenantId, input.business_date, input.counter_no)
      : input.branch_id;
  // (Owner Dec 29, 2026 — MAIN asal ON row ke hote hue band kar
  // hi na sakay) A counted submit IS a close, and a close lands
  // on the counter's ONE live session: when a session row is
  // still OPEN for this date+counter+origin on a DIFFERENT
  // branch bucket than the one named, the close adopts that
  // open row's branch — it can never write a parallel counted
  // row on an empty bucket while the real session stays open
  // (the Dec 29 failure: MAIN's Rs 0 close landed on a Branch 2
  // row, Counter 1's real Branch 1 session stayed ON, the day
  // stayed pending and every other screen called it closed).
  // An explicit targetCountId names its row and wins, exactly
  // as before (the previous-shift closing step).
  if (input.counted_cash_paisa !== null && !opts?.targetCountId) {
    const openRow = await fetchOpenSessionRow(
      client,
      tenantId,
      input.business_date,
      input.counter_no,
    );
    if (
      openRow &&
      (openRow.branch_id ?? null) !== (branchId ?? null)
    ) {
      branchId = openRow.branch_id;
    }
  }
  // (Mixfix A7) One writer per drawer bucket per transaction —
  // duplicate close/deposit races serialize here.
  await lockCashSessionBucket(
    client,
    tenantId,
    input.business_date,
    input.counter_no,
    branchId,
  );
  // (213) The session row is updated in place — float-only (open)
  // or already counted (re-close). Inserting a second counted row
  // on re-close double-counted the close deposit.
  // (Owner Dec 31, 2026 — the stuck-close jad) The row a close
  // lands on is chosen by what the bucket HOLDS, never by which
  // row happens to be newest or how a row is origin-stamped:
  //   1. the caller's named row (targetCountId) — by id alone:
  //      a row that reached this computer stamped with the other
  //      origin is still the record on screen, and closing it
  //      must never miss it and INSERT a parallel row instead
  //      (the counter's "Record already exists" stuck close);
  //   2. the bucket's still-OPEN session row — a close IS that
  //      session ending; an already-counted neighbour row must
  //      never absorb the close while the real shift stays open
  //      (the pending list then keeps the day forever, exactly
  //      the Dec 27/29 trap);
  //   3. the bucket's latest row, this runtime's origin first,
  //      then ANY origin — an existing record is adopted and
  //      completed, never duplicated.
  let existing: { rows: Record<string, unknown>[]; rowCount: number | null } = { rows: [], rowCount: 0 };
  if (opts?.targetCountId) {
    const targeted = await client.query(
      `SELECT * FROM retail_cash_counts
        WHERE id = $1 AND business_date = $2::date AND counter_no = $3`,
      [opts.targetCountId, input.business_date, input.counter_no],
    );
    if (targeted.rowCount) existing = targeted;
  }
  if (!existing.rowCount) {
    const origin = cashCountOriginForRuntime();
    const pick = async (originFilter: boolean) => {
      const open = await client.query(
        `SELECT * FROM retail_cash_counts
          WHERE business_date = $1::date AND counter_no = $2
            AND branch_id IS NOT DISTINCT FROM $3
            ${originFilter ? "AND origin = $4" : ""}
            AND counted_cash_paisa IS NULL AND opened_at IS NOT NULL
          ORDER BY created_at DESC LIMIT 1`,
        originFilter
          ? [input.business_date, input.counter_no, branchId, origin]
          : [input.business_date, input.counter_no, branchId],
      );
      if (open.rowCount) return open;
      return client.query(
        `SELECT * FROM retail_cash_counts
          WHERE business_date = $1::date AND counter_no = $2
            AND branch_id IS NOT DISTINCT FROM $3
            ${originFilter ? "AND origin = $4" : ""}
          ORDER BY created_at DESC LIMIT 1`,
        originFilter
          ? [input.business_date, input.counter_no, branchId, origin]
          : [input.business_date, input.counter_no, branchId],
      );
    };
    existing = await pick(true);
    if (!existing.rowCount) existing = await pick(false);
  }
  const floatPaisa = resolveSubmitFloatPaisa({
    submittedFloatPaisa: input.float_paisa,
    existingFloatPaisa: existing.rowCount
      ? num(existing.rows[0].float_paisa)
      : null,
    existingOpenedAt: existing.rowCount
      ? ((existing.rows[0].opened_at as string | null) ?? null)
      : null,
    countedCashPaisa: input.counted_cash_paisa,
    floatCorrectionAllowed: opts?.floatCorrectionAllowed,
    preserveOpenFloat: opts?.preserveOpenFloat,
  });
  let expected: number | null = null;
  let variance: number | null = null;
  if (input.counted_cash_paisa !== null) {
    if (expectedOverridePaisa !== undefined && expectedOverridePaisa !== null) {
      expected = expectedOverridePaisa;
    } else {
      // (213) Blind close uses the SAME drawer figures as the easy
      // close / drawer note (float + cash sale + cash received
      // − cash expenses − cash supplier payments − safe drops
      // − bank deposits) — the cashier still counts blind, but the
      // variance is against the true drawer, not float+sales only.
      const drawer = await fetchCounterDrawerExpected(
        client,
        input.business_date,
        input.counter_no,
        branchId,
      );
      expected = drawer.expected_paisa + (floatPaisa - drawer.float_paisa);
    }
    variance = computeCashVariancePaisa(input.counted_cash_paisa, expected);
    // (Owner Dec 30, 2026 — the Cash Extra that was not extra)
    // A difference is booked as Cash Extra / Cash Shortage the
    // moment this close saves. Before that may happen, the
    // day's REAL sale must be reconciled: on the owner's MAIN
    // the pending list showed Counter 1's Rs 155 card sale, the
    // close's own drawer figures saw an empty session, he
    // counted the Rs 155 he knew, and the books wrote it as
    // Cash Extra income — the sale counted twice. Two shapes
    // are refused here, before anything is written:
    //  1. The day has bills for this bucket but this drawer's
    //     figures include NONE of them (they reached this
    //     computer in the other session's series): any
    //     difference would be booked against an empty drawer.
    //  2. The "extra" is exactly the day's card/bank sale:
    //     that money was never drawer cash — it is already
    //     recorded as a card/bank sale, so counting it as cash
    //     double-counts it.
    if (variance !== null && variance !== 0) {
      const tenders = await fetchBucketDayTenders(
        client, input.business_date, input.counter_no, branchId,
      );
      if (tenders.bills > 0 && tenders.drawerBills === 0) {
        throw new CashCloseGuardError(409, {
          error:
            `This close was not recorded. This day has ${tenders.bills} bill(s) of ${rsText(tenders.totalPaisa)} on Counter ${input.counter_no}, ` +
            `but those bills are not part of this session's figures on this computer, so the cash difference would be booked wrong. ` +
            `Nothing was changed — sync this computer first, then close the day again.`,
          code: "CLOSE_SALE_NOT_IN_DRAWER",
        });
      }
      if (variance > 0 && tenders.nonCashPaisa > 0 && variance === tenders.nonCashPaisa) {
        throw new CashCloseGuardError(409, {
          error:
            `This close was not recorded. ${rsText(tenders.nonCashPaisa)} of this day's sale on Counter ${input.counter_no} was by card/bank, not cash in the drawer. ` +
            `Counted cash is only the cash in the drawer — the card/bank amount is already recorded as a card/bank sale, so it is not Cash Extra. ` +
            `Nothing was changed.`,
          code: "CLOSE_COUNTED_INCLUDES_CARD",
        });
      }
    }
  }
  let row: Record<string, unknown>;
  if (existing.rowCount) {
    const res = await client.query(
      `UPDATE retail_cash_counts
          SET float_paisa = $2, counted_cash_paisa = $3,
              expected_cash_paisa = $4, variance_paisa = $5,
              counted_by = $6, note = COALESCE($7, note),
              branch_id = COALESCE($8, branch_id),
              denominations_paisa = $9, updated_at = now(),
              closed_at = CASE WHEN $3::bigint IS NULL THEN closed_at ELSE now() END,
              deposit_paisa = $10, deposit_bank_id = $11,
              next_float_paisa = $12
        WHERE id = $1 RETURNING *`,
      [existing.rows[0].id, floatPaisa, input.counted_cash_paisa, expected, variance, userId, input.note, branchId, input.denominations_paisa,
       disposition?.depositPaisa ?? 0, disposition?.depositBankId ?? null,
       disposition?.nextFloatPaisa ?? null],
    );
    row = shape(res.rows[0]);
  } else {
    const res = await client.query(
      `INSERT INTO retail_cash_counts
         (tenant_id, branch_id, counter_no, business_date, float_paisa,
          counted_cash_paisa, expected_cash_paisa, variance_paisa, counted_by, note,
          denominations_paisa, closed_at, deposit_paisa, deposit_bank_id,
          next_float_paisa, origin)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,
               CASE WHEN $6::bigint IS NULL THEN NULL ELSE now() END,$12,$13,$14,$15)
       RETURNING *`,
      [tenantId, branchId, input.counter_no, input.business_date, floatPaisa,
       input.counted_cash_paisa, expected, variance, userId, input.note,
       input.denominations_paisa, disposition?.depositPaisa ?? 0,
       disposition?.depositBankId ?? null, disposition?.nextFloatPaisa ?? null,
       cashCountOriginForRuntime()],
    );
    row = shape(res.rows[0]);
  }
  // (207, owner Dec 8) The variance HITS the books: short -> one
  // linked Cash Shortage expense, extra -> one linked Cash Extra
  // income, balanced -> none. This is the one chokepoint both Day
  // Close save routes share, so no save path can skip the hit.
  // A closed month/period throws CashVarianceHitError and the
  // caller's transaction rolls the whole close back loudly.
  if (input.counted_cash_paisa !== null) {
    await syncCashVarianceHit(
      client,
      { tenantId, userId, pinVerified: false, role: null },
      {
        id: row.id as string,
        branch_id: (row.branch_id as string | null) ?? null,
        counter_no: num(row.counter_no),
        business_date: String(row.business_date).slice(0, 10),
        variance_paisa: variance,
        counted_by: userId,
      },
    );
  }
  return row;
}

export interface CounterDrawerExpected {
  float_paisa: number;
  /** A session/count row exists for this bucket (float is a
   *  recorded fact, even when it is 0). */
  session_exists: boolean;
  cash_sale_paisa: number;
  money_received_paisa: number;
  /** (223) Till receiving today (cash in, no bill/khata). */
  receiving_paisa: number;
  /** (223) Owner cash out today (owner took drawer cash). */
  owner_cash_out_paisa: number;
  expenses_paisa: number;
  /** (213) Supplier payments made in cash today. */
  supplier_payments_paisa: number;
  safe_drops_paisa: number;
  /** (213) Drawer cash already deposited to the bank today
   *  (excluding the deposit recorded as part of this close). */
  bank_deposits_paisa: number;
  /** float + cash sale + cash received + till receiving
   *  − cash expenses − cash supplier payments − safe drops
   *  − bank deposits. */
  expected_paisa: number;
}

/**
 * Per-counter expected-cash breakdown for the Cash Drawer Note
 * (200) — the SAME figures the easy close route
 * (POST /api/retail/day-close/close) snapshots as "Cash you
 * should have" for that counter, computed here from the same
 * queries so the note's live difference can never disagree with
 * the stored variance: the counter's sales aggregated by
 * summarizeDayClose (net of cash refunds, split cash leg
 * included), and ONLY this counter's attributed cash expenses /
 * supplier payments / customer receipts / manual-return refunds
 * (lib/retail-drawer-attribution.ts — Dec 15 audit: branch-wide
 * entries were subtracted from EVERY counter, so My Today read
 * negative against a positive branch Day Close and Head Office
 * payments were refused). Owner/unattributed entries charge no
 * counter; the owner Day Close shows them labelled so branch =
 * Σ counters + unattributed ties exact.
 */
export async function fetchCounterDrawerExpected(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  branchId?: string | null,
): Promise<CounterDrawerExpected> {
  const shift = await fetchShiftSettings(client);
  // (Owner Dec 30, 2026) Same-day reopen boundary: this
  // session's drawer counts only bills rung at/after it opened
  // — the closed session's bills were settled in its close and
  // carried forward as this session's float, never twice.
  const boundary = await fetchSessionBoundary(client, businessDate, counterNo, branchId ?? null);
  const conditions: string[] = [
    `${shiftDateSql("s.created_at", shift)} = $1::date`,
    "s.counter_no = $2",
  ];
  const values: unknown[] = [businessDate, counterNo];
  if (branchId) {
    values.push(branchId);
    conditions.push(`s.branch_id = $${values.length}`);
  }
  if (boundary) {
    values.push(boundary);
    conditions.push(`s.created_at >= $${values.length}::timestamptz`);
  }
  // (GAP-C1, sync audit Dec 24) Only THIS runtime's invoice
  // series counts toward this drawer's expected cash — the
  // other runtime's synced bills belong to its own session.
  values.push(invoiceSeriesForRuntime());
  conditions.push(`s.invoice_series = $${values.length}`);
  const salesRes = await client.query(
    `SELECT s.branch_id, s.counter_no, s.cashier_user_id,
            s.status, s.payment_method, s.payment_status,
            s.subtotal_paisa, s.discount_paisa, s.total_paisa,
            s.amount_received_paisa,
            s.returned_paisa, s.returned_refund_paisa,
            s.returned_credit_paisa, s.returned_gross_paisa,
            s.returned_discount_paisa, s.return_offset_paisa,
            s.split_legs,
            ${returnedRefundElsewhereSql(shift)},
              ${voidRefundElsewhereSql(shift)}
       FROM retail_sales s
      WHERE ${conditions.join(" AND ")}`,
    values,
  );
  const rows: DayCloseSaleRow[] = salesRes.rows.map((r) => ({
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
  // (Owner Dec 30, 2026 — session-cycle usool) Attributed
  // money (expenses / supplier payments / receipts / refunds)
  // follows the SAME session window as the bills and the
  // movements: with a reopen boundary, only entries stamped
  // inside this session count toward it — the earlier cycle's
  // entries were settled in its own close.
  const drawerData = await fetchDrawerAttribution(
    client,
    businessDate,
    businessDate,
    branchId ?? null,
    { windowStart: boundary },
  );
  // Branch-qualified bucket (mix audit Dec 17): Branch 1
  // Counter 1 and Branch 2 Counter 1 never share a drawer.
  const attributed = branchId
    ? drawerData.attribution.countersByBranch.get(
        drawerCounterKey(branchId, counterNo),
      )
    : drawerData.attribution.counters.get(counterNo);
  const manualReturns: DayCloseManualReturnRow[] = drawerData.manualReturns
    .filter(
      (mr) =>
        mr.counter_no === counterNo &&
        (!branchId || !mr.branch_id || mr.branch_id === branchId),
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
  const cashSalePaisa = summarizeDayClose(rows, manualReturns).consolidated.cash_paisa;

  // (213 + Dec 15 audit) Only CASH receipts enter the drawer,
  // and only THIS counter's attributed ones.
  const moneyReceivedPaisa = attributed?.customer_receipts_paisa ?? 0;
  const expensesPaisa = attributed?.expenses_paisa ?? 0;

  // (223, owner Dec 10) Till receiving: cash that arrived at this
  // counter without a bill/khata raises the drawer exactly like a
  // cash sale does. Counter + branch scoped like safe drops.
  // (Owner Dec 30, 2026) Drawer movements follow the same
  // reopen boundary as the bills: a movement stamped before
  // this session opened was settled in the previous close.
  const movVals: unknown[] = [businessDate, counterNo];
  let movBranchCond = "";
  if (branchId) { movVals.push(branchId); movBranchCond = `AND branch_id = $${movVals.length}`; }
  let movBoundaryCond = "";
  if (boundary) { movVals.push(boundary); movBoundaryCond = `AND created_at >= $${movVals.length}::timestamptz`; }
  const recMovRes = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS total
       FROM retail_cash_movements
      WHERE kind = 'receiving' AND payment_method = 'cash' AND counter_no = $2
        AND ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date
        ${movBranchCond} ${movBoundaryCond}`,
    movVals,
  );
  const receivingPaisa = num(recMovRes.rows[0]?.total);
  const ownerOutRes = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS total
       FROM retail_cash_movements
      WHERE kind = 'owner_cash_out' AND payment_method = 'cash' AND counter_no = $2
        AND ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date
        ${movBranchCond} ${movBoundaryCond}`,
    movVals,
  );
  const ownerCashOutPaisa = num(ownerOutRes.rows[0]?.total);

  const safeDropsPaisa = await fetchSafeDropsPaisa(client, businessDate, counterNo, branchId ?? null, boundary);

  const supplierPaymentsPaisa = attributed?.supplier_payments_paisa ?? 0;

  // (213) Drawer cash already deposited to the bank today is no
  // longer in the drawer. The deposit recorded AS PART of this
  // close (source_cash_count_id set) is the disposition of the
  // counted cash, so it is excluded here — counted still holds it.
  const depRes = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS deposits
       FROM retail_cash_movements
      WHERE kind = 'bank_deposit' AND counter_no = $2
        AND ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date
        AND source_cash_count_id IS NULL
        ${movBranchCond} ${movBoundaryCond}`,
    movVals,
  );
  const bankDepositsPaisa = num(depRes.rows[0]?.deposits);

  // (Owner Dec 30, 2026) The drawer's float is the SESSION's
  // own float: when the bucket holds an OPEN row beside a
  // counted one (the parallel-rows shape — the real session
  // still open, a stray counted row written later by a clear
  // on another computer), the latest-created row is the stray
  // and its float (Rs 0) poisoned the expected figure: the
  // close-first step showed "Cash you should have Rs 0" for a
  // shift that opened with Rs 500, and a truthful count then
  // booked a false Cash Extra. An open row always wins; with
  // no open row the latest row's float stands, exactly as
  // before.
  const floatRes = await client.query(
    `SELECT float_paisa FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2
        AND branch_id IS NOT DISTINCT FROM $3
        AND origin = $4
      ORDER BY (counted_cash_paisa IS NULL AND opened_at IS NOT NULL) DESC,
               created_at DESC LIMIT 1`,
    [businessDate, counterNo, branchId ?? null, cashCountOriginForRuntime()],
  );
  const floatPaisa = floatRes.rowCount ? num(floatRes.rows[0].float_paisa) : 0;

  return {
    float_paisa: floatPaisa,
    session_exists: (floatRes.rowCount ?? 0) > 0,
    cash_sale_paisa: cashSalePaisa,
    money_received_paisa: moneyReceivedPaisa,
    receiving_paisa: receivingPaisa,
    owner_cash_out_paisa: ownerCashOutPaisa,
    expenses_paisa: expensesPaisa,
    supplier_payments_paisa: supplierPaymentsPaisa,
    safe_drops_paisa: safeDropsPaisa,
    bank_deposits_paisa: bankDepositsPaisa,
    expected_paisa: cashYouShouldHavePaisa({
      floatPaisa,
      cashSalePaisa,
      moneyReceivedPaisa,
      receivingPaisa,
      ownerCashOutPaisa,
      expensesPaisa,
      supplierPaymentsPaisa,
      safeDropsPaisa,
      bankDepositsPaisa,
    }),
  };
}

// ---------------------------------------------------------------------------
// (Owner Dec 30, 2026 — Day Close / Z slip drawer truth) With
// per-cycle session rows, a (branch, counter, date) bucket can
// hold SEVERAL cash-count rows. Every day-level surface (Day
// Close "Cash you should have", the Z slip's per-counter drawer
// block) must read the bucket's CURRENT session — never the
// first row (the old session, whose figures a later cycle
// superseded) and never a sum over rows (each cycle's expected
// already carries the previous cycle's counted cash in its
// float, so summing rows counts the same cash once per cycle).
//
// The current session of a bucket: a genuinely OPEN row wins
// (counted empty, opened_at set — the live session, even when a
// stray counted row was written later in the same bucket); else
// the latest REAL session (opened_at set) by opened_at; else
// the latest row there is (legacy / carried rows).
// ---------------------------------------------------------------------------

export interface CashCountRowLike {
  counted_cash_paisa?: unknown;
  opened_at?: unknown;
  created_at?: unknown;
}

function cashCountStamp(value: unknown): string {
  return value instanceof Date
    ? value.toISOString()
    : value === null || value === undefined
      ? ""
      : String(value);
}

export function pickCurrentSessionRow<T extends CashCountRowLike>(
  rows: readonly T[],
): T | null {
  if (rows.length === 0) return null;
  const byOpenedDesc = (a: T, b: T) =>
    cashCountStamp(b.opened_at).localeCompare(cashCountStamp(a.opened_at)) ||
    cashCountStamp(b.created_at).localeCompare(cashCountStamp(a.created_at));
  const open = rows
    .filter(
      (r) =>
        (r.counted_cash_paisa === null || r.counted_cash_paisa === undefined) &&
        !!r.opened_at,
    )
    .sort(byOpenedDesc);
  if (open.length > 0) return open[0];
  const sessions = rows.filter((r) => !!r.opened_at).sort(byOpenedDesc);
  if (sessions.length > 0) return sessions[0];
  return [...rows].sort((a, b) =>
    cashCountStamp(b.created_at).localeCompare(cashCountStamp(a.created_at)),
  )[0];
}

export interface DayDrawerBucket {
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  /** The current session's expected: the stored close figure on
   *  a closed session, the live drawer expected on an open one.
   *  This is the cash the drawer should hold for that counter. */
  expected_paisa: number;
  counted_paisa: number | null;
  float_paisa: number;
  open: boolean;
  row_id: string | null;
}

async function resolveDayDrawerBucket(
  client: PoolClient,
  businessDate: string,
  rows: Record<string, unknown>[],
): Promise<DayDrawerBucket | null> {
  const picked = pickCurrentSessionRow(rows);
  if (!picked) return null;
  const branchId = (picked.branch_id as string | null) ?? null;
  const counterNo = num(picked.counter_no);
  const counted =
    picked.counted_cash_paisa === null || picked.counted_cash_paisa === undefined
      ? null
      : num(picked.counted_cash_paisa);
  const open = counted === null && !!picked.opened_at;
  let expected: number;
  if (!open && picked.expected_cash_paisa !== null && picked.expected_cash_paisa !== undefined) {
    expected = num(picked.expected_cash_paisa);
  } else {
    // Open session (live figure) or a legacy row that never
    // stored an expected: the drawer definition on its own
    // session window.
    expected = (
      await fetchCounterDrawerExpected(client, businessDate, counterNo, branchId)
    ).expected_paisa;
  }
  return {
    branch_id: branchId,
    counter_no: counterNo,
    business_date: businessDate,
    expected_paisa: expected,
    counted_paisa: counted,
    float_paisa: num(picked.float_paisa ?? 0),
    open,
    row_id: (picked.id as string | null) ?? null,
  };
}

function groupCashCountRows(
  rows: Record<string, unknown>[],
): Map<string, Record<string, unknown>[]> {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const key = drawerCounterKey(
      (r.branch_id as string | null) ?? null,
      num(r.counter_no),
    );
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }
  return groups;
}

/** Current-session drawer figures for every (branch, counter)
 *  bucket of ONE business date. Origin defaults to this
 *  runtime's own series (the Day Close scope); pass origin:
 *  null for a chain-wide read. */
export async function fetchDayDrawerBuckets(
  client: PoolClient,
  businessDate: string,
  opts?: { branchId?: string | null; origin?: string | null },
): Promise<Map<string, DayDrawerBucket>> {
  const origin =
    opts?.origin === undefined ? cashCountOriginForRuntime() : opts.origin;
  const vals: unknown[] = [businessDate];
  let branchCond = "";
  if (opts?.branchId) {
    vals.push(opts.branchId);
    branchCond = `AND (branch_id = $${vals.length} OR branch_id IS NULL)`;
  }
  let originCond = "";
  if (origin) {
    vals.push(origin);
    originCond = `AND origin = $${vals.length}`;
  }
  const res = await client.query(
    `SELECT * FROM retail_cash_counts
      WHERE business_date = $1::date ${branchCond} ${originCond}
      ORDER BY created_at`,
    vals,
  );
  const out = new Map<string, DayDrawerBucket>();
  for (const [key, rows] of groupCashCountRows(res.rows as Record<string, unknown>[])) {
    const bucket = await resolveDayDrawerBucket(client, businessDate, rows);
    if (bucket) out.set(key, bucket);
  }
  return out;
}

/** Same current-session rule over a DATE RANGE (Owner Day
 *  Close): per (branch, counter) bucket the drawer's current
 *  session is the one on the LATEST date in range that has any
 *  row — earlier days' sessions were settled and carried into
 *  it. Chain-wide (no origin filter), mirroring that page's
 *  existing scope. */
export async function fetchRangeDrawerBuckets(
  client: PoolClient,
  from: string,
  to: string,
  branchId?: string | null,
): Promise<Map<string, DayDrawerBucket>> {
  const vals: unknown[] = [from, to];
  let branchCond = "";
  if (branchId) {
    vals.push(branchId);
    branchCond = `AND (branch_id = $${vals.length} OR branch_id IS NULL)`;
  }
  const res = await client.query(
    `SELECT * FROM retail_cash_counts
      WHERE business_date >= $1::date AND business_date <= $2::date ${branchCond}
      ORDER BY business_date, created_at`,
    vals,
  );
  const rows = res.rows as Record<string, unknown>[];
  const out = new Map<string, DayDrawerBucket>();
  for (const [key, bucketRows] of groupCashCountRows(rows)) {
    const dates = [
      ...new Set(
        bucketRows.map((r) =>
          r.business_date instanceof Date
            ? r.business_date.toISOString().slice(0, 10)
            : String(r.business_date).slice(0, 10),
        ),
      ),
    ].sort();
    const latestDate = dates[dates.length - 1];
    const dayRows = bucketRows.filter(
      (r) =>
        (r.business_date instanceof Date
          ? r.business_date.toISOString().slice(0, 10)
          : String(r.business_date).slice(0, 10)) === latestDate,
    );
    const bucket = await resolveDayDrawerBucket(client, latestDate, dayRows);
    if (bucket) out.set(key, bucket);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Session open/close (213, owner Dec 9: "session open close wala b
// scene bnao float mn opening kr k phr session on ho hr day ka").
//
// The cash-count row IS one session of the counter for the day:
//   no row        -> session not opened
//   float-only    -> session ON (opened with the opening float)
//   counted row   -> session closed (Shift Close done)
// (Owner Dec 30, 2026 — session-cycle usool) A counter may run
// SEVERAL sessions in one day: every open→close cycle is its own
// row, a closed row is never rewritten or reopened in place,
// and re-opening INSERTS the next cycle's row (see
// reopenCashSession). Opening records who/when and the
// denomination breakdown; the next session's opening float is
// the previous close's counted figure (its kept cash), never
// the expected figure and never zero.
// ---------------------------------------------------------------------------

export interface CashSession {
  state: "not_open" | "open" | "closed";
  count_id: string | null;
  counter_no: number;
  branch_id: string | null;
  business_date: string;
  float_paisa: number;
  counted_cash_paisa: number | null;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  deposit_paisa: number;
  next_float_paisa: number | null;
  opened_by_name: string | null;
  opened_at: string | null;
  closed_at: string | null;
  /** Float carried from the previous close (prefill), else the
   *  shop's configured default is the caller's fallback. */
  suggested_float_paisa: number | null;
  /** Which side this session belongs to (261): the session
   *  shown here is always this runtime's own origin. */
  origin: "live" | "offline";
  /** (Owner Dec 31, 2026) True when this session was closed by
   *  Shift Auto Close — the screens tag it "Auto closed". */
  auto_closed?: boolean;
}

export async function fetchCashSession(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  branchId: string | null,
): Promise<CashSession> {
  const res = await client.query(
    `SELECT c.*, u.full_name AS opened_by_name
       FROM retail_cash_counts c
       LEFT JOIN users u ON u.id = c.opened_by
      WHERE c.business_date = $1::date AND c.counter_no = $2
        AND (c.branch_id IS NOT DISTINCT FROM $3 OR c.branch_id IS NULL)
        AND c.origin = $4
      ORDER BY (c.branch_id IS NOT DISTINCT FROM $3) DESC, c.created_at DESC LIMIT 1`,
    [businessDate, counterNo, branchId, cashCountOriginForRuntime()],
  );
  const prev = await client.query<{ next_float_paisa: string | null; counted_cash_paisa: string | null; deposit_paisa: string }>(
    `SELECT next_float_paisa, counted_cash_paisa, deposit_paisa
       FROM retail_cash_counts
      WHERE business_date < $1::date AND counter_no = $2
        AND branch_id IS NOT DISTINCT FROM $3
        AND counted_cash_paisa IS NOT NULL
        AND origin = $4
      ORDER BY business_date DESC, created_at DESC LIMIT 1`,
    [businessDate, counterNo, branchId, cashCountOriginForRuntime()],
  );
  const prevRow = prev.rows[0];
  // (Owner Dec 30, 2026 — session-cycle usool) The suggested
  // opening is the previous close's own closing figure: its
  // kept cash (next_float_paisa = counted − any deposit split
  // recorded AT that close), else the counted cash itself.
  // Never the expected figure, never zero, never derived from
  // a later deposit movement.
  const suggested = prevRow
    ? prevRow.next_float_paisa !== null
      ? num(prevRow.next_float_paisa)
      : num(prevRow.counted_cash_paisa)
    : null;
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) {
    return {
      state: "not_open",
      count_id: null,
      counter_no: counterNo,
      branch_id: branchId,
      business_date: businessDate,
      float_paisa: 0,
      counted_cash_paisa: null,
      expected_cash_paisa: null,
      variance_paisa: null,
      deposit_paisa: 0,
      next_float_paisa: null,
      opened_by_name: null,
      opened_at: null,
      closed_at: null,
      suggested_float_paisa: suggested,
      origin: cashCountOriginForRuntime(),
      auto_closed: false,
    };
  }
  const counted =
    row.counted_cash_paisa === null ? null : num(row.counted_cash_paisa);
  const state = cashSessionState({
    counted_cash_paisa: counted,
    opened_at: row.opened_at ? String(row.opened_at) : null,
    note: (row.note as string | null) ?? null,
  });
  return {
    state,
    count_id: row.id as string,
    counter_no: counterNo,
    branch_id: (row.branch_id as string | null) ?? null,
    business_date: businessDate,
    float_paisa: num(row.float_paisa),
    counted_cash_paisa: counted,
    expected_cash_paisa:
      row.expected_cash_paisa === null ? null : num(row.expected_cash_paisa),
    variance_paisa: row.variance_paisa === null ? null : num(row.variance_paisa),
    deposit_paisa: num(row.deposit_paisa ?? 0),
    next_float_paisa:
      row.next_float_paisa === null || row.next_float_paisa === undefined
        ? null
        : num(row.next_float_paisa),
    opened_by_name: (row.opened_by_name as string | null) ?? null,
    opened_at: row.opened_at ? String(row.opened_at) : null,
    closed_at: row.closed_at ? String(row.closed_at) : null,
    // A carried-float row waiting to be opened suggests its own
    // carried amount (the locked opening float), never an older
    // close's figure.
    suggested_float_paisa:
      state === "not_open" ? num(row.float_paisa) : suggested,
    origin: cashCountOriginForRuntime(),
    auto_closed: row.auto_closed === true,
  };
}

export interface PendingPreviousClose {
  count_id: string;
  business_date: string;
  branch_id: string | null;
  float_paisa: number;
  /** The drawer figure for that old day (the ONE definition —
   *  fetchCounterDrawerExpected): "Cash you should have". Shown
   *  on the closing screen; never written as the count. */
  expected_paisa: number;
}

/**
 * (Owner Dec 25, 2026 — correction, same day) A session that was
 * opened but never Shift-Closed (the cashier forgot, the shift
 * time 07:00-03:00 ran out) stays OPEN on its old date. The
 * owner's flow: NO auto-close, ever — the system never fills in
 * the counted figure itself. When the next shift is started, the
 * previous shift's closing screen comes FIRST: the cashier sees
 * that day's figures, counts the cash and writes the counted
 * amount himself, the closing saves through the normal Shift
 * Close route, and only then can the new shift open — with its
 * opening float carried from that closing, never Rs 0 while the
 * old drawer sits stranded (Counter 2: Opening Rs 5,000 + Net
 * Sales Rs 2,370 = Expected Rs 7,370).
 *
 * This reader only REPORTS the still-open earlier sessions of
 * the same counter+origin on ANY branch bucket (oldest first,
 * with each day's own drawer figures). It writes nothing. openCashSession
 * refuses to open while this list is non-empty, and the session
 * card shows the closing step for the oldest one first.
 * Carried-float rows (never opened) and closed rows are not
 * pending closes.
 */
export async function fetchPendingPreviousCloses(
  client: PoolClient,
  args: { businessDate: string; counterNo: number; branchId: string | null },
): Promise<PendingPreviousClose[]> {
  // (Owner Dec 29, 2026) A counter has ONE live session: a
  // stale open row on ANY branch bucket blocks the next open
  // and must be offered as the close-first step. Filtering by
  // the requested branch hid exactly the split-bucket rows
  // that stranded the owner — he had to force the session on
  // by hand because the counter never showed him the old
  // shift's closing step. The stale row's own branch still
  // drives its drawer figures below.
  // (Owner Dec 30, 2026) NO bucket-coverage suppression: an
  // earlier rule hid a stale open row whenever ANY counted
  // row sat in a branch-compatible bucket for that date —
  // but the pending-day list (Dec 29 rule) keeps such a day
  // pending precisely BECAUSE the open row is still open, so
  // the two disagreed and the counter was stranded: on the
  // owner's Counter 1 the real 27 Dec session stayed open
  // beside MAIN's stray counted row, the day showed pending
  // on MAIN, yet the counter never offered the closing step
  // and never blocked the next open — the old shift was
  // invisible on the very machine that owned it. An open row
  // is a live shift and is ALWAYS offered, counted neighbour
  // or not; the step's save targets this exact row by id
  // (targetCountId), so it can never land on the counted row
  // the old rule worried about.
  const stale = await client.query(
    `SELECT id, business_date, branch_id, float_paisa FROM retail_cash_counts s
      WHERE s.business_date < $1::date AND s.counter_no = $2
        AND s.origin = $3
        AND s.opened_at IS NOT NULL AND s.counted_cash_paisa IS NULL
      ORDER BY s.business_date ASC, s.created_at ASC`,
    [args.businessDate, args.counterNo, cashCountOriginForRuntime()],
  );
  const pending: PendingPreviousClose[] = [];
  for (const row of stale.rows as Record<string, unknown>[]) {
    const staleDate =
      row.business_date instanceof Date
        ? row.business_date.toISOString().slice(0, 10)
        : String(row.business_date).slice(0, 10);
    // The stale row's OWN branch (may be NULL on legacy rows) —
    // the drawer figures must be that row's bucket, exactly as
    // its own day card showed them.
    const staleBranch = (row.branch_id as string | null) ?? null;
    const drawer = await fetchCounterDrawerExpected(
      client,
      staleDate,
      args.counterNo,
      staleBranch,
    );
    pending.push({
      count_id: row.id as string,
      business_date: staleDate,
      branch_id: staleBranch,
      float_paisa: num(row.float_paisa ?? 0),
      expected_paisa: drawer.expected_paisa,
    });
  }
  return pending;
}

export interface StuckShiftClearResult {
  count: Record<string, unknown>;
  cleared_count_ids: string[];
  /** True when the shift was already closed — a finished state,
   * never an error (owner Dec 31, 2026: close is idempotent). */
  already_closed?: boolean;
}

/**
 * (Owner Dec 27, 2026) One-click clear of a STUCK previous shift,
 * by the owner himself, from the session popup. A stale session
 * row can reach a state where the normal closing screen can never
 * settle it (duplicate rows in the bucket, a branch-less legacy
 * row beside branch-stamped closes, held-bill guards from the
 * testing era) — the till then stays blocked day after day and
 * the shop's work stops. This settles the EXACT row the owner is
 * looking at (plus duplicate opened rows of the same bucket) at
 * that day's own drawer figure — "cash you should have" — so the
 * variance is 0 and no Cash Shortage / Cash Extra journal hit is
 * created; a negative expected settles at counted Rs 0 with the
 * variance recorded on the row, exactly like the bulk clear-all.
 * The kept cash becomes the next float, the close is stamped with
 * the owner's id and a plain note, and the route writes the audit
 * entry. It never touches a row that is already counted, and it
 * never opens or closes any other day.
 */
export async function forceClearStuckShift(
  client: PoolClient,
  tenantId: string,
  userId: string,
  countId: string,
): Promise<StuckShiftClearResult | { error: string; status: number }> {
  // The row is named by id — that id IS the shift on screen, so
  // no origin filter: a row stamped with the other origin is
  // still this shift's own record (owner Dec 31, 2026).
  const targetRes = await client.query(
    `SELECT * FROM retail_cash_counts
      WHERE id = $1 AND opened_at IS NOT NULL`,
    [countId],
  );
  if (!targetRes.rowCount) {
    return { error: "That shift could not be found on this system.", status: 404 } as const;
  }
  const target = targetRes.rows[0] as Record<string, unknown>;
  if (target.counted_cash_paisa !== null && target.counted_cash_paisa !== undefined) {
    // (Owner Dec 31, 2026) Close is idempotent: "already closed"
    // is a finished state, never an error that blocks the work.
    return {
      count: shape(target),
      cleared_count_ids: [],
      already_closed: true,
    };
  }
  const targetDate =
    target.business_date instanceof Date
      ? target.business_date.toISOString().slice(0, 10)
      : String(target.business_date).slice(0, 10);
  const targetCounter = num(target.counter_no);
  const targetBranch = (target.branch_id as string | null) ?? null;
  await lockCashSessionBucket(client, tenantId, targetDate, targetCounter, targetBranch);
  // Duplicate opened rows of the same bucket clear together —
  // same date+counter+origin, branch-compatible with the target
  // (identical branch, or a branch-less legacy duplicate). A
  // different branch's own session is never swept in.
  const siblings = await client.query(
    `SELECT id, branch_id FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2
        AND origin = $3
        AND opened_at IS NOT NULL AND counted_cash_paisa IS NULL
        AND (branch_id IS NOT DISTINCT FROM $4 OR branch_id IS NULL)
      ORDER BY created_at ASC`,
    [targetDate, targetCounter, cashCountOriginForRuntime(), targetBranch],
  );
  const clearedIds: string[] = [];
  let targetRow: Record<string, unknown> | null = null;
  for (const sib of siblings.rows as Record<string, unknown>[]) {
    const sibBranch = (sib.branch_id as string | null) ?? null;
    const drawer = await fetchCounterDrawerExpected(
      client,
      targetDate,
      targetCounter,
      sibBranch,
    );
    const expected = drawer.expected_paisa;
    // Counted is physical cash — it floors at Rs 0 (a negative
    // expected settles at counted 0, variance recorded, exactly
    // like the Dec 26 bulk clear-all). The expected figure itself
    // is stored unclamped.
    const counted = expected > 0 ? expected : 0;
    const res = await client.query(
      `UPDATE retail_cash_counts
          SET counted_cash_paisa = $2, expected_cash_paisa = $3,
              variance_paisa = $4, counted_by = $5,
              deposit_paisa = 0, deposit_bank_id = NULL,
              next_float_paisa = $2, closed_at = now(),
              note = COALESCE(note, $6), updated_at = now()
        WHERE id = $1 AND counted_cash_paisa IS NULL
        RETURNING *`,
      [
        sib.id as string,
        counted,
        expected,
        counted - expected,
        userId,
        "Stuck shift cleared by the owner in one click — settled at the cash it should have.",
      ],
    );
    if (res.rowCount) {
      clearedIds.push(sib.id as string);
      if ((sib.id as string) === countId) targetRow = shape(res.rows[0]);
    }
  }
  if (!targetRow) {
    // The target was counted by a parallel close while its
    // siblings cleared — a finished state, not an error.
    const again = await client.query(
      `SELECT * FROM retail_cash_counts WHERE id = $1`,
      [countId],
    );
    if (again.rowCount) {
      return {
        count: shape(again.rows[0]),
        cleared_count_ids: clearedIds,
        already_closed: true,
      };
    }
    return { error: "That shift could not be found on this system.", status: 404 } as const;
  }
  return { count: targetRow, cleared_count_ids: clearedIds };
}

export interface AutoClosedShift {
  id: string;
  business_date: string;
  counter_no: number;
  branch_id: string | null;
  expected_paisa: number;
  counted_paisa: number;
}

/**
 * (Owner Dec 31, 2026 — migration 266; default ON from
 * migration 267) Shift Auto Close, the owner's own Settings
 * choice. When ON, a shift
 * that was FORGOTTEN — its session row still open on a business
 * date before today's shift date — closes by itself at its own
 * drawer figure: counted = "Cash you should have" (expected,
 * floored at Rs 0), the variance recorded on the row, the kept
 * cash carried as the next float, and the row stamped
 * auto_closed so Counter History, My Today, Day Close and the
 * pending list can all show the plain "Auto closed" tag.
 * Manual Shift Close is untouched and stays counted-first; this
 * sweep only ever touches a still-open row of a PAST day, and
 * only while the option is ON (the default — an explicit OFF
 * stored by the owner in Settings stops it completely). No Cash Shortage /
 * Cash Extra journal hit is posted (counted == expected is a
 * zero variance by construction; a floored negative day keeps
 * its variance on the row only, exactly like the owner's
 * direct clears). Runs inside the caller's transaction; called
 * at the top of the session read and the pending-days read, so
 * the first screen of the new day already shows the truth.
 */
export async function autoCloseForgottenShifts(
  client: PoolClient,
  tenantId: string,
  args: { today: string; actorUserId: string },
): Promise<AutoClosedShift[]> {
  if (!(await fetchShiftAutoCloseEnabled(client))) return [];
  const stale = await client.query(
    `SELECT id, business_date, branch_id, counter_no FROM retail_cash_counts
      WHERE business_date < $1::date AND origin = $2
        AND opened_at IS NOT NULL AND counted_cash_paisa IS NULL
      ORDER BY business_date ASC, created_at ASC`,
    [args.today, cashCountOriginForRuntime()],
  );
  const closed: AutoClosedShift[] = [];
  for (const row of stale.rows as Record<string, unknown>[]) {
    const date =
      row.business_date instanceof Date
        ? row.business_date.toISOString().slice(0, 10)
        : String(row.business_date).slice(0, 10);
    const counterNo = num(row.counter_no);
    const branchId = (row.branch_id as string | null) ?? null;
    await lockCashSessionBucket(client, tenantId, date, counterNo, branchId);
    const drawer = await fetchCounterDrawerExpected(client, date, counterNo, branchId);
    const expected = drawer.expected_paisa;
    const counted = expected > 0 ? expected : 0;
    const res = await client.query(
      `UPDATE retail_cash_counts
          SET counted_cash_paisa = $2, expected_cash_paisa = $3,
              variance_paisa = $4, counted_by = $5,
              deposit_paisa = 0, deposit_bank_id = NULL,
              next_float_paisa = $2, closed_at = now(),
              auto_closed = true,
              note = COALESCE(note, $6), updated_at = now()
        WHERE id = $1 AND counted_cash_paisa IS NULL
        RETURNING id`,
      [
        row.id as string,
        counted,
        expected,
        counted - expected,
        args.actorUserId,
        "Auto closed — this shift was left open past its shift window, and Shift Auto Close is ON in Settings. Closed at the cash it should have.",
      ],
    );
    if (res.rowCount) {
      closed.push({
        id: row.id as string,
        business_date: date,
        counter_no: counterNo,
        branch_id: branchId,
        expected_paisa: expected,
        counted_paisa: counted,
      });
    }
  }
  return closed;
}

export interface ForceSettleBucketResult {
  id: string;
  counted_paisa: number;
  already_counted: boolean;
}

/**
 * (Owner Dec 28, 2026 — the SOLID pending-day guarantee) The
 * owner's special clear for ONE till bucket of a pending day,
 * used only after the normal close (submitCashCount) was tried
 * and refused: held-bills guard on the tenant, a variance hit
 * that cannot post into a closed accounting period, a legacy
 * constraint — whatever the technical reason, a pending day
 * must never be able to trap the shop. This writes the counted
 * close DIRECTLY at the bucket's own expected figure ("cash you
 * should have"): counted = that figure, floored at Rs 0 for a
 * negative day, the expected snapshot stored unclamped and the
 * variance recorded on the row (counted − expected, the locked
 * formula) — exactly the row the stuck-shift clear writes. It
 * deliberately does NOT run the held-bills guard and does NOT
 * post a Cash Shortage / Cash Extra journal hit: the caller
 * (the pending force-clear route) has already tried the normal
 * path, and records in its audit entry that the force path was
 * used and why the normal path refused. An already-counted
 * bucket is left untouched and reported as such. A bucket with
 * no row at all (a selling day whose session row is gone) gets
 * a fresh counted row — no pending day is left without a road.
 */
export async function forceSettleCashBucket(
  client: PoolClient,
  tenantId: string,
  userId: string,
  input: {
    businessDate: string;
    counterNo: number;
    branchId: string | null;
    expectedPaisa: number;
    floatPaisa: number;
    note: string;
    /** (Owner Dec 29, 2026) The owner's own counted figure from
     *  the clear popup, when he typed one: the row settles at
     *  HIS count, not the expected figure. Absent = the classic
     *  behaviour (counted = expected). */
    countedPaisa?: number | null;
    /** (Owner Dec 29, 2026) Settle THIS row by id — the stuck
     *  open session itself — never the bucket's latest row: a
     *  parallel counted row in the same bucket must not absorb
     *  the clear while the open row stays open. */
    countId?: string | null;
    /** (Owner Dec 31, 2026 — migration 267) The pending-day
     *  auto-close sweep settles through here: the row is stamped
     *  auto_closed (and day_auto_closed when this write closes
     *  the DAY, not a shift), so the Daily Closing Report and
     *  every other surface tag it "Auto closed". Absent = a
     *  manual road, tags stay false. */
    autoClosed?: boolean;
    dayAutoClosed?: boolean;
  },
): Promise<ForceSettleBucketResult> {
  await lockCashSessionBucket(
    client,
    tenantId,
    input.businessDate,
    input.counterNo,
    input.branchId,
  );
  const existing = input.countId
    ? await client.query(
        `SELECT * FROM retail_cash_counts
          WHERE id = $1 AND business_date = $2::date AND counter_no = $3
            AND origin = $4`,
        [
          input.countId,
          input.businessDate,
          input.counterNo,
          cashCountOriginForRuntime(),
        ],
      )
    : await client.query(
        `SELECT * FROM retail_cash_counts
          WHERE business_date = $1::date AND counter_no = $2
            AND branch_id IS NOT DISTINCT FROM $3
            AND origin = $4
          ORDER BY created_at DESC LIMIT 1`,
        [
          input.businessDate,
          input.counterNo,
          input.branchId,
          cashCountOriginForRuntime(),
        ],
      );
  // Counted cash is a physical pile of notes — it cannot be
  // negative, and the row's CHECK requires counted >= 0 — so a
  // negative day's counted lands on 0. The EXPECTED figure is
  // stored exactly as computed (unclamped, below): the variance
  // keeps the full negative so the hisaab still ties. The
  // owner's own typed count, when given, replaces the expected
  // figure as the counted (floored at 0 the same way).
  const counted =
    input.countedPaisa != null
      ? Math.max(Math.round(input.countedPaisa), 0)
      : input.expectedPaisa > 0
        ? input.expectedPaisa
        : 0;
  if (existing.rowCount) {
    const row = existing.rows[0] as Record<string, unknown>;
    if (row.counted_cash_paisa !== null && row.counted_cash_paisa !== undefined) {
      return {
        id: row.id as string,
        counted_paisa: num(row.counted_cash_paisa),
        already_counted: true,
      };
    }
    const res = await client.query(
      `UPDATE retail_cash_counts
          SET counted_cash_paisa = $2, expected_cash_paisa = $3,
              variance_paisa = $4, counted_by = $5,
              deposit_paisa = 0, deposit_bank_id = NULL,
              next_float_paisa = $2, closed_at = now(),
              auto_closed = $7, day_auto_closed = $8,
              note = COALESCE(note, $6), updated_at = now()
        WHERE id = $1 AND counted_cash_paisa IS NULL
        RETURNING *`,
      [
        row.id as string,
        counted,
        input.expectedPaisa,
        counted - input.expectedPaisa,
        userId,
        input.note,
        input.autoClosed === true,
        input.dayAutoClosed === true,
      ],
    );
    if (res.rowCount) {
      return { id: res.rows[0].id as string, counted_paisa: counted, already_counted: false };
    }
    // Raced with another close: the bucket is counted now.
    return { id: row.id as string, counted_paisa: counted, already_counted: true };
  }
  const res = await client.query(
    `INSERT INTO retail_cash_counts
       (tenant_id, branch_id, counter_no, business_date, float_paisa,
        counted_cash_paisa, expected_cash_paisa, variance_paisa,
        counted_by, opened_by, note, closed_at, deposit_paisa, deposit_bank_id,
        next_float_paisa, origin, auto_closed, day_auto_closed)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$14,$10,now(),0,NULL,$6,$11,$12,$13)
     RETURNING *`,
    [
      tenantId,
      input.branchId,
      input.counterNo,
      input.businessDate,
      Math.max(input.floatPaisa, 0),
      counted,
      input.expectedPaisa,
      counted - input.expectedPaisa,
      userId,
      input.note,
      cashCountOriginForRuntime(),
      input.autoClosed === true,
      input.dayAutoClosed === true,
      // A day-auto-close row stands for the whole day: its
      // opener is the actor the sweep ran for. A manual force
      // row keeps opened_by NULL, exactly as before.
      input.dayAutoClosed === true ? userId : null,
    ],
  );
  return { id: res.rows[0].id as string, counted_paisa: counted, already_counted: false };
}

/** Open the day's session with the opening float. One open session
 *  per counter/branch/day: opening again while open updates the
 *  float only before any sale is punched is NOT allowed — the
 *  float is the session's opening fact; a correction goes through
 *  re-open by owner/supervisor after close, or the Shift Close float
 *  field. Returns an error string when already open/closed. */
export async function openCashSession(
  client: PoolClient,
  tenantId: string,
  userId: string,
  args: {
    businessDate: string;
    counterNo: number;
    branchId: string | null;
    floatPaisa: number;
    denominations: Record<string, number> | null;
  },
): Promise<{ session: CashSession } | { error: string; status: number }> {
  // One open per (tenant, date, counter, branch) even under two
  // simultaneous clicks (mix audit Dec 17): serialize on an
  // advisory lock for the caller's transaction.
  await lockCashSessionBucket(
    client,
    tenantId,
    args.businessDate,
    args.counterNo,
    args.branchId,
  );
  // (Owner Dec 31, 2026 — easy-method order, superseding his
  // Dec 25 close-first rule) The new session NEVER blocks: a
  // previous shift that is still open stays pending on its own
  // and can be closed at any time later. Nothing mixes, because
  // every figure is bound to its own session window (the bills
  // carry the shift date and each session counts only its own
  // window) — the pending shift's drawer and the new session's
  // drawer are computed from separate windows.
  const existing = await fetchCashSession(
    client,
    args.businessDate,
    args.counterNo,
    args.branchId,
  );
  if (existing.state === "open") {
    return {
      error: `Session is already ON for Counter ${args.counterNo} with opening float Rs ${(existing.float_paisa / 100).toLocaleString("en-PK")}.`,
      status: 409,
    };
  }
  if (existing.state === "closed") {
    return {
      error: `Counter ${args.counterNo} session is already closed for today. Owner or supervisor can re-open it from Shift Close.`,
      status: 409,
    };
  }
  if (existing.count_id) {
    // Carried-float row from yesterday's Shift Close (mix audit
    // Dec 17): open THAT row in place — inserting a second row
    // would split the day into two floats/sessions. The float
    // the opener confirmed wins; branch is stamped when the
    // carried row was branch-less.
    await client.query(
      `UPDATE retail_cash_counts
          SET float_paisa = $2, counted_by = $3, opened_by = $3,
              opened_at = now(), opening_denominations_paisa = $4,
              branch_id = COALESCE(branch_id, $5), note = NULL,
              updated_at = now()
        WHERE id = $1 AND counted_cash_paisa IS NULL AND opened_at IS NULL`,
      [existing.count_id, args.floatPaisa, userId, args.denominations, args.branchId],
    );
    return {
      session: await fetchCashSession(
        client,
        args.businessDate,
        args.counterNo,
        args.branchId,
      ),
    };
  }
  await client.query(
    `INSERT INTO retail_cash_counts
       (tenant_id, branch_id, counter_no, business_date, float_paisa,
        counted_cash_paisa, counted_by, opened_by, opened_at,
        opening_denominations_paisa, origin)
     VALUES ($1,$2,$3,$4::date,$5,NULL,$6,$6,now(),$7,$8)`,
    [
      tenantId,
      args.branchId,
      args.counterNo,
      args.businessDate,
      args.floatPaisa,
      userId,
      args.denominations,
      cashCountOriginForRuntime(),
    ],
  );
  return {
    session: await fetchCashSession(
      client,
      args.businessDate,
      args.counterNo,
      args.branchId,
    ),
  };
}

/** Re-open a closed session (owner/supervisor).
 *
 *  (Owner Dec 30, 2026 — the session-cycle usool) Every
 *  open→close cycle is its OWN record. Reopening NEVER touches
 *  the closed row: its counted / expected / variance / deposit
 *  stand forever as that cycle's account. Reopen INSERTS a new
 *  session row for the same day whose opening float is the
 *  previous cycle's closing figure — the cash that close kept
 *  (next_float_paisa, which is the counted cash whenever no
 *  bank deposit was split out at that close; counted itself
 *  when no kept figure was recorded). Never the expected
 *  figure, never zero, never a number the system invents: the
 *  caller-supplied float is ignored on purpose, so no screen
 *  can reopen a drawer on any other figure. The old in-place
 *  reopen cleared the count off the closed row, so the day
 *  ended with ONE record and the second cycle's hisaab merged
 *  into the first cycle's row — the owner's Dec 30 video: one
 *  record per day, reopen saf karke dobara khol deta hai. */
export async function reopenCashSession(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  branchId: string | null,
  floatPaisa?: number,
  tenantId?: string,
  userId?: string,
): Promise<{ session: CashSession; countId: string } | { error: string; status: number }> {
  void floatPaisa; // opening is ALWAYS the previous counted close (usool above)
  // (Mixfix A7) Same bucket lock as close/open/movements: a
  // reopen racing a close serializes instead of interleaving.
  await lockCashSessionBucket(client, tenantId ?? "", businessDate, counterNo, branchId);
  const existing = await fetchCashSession(client, businessDate, counterNo, branchId);
  if (existing.state !== "closed" || !existing.count_id) {
    return { error: "This session is not closed.", status: 409 };
  }
  const closedRes = await client.query(
    `SELECT tenant_id, branch_id, counted_cash_paisa, next_float_paisa
       FROM retail_cash_counts WHERE id = $1`,
    [existing.count_id],
  );
  const closed = closedRes.rows[0] as
    | { tenant_id: string; branch_id: string | null; counted_cash_paisa: unknown; next_float_paisa: unknown }
    | undefined;
  if (!closed || closed.counted_cash_paisa === null || closed.counted_cash_paisa === undefined) {
    return { error: "This session is not closed.", status: 409 };
  }
  const openingPaisa =
    closed.next_float_paisa !== null && closed.next_float_paisa !== undefined
      ? num(closed.next_float_paisa)
      : num(closed.counted_cash_paisa);
  const inserted = await client.query(
    `INSERT INTO retail_cash_counts
       (tenant_id, branch_id, counter_no, business_date, float_paisa,
        counted_cash_paisa, counted_by, opened_by, opened_at,
        opening_denominations_paisa, origin)
     VALUES ($1,$2,$3,$4::date,$5,NULL,$6,$6,now(),NULL,$7)
     RETURNING id`,
    [
      tenantId ?? (closed.tenant_id as string),
      closed.branch_id ?? branchId,
      counterNo,
      businessDate,
      openingPaisa,
      userId ?? null,
      cashCountOriginForRuntime(),
    ],
  );
  return {
    countId: inserted.rows[0].id as string,
    session: await fetchCashSession(
      client,
      businessDate,
      counterNo,
      closed.branch_id ?? branchId,
    ),
  };
}
