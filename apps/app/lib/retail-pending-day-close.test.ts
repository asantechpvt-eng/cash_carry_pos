// Unit tests for pending day closes
// (lib/retail-pending-day-close.ts, owner Dec 10 ~14:00: missed
// day close ke pending din saaf dikhen, oldest first settle).
// Run: node --test --import ./test-loader.mjs lib/retail-pending-day-close.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDaysIso,
  pendingDayCloses,
  pendingDaySettle,
  pendingFloorDate,
  pendingSettleScope,
  type PendingDayFigures,
} from "./retail-pending-day-close.ts";

function day(date: string, sale = 100000): PendingDayFigures {
  return {
    date,
    bills: 3,
    total_sale_paisa: sale,
    cash_sale_paisa: sale,
    expenses_paisa: 0,
    float_paisa: 0,
    cash_expected_paisa: sale,
  };
}

test("missed yesterday is pending and settleable; today never is", () => {
  const out = pendingDayCloses({
    today: "2026-12-10",
    activity: [day("2026-12-09"), day("2026-12-10")],
    closedDates: ["2026-12-08"],
  });
  assert.deepEqual(out.map((d) => d.date), ["2026-12-09"]);
  assert.equal(out[0].settleable, true);
});

test("closed days are never pending", () => {
  const out = pendingDayCloses({
    today: "2026-12-10",
    activity: [day("2026-12-08"), day("2026-12-09"), day("2026-12-10")],
    closedDates: ["2026-12-08", "2026-12-09"],
  });
  assert.deepEqual(out, []);
});

test("several missed days list oldest first, only oldest settleable", () => {
  const out = pendingDayCloses({
    today: "2026-12-10",
    activity: [day("2026-12-09"), day("2026-12-07"), day("2026-12-08")],
    closedDates: [],
  });
  assert.deepEqual(out.map((d) => d.date), [
    "2026-12-07",
    "2026-12-08",
    "2026-12-09",
  ]);
  assert.deepEqual(out.map((d) => d.settleable), [true, false, false]);
});

test("figures ride through untouched and duplicates collapse", () => {
  const d = {
    ...day("2026-12-09", 250000),
    expenses_paisa: 5000,
    cash_expected_paisa: 245000,
  };
  const out = pendingDayCloses({
    today: "2026-12-10",
    activity: [d, d],
    closedDates: new Set<string>(),
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].total_sale_paisa, 250000);
  assert.equal(out[0].expenses_paisa, 5000);
  assert.equal(out[0].cash_expected_paisa, 245000);
});

test("addDaysIso crosses month and year", () => {
  assert.equal(addDaysIso("2026-12-10", -31), "2026-11-09");
  assert.equal(addDaysIso("2027-01-01", -1), "2026-12-31");
});

// Owner Dec 26, 2026 — the settle deadlock: bills on Counter 1,
// the owner opened Settle from his own till (99). The popup must
// target the SELLING bucket, and the day is closed only when
// that bucket has a counted close.
test("settle target is the selling counter, not the viewer's till", () => {
  const cov = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [{ branch_id: "b1", counter_no: 99 }],
    openSessions: [],
  });
  assert.equal(cov.closed, false);
  assert.deepEqual(cov.unsettled, [{ branch_id: "b1", counter_no: 1 }]);
  assert.deepEqual(cov.settle, { branch_id: "b1", counter_no: 1 });
});

test("day closes when every selling bucket has counted", () => {
  const cov = pendingDaySettle({
    selling: [
      { branch_id: "b1", counter_no: 98 },
      { branch_id: "b1", counter_no: 99 },
    ],
    counted: [{ branch_id: "b1", counter_no: 98 }],
    openSessions: [],
  });
  assert.equal(cov.closed, false);
  assert.deepEqual(cov.settle, { branch_id: "b1", counter_no: 99 });
  const done = pendingDaySettle({
    selling: [
      { branch_id: "b1", counter_no: 98 },
      { branch_id: "b1", counter_no: 99 },
    ],
    counted: [
      { branch_id: "b1", counter_no: 98 },
      { branch_id: "b1", counter_no: 99 },
    ],
    openSessions: [],
  });
  assert.equal(done.closed, true);
  assert.deepEqual(done.unsettled, []);
});

// Legacy rows: the close was recorded before branch stamping
// (branch_id NULL). In the branch view it already covered its
// counter; the all-branches view must agree when the counter
// sold in exactly one branch that day.
test("legacy NULL-branch counted row covers a single-branch counter", () => {
  const cov = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [{ branch_id: null, counter_no: 1 }],
    openSessions: [],
  });
  assert.equal(cov.closed, true);
  // Ambiguous (counter sold in two branches): NULL row covers
  // neither — never guess.
  const amb = pendingDaySettle({
    selling: [
      { branch_id: "b1", counter_no: 1 },
      { branch_id: "b2", counter_no: 1 },
    ],
    counted: [{ branch_id: null, counter_no: 1 }],
    openSessions: [],
  });
  assert.equal(amb.closed, false);
  assert.equal(amb.unsettled.length, 2);
});

// (Owner Dec 28, 2026 — the list vs force-clear contradiction)
// An activity-only day (no selling buckets) whose counted close
// sits on ANOTHER branch: in the branch scope the counted set
// is empty, so the day used to stay pending there forever,
// while the all-branches force-clear saw the row and answered
// "already closed". With the any-scope counted set the day is
// closed in EVERY scope — the three roads can never disagree.
test("activity-only day closes on a counted row from any branch scope", () => {
  const cov = pendingDaySettle({
    selling: [],
    counted: [],
    countedAnyScope: [{ branch_id: "b2", counter_no: 98 }],
    openSessions: [],
  });
  assert.equal(cov.closed, true);
  // No counted row anywhere: still pending, settle falls back
  // to the open session as before.
  const open = pendingDaySettle({
    selling: [],
    counted: [],
    countedAnyScope: [],
    openSessions: [{ branch_id: "b1", counter_no: 1 }],
  });
  assert.equal(open.closed, false);
  assert.deepEqual(open.settle, { branch_id: "b1", counter_no: 1 });
  // A day WITH selling buckets is NOT covered by a foreign
  // branch's counted row — per-bucket coverage still rules.
  const selling = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [],
    countedAnyScope: [{ branch_id: "b2", counter_no: 1 }],
    openSessions: [],
  });
  assert.equal(selling.closed, false);
  assert.deepEqual(selling.unsettled, [{ branch_id: "b1", counter_no: 1 }]);
});

// (Owner Dec 29, 2026 — the parallel-rows corner the review
// named) A counted row in the SAME bucket as a still-open
// session row does not close the day: the counted row closed an
// empty bucket, the open row is the counter's real shift, still
// running and blocking its next shift. The day stays pending,
// the open row is named stuck, and it is the settle target.
test("parallel rows in one bucket: a counted row never hides a still-open session", () => {
  const cov = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [{ branch_id: "b1", counter_no: 1 }],
    countedAnyScope: [{ branch_id: "b1", counter_no: 1 }],
    openSessions: [{ branch_id: "b1", counter_no: 1, count_id: "row-open" }],
  });
  assert.equal(cov.closed, false);
  assert.deepEqual(cov.unsettled, []);
  assert.deepEqual(cov.stuckSessions, [
    { branch_id: "b1", counter_no: 1, count_id: "row-open" },
  ]);
  assert.deepEqual(cov.settle, { branch_id: "b1", counter_no: 1, count_id: "row-open" });
  // Same for an activity-only day: any-scope counted coverage
  // yields to a still-open session row.
  const act = pendingDaySettle({
    selling: [],
    counted: [],
    countedAnyScope: [{ branch_id: "b2", counter_no: 98 }],
    openSessions: [{ branch_id: "b2", counter_no: 98, count_id: "row-open-2" }],
  });
  assert.equal(act.closed, false);
  // Once the open row itself is closed, the day closes as before.
  const done = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [{ branch_id: "b1", counter_no: 1 }],
    openSessions: [],
  });
  assert.equal(done.closed, true);
});

// (Owner Dec 26, 2026 — offline-local Nov din v1.1.171 par bhi
// settle nahi ho rahe thay) A NULL-branch SELLING bucket (purani
// offline-local rows, branch stamp kabhi laga hi nahi) ka settle
// target counter sahi deta hai lekin branch NULL rehta hai. Popup
// ka scope: aisi din par page ki selected branch (default Branch 1)
// filter nahi ban sakti — day-close sales query NULL-branch sales
// ko bahar kar deti hai (popup sab Rs 0) aur close bhi ghalat
// bucket par record hota hai (din hamesha pending). Scope "all"
// hona chahiye; server close ko session ke asal (NULL) branch par
// resolve karta hai, jo selling bucket ko exact cover karta hai.
test("NULL-branch selling day settles unscoped, never on the page branch", () => {
  const cov = pendingDaySettle({
    selling: [{ branch_id: null, counter_no: 1 }],
    counted: [{ branch_id: null, counter_no: 98 }],
    openSessions: [],
  });
  assert.equal(cov.closed, false);
  assert.deepEqual(cov.settle, { branch_id: null, counter_no: 1 });
  assert.deepEqual(
    pendingSettleScope({
      settle_counter_no: cov.settle?.counter_no,
      settle_branch_id: cov.settle?.branch_id,
      till_counter_no: 98,
      page_branch: "b1",
    }),
    { counterNo: 1, branchId: "all" },
  );
  // Us din ki counted row jab NULL branch + usi counter par aa
  // jaye to din band ho jata hai (jo "all" scope wala close deta
  // hai).
  const done = pendingDaySettle({
    selling: [{ branch_id: null, counter_no: 1 }],
    counted: [{ branch_id: null, counter_no: 1 }],
    openSessions: [],
  });
  assert.equal(done.closed, true);
});

test("settle scope: stamped branch rides through; no target keeps the old fallback", () => {
  assert.deepEqual(
    pendingSettleScope({
      settle_counter_no: 1,
      settle_branch_id: "b2",
      till_counter_no: 98,
      page_branch: "b1",
    }),
    { counterNo: 1, branchId: "b2" },
  );
  assert.deepEqual(
    pendingSettleScope({
      settle_counter_no: null,
      settle_branch_id: null,
      till_counter_no: 98,
      page_branch: "b1",
    }),
    { counterNo: 98, branchId: "b1" },
  );
});

// Activity-only day (owner Dec 27, 2026): no sale, no session —
// the single Settle must land on the same real bucket the bulk
// clear uses: the viewer's till counter, UNSCOPED. On the page
// branch it wrote a branch-scoped close with the wrong figures
// and the day stayed pending behind a "successful" settle.
test("settle scope: activity-only day opens unscoped on the till counter", () => {
  assert.deepEqual(
    pendingSettleScope({
      settle_counter_no: null,
      settle_branch_id: null,
      till_counter_no: 98,
      page_branch: "b1",
      activity_only: true,
    }),
    { counterNo: 98, branchId: "all" },
  );
});

// (Owner Dec 29, 2026 — the third pending failure) A selling
// day whose counter ALSO has a session still open on another
// bucket: the settle target is the OPEN session's bucket (with
// its row id), never the selling bucket — the close must land
// on the real session row. A foreign counted row still does
// NOT cover the selling bucket while that session is open
// (the Dec 28 per-bucket pin above holds unchanged).
test("settle target is the still-open session of the unsettled counter (Dec 29)", () => {
  const cov = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [{ branch_id: "b2", counter_no: 1 }],
    countedAnyScope: [{ branch_id: "b2", counter_no: 1 }],
    openSessions: [{ branch_id: "b1", counter_no: 1, count_id: "row-open-1" }],
  });
  assert.equal(cov.closed, false);
  assert.deepEqual(cov.unsettled, [{ branch_id: "b1", counter_no: 1 }]);
  assert.deepEqual(cov.settle, { branch_id: "b1", counter_no: 1, count_id: "row-open-1" });
  // Open session on a DIFFERENT bucket than the selling
  // bucket: that bucket is the target — it is the row the
  // close must land on.
  const cross = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [],
    openSessions: [{ branch_id: "b2", counter_no: 1, count_id: "row-open-2" }],
  });
  assert.equal(cross.closed, false);
  assert.deepEqual(cross.settle, { branch_id: "b2", counter_no: 1, count_id: "row-open-2" });
  // Another counter's open session never becomes this
  // counter's target.
  const other = pendingDaySettle({
    selling: [{ branch_id: "b1", counter_no: 1 }],
    counted: [],
    openSessions: [{ branch_id: "b1", counter_no: 2, count_id: "row-open-3" }],
  });
  assert.deepEqual(other.settle, { branch_id: "b1", counter_no: 1 });
});

// A day with money activity but no sales settles by closing its
// still-open session; with no counted row at all it is pending,
// with one it is closed.
test("activity-only day: open session is the settle target", () => {
  const cov = pendingDaySettle({
    selling: [],
    counted: [],
    openSessions: [{ branch_id: "b1", counter_no: 1 }],
  });
  assert.equal(cov.closed, false);
  assert.deepEqual(cov.settle, { branch_id: "b1", counter_no: 1 });
  const done = pendingDaySettle({
    selling: [],
    counted: [{ branch_id: null, counter_no: 7 }],
    openSessions: [],
  });
  assert.equal(done.closed, true);
});

// The pending floor (owner Dec 28, 2026): an unclosed day older
// than the 31-day window must still surface — the floor is the
// earliest date that is not closed under the coverage rule.
test("pending floor: a very old unclosed day is the floor", () => {
  const floor = pendingFloorDate([
    { date: "2026-06-15", hasActivity: true, selling: [{ branch_id: null, counter_no: 1 }], counted: [], openSessions: [] },
    { date: "2026-12-20", hasActivity: true, selling: [{ branch_id: null, counter_no: 1 }], counted: [], openSessions: [] },
  ]);
  assert.equal(floor, "2026-06-15");
});

test("pending floor: closed old days are skipped, no unclosed day = null", () => {
  assert.equal(
    pendingFloorDate([
      { date: "2026-06-15", hasActivity: true, selling: [{ branch_id: null, counter_no: 1 }], counted: [{ branch_id: null, counter_no: 1 }], openSessions: [] },
      { date: "2026-12-20", hasActivity: true, selling: [], counted: [{ branch_id: null, counter_no: 2 }], openSessions: [] },
    ]),
    null,
  );
});

test("pending floor: an open-session-only day counts; an untouched day does not", () => {
  assert.equal(
    pendingFloorDate([
      { date: "2026-06-15", hasActivity: false, selling: [], counted: [], openSessions: [] },
      { date: "2026-07-01", hasActivity: false, selling: [], counted: [], openSessions: [{ branch_id: null, counter_no: 1 }] },
    ]),
    "2026-07-01",
  );
});

test("pending floor: partial coverage (one of two counters counted) is still unclosed", () => {
  assert.equal(
    pendingFloorDate([
      {
        date: "2026-06-15",
        hasActivity: true,
        selling: [
          { branch_id: null, counter_no: 1 },
          { branch_id: null, counter_no: 2 },
        ],
        counted: [{ branch_id: null, counter_no: 1 }],
        openSessions: [],
      },
    ]),
    "2026-06-15",
  );
});
