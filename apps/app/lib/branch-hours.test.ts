// Unit tests for branch opening hours (lib/branch-hours.ts, 164,
// Phase 3 People/Shop). Run: npm test lib/branch-hours.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyOpeningHours,
  formatTime12h,
  isOpenNow,
  summarizeOpeningHours,
  validateOpeningHours,
} from "./branch-hours.ts";

test("validate: a full valid week normalises to every day present", () => {
  const res = validateOpeningHours({
    mon: ["09:00", "23:00"],
    tue: ["09:00", "23:00"],
    wed: ["09:00", "23:00"],
    thu: ["09:00", "23:00"],
    fri: ["09:00", "23:00"],
    sat: ["10:00", "22:00"],
    sun: null,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.hours.mon, ["09:00", "23:00"]);
    assert.equal(res.hours.sun, null);
  }
});

test("validate: null and missing days mean closed, never an error", () => {
  const res = validateOpeningHours({ mon: ["09:00", "17:00"] });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.hours.tue, null);
    assert.equal(res.hours.sun, null);
  }
  assert.deepEqual(validateOpeningHours(null), {
    ok: true,
    hours: emptyOpeningHours(),
  });
});

test("validate: bad shapes are plain errors, not crashes", () => {
  assert.equal(validateOpeningHours("09:00").ok, false);
  assert.equal(validateOpeningHours(["09:00"]).ok, false);
  assert.equal(validateOpeningHours({ funday: ["09:00", "17:00"] }).ok, false);
  assert.equal(validateOpeningHours({ mon: ["9:00", "17:00"] }).ok, false);
  assert.equal(validateOpeningHours({ mon: ["25:00", "17:00"] }).ok, false);
  assert.equal(validateOpeningHours({ mon: ["17:00", "09:00"] }).ok, false);
  assert.equal(validateOpeningHours({ mon: ["09:00"] }).ok, false);
  assert.equal(validateOpeningHours({ mon: ["09:00", "09:00"] }).ok, false);
});

test("formatTime12h: 24-hour times read as plain words", () => {
  assert.equal(formatTime12h("00:00"), "12:00 AM");
  assert.equal(formatTime12h("09:00"), "9:00 AM");
  assert.equal(formatTime12h("12:30"), "12:30 PM");
  assert.equal(formatTime12h("23:00"), "11:00 PM");
});

test("summarize: one line that fits a table row", () => {
  const daily = validateOpeningHours({
    mon: ["09:00", "23:00"],
    tue: ["09:00", "23:00"],
    wed: ["09:00", "23:00"],
    thu: ["09:00", "23:00"],
    fri: ["09:00", "23:00"],
    sat: ["09:00", "23:00"],
    sun: ["09:00", "23:00"],
  });
  assert.equal(daily.ok, true);
  if (daily.ok) assert.equal(summarizeOpeningHours(daily.hours), "Every day 9:00 AM–11:00 PM");
  assert.equal(summarizeOpeningHours(null), "No hours set");
  assert.equal(summarizeOpeningHours(emptyOpeningHours()), "No hours set");
  const mixed = validateOpeningHours({
    mon: ["09:00", "23:00"],
    tue: ["09:00", "23:00"],
    wed: ["09:00", "23:00"],
    thu: ["09:00", "23:00"],
    fri: ["09:00", "23:00"],
    sat: ["10:00", "22:00"],
    sun: null,
  });
  assert.equal(mixed.ok, true);
  if (mixed.ok) {
    assert.equal(
      summarizeOpeningHours(mixed.hours),
      "Mon–Fri 9:00 AM–11:00 PM, Sat 10:00 AM–10:00 PM, Sun closed",
    );
  }
});

test("isOpenNow: open inside the window, closed outside it and on closed days", () => {
  const res = validateOpeningHours({ mon: ["09:00", "17:00"], tue: null });
  assert.equal(res.ok, true);
  if (!res.ok) return;
  // 2026-11-09 is a Monday.
  assert.equal(isOpenNow(res.hours, new Date(2026, 10, 9, 10, 0)), true);
  assert.equal(isOpenNow(res.hours, new Date(2026, 10, 9, 8, 59)), false);
  assert.equal(isOpenNow(res.hours, new Date(2026, 10, 9, 17, 0)), false);
  // 2026-11-10 is a Tuesday (closed).
  assert.equal(isOpenNow(res.hours, new Date(2026, 10, 10, 10, 0)), false);
});
