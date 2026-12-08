// Unit tests for the Employees-list attendance summary (owner Dec 8,
// 2026): the pure month counter. December 2026: Dec 1 Tue, 2 Wed,
// 3 Thu, 4 Fri (weekly off), 5 Sat, 6 Sun, 7 Mon, 8 Tue (today).
import test from "node:test";
import assert from "node:assert/strict";
import { summarizeAttendanceMonth } from "./payroll-math.ts";

const BASE = {
  year: 2026,
  month: 12,
  weeklyOffDay: "friday",
  dutyStartMinutes: 540, // 09:00
  graceMinutes: 15,
  startDate: "2026-12-01",
  deriveMissing: true,
  todayYMD: "2026-12-08",
} as const;

test("present counts, late is past 09:15 only", () => {
  const s = summarizeAttendanceMonth({
    ...BASE,
    days: [
      { date: "2026-12-07", status: "present", clockInMinutes: 560 }, // 09:20 -> late
      { date: "2026-12-08", status: "present", clockInMinutes: 535 }, // 08:55 -> on time
      { date: "2026-12-05", status: "present", clockInMinutes: null }, // no clock-in -> never late
    ],
  });
  assert.equal(s.present, 3);
  assert.equal(s.late, 1);
});

test("late boundary is strict: 09:15 on time, 09:16 late", () => {
  const onTime = summarizeAttendanceMonth({
    ...BASE,
    days: [{ date: "2026-12-07", status: "present", clockInMinutes: 555 }],
  });
  assert.equal(onTime.late, 0);
  const late = summarizeAttendanceMonth({
    ...BASE,
    days: [{ date: "2026-12-07", status: "present", clockInMinutes: 556 }],
  });
  assert.equal(late.late, 1);
});

test("missing past workdays are absent, Friday is off, today is not", () => {
  const s = summarizeAttendanceMonth({ ...BASE, days: [] });
  // Elapsed workdays before today: Dec 1, 2, 3, 5, 6, 7 (Dec 4 Fri is off).
  // Off counts every Friday in the month (4, 11, 18, 25), like the register.
  assert.equal(s.absent, 6);
  assert.equal(s.off, 4);
  assert.equal(s.present, 0);
});

test("written absent / leave / half count, leave never becomes absent", () => {
  const s = summarizeAttendanceMonth({
    ...BASE,
    days: [
      { date: "2026-12-01", status: "present", clockInMinutes: 540 },
      { date: "2026-12-02", status: "absent", clockInMinutes: null },
      { date: "2026-12-03", status: "leave", clockInMinutes: null },
      { date: "2026-12-05", status: "half", clockInMinutes: 540 },
    ],
  });
  assert.equal(s.present, 1);
  assert.equal(s.absent, 3); // 1 written + Dec 6, 7 missing
  assert.equal(s.leave, 1);
  assert.equal(s.half, 1);
});

test("days before the start date are never absent", () => {
  const s = summarizeAttendanceMonth({ ...BASE, startDate: "2026-12-07", days: [] });
  // Only Dec 7 is an elapsed workday on/after the start date.
  assert.equal(s.absent, 1);
});

test("deriveMissing off: left staff get written rows only", () => {
  const s = summarizeAttendanceMonth({
    ...BASE,
    deriveMissing: false,
    days: [{ date: "2026-12-02", status: "absent", clockInMinutes: null }],
  });
  assert.equal(s.absent, 1);
});

test("a past month counts every missing workday", () => {
  const s = summarizeAttendanceMonth({
    ...BASE,
    year: 2026,
    month: 11,
    startDate: "2026-11-01",
    days: [],
  });
  // November 2026: 30 days, Fridays 6/13/20/27 -> 26 workdays, all missing.
  assert.equal(s.absent, 26);
  assert.equal(s.off, 4);
});

test("a future month is all zeros", () => {
  const s = summarizeAttendanceMonth({
    ...BASE,
    year: 2027,
    month: 1,
    startDate: "2026-12-01",
    days: [],
  });
  assert.deepEqual(s, { present: 0, absent: 0, autoAbsent: 0, leave: 0, half: 0, late: 0, off: 5 });
});
