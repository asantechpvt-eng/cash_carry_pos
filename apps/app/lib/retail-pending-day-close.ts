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
  /** (Owner Dec 29, 2026) When this bucket is a still-open
   *  session, the session row's own id — the Settle popup
   *  carries it to the close so the save lands on THAT row,
   *  never on a bucket the scope happens to resolve to. */
  count_id?: string | null;
}

/** One bucket the owner's clear popup shows and settles: a
 *  counter's unsettled drawer or its still-open (stuck) session
 *  row, with that drawer's own "cash you should have". */
export interface PendingClearBucket {
  counter_no: number;
  branch_id: string | null;
  /** The still-open session row's id when this bucket IS that
   *  row — the clear writes onto this exact row. */
  count_id: string | null;
  expected_paisa: number;
  float_paisa: number;
  /** (Owner Dec 30, 2026) The bucket's own day totals from the
   *  SAME bills the pending list counts — total sale, its cash
   *  part and its card/bank part. The clear popup shows them
   *  beside "Cash you should have" so a card-only day never
   *  looks like an empty Rs 0 session: the owner counted the
   *  Rs 155 he saw as the day's sale and the books wrote it as
   *  Cash Extra, because the popup showed him only Rs 0. */
  total_sale_paisa?: number;
  cash_sale_paisa?: number;
  card_sale_paisa?: number;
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
  /** (Owner Dec 31, 2026) The figure the pending list SHOWS:
   *  never below Rs 0. The raw day figure can go negative when
   *  the day's recorded cash outflows (supplier payments,
   *  expenses) exceed its cash inflows in the day-level books —
   *  a drawer can never hold minus cash, so the screen shows
   *  Rs 0 and says why in cash_expected_note. The raw figure
   *  stays in cash_expected_paisa for the books. */
  cash_expected_display_paisa?: number;
  /** Plain-English reason shown under the day figure when the
   *  raw figure had to be floored at Rs 0 (else null). */
  cash_expected_note?: string | null;
  /** (Owner Dec 26, 2026) Selling buckets of this day that have
   *  no counted close yet — the day stays pending until EVERY
   *  one of them is settled. */
  unsettled_counters?: PendingBucket[];
  /** (Owner Dec 29, 2026 — the parallel-rows corner) Session
   *  rows of this day that are still OPEN, whatever counted
   *  rows sit beside them. A day carrying one is never closed:
   *  that open row is a shift still running on its counter, and
   *  it blocks that counter's next shift until it is settled —
   *  so the day stays on this list, with the open row named as
   *  a settle target, until the row itself is closed. */
  stuck_sessions?: PendingBucket[];
  /** Every bucket the owner's one-popup clear settles for this
   *  day, with figures (owner Dec 29, 2026). Empty on an
   *  activity-only day, whose clear lands on the owner's own
   *  till bucket at the day figure. */
  clear_buckets?: PendingClearBucket[];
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
  /** (Owner Dec 29, 2026) The still-open session row the
   *  Settle popup must close, when the settle target is one:
   *  the popup passes it as the close's target row id. */
  settle_count_id?: string | null;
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
 * - (Owner Dec 28, 2026 — the pending list vs force-clear
 *   contradiction) For a day with NO selling buckets, that
 *   "any counted close" is scope-blind: a counted row stamped
 *   on ANOTHER branch (it arrived by sync, or was written from
 *   the all-branches view) closes the day in EVERY scope. The
 *   owner's 20/22 Dec days carried exactly such a row (Branch
 *   2, counter 98): the Branch-1 list could not see it, so the
 *   day stayed "pending" there, while force-clear from the
 *   all-branches scope saw the same row and answered "already
 *   closed" — and clear-all kept rewriting that foreign row
 *   without ever covering the day in the list's scope. A day
 *   WITH selling buckets keeps per-bucket coverage: one
 *   counter's close never hides another counter's day.
 * - A legacy counted row with branch_id NULL covers a counter's
 *   bucket when that counter sold in exactly ONE branch that
 *   day: the row predates branch stamping, so that one branch
 *   is where the close belongs. Without this, the all-branches
 *   view kept such days pending forever even though the branch
 *   view (which maps NULL rows onto the scoped branch) showed
 *   them closed.
 * - `settle` is the bucket the Settle popup must open: the
 *   oldest unsettled counter's STILL-OPEN session when it has
 *   one (owner Dec 29, 2026 — the close must land on the real
 *   session row, not on the selling bucket's scope), else the
 *   oldest unsettled selling bucket, else the day's still-open
 *   session (an activity-only day settles by closing that
 *   session), else null.
 */
export function pendingDaySettle(input: {
  selling: PendingBucket[];
  counted: PendingBucket[];
  openSessions: PendingBucket[];
  /** Counted closes for the date in ANY branch scope (owner
   *  Dec 28, 2026): only consulted for a day with no selling
   *  buckets — such a day is closed when a counted close for
   *  the date exists anywhere, so the list, clear-all and
   *  force-clear can never disagree about it again. */
  countedAnyScope?: PendingBucket[];
}): {
  closed: boolean;
  unsettled: PendingBucket[];
  settle: PendingBucket | null;
  stuckSessions: PendingBucket[];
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
  // (Owner Dec 29, 2026 — parallel rows in one bucket) A counted
  // row beside a still-OPEN session row of the same day does NOT
  // close the day. The counted row closed an empty bucket (the
  // Dec 29 MAIN Rs 0 close); the open row is the counter's real
  // shift, still running, still blocking that counter's next
  // shift. Coverage by counted rows alone hid exactly this day
  // from the pending list while the counter stayed stuck — so
  // any still-open session row keeps its day pending, and the
  // open row is the settle target, until the row itself closes.
  const stuckSessions = [...input.openSessions].sort(
    (a, b) => a.counter_no - b.counter_no,
  );
  const closed =
    stuckSessions.length === 0 &&
    (input.selling.length === 0
      ? input.counted.length > 0 ||
        (input.countedAnyScope?.length ?? 0) > 0
      : unsettled.length === 0);
  // (Owner Dec 29, 2026) The settle target is the bucket the
  // close must land on: when the oldest unsettled counter has
  // a session still OPEN, that open row's bucket wins over the
  // selling bucket — the popup opens the real session (its own
  // branch, its own figures, its row id), and the close saves
  // onto that exact row. Selling bucket only when no session
  // is open for the counter.
  const firstUnsettled = unsettled[0];
  const openForFirst = firstUnsettled
    ? input.openSessions.find((o) => o.counter_no === firstUnsettled.counter_no)
    : undefined;
  const settle = openForFirst ?? firstUnsettled ?? input.openSessions[0] ?? null;
  return { closed, unsettled, settle, stuckSessions };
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

/** One bucket the pending-day auto-close sweep must settle for
 *  a day, with that bucket's own figures (owner Dec 31, 2026 —
 *  migration 267). */
export interface PendingDayAutoCloseBucket {
  counter_no: number;
  branch_id: string | null;
  /** The still-open session row's id when the bucket IS that
   *  row — the settle writes onto this exact row. */
  count_id: string | null;
  expected_paisa: number;
  float_paisa: number;
}

/**
 * The settle list for ONE pending day under Auto Close (owner
 * Dec 31, 2026 — migration 267): every bucket the day's own
 * clear list carries (unsettled selling buckets + still-open
 * session rows, each with its own drawer's "Cash you should
 * have"), else — an activity-only day with no bucket of its
 * own — the fallback till bucket carrying the DAY's figure.
 * Pure: the DB sweep (autoClosePendingDays) writes exactly
 * this list through forceSettleCashBucket, so what the pending
 * list showed and what auto-close settles can never differ.
 * `noFallback` is true when an activity-only day has no till
 * to land on — the sweep leaves that day pending and visible,
 * never a silent fake close.
 */
export function pendingDayAutoCloseBuckets(
  day: PendingDayFigures,
  fallbackCounterNo: number | null,
): {
  buckets: PendingDayAutoCloseBucket[];
  fallbackDay: boolean;
  noFallback: boolean;
} {
  const buckets: PendingDayAutoCloseBucket[] = (day.clear_buckets ?? []).map(
    (b) => ({
      counter_no: b.counter_no,
      branch_id: b.branch_id,
      count_id: b.count_id ?? null,
      expected_paisa: b.expected_paisa,
      float_paisa: b.float_paisa,
    }),
  );
  if (buckets.length > 0) {
    return { buckets, fallbackDay: false, noFallback: false };
  }
  if (fallbackCounterNo == null) {
    return { buckets: [], fallbackDay: true, noFallback: true };
  }
  return {
    buckets: [
      {
        counter_no: fallbackCounterNo,
        branch_id: null,
        count_id: null,
        expected_paisa: day.cash_expected_paisa,
        float_paisa: day.float_paisa,
      },
    ],
    fallbackDay: true,
    noFallback: false,
  };
}

/** How far back pending days are looked for. */
export const PENDING_DAY_CLOSE_LOOKBACK_DAYS = 31;

/**
 * The pending floor (owner Dec 28, 2026 — "din bohat purana ho"
 * bhi clear hona chahiye): the 31-day window above is only the
 * MINIMUM look-back. A day older than the window that is still
 * unclosed must still surface in the pending list — a day the
 * owner cannot SEE is a day he can never clear, and it silently
 * blocked nothing but itself while looking "gone". Given every
 * candidate date's bucket sets (distinct selling / counted /
 * open-session buckets plus whether the day had any money
 * activity), the floor is the earliest date that is not closed
 * under the same coverage rule the list itself uses. The DB
 * layer widens the figure window back to this date, so an
 * ancient pending day appears — and clears — exactly like a
 * recent one.
 */
export function pendingFloorDate(
  days: {
    date: string;
    hasActivity: boolean;
    selling: PendingBucket[];
    counted: PendingBucket[];
    openSessions: PendingBucket[];
    countedAnyScope?: PendingBucket[];
  }[],
): string | null {
  const sorted = [...days].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : 0,
  );
  for (const d of sorted) {
    if (!d.hasActivity && d.openSessions.length === 0) continue;
    const cov = pendingDaySettle({
      selling: d.selling,
      counted: d.counted,
      openSessions: d.openSessions,
      countedAnyScope: d.countedAnyScope,
    });
    if (!cov.closed) return d.date;
  }
  return null;
}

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
