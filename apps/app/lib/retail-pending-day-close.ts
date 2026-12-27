// Pending Shift Closes (owner Dec 10 ~14:00: "Kl to day close kia
// ni mn iska but hmay lasy pta chly ga kitny din ka record jma ho
// gya yaha or day kitny settle krny waly hn kr he day ka kya hisab
// tha …is m confusion hai").
//
// A day is PENDING when it is before today, it had money activity
// (sale / expense / receiving / payment), and no counted day-close
// row exists for it in the branch scope. Days with no activity
// (shop closed) are never pending, and today is never pending —
// today is still running, its close is the normal Shift Close flow.
//
// Pending days settle OLDEST FIRST, one by one: only the oldest
// pending day's Settle button is live, so the drawer hisaab is
// closed in date order and the float chain stays sane.

/** One till bucket of a day: a (branch, counter) pair. */
export interface PendingBucket {
  branch_id: string | null;
  counter_no: number;
}

export interface PendingDayFigures {
  /** YYYY-MM-DD (Asia/Karachi business date). */
  date: string;
  bills: number;
  total_sale_paisa: number;
  cash_sale_paisa: number;
  expenses_paisa: number;
  float_paisa: number;
  /** Drawer formula: float + cash sale + received + receiving
   *  − owner cash out − cash expenses − cash supplier payments
   *  − safe drops − bank deposits. */
  cash_expected_paisa: number;
  /** (Owner Dec 26, 2026) Selling buckets of this day that have
   *  no counted close yet — the day stays pending until EVERY
   *  one of them is settled. */
  unsettled_counters?: PendingBucket[];
  /** The bucket the Settle popup must open for this day: the
   *  oldest unsettled selling bucket, else the day's still-open
   *  session. NEVER the viewer's own till counter by default —
   *  that was the Dec 26 bug: the popup opened on the owner's
   *  till (98/99), showed that empty drawer (all figures Rs 0)
   *  while the day's bills sat on Counter 1, and settling it
   *  never closed the selling counter, so the day stayed
   *  pending forever and blocked every later day. */
  settle_counter_no?: number | null;
  settle_branch_id?: string | null;
}

/** Branch-qualified bucket key, same shape as the drawer key. */
export function pendingBucketKey(b: PendingBucket): string {
  return `${b.branch_id ?? ""}::${b.counter_no}`;
}

/**
 * Settle coverage for one day (owner Dec 26, 2026 — the pending
 * shifts that would not settle):
 *
 * - A day is CLOSED when every selling bucket has a counted
 *   close; a day with no sales is closed when any counted close
 *   exists for the date (same rule the pending route always
 *   used).
 * - A legacy counted row with branch_id NULL covers a counter's
 *   bucket when that counter sold in exactly ONE branch that
 *   day: the row predates branch stamping, so that one branch
 *   is where the close belongs. Without this, the all-branches
 *   view kept such days pending forever even though the branch
 *   view (which maps NULL rows onto the scoped branch) showed
 *   them closed.
 * - `settle` is the bucket the Settle popup must open: the
 *   oldest unsettled selling bucket, else the day's still-open
 *   session (an activity-only day settles by closing that
 *   session), else null.
 */
export function pendingDaySettle(input: {
  selling: PendingBucket[];
  counted: PendingBucket[];
  openSessions: PendingBucket[];
}): {
  closed: boolean;
  unsettled: PendingBucket[];
  settle: PendingBucket | null;
} {
  const countedKeys = new Set(input.counted.map(pendingBucketKey));
  const branchesByCounter = new Map<number, Set<string>>();
  for (const s of input.selling) {
    if (s.branch_id === null) continue;
    let set = branchesByCounter.get(s.counter_no);
    if (!set) {
      set = new Set();
      branchesByCounter.set(s.counter_no, set);
    }
    set.add(s.branch_id);
  }
  for (const c of input.counted) {
    if (c.branch_id !== null) continue;
    const branches = branchesByCounter.get(c.counter_no);
    if (branches && branches.size === 1) {
      countedKeys.add(`${[...branches][0]}::${c.counter_no}`);
    }
  }
  const unsettled = input.selling
    .filter((s) => !countedKeys.has(pendingBucketKey(s)))
    .sort((a, b) => a.counter_no - b.counter_no);
  const closed =
    input.selling.length === 0
      ? input.counted.length > 0
      : unsettled.length === 0;
  const settle = unsettled[0] ?? input.openSessions[0] ?? null;
  return { closed, unsettled, settle };
}

export interface PendingDay extends PendingDayFigures {
  /** Only the oldest pending day can be settled now. */
  settleable: boolean;
}

/**
 * The scope the Settle popup must open with (owner Dec 26, 2026 —
 * doosri photo ke baad bhi offline-local din settle nahi ho rahe
 * thay): counter = the day's settle target, never the viewer's own
 * till. Branch: the target bucket's own branch when it has one.
 * When the target bucket's branch is NULL — purani (Nov-era /
 * offline-local) rows jin par branch stamp hi nahi laga tha — the
 * popup MUST open unscoped ("all"): the page's selected branch
 * (owner ke PC par default Branch 1) ko filter bana kar bhejne se
 * day-close ki sales query `branch_id = <Branch 1>` laga deti hai
 * aur NULL-branch wali sales bahar reh jati hain — popup mein sab
 * Rs 0, aur jo close record banta hai woh bhi Branch 1 bucket par
 * banta hai, jo NULL selling bucket ko kabhi cover nahi karta, to
 * din hamesha pending rehta hai. Unscoped khulne par server close
 * ko usi din ki open session ke branch (NULL) par resolve karta
 * hai, jo selling bucket se exact match karta hai.
 */
export function pendingSettleScope(input: {
  settle_counter_no?: number | null;
  settle_branch_id?: string | null;
  till_counter_no?: number | null;
  page_branch: string;
  /** Activity-only day (owner Dec 27, 2026): money moved but
   *  no bill was sold and no session was opened, so the day
   *  has NO settle target of its own. Its single Settle must
   *  land on the same real bucket the bulk clear uses — the
   *  viewer's till counter, UNSCOPED ("all"): opening it on
   *  the page's selected branch wrote the close onto a
   *  branch-scoped bucket with that branch's figures while
   *  the day's activity sat unscoped, and the day could stay
   *  pending behind a "successful" settle. Unscoped, the
   *  server resolves the close onto the day itself. */
  activity_only?: boolean;
}): { counterNo: number; branchId: string } {
  return {
    counterNo: input.settle_counter_no ?? input.till_counter_no ?? 1,
    branchId:
      input.settle_branch_id ??
      (input.settle_counter_no != null || input.activity_only
        ? "all"
        : input.page_branch),
  };
}

/** How far back pending days are looked for. */
export const PENDING_DAY_CLOSE_LOOKBACK_DAYS = 31;

/** YYYY-MM-DD minus n days (UTC-noon anchored, DST-proof). */
export function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

/**
 * The pending list: activity days before today with no counted
 * close, oldest first. `activity` carries one row per day that
 * had money activity (figures already aggregated by the caller
 * with the same cores the Shift Close screens use); `closedDates`
 * is every date that already has a counted close in scope.
 */
export function pendingDayCloses(input: {
  today: string;
  activity: PendingDayFigures[];
  closedDates: Iterable<string>;
}): PendingDay[] {
  const closed = new Set(input.closedDates);
  const seen = new Set<string>();
  const pending = input.activity
    .filter((d) => d.date < input.today && !closed.has(d.date))
    .filter((d) => {
      if (seen.has(d.date)) return false;
      seen.add(d.date);
      return true;
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return pending.map((d, i) => ({ ...d, settleable: i === 0 }));
}
