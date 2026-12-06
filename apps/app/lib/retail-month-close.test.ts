// Retail Month Closing (183) — pure helper tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isValidMonth,
  monthBounds,
  monthOf,
  nextMonth,
  parseMonthCloseBody,
} from "./retail-month-close.ts";

test("isValidMonth accepts YYYY-MM and rejects junk", () => {
  assert.equal(isValidMonth("2026-11"), true);
  assert.equal(isValidMonth("2026-01"), true);
  assert.equal(isValidMonth("2026-13"), false);
  assert.equal(isValidMonth("2026-00"), false);
  assert.equal(isValidMonth("2026-1"), false);
  assert.equal(isValidMonth("Nov 2026"), false);
  assert.equal(isValidMonth(null), false);
  assert.equal(isValidMonth(202611), false);
});

test("monthOf takes the month of a date", () => {
  assert.equal(monthOf("2026-11-29"), "2026-11");
  assert.equal(monthOf("2026-02-01"), "2026-02");
});

test("monthBounds spans the whole calendar month", () => {
  assert.deepEqual(monthBounds("2026-11"), { from: "2026-11-01", to: "2026-11-30" });
  assert.deepEqual(monthBounds("2026-01"), { from: "2026-01-01", to: "2026-01-31" });
  // 2028 is a leap year, 2026 is not.
  assert.deepEqual(monthBounds("2028-02"), { from: "2028-02-01", to: "2028-02-29" });
  assert.deepEqual(monthBounds("2026-02"), { from: "2026-02-01", to: "2026-02-28" });
});

test("nextMonth rolls the year", () => {
  assert.equal(nextMonth("2026-11"), "2026-12");
  assert.equal(nextMonth("2026-12"), "2027-01");
});

test("parseMonthCloseBody validates month + PIN shape", () => {
  assert.deepEqual(parseMonthCloseBody({ month: "2026-10", pin: "4709" }), {
    month: "2026-10",
    pin: "4709",
  });
  assert.ok("error" in parseMonthCloseBody({ month: "2026-13", pin: "4709" }));
  assert.ok("error" in parseMonthCloseBody({ month: "2026-10" }));
  assert.ok("error" in parseMonthCloseBody({ month: "2026-10", pin: "12" }));
  assert.ok("error" in parseMonthCloseBody({ month: "2026-10", pin: "abcd" }));
  assert.ok("error" in parseMonthCloseBody({ pin: "4709" }));
});
