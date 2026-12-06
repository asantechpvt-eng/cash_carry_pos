// Unit tests for the shift roster pure rules (lib/staff-roster.ts,
// 164, Phase 3 People/Shop). Run: npm test lib/staff-roster.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays,
  dayLabel,
  isValidRosterDate,
  parseRosterBody,
  todayStr,
  weekDays,
  weekMonday,
} from "./staff-roster.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";

test("parseRosterBody: a clean shift passes through", () => {
  const res = parseRosterBody({
    userId: USER_ID,
    workDate: "2026-11-10",
    startTime: "09:00",
    endTime: "17:00",
    station: "counter",
    notes: " Morning counter ",
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.entry.userId, USER_ID);
    assert.equal(res.entry.notes, "Morning counter");
  }
});

test("parseRosterBody: bad inputs are plain errors", () => {
  assert.equal(parseRosterBody(null).ok, false);
  assert.equal(parseRosterBody({}).ok, false);
  assert.equal(
    parseRosterBody({ userId: "not-a-uuid", workDate: "2026-11-10", startTime: "09:00", endTime: "17:00", station: "counter" }).ok,
    false,
  );
  assert.equal(
    parseRosterBody({ userId: USER_ID, workDate: "2026-02-30", startTime: "09:00", endTime: "17:00", station: "counter" }).ok,
    false,
  );
  assert.equal(
    parseRosterBody({ userId: USER_ID, workDate: "2026-11-10", startTime: "9:00", endTime: "17:00", station: "counter" }).ok,
    false,
  );
  assert.equal(
    parseRosterBody({ userId: USER_ID, workDate: "2026-11-10", startTime: "17:00", endTime: "09:00", station: "counter" }).ok,
    false,
  );
  assert.equal(
    parseRosterBody({ userId: USER_ID, workDate: "2026-11-10", startTime: "09:00", endTime: "09:00", station: "counter" }).ok,
    false,
  );
  assert.equal(
    parseRosterBody({ userId: USER_ID, workDate: "2026-11-10", startTime: "09:00", endTime: "17:00", station: "moon" }).ok,
    false,
  );
  assert.equal(
    parseRosterBody({ userId: USER_ID, workDate: "2026-11-10", startTime: "09:00", endTime: "17:00", station: "counter", notes: "x".repeat(201) }).ok,
    false,
  );
});

test("isValidRosterDate: real calendar dates only", () => {
  assert.equal(isValidRosterDate("2026-11-10"), true);
  assert.equal(isValidRosterDate("2026-02-29"), false); // 2026 is not a leap year
  assert.equal(isValidRosterDate("2024-02-29"), true);
  assert.equal(isValidRosterDate("2026-13-01"), false);
  assert.equal(isValidRosterDate("10-11-2026"), false);
});

test("week helpers: Monday anchoring, seven days, readable labels", () => {
  // 2026-11-10 is a Tuesday; its week starts Mon 2026-11-09.
  assert.equal(weekMonday("2026-11-10"), "2026-11-09");
  assert.equal(weekMonday("2026-11-09"), "2026-11-09");
  assert.equal(weekMonday("2026-11-15"), "2026-11-09"); // Sunday belongs to the same week
  assert.equal(weekMonday("2026-11-16"), "2026-11-16");
  assert.deepEqual(weekDays("2026-11-09"), [
    "2026-11-09",
    "2026-11-10",
    "2026-11-11",
    "2026-11-12",
    "2026-11-13",
    "2026-11-14",
    "2026-11-15",
  ]);
  assert.equal(addDays("2026-11-09", 6), "2026-11-15");
  assert.equal(addDays("2026-11-09", -1), "2026-11-08");
  assert.equal(dayLabel("2026-11-10"), "Tue 10 Nov");
  assert.equal(todayStr(new Date(2026, 10, 10, 8, 30)), "2026-11-10");
});
