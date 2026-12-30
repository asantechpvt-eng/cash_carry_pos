// Shift Close RESULT state window (owner Dec 31, 2026).
//
// Live gadbad: the Shift Close dialog was session-correct while
// the session was OPEN (the open row's boundary scopes the
// counter view), but the moment the session closed, the
// boundary vanished and the result screen fell back to the
// WHOLE DAY — it kept the closed session's opening float and
// stored expected, yet showed the day's cumulative Net/Cash
// sale and the earlier session's expense, so its lines no
// longer added up (float 865 + day cash 880 vs should-have
// 880). The fix scopes the just-closed state to the closed
// session's own window [opened_at, closed_at) —
// fetchClosedSessionWindow / closedSessionWindowFromRows in
// retail-cash-counts-store.ts. These tests pin the pure row
// logic in the owner's shape (paisa figures are the drive's):
//   S1: float 100000 + sale 50000 − expense 10000 → counted 140000
//   S2: float 140000 + sale 13200 + money → expected 155200
// After S2 closes, the counter view must read S2 only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { closedSessionWindowFromRows } from "./retail-cash-counts-store.ts";

const B1 = "11111111-1111-4111-8111-111111111111";
const B2 = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;

function sessionRow(partial: Partial<Row>): Row {
  return {
    branch_id: B1,
    counted_cash_paisa: 140000,
    opened_at: "2026-12-31T04:00:00.000Z",
    closed_at: "2026-12-31T06:00:00.000Z",
    created_at: "2026-12-31T04:00:00.000Z",
    ...partial,
  };
}

const S1: Row = sessionRow({});
const S2: Row = sessionRow({
  counted_cash_paisa: 155200,
  opened_at: "2026-12-31T07:00:00.000Z",
  closed_at: "2026-12-31T09:30:00.000Z",
  created_at: "2026-12-31T07:00:00.000Z",
});

test("no rows -> no window (day view as before)", () => {
  assert.equal(closedSessionWindowFromRows([], null), null);
});

test("one closed session, first of the day: window runs from day start to the close", () => {
  assert.deepEqual(closedSessionWindowFromRows([S1], null), {
    start: null,
    end: "2026-12-31T06:00:00.000Z",
  });
});

test("two closed sessions: the window is the LATEST session's own [opened_at, closed_at)", () => {
  assert.deepEqual(closedSessionWindowFromRows([S1, S2], null), {
    start: "2026-12-31T07:00:00.000Z",
    end: "2026-12-31T09:30:00.000Z",
  });
});

test("a session still open owns the view -> no closed window", () => {
  const open = sessionRow({
    counted_cash_paisa: null,
    closed_at: null,
    opened_at: "2026-12-31T10:00:00.000Z",
    created_at: "2026-12-31T10:00:00.000Z",
  });
  assert.equal(closedSessionWindowFromRows([S1, S2, open], null), null);
});

test("counted-only row (no opened_at) is not a session window", () => {
  const countedOnly = sessionRow({ opened_at: null, closed_at: null });
  assert.equal(closedSessionWindowFromRows([countedOnly], null), null);
});

test("closed row without a close time -> no window", () => {
  const noCloseTime = sessionRow({ closed_at: null });
  assert.equal(closedSessionWindowFromRows([noCloseTime], null), null);
});

test("rows across two branch buckets with no branch named -> ambiguous, no window", () => {
  const otherBranch = sessionRow({ branch_id: B2 });
  assert.equal(closedSessionWindowFromRows([S1, otherBranch], null), null);
  assert.deepEqual(closedSessionWindowFromRows([S1, otherBranch], B1), {
    start: null,
    end: "2026-12-31T06:00:00.000Z",
  });
});

test("a stray counted row written DURING the session does not move the window start", () => {
  // The 189 shape: a counted-only row landed mid-session on the
  // same bucket. The real session is still the day's first, so
  // its window starts at the day, not at its opened_at.
  const stray = sessionRow({
    opened_at: null,
    closed_at: "2026-12-31T05:00:00.000Z",
    created_at: "2026-12-31T05:00:00.000Z",
    counted_cash_paisa: 0,
  });
  assert.deepEqual(closedSessionWindowFromRows([S1, stray], null), {
    start: null,
    end: "2026-12-31T06:00:00.000Z",
  });
});

test("an earlier counted close before this session opened sets the window start", () => {
  const earlier = sessionRow({
    counted_cash_paisa: 90000,
    opened_at: null,
    closed_at: "2026-12-31T03:00:00.000Z",
    created_at: "2026-12-31T03:00:00.000Z",
  });
  assert.deepEqual(closedSessionWindowFromRows([earlier, S1], null), {
    start: "2026-12-31T04:00:00.000Z",
    end: "2026-12-31T06:00:00.000Z",
  });
});
