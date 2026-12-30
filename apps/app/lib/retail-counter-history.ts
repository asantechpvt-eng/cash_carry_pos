// Counter History (owner Dec 16, 2026): har system/counter ki
// session history alag — Counter 1, Counter 2 aur owner/main till
// ka hisaab kabhi mix nahi. A session row is one
// (branch, counter_no, business_date) cash-count row; sales are
// matched to it by the SAME triple, so two counters (or the same
// counter number in two branches) can never share a figure.
//
// (Dec 17, 2026) One-screen complete record: every session row
// also carries its whole My Today li-di — cash expense, supplier
// payment, customer receipt, receiving, Head Office, manual
// refund, safe drop and bank deposit — so Counter History, My
// Today and Shift Close read the same record, no scroll hunting.
import { cashYouShouldHavePaisa } from "./retail-day-close-easy.ts";
import {
  summarizeDayClose,
  type DayCloseSaleRow,
} from "./retail-day-close.ts";
import {
  attributeDrawerEntry,
  type DrawerActorSaleCounter,
  type DrawerMoneyEntry,
  type DrawerSession,
} from "./retail-drawer-attribution.ts";

export interface CounterSessionHistoryRow {
  id: string;
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  business_date: string;
  /** Session origin (owner Dec 24, migration 261): live and
   *  offline till sessions are separate rows, both shown here
   *  and tagged — never merged into one another. */
  origin: "live" | "offline";
  status: "open" | "closed";
  opened_by_name: string | null;
  opened_by_username?: string | null;
  counted_by_name: string | null;
  opened_at: string | null;
  closed_at: string | null;
  opening_float_paisa: number;
  bills: number;
  net_sales_paisa: number;
  cash_sales_paisa: number;
  card_sales_paisa: number;
  credit_sales_paisa: number;
  /** Other tender buckets (mix audit Dec 17, B3): JazzCash /
   *  EasyPaisa / bank transfer / COD legs were counted nowhere
   *  in Counter History, so buckets never tied to net sales. */
  jazzcash_sales_paisa: number;
  easypaisa_sales_paisa: number;
  bank_transfer_sales_paisa: number;
  cash_on_delivery_sales_paisa: number;
  expected_cash_paisa: number | null;
  counted_cash_paisa: number | null;
  variance_paisa: number | null;
  deposit_paisa: number;
  next_float_paisa: number | null;
  /** Cash expense paid from this till's drawer (Cash-). */
  expenses_paisa: number;
  /** Cash supplier payment from this till's drawer (Cash-). */
  supplier_payments_paisa: number;
  /** Cash customer receipt into this till's drawer (Cash+). */
  customer_receipts_paisa: number;
  /** Cash receiving at this till (Cash+). */
  receiving_paisa: number;
  /** Cash paid to Head Office from this till (Cash-). */
  head_office_out_paisa: number;
  /** Manual (bill-less) return cash refund (Cash-). */
  manual_return_refunds_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
  /** Drawer cash that should be there: stored expected on a
   *  closed session, live My Today expected on an open one. */
  drawer_expected_paisa: number;
}

/** (Owner Dec 30, 2026) The Expected TOTAL over a set of
 *  session rows — the day's drawer total. Summing every row's
 *  drawer expected double-counts on a reopen day: the second
 *  session's expected already carries the first session's
 *  counted cash inside its float, so the same cash was counted
 *  once per cycle. Per (branch, counter, business date,
 *  origin) only the LAST session's drawer expected is the
 *  drawer's state at that day's end; the total is the sum of
 *  those last-session figures. Every other column of the total
 *  row stays a plain sum of the rows (each session's own sales
 *  and money are its own — only the drawer STATE carries
 *  forward). */
export function counterHistoryDrawerTotalPaisa(
  rows: readonly {
    branch_id: string | null;
    counter_no: number;
    business_date: string;
    origin?: string | null;
    opened_at: string | null;
    closed_at: string | null;
    drawer_expected_paisa: number;
  }[],
): number {
  const lastByDay = new Map<
    string,
    { stamp: string; drawer_expected_paisa: number }
  >();
  const stamp = (r: { opened_at: string | null; closed_at: string | null }) =>
    `${r.opened_at ?? ""}|${r.closed_at ?? ""}`;
  for (const row of rows) {
    const key = `${row.branch_id ?? ""}::${row.counter_no}::${row.business_date}::${row.origin ?? "live"}`;
    const prev = lastByDay.get(key);
    const s = stamp(row);
    if (!prev || s >= prev.stamp) {
      lastByDay.set(key, { stamp: s, drawer_expected_paisa: row.drawer_expected_paisa });
    }
  }
  return [...lastByDay.values()].reduce(
    (sum, r) => sum + r.drawer_expected_paisa,
    0,
  );
}

/** Live drawer expected for one session — the exact My Today /
 *  Shift Close formula (cashYouShouldHavePaisa), cash sale net
 *  of manual refunds. No second formula anywhere. */
export function sessionDrawerExpectedPaisa(
  row: Pick<
    CounterSessionHistoryRow,
    | "status"
    | "expected_cash_paisa"
    | "opening_float_paisa"
    | "cash_sales_paisa"
    | "manual_return_refunds_paisa"
    | "customer_receipts_paisa"
    | "receiving_paisa"
    | "head_office_out_paisa"
    | "expenses_paisa"
    | "supplier_payments_paisa"
    | "safe_drops_paisa"
    | "bank_deposits_paisa"
  >,
): number {
  if (row.status === "closed" && row.expected_cash_paisa !== null) {
    return row.expected_cash_paisa;
  }
  return cashYouShouldHavePaisa({
    floatPaisa: row.opening_float_paisa,
    cashSalePaisa: row.cash_sales_paisa - row.manual_return_refunds_paisa,
    moneyReceivedPaisa: row.customer_receipts_paisa,
    receivingPaisa: row.receiving_paisa,
    ownerCashOutPaisa: row.head_office_out_paisa,
    expensesPaisa: row.expenses_paisa,
    supplierPaymentsPaisa: row.supplier_payments_paisa,
    safeDropsPaisa: row.safe_drops_paisa,
    bankDepositsPaisa: row.bank_deposits_paisa,
  });
}

/** (Mix audit Dec 17) One session per (branch, counter, date).
 *  Legacy duplicate rows for the same triple each carried the
 *  full day's hisaab in the lateral sums, so Counter History
 *  totals double-counted. Rows arrive newest-first; keep the
 *  first (latest) row per triple, drop the rest. Figures of the
 *  kept row are untouched. */
export function dedupeCounterHistoryRows(
  rows: CounterSessionHistoryRow[],
): CounterSessionHistoryRow[] {
  const seen = new Set<string>();
  const out: CounterSessionHistoryRow[] = [];
  for (const row of rows) {
    // Origin is part of the identity (owner Dec 24): the live
    // session and the offline session of one counter on one
    // date are two sessions, both kept.
    // (Owner Dec 30, 2026) opened_at is part of the identity
    // too: a counter that closes and REOPENS the same day has
    // TWO real sessions — collapsing them into one row made
    // the first session (and its bills) vanish from history.
    // Only true duplicates of one session (same opened_at)
    // still collapse.
    const key = `${row.branch_id ?? ""}::${row.counter_no}::${row.business_date}::${row.origin ?? "live"}::${row.opened_at ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

/**
 * (Owner Dec 30, 2026) Session windows for one business day.
 * When a counter runs more than one session in a day (close +
 * reopen), day-wide buckets put EVERY bill and every expense
 * on both rows — or, with the old dedupe, on the surviving row
 * only — so the first session's sale vanished and figures
 * never tied. Buckets split by the window a record's own
 * timestamp falls in.
 *
 * (Owner Dec 30, 2026 — session-cycle usool, same day) A
 * session's window is BOUNDED: [opened_at, closed_at). A
 * record stamped while NO session was open — before the
 * day's first opening, or in the gap between a close and the
 * next opening — belongs to NO session and lands in no
 * session's hisaab (the earlier rule parked it on the
 * earliest / previous session, so one cycle's figures leaked
 * into another's). A record with no timestamp at all keeps
 * the legacy fallback (the day's earliest session) — it
 * cannot be proven outside any window.
 */
export interface CounterSessionWindow {
  id: string;
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  origin?: string | null;
  opened_at: string | null;
  closed_at?: string | null;
  created_at?: string | null;
}

function windowStart(w: CounterSessionWindow): string {
  return w.opened_at ?? w.created_at ?? "";
}

export function assignSessionWindow(
  windows: readonly CounterSessionWindow[],
  at: string | null | undefined,
): CounterSessionWindow | null {
  if (windows.length === 0) return null;
  const sorted = [...windows].sort((a, b) =>
    windowStart(a).localeCompare(windowStart(b)),
  );
  if (!at) return sorted[0];
  for (let i = 0; i < sorted.length; i++) {
    const w = sorted[i];
    const start = windowStart(w);
    if (at < start) continue;
    // A carried-float row (never opened) is not a session
    // window: its start is its creation stamp, but no punching
    // window hangs off it.
    if (!w.opened_at) continue;
    if (w.closed_at && at >= w.closed_at) continue;
    // (Owner Dec 30, 2026 — hardening) The NEXT session's start
    // also bounds this window: a closed row whose closed_at is
    // missing (legacy / sync-replayed shapes) must never swallow
    // the next session's bills — before this, such a window ran
    // open-ended and the reopen session's sale landed in the
    // closed session's bucket. With closed_at present the next
    // start is never the tighter bound in honest data, so the
    // proven paths are unchanged.
    const next = sorted[i + 1];
    if (next && at >= windowStart(next)) continue;
    return w;
  }
  return null;
}

/** The row of each (branch, counter, date) that carries the
 *  day's drawer money (expenses / receipts / movements).
 *  Money rows carry no origin of their own, so they belong to
 *  the session of THIS server's own runtime origin (the same
 *  rule the drawer uses for sales series) — on the offline
 *  MAIN the day's expense belongs to the OFFLINE session, not
 *  to a stray live row, where it once showed as a phantom
 *  session with expected −Rs 110. When no row matches the
 *  runtime origin, the day's only / latest session carries it:
 *  the money lands exactly once, never on two rows, never
 *  nowhere. */
export function moneyTargetRowIds(
  rows: readonly CounterSessionHistoryRow[],
  runtimeOrigin: "live" | "offline",
): Set<string> {
  const byTriple = new Map<string, CounterSessionHistoryRow[]>();
  for (const row of rows) {
    const key = `${row.branch_id ?? ""}::${row.counter_no}::${row.business_date}`;
    const list = byTriple.get(key) ?? [];
    list.push(row);
    byTriple.set(key, list);
  }
  const out = new Set<string>();
  for (const list of byTriple.values()) {
    const own = list.filter((r) => (r.origin ?? "live") === runtimeOrigin);
    const pool = own.length > 0 ? own : list;
    const target = [...pool].sort((a, b) =>
      (b.opened_at ?? b.closed_at ?? "").localeCompare(a.opened_at ?? a.closed_at ?? ""),
    )[0];
    if (target) out.add(target.id);
  }
  return out;
}

export interface CounterHistorySummary {
  branch_id: string | null;
  branch_name: string | null;
  counter_no: number;
  /** Till ka user naam + username ID likha aaye (owner Dec 19:
   *  Owner 3 username ID Counter History mein dikhe). */
  user_name: string | null;
  username: string | null;
  staff_code: string | null;
  sessions: number;
  open_sessions: number;
  bills: number;
  net_sales_paisa: number;
  cash_sales_paisa: number;
  card_sales_paisa: number;
  credit_sales_paisa: number;
  jazzcash_sales_paisa: number;
  easypaisa_sales_paisa: number;
  bank_transfer_sales_paisa: number;
  cash_on_delivery_sales_paisa: number;
  variance_paisa: number;
  expenses_paisa: number;
  supplier_payments_paisa: number;
  customer_receipts_paisa: number;
  receiving_paisa: number;
  head_office_out_paisa: number;
  last_business_date: string | null;
}

/** Group session rows per (branch, counter) — exact sums, no mix. */
export function summarizeCounterHistory(
  rows: CounterSessionHistoryRow[],
  tills: {
    branch_id: string | null;
    branch_name: string | null;
    counter_no: number;
    user_name?: string | null;
    username?: string | null;
    staff_code?: string | null;
  }[] = [],
  today?: string,
  // (Mix audit Dec 17, B10) Current session state is separate
  // from the filtered history rows: filtering Yesterday must
  // not show Session OFF + Open while today is ON. When given,
  // open_sessions (and cards for counters with no filtered
  // rows) come from today's sessions, figures stay filtered.
  currentRows?: CounterSessionHistoryRow[],
): CounterHistorySummary[] {
  const byCounter = new Map<string, CounterHistorySummary>();
  // Session ON sirf aaj ki khuli session par (owner Dec 17:
  // Counter 1 session close kiya phir bhi Session ON dikha).
  // Purani unclosed rows aur carried-float row (opened_at null)
  // ON nahi dikhayengi, warna Open Session button bhi gayab.
  // Latest session per (branch, counter, ORIGIN): a counter
  // can hold a live session and an offline session at once
  // (owner Dec 24) — each origin's open state counts on its
  // own, neither hides the other.
  const latestByCounter = new Map<string, CounterSessionHistoryRow>();
  for (const row of currentRows ?? rows) {
    const key = `${row.branch_id ?? ""}::${row.counter_no}::${row.origin ?? "live"}`;
    const prev = latestByCounter.get(key);
    if (
      !prev ||
      row.business_date > prev.business_date ||
      (row.business_date === prev.business_date &&
        (row.opened_at ?? "") > (prev.opened_at ?? ""))
    ) {
      latestByCounter.set(key, row);
    }
  }
  for (const row of rows) {
    const key = `${row.branch_id ?? ""}::${row.counter_no}`;
    let summary = byCounter.get(key);
    if (!summary) {
      summary = {
        branch_id: row.branch_id,
        branch_name: row.branch_name,
        counter_no: row.counter_no,
        user_name: null,
        username: null,
        staff_code: null,
        sessions: 0,
        open_sessions: 0,
        bills: 0,
        net_sales_paisa: 0,
        cash_sales_paisa: 0,
        card_sales_paisa: 0,
        credit_sales_paisa: 0,
        jazzcash_sales_paisa: 0,
        easypaisa_sales_paisa: 0,
        bank_transfer_sales_paisa: 0,
        cash_on_delivery_sales_paisa: 0,
        variance_paisa: 0,
        expenses_paisa: 0,
        supplier_payments_paisa: 0,
        customer_receipts_paisa: 0,
        receiving_paisa: 0,
        head_office_out_paisa: 0,
        last_business_date: null,
      };
      byCounter.set(key, summary);
    }
    summary.sessions += 1;
    summary.bills += row.bills;
    summary.net_sales_paisa += row.net_sales_paisa;
    summary.cash_sales_paisa += row.cash_sales_paisa;
    summary.card_sales_paisa += row.card_sales_paisa;
    summary.credit_sales_paisa += row.credit_sales_paisa;
    summary.jazzcash_sales_paisa += row.jazzcash_sales_paisa;
    summary.easypaisa_sales_paisa += row.easypaisa_sales_paisa;
    summary.bank_transfer_sales_paisa += row.bank_transfer_sales_paisa;
    summary.cash_on_delivery_sales_paisa += row.cash_on_delivery_sales_paisa;
    summary.variance_paisa += row.variance_paisa ?? 0;
    summary.expenses_paisa += row.expenses_paisa;
    summary.supplier_payments_paisa += row.supplier_payments_paisa;
    summary.customer_receipts_paisa += row.customer_receipts_paisa;
    summary.receiving_paisa += row.receiving_paisa;
    summary.head_office_out_paisa += row.head_office_out_paisa;
    if (
      summary.last_business_date === null ||
      row.business_date > summary.last_business_date
    ) {
      summary.last_business_date = row.business_date;
    }
  }
  // Har till identity ka card hamesha (owner Dec 17): Owner /
  // Owner 2 ka session abhi na khula ho to bhi card dikhe —
  // warna screen par sirf Counter 1 nazar aata hai aur lagta hai
  // owner ka kaam Counter 1 me ja raha hai.
  for (const till of tills) {
    const key = `${till.branch_id ?? ""}::${till.counter_no}`;
    const existing = byCounter.get(key);
    if (existing) {
      existing.user_name = till.user_name ?? existing.user_name;
      existing.username = till.username ?? existing.username;
      existing.staff_code = till.staff_code ?? existing.staff_code;
    }
    if (!byCounter.has(key)) {
      byCounter.set(key, {
        branch_id: till.branch_id,
        branch_name: till.branch_name,
        counter_no: till.counter_no,
        user_name: till.user_name ?? null,
        username: till.username ?? null,
        staff_code: till.staff_code ?? null,
        sessions: 0,
        open_sessions: 0,
        bills: 0,
        net_sales_paisa: 0,
        cash_sales_paisa: 0,
        card_sales_paisa: 0,
        credit_sales_paisa: 0,
        jazzcash_sales_paisa: 0,
        easypaisa_sales_paisa: 0,
        bank_transfer_sales_paisa: 0,
        cash_on_delivery_sales_paisa: 0,
        variance_paisa: 0,
        expenses_paisa: 0,
        supplier_payments_paisa: 0,
        customer_receipts_paisa: 0,
        receiving_paisa: 0,
        head_office_out_paisa: 0,
        last_business_date: null,
      });
    }
  }
  for (const [originKey, latest] of latestByCounter) {
    const key = originKey.split("::").slice(0, 2).join("::");
    let summary = byCounter.get(key);
    if (!summary && currentRows) {
      summary = {
        branch_id: latest.branch_id,
        branch_name: latest.branch_name,
        counter_no: latest.counter_no,
        user_name: null,
        username: null,
        staff_code: null,
        sessions: 0,
        open_sessions: 0,
        bills: 0,
        net_sales_paisa: 0,
        cash_sales_paisa: 0,
        card_sales_paisa: 0,
        credit_sales_paisa: 0,
        jazzcash_sales_paisa: 0,
        easypaisa_sales_paisa: 0,
        bank_transfer_sales_paisa: 0,
        cash_on_delivery_sales_paisa: 0,
        variance_paisa: 0,
        expenses_paisa: 0,
        supplier_payments_paisa: 0,
        customer_receipts_paisa: 0,
        receiving_paisa: 0,
        head_office_out_paisa: 0,
        last_business_date: null,
      };
      byCounter.set(key, summary);
    }
    if (!summary) continue;
    // One count per origin: live-open + offline-open on one
    // counter is 2 open sessions, not 1 (owner Dec 24).
    summary.open_sessions +=
      latest.status === "open" &&
      latest.opened_at !== null &&
      (today === undefined || latest.business_date === today)
        ? 1
        : 0;
  }
  const rank = (n: number) => (n >= 90 ? 0 : n >= 80 ? 1 : 2);
  return [...byCounter.values()].sort(
    (a, b) =>
      (a.branch_name ?? "").localeCompare(b.branch_name ?? "") ||
      rank(a.counter_no) - rank(b.counter_no) ||
      (rank(a.counter_no) < 2
        ? b.counter_no - a.counter_no
        : a.counter_no - b.counter_no),
  );
}

/**
 * Current status (owner Dec 17): Session History ki purani rows
 * ON dikha rahi theen jabke counter band tha. ON sirf har counter
 * ki aaj ki latest khuli session hai; purani unclosed rows, aaj
 * close ho chuki session ke peeche wali rows aur carried-float
 * row (opened_at null) sab Closed. Figures bilkul nahi badalte —
 * sirf status label asal current halat dikhata hai.
 */
export function normalizeSessionStatuses(
  rows: CounterSessionHistoryRow[],
  today: string,
  currentRows?: CounterSessionHistoryRow[],
): CounterSessionHistoryRow[] {
  const latestByCounter = new Map<string, CounterSessionHistoryRow>();
  for (const row of currentRows ?? rows) {
    const key = `${row.branch_id ?? ""}::${row.counter_no}::${row.origin ?? "live"}`;
    const prev = latestByCounter.get(key);
    if (
      !prev ||
      row.business_date > prev.business_date ||
      (row.business_date === prev.business_date &&
        (row.opened_at ?? "") > (prev.opened_at ?? ""))
    ) {
      latestByCounter.set(key, row);
    }
  }
  return rows.map((row) => {
    const key = `${row.branch_id ?? ""}::${row.counter_no}::${row.origin ?? "live"}`;
    const isCurrentOpen =
      (currentRows
        ? latestByCounter.get(key)?.id === row.id
        : latestByCounter.get(key) === row) &&
      row.status === "open" &&
      row.opened_at !== null &&
      row.business_date === today;
    const status = isCurrentOpen ? "open" : "closed";
    return status === row.status ? row : { ...row, status };
  });
}

/**
 * (Owner Dec 29, 2026) The ONE current session row per
 * (business date, counter, origin) — the canonical row every
 * state surface must agree on. A counter has exactly one live
 * session per day; when stray rows sit on other branch buckets
 * (an empty close MAIN once wrote on Branch 2), the row that
 * decides the counter's state is: a genuinely OPEN row first
 * (counted empty, opened_at set — the session the counter
 * itself sees), then the latest counted row, then the latest
 * carried-float row. Branch is NOT part of the key: the state
 * of Counter 1 is one fact, however many buckets carry rows
 * for it, so MAIN and the counter can never read different
 * states for the same counter again.
 */
export function canonicalCurrentSessionRows<
  T extends {
    counter_no: number;
    business_date: string;
    origin?: string | null;
    counted_cash_paisa: unknown;
    opened_at: unknown;
    created_at?: unknown;
  },
>(rows: readonly T[]): T[] {
  const rank = (r: T): number =>
    r.counted_cash_paisa === null || r.counted_cash_paisa === undefined
      ? r.opened_at
        ? 0 // genuinely open — the live session wins
        : 2 // carried-float / float-only row
      : 1; // counted (closed) row
  const stamp = (v: unknown): string =>
    v instanceof Date ? v.toISOString() : v == null ? "" : String(v);
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const key = `${row.business_date}::${row.counter_no}::${row.origin ?? "live"}`;
    const prev = byKey.get(key);
    if (
      !prev ||
      rank(row) < rank(prev) ||
      (rank(row) === rank(prev) && stamp(row.created_at) > stamp(prev.created_at))
    ) {
      byKey.set(key, row);
    }
  }
  return [...byKey.values()];
}

/** Session key: branch + counter + business date. Origin
 *  (owner Dec 24) separates the series WITHOUT renaming the
 *  historic live key: live keeps the plain key, offline gets
 *  the `::offline` suffix — existing bucket consumers and
 *  pins keep working, offline buckets are their own key. */
export function counterSessionKey(
  branchId: string | null | undefined,
  counterNo: number,
  businessDate: string,
  origin?: string | null,
): string {
  return `${branchId ?? ""}::${counterNo}::${businessDate}${origin && origin !== "live" ? `::${origin}` : ""}`;
}

export interface CounterHistorySaleBucket {
  bills: number;
  net_sales_paisa: number;
  cash_sales_paisa: number;
  card_sales_paisa: number;
  credit_sales_paisa: number;
  jazzcash_sales_paisa: number;
  easypaisa_sales_paisa: number;
  bank_transfer_sales_paisa: number;
  cash_on_delivery_sales_paisa: number;
}

/**
 * (Mix audit Dec 17, B3) Sale buckets per session, computed by
 * summarizeDayClose itself — the drawer definition. The old SQL
 * lateral missed partial-sale credit remainders, split card /
 * credit / JazzCash legs, JazzCash/EasyPaisa/bank bills and
 * refund direction, so Counter History never tied to the
 * drawer. Grouping by (branch, counter, date) and running the
 * one aggregation keeps every surface on the same figures.
 */
export function counterHistorySaleBuckets(
  sales: readonly (DayCloseSaleRow & { business_date: string; invoice_series?: string | null; created_at?: string | null })[],
  windows: readonly CounterSessionWindow[] = [],
): Map<string, CounterHistorySaleBucket> {
  // (Owner Dec 30, 2026) When one (branch, counter, date,
  // series) has more than one session window, bills split by
  // their own timestamp into `session:<id>` buckets — the
  // reopened session never re-counts the closed session's
  // bills and the closed session's bills never vanish.
  const windowsByDayKey = new Map<string, CounterSessionWindow[]>();
  for (const w of windows) {
    const key = counterSessionKey(w.branch_id, w.counter_no, w.business_date, w.origin ?? "live");
    const list = windowsByDayKey.get(key) ?? [];
    list.push(w);
    windowsByDayKey.set(key, list);
  }
  const groups = new Map<string, DayCloseSaleRow[]>();
  for (const sale of sales) {
    // Series = session origin (owner Dec 24): a bill belongs
    // to the session of its own series — offline bills to the
    // offline session row, live bills to the live one.
    const dayKey = counterSessionKey(
      sale.branch_id,
      sale.counter_no,
      sale.business_date,
      sale.invoice_series ?? "live",
    );
    const dayWindows = windowsByDayKey.get(dayKey) ?? [];
    let key = dayKey;
    if (dayWindows.length > 1) {
      const assigned = assignSessionWindow(dayWindows, sale.created_at ?? null);
      // (Session-cycle usool) A bill stamped while no session
      // was open belongs to NO session — it enters no session
      // bucket (and so no session row, and not the day total
      // that is the sum of the session rows).
      if (!assigned) continue;
      key = `session:${assigned.id}`;
    }
    const list = groups.get(key) ?? [];
    list.push(sale);
    groups.set(key, list);
  }
  const out = new Map<string, CounterHistorySaleBucket>();
  for (const [key, rows] of groups) {
    const bucket = summarizeDayClose(rows).consolidated;
    out.set(key, {
      bills: bucket.bills,
      net_sales_paisa: bucket.net_sales_paisa,
      cash_sales_paisa: bucket.cash_paisa,
      card_sales_paisa: bucket.card_paisa,
      credit_sales_paisa: bucket.credit_paisa,
      jazzcash_sales_paisa: bucket.jazzcash_paisa,
      easypaisa_sales_paisa: bucket.easypaisa_paisa,
      bank_transfer_sales_paisa: bucket.bank_transfer_paisa,
      cash_on_delivery_sales_paisa: bucket.cash_on_delivery_paisa,
    });
  }
  return out;
}

export interface CounterHistoryMoneyBucket {
  expenses_paisa: number;
  supplier_payments_paisa: number;
  customer_receipts_paisa: number;
  manual_return_refunds_paisa: number;
}

/**
 * (Mix audit Dec 17, B4) Drawer money per session via
 * attributeDrawerEntry — the same attribution My Today / Shift
 * Close use. The old SQL lateral joined the actor (null-actor
 * entries dropped), had no role-range guard (a stale owner till
 * stamp charged Counter 1) and matched legacy entries to every
 * session the actor opened that day (double-count). Here each
 * entry lands exactly once: recorded till identity inside the
 * actor's role range, else the actor's single/live session,
 * else unattributed (no counter — never guessed, never twice).
 * A legacy entry with no branch stamp joins the session only
 * when that (date, counter) exists in exactly one branch.
 */
export function counterHistoryMoneyBySession(
  entries: readonly DrawerMoneyEntry[],
  sessions: readonly DrawerSession[],
  actorSaleCounters: readonly DrawerActorSaleCounter[],
  sessionTriples: readonly {
    branch_id: string | null;
    counter_no: number;
    business_date: string;
  }[],
  windows: readonly CounterSessionWindow[] = [],
): Map<string, CounterHistoryMoneyBucket> {
  const branchesByDateCounter = new Map<string, Set<string>>();
  for (const t of sessionTriples) {
    const k = `${t.business_date}::${t.counter_no}`;
    const set = branchesByDateCounter.get(k) ?? new Set<string>();
    set.add(t.branch_id ?? "");
    branchesByDateCounter.set(k, set);
  }
  // (Owner Dec 30, 2026) Same window split as sales: with two
  // sessions in one (branch, counter, date), an entry lands in
  // the session that was open when it was recorded.
  const windowsByTriple = new Map<string, CounterSessionWindow[]>();
  for (const w of windows) {
    const key = `${w.branch_id ?? ""}::${w.counter_no}::${w.business_date}`;
    const list = windowsByTriple.get(key) ?? [];
    list.push(w);
    windowsByTriple.set(key, list);
  }
  const out = new Map<string, CounterHistoryMoneyBucket>();
  for (const entry of entries) {
    const counterNo = attributeDrawerEntry(entry, sessions, actorSaleCounters);
    if (counterNo === null) continue;
    let branchId = entry.branch_id ?? null;
    if (branchId === null) {
      const branches = branchesByDateCounter.get(
        `${entry.business_date}::${counterNo}`,
      );
      if (!branches || branches.size !== 1) continue;
      branchId = [...branches][0] || null;
    }
    const tripleWindows =
      windowsByTriple.get(`${branchId ?? ""}::${counterNo}::${entry.business_date}`) ?? [];
    let key = counterSessionKey(branchId, counterNo, entry.business_date);
    if (tripleWindows.length > 1) {
      const assigned = assignSessionWindow(tripleWindows, entry.created_at ?? null);
      // (Session-cycle usool) Money stamped while no session
      // was open belongs to no session — never parked on a
      // neighbouring cycle.
      if (!assigned) continue;
      key = `session:${assigned.id}`;
    }
    let bucket = out.get(key);
    if (!bucket) {
      bucket = {
        expenses_paisa: 0,
        supplier_payments_paisa: 0,
        customer_receipts_paisa: 0,
        manual_return_refunds_paisa: 0,
      };
      out.set(key, bucket);
    }
    const amount = Math.abs(entry.amount_paisa);
    if (entry.kind === "expense") bucket.expenses_paisa += amount;
    else if (entry.kind === "supplier_payment")
      bucket.supplier_payments_paisa += amount;
    else if (entry.kind === "customer_receipt")
      bucket.customer_receipts_paisa += amount;
    else bucket.manual_return_refunds_paisa += amount;
  }
  return out;
}

export interface CounterHistoryMovementBucket {
  receiving_paisa: number;
  head_office_out_paisa: number;
  safe_drops_paisa: number;
  bank_deposits_paisa: number;
}

export interface CounterHistoryMovementRow {
  branch_id: string | null;
  counter_no: number;
  business_date: string;
  kind: string;
  amount_paisa: number;
  payment_method?: string | null;
  created_at?: string | null;
}

/**
 * (Owner Dec 30, 2026) Drawer movements (receiving, Head
 * Office out, safe drops, bank deposits) bucketed exactly
 * like sales and money: by (branch, counter, date), split by
 * session window when the day holds two sessions. Before this,
 * the dashboard's per-row SQL lateral handed the SAME day
 * totals to every session row of the day and the JS then
 * zeroed the offline row — the live row carried money that
 * was never its own.
 */
export function counterHistoryMovementBuckets(
  movements: readonly CounterHistoryMovementRow[],
  windows: readonly CounterSessionWindow[] = [],
): Map<string, CounterHistoryMovementBucket> {
  const windowsByTriple = new Map<string, CounterSessionWindow[]>();
  for (const w of windows) {
    const key = `${w.branch_id ?? ""}::${w.counter_no}::${w.business_date}`;
    const list = windowsByTriple.get(key) ?? [];
    list.push(w);
    windowsByTriple.set(key, list);
  }
  const out = new Map<string, CounterHistoryMovementBucket>();
  for (const m of movements) {
    const tripleWindows =
      windowsByTriple.get(`${m.branch_id ?? ""}::${m.counter_no}::${m.business_date}`) ?? [];
    let key = counterSessionKey(m.branch_id, m.counter_no, m.business_date);
    if (tripleWindows.length > 1) {
      const assigned = assignSessionWindow(tripleWindows, m.created_at ?? null);
      // (Session-cycle usool) A movement stamped while no
      // session was open belongs to no session.
      if (!assigned) continue;
      key = `session:${assigned.id}`;
    }
    let bucket = out.get(key);
    if (!bucket) {
      bucket = {
        receiving_paisa: 0,
        head_office_out_paisa: 0,
        safe_drops_paisa: 0,
        bank_deposits_paisa: 0,
      };
      out.set(key, bucket);
    }
    const cash = (m.payment_method ?? "cash") === "cash";
    if (m.kind === "receiving" && cash) bucket.receiving_paisa += m.amount_paisa;
    else if (m.kind === "owner_cash_out" && cash) bucket.head_office_out_paisa += m.amount_paisa;
    else if (m.kind === "safe_drop") bucket.safe_drops_paisa += m.amount_paisa;
    else if (m.kind === "bank_deposit") bucket.bank_deposits_paisa += m.amount_paisa;
  }
  return out;
}

/**
 * (Mix3 B residual) A till that sold / took drawer money on a
 * day with NO session row (session never opened, or opened at
 * another branch) vanished from Counter History: its sales and
 * expenses were in Day Close but in no CH row, so CH totals
 * never tied. Synthesize one row per missing
 * (branch, counter, date) key from the sale/money/movement
 * buckets — float 0, no counted cash, status closed (never
 * Session ON: opened_at is null). Existing session rows are
 * untouched; figures come from the same buckets.
 */
export function synthesizeMissingSessionRows(
  rows: readonly CounterSessionHistoryRow[],
  saleBuckets: ReadonlyMap<string, CounterHistorySaleBucket>,
  moneyBuckets: ReadonlyMap<string, CounterHistoryMoneyBucket>,
  movementBuckets: ReadonlyMap<string, CounterHistoryMovementBucket> = new Map(),
  branchNames: ReadonlyMap<string, string | null> = new Map(),
  // (Owner Dec 30, 2026) Money/movement buckets carry no
  // origin of their own; the row they synthesize takes THIS
  // server's runtime origin. On the offline MAIN an
  // expense-only day used to synthesize a phantom LIVE session
  // (opening Rs 0, expected −Rs 110) while the real offline
  // session sat beside it.
  moneyOrigin: "live" | "offline" = "live",
): CounterSessionHistoryRow[] {
  const existing = new Set(
    rows.map((r) => counterSessionKey(r.branch_id, r.counter_no, r.business_date, r.origin ?? "live")),
  );
  const keys = new Set<string>([
    ...saleBuckets.keys(),
    ...moneyBuckets.keys(),
    ...movementBuckets.keys(),
  ]);
  const out: CounterSessionHistoryRow[] = [...rows];
  for (const key of keys) {
    // Window-split buckets belong to real session rows.
    if (key.startsWith("session:")) continue;
    if (existing.has(key)) continue;
    // A money/movement-only key must not synthesize a second
    // row when a session row of the money's own origin already
    // covers the (branch, counter, date) — its figures are
    // carried by that row (moneyTargetRowIds in the caller).
    const [kb, kc, kd, ko] = key.split("::");
    if (
      ko === undefined &&
      rows.some(
        (r) =>
          (r.branch_id ?? "") === kb &&
          String(r.counter_no) === kc &&
          r.business_date === kd &&
          (r.origin ?? "live") === moneyOrigin,
      )
    ) {
      continue;
    }
    // Sale bucket keys carry the series as a 4th segment;
    // money/movement keys stay plain and take the runtime
    // origin passed by the caller.
    const [branchIdRaw, counterRaw, businessDate, originRaw] = key.split("::");
    const branch_id = branchIdRaw === "" ? null : branchIdRaw;
    const counter_no = Number(counterRaw);
    const sales = saleBuckets.get(key);
    const money = moneyBuckets.get(key);
    const mv = movementBuckets.get(key);
    const base: Omit<CounterSessionHistoryRow, "drawer_expected_paisa"> = {
      id: `synthetic:${key}`,
      branch_id,
      branch_name: branchNames.get(branchIdRaw) ?? null,
      counter_no,
      business_date: businessDate,
      origin:
        originRaw === "offline"
          ? "offline"
          : originRaw === "live"
            ? "live"
            : moneyOrigin,
      status: "closed",
      opened_by_name: null,
      counted_by_name: null,
      opened_at: null,
      closed_at: null,
      opening_float_paisa: 0,
      bills: sales?.bills ?? 0,
      net_sales_paisa: sales?.net_sales_paisa ?? 0,
      cash_sales_paisa: sales?.cash_sales_paisa ?? 0,
      card_sales_paisa: sales?.card_sales_paisa ?? 0,
      credit_sales_paisa: sales?.credit_sales_paisa ?? 0,
      jazzcash_sales_paisa: sales?.jazzcash_sales_paisa ?? 0,
      easypaisa_sales_paisa: sales?.easypaisa_sales_paisa ?? 0,
      bank_transfer_sales_paisa: sales?.bank_transfer_sales_paisa ?? 0,
      cash_on_delivery_sales_paisa: sales?.cash_on_delivery_sales_paisa ?? 0,
      expected_cash_paisa: null,
      counted_cash_paisa: null,
      variance_paisa: null,
      deposit_paisa: 0,
      next_float_paisa: null,
      expenses_paisa: money?.expenses_paisa ?? 0,
      supplier_payments_paisa: money?.supplier_payments_paisa ?? 0,
      customer_receipts_paisa: money?.customer_receipts_paisa ?? 0,
      receiving_paisa: mv?.receiving_paisa ?? 0,
      head_office_out_paisa: mv?.head_office_out_paisa ?? 0,
      manual_return_refunds_paisa: money?.manual_return_refunds_paisa ?? 0,
      safe_drops_paisa: mv?.safe_drops_paisa ?? 0,
      bank_deposits_paisa: mv?.bank_deposits_paisa ?? 0,
    };
    out.push({ ...base, drawer_expected_paisa: sessionDrawerExpectedPaisa(base) });
  }
  return out.sort(
    (a, b) =>
      b.business_date.localeCompare(a.business_date) ||
      (a.branch_name ?? "").localeCompare(b.branch_name ?? "") ||
      a.counter_no - b.counter_no,
  );
}
