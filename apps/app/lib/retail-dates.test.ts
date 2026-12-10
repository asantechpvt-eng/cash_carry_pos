// Tests for lib/retail-dates.ts (DoE Train B) — the Karachi
// month-range default. The bug: monthRangeDefaults built "today"
// from toISOString(), so a Karachi evening was already tomorrow
// in UTC and the default range dropped same-day sales made after
// midnight PKT. These tests pin the timezone behaviour at fixed
// instants, including the month boundary.
import { test } from "node:test";
import assert from "node:assert/strict";
import { karachiDateString, karachiMonthRange } from "./retail-dates.ts";

test("a Karachi evening is still the same Karachi day, not tomorrow (UTC)", () => {
  // 2026-11-23 20:00 UTC = 2026-11-24 01:00 PKT. The old UTC
  // default read "today" as 2026-11-23 and dropped Nov 24 sales.
  assert.equal(
    karachiDateString(new Date("2026-11-23T20:00:00Z")),
    "2026-11-24",
  );
  // Shift time (231, owner Dec 10): 01:00 AM is still yesterday's
  // shift (07:00-03:00), so the month default ends Nov 23.
  assert.deepEqual(karachiMonthRange(new Date("2026-11-23T20:00:00Z")), {
    from: "2026-11-01",
    to: "2026-11-23",
  });
});

test("a Karachi morning is the same day in both zones", () => {
  // 2026-11-23 02:00 UTC = 2026-11-23 07:00 PKT.
  assert.equal(
    karachiDateString(new Date("2026-11-23T02:00:00Z")),
    "2026-11-23",
  );
  assert.deepEqual(karachiMonthRange(new Date("2026-11-23T02:00:00Z")), {
    from: "2026-11-01",
    to: "2026-11-23",
  });
});

test("the month rolls over with the shift, not at midnight", () => {
  // 2026-11-30 20:00 UTC = 2026-12-01 01:00 PKT: still the
  // Nov 30 shift (07:00-03:00), so still November's range.
  assert.deepEqual(karachiMonthRange(new Date("2026-11-30T20:00:00Z")), {
    from: "2026-11-01",
    to: "2026-11-30",
  });
  // 2026-11-30 18:00 UTC = 2026-11-30 23:00 PKT: still November.
  assert.deepEqual(karachiMonthRange(new Date("2026-11-30T18:00:00Z")), {
    from: "2026-11-01",
    to: "2026-11-30",
  });
});
