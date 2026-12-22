// Dec 22, 2026 — owner order: a live clock on the till. Date +
// time, clear in the till header in BOTH Classic and Cards (owner
// and counter accounts alike), updating every second, with no
// layout break at 1366. Plain format, e.g. "Tue 22 Dec 2026,
// 6:18:05 PM", Karachi time, tabular numbers so the ticking
// seconds never jitter the header width.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatTillClock } from "./retail-till-clock";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const clock = read("../app/retail/counter/TillClock.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");

test("till clock: plain Karachi date + time format", () => {
  // 13:18:05 UTC is 6:18:05 PM in Karachi (UTC+5) — the owner's
  // example format, exactly.
  assert.equal(
    formatTillClock(new Date("2026-12-22T13:18:05Z")),
    "Tue 22 Dec 2026, 6:18:05 PM",
  );
  // Karachi, not UTC and not the device timezone: UTC midnight
  // is already 5:00 AM the same Karachi morning, and 19:00 UTC
  // is already the next Karachi day.
  assert.equal(
    formatTillClock(new Date("2026-12-22T00:00:00Z")),
    "Tue 22 Dec 2026, 5:00:00 AM",
  );
  assert.equal(
    formatTillClock(new Date("2026-12-22T19:00:00Z")),
    "Wed 23 Dec 2026, 12:00:00 AM",
  );
  // Noon reads 12 PM, a single-digit day stays plain (no zero
  // padding), minutes/seconds stay two digits.
  assert.equal(
    formatTillClock(new Date("2026-01-05T07:00:00Z")),
    "Mon 5 Jan 2026, 12:00:00 PM",
  );
  assert.equal(
    formatTillClock(new Date("2026-01-05T04:05:09Z")),
    "Mon 5 Jan 2026, 9:05:09 AM",
  );
});

test("till clock: one shared component, ticking every second, cleaned up", () => {
  assert.ok(
    clock.includes("window.setInterval(tick, 1000)"),
    "the clock updates every second",
  );
  assert.ok(
    clock.includes("window.clearInterval(id)"),
    "the interval is cleaned up on unmount (view switch leaves no timer running)",
  );
  assert.ok(
    clock.includes("formatTillClock(now)"),
    "the component renders the shared Karachi formatter",
  );
  // Tabular numbers + nowrap + shrink-0: the seconds tick
  // without width jitter and the clock never wraps or squeezes
  // the header at 1366.
  assert.ok(
    clock.includes("tnum shrink-0 whitespace-nowrap"),
    "tabular figures, no wrap, no squeeze — no jitter, no layout break",
  );
});

test("till clock: Cards header renders it in the toolbar date-chip slot", () => {
  assert.ok(
    counterApp.includes('import TillClock from "./TillClock";'),
    "CounterApp imports the shared TillClock",
  );
  assert.ok(
    counterApp.includes(
      '<TillClock className="rounded-full border border-line bg-panel px-3 py-1 text-xs" />',
    ),
    "Cards shows the live clock as the toolbar chip, same slot and height as the old date chip",
  );
  // One date display, never two: the old static date chip is
  // gone from the toolbar (todayInKarachi stays for the sale
  // date logic, just not as a second header date).
  assert.ok(
    !counterApp.includes('title="Today"'),
    "the old static date chip is replaced, not duplicated",
  );
  // The toolbar only renders outside Classic, and it is not
  // role-gated — owner and counter both see the clock.
  const toolbarAt = counterApp.indexOf("{!isClassic && (");
  const clockAt = counterApp.indexOf("<TillClock");
  assert.ok(
    toolbarAt !== -1 && clockAt > toolbarAt,
    "the Cards clock sits inside the till toolbar",
  );
});

test("till clock: Classic header renders it inside the Bill header strip", () => {
  assert.ok(
    classic.includes('import TillClock from "./TillClock";'),
    "ClassicCounterView imports the shared TillClock",
  );
  assert.ok(
    classic.includes('<TillClock className="ml-auto text-xs" />'),
    "Classic shows the live clock at the right end of the Customer/Member row (ml-auto)",
  );
  // Inside the Bill header strip, in the Customer/Member row —
  // not a new row: row one is single-line-full at 1366/1280 and
  // an extra row would break the one-screen fit. The clock is
  // text-xs inside the existing 24px row, so it adds no height.
  const stripAt = classic.indexOf('aria-label="Bill header"');
  const customerRowAt = classic.indexOf(
    'className="relative order-last flex min-w-0 basis-full items-center gap-3"',
  );
  const clockAt = classic.indexOf("<TillClock");
  const rateAt = classic.indexOf('id="classic-rate-label"');
  assert.ok(
    stripAt !== -1 &&
      customerRowAt > stripAt &&
      clockAt > customerRowAt &&
      rateAt > clockAt,
    "the Classic clock sits in the Customer/Member row of the Bill header strip, before the Rate cluster",
  );
  // Exactly one clock per view — the shared component, never a
  // second hand-rolled timer in either file.
  assert.equal(
    (counterApp.match(/<TillClock/g) ?? []).length,
    1,
    "Cards renders exactly one TillClock",
  );
  assert.equal(
    (classic.match(/<TillClock/g) ?? []).length,
    1,
    "Classic renders exactly one TillClock",
  );
});
