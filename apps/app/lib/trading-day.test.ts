// Trading-day default pins — run: node --test lib/trading-day.test.ts
// (from apps/app). The Inventory page's initial From/To default is
// tradingDayOf(new Date()) from lib/notification-kinds.ts: the current
// TRADING day, which since the midnight promotion (owner decision
// Oct 21, 2026) IS the Asia/Karachi calendar date — matching the SQL
// the reports book by — (ts AT TIME ZONE 'Asia/Karachi')::date.
// MERGE-TIME FIX (Train 35 promotion): this file was authored on the
// pre-midnight base and pinned the retired 04:00 boundary; its pins
// are updated here to the calendar rule, exactly as
// lib/trading-day-midnight.test.ts pins the same helper. The intent
// is unchanged: lock the boundary in wall-clock terms a reader can
// check. PKT is UTC+5 year-round, so PKT wall time = UTC + 5h.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tradingDayOf } from "./notification-kinds.ts";

test("tradingDayOf: PKT wall-clock boundary pins", () => {
  // 23:59 PKT, Tue 20 Oct 2026 (= 18:59 UTC Oct 20) — the last
  // minute of Oct 20.
  assert.equal(tradingDayOf(new Date("2026-10-20T18:59:00Z")), "2026-10-20");
  // 00:00 PKT sharp, Wed 21 Oct 2026 (= 19:00 UTC Oct 20) — the new
  // calendar / trading day begins at midnight.
  assert.equal(tradingDayOf(new Date("2026-10-20T19:00:00Z")), "2026-10-21");
  // 03:59 PKT Oct 21 (= 22:59 UTC Oct 20) — Oct 21 under the
  // midnight rule (the retired 04:00 rule filed this under Oct 20).
  assert.equal(tradingDayOf(new Date("2026-10-20T22:59:00Z")), "2026-10-21");
  // 04:00 PKT Oct 21 (= 23:00 UTC Oct 20) — Oct 21 either way.
  assert.equal(tradingDayOf(new Date("2026-10-20T23:00:00Z")), "2026-10-21");
  // 23:59 PKT (= 18:59 UTC Oct 21) — same day, late evening.
  assert.equal(tradingDayOf(new Date("2026-10-21T18:59:00Z")), "2026-10-21");
  // 10:00 PKT (= 05:00 UTC Oct 21) — ordinary morning, same date.
  assert.equal(tradingDayOf(new Date("2026-10-21T05:00:00Z")), "2026-10-21");
  // The owner's live case, 02:41 PKT Oct 21 (= 21:41 UTC Oct 20):
  // orders paid now belong to Oct 21 under the midnight rule, so a
  // page opening "today" must open on Oct 21 — the calendar date.
  assert.equal(tradingDayOf(new Date("2026-10-20T21:41:00Z")), "2026-10-21");
});

test("tradingDayOf: the ambient (browser) timezone cannot move the day", () => {
  // The helper always formats in Asia/Karachi explicitly, so the
  // RESTAURANT's day wins wherever the browser sits. 23:30 UTC Oct 20
  // is 04:30 PKT Oct 21 (day Oct 21) but still the evening of
  // Oct 20 in New York — a browser-local "today" there would say
  // Oct 20 and be a day behind the books.
  const instants = [
    "2026-10-20T22:59:00Z",
    "2026-10-20T23:00:00Z",
    "2026-10-20T23:30:00Z",
    "2026-10-21T05:00:00Z",
    "2026-10-21T18:59:00Z",
  ].map((s) => new Date(s));
  const expected = [
    "2026-10-21",
    "2026-10-21",
    "2026-10-21",
    "2026-10-21",
    "2026-10-21",
  ];
  const previous = process.env.TZ;
  try {
    for (const zone of ["UTC", "America/New_York", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      assert.deepEqual(
        instants.map((d) => tradingDayOf(d)),
        expected,
        `ambient zone ${zone} changed the trading day`,
      );
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
