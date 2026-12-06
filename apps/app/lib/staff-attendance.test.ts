// @ts-nocheck — executed by Node's type-stripping test runner (like
// lib/payroll.test.ts); this file is never imported by the Next app.
// Unit tests for lib/staff-attendance.ts — the staff-attendance rights
// matrix and day math behind the /staff section (owner order, Oct 19
// 2026). Run with: node --test lib/staff-attendance.test.ts
//
// The matrix being pinned:
//   attendance ADD by hand (machine-down fallback) — owner ✓ manager ✓
//   attendance CORRECT / DELETE                    — owner ✓ manager ✓
//   every other role (cashier, waiter, kitchen, rider) — ✗ on all of
//   the above; they may only READ their own attendance.
//   "manager" is the supervisor role (no such literal role exists).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attendanceReadScope,
  canAddAttendanceManually,
  canCorrectAttendance,
  canCreateStaffWithRole,
  canEditStaffRole,
  canManageStaffMember,
  canSetStaffActive,
  canViewAdvances,
  karachiInstant,
  summarizeAttendance,
  validateCorrectionInput,
} from "./staff-attendance.ts";

// Canonical role list as it exists TODAY (the Accounting build adds
// 'accountant' later — the matrix must handle both worlds).
const CANONICAL_TODAY = ["owner", "supervisor", "cashier", "kitchen", "waiter", "rider"];
const CANONICAL_WITH_ACCOUNTANT = [...CANONICAL_TODAY, "accountant"];

const STAFF = ["cashier", "waiter", "kitchen", "rider"];

// --- manual ADD rights (owner emphasis: machine down → manager adds) --

test("manual add: owner and manager(supervisor) may add by hand", () => {
  assert.equal(canAddAttendanceManually("owner"), true);
  assert.equal(canAddAttendanceManually("supervisor"), true);
});

test("manual add: no other role may add attendance by hand", () => {
  for (const r of STAFF) assert.equal(canAddAttendanceManually(r), false, r);
  assert.equal(canAddAttendanceManually(null), false);
  assert.equal(canAddAttendanceManually(undefined), false);
  assert.equal(canAddAttendanceManually("manager"), false); // not a real role name
});

// --- correction + delete rights -------------------------------------------

test("corrections: owner and manager(supervisor) only", () => {
  assert.equal(canCorrectAttendance("owner"), true);
  assert.equal(canCorrectAttendance("supervisor"), true);
  for (const r of STAFF) assert.equal(canCorrectAttendance(r), false, r);
  assert.equal(canCorrectAttendance(null), false);
});

// --- role editing ----------------------------------------------------------

test("role changes: owner only — the manager may NOT edit roles", () => {
  assert.equal(canEditStaffRole("owner"), true);
  assert.equal(canEditStaffRole("supervisor"), false);
  for (const r of STAFF) assert.equal(canEditStaffRole(r), false, r);
});

// --- read scope (self view-only) -------------------------------------------

const ME = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

test("read scope: own attendance is 'self' for every role", () => {
  for (const r of ["owner", "supervisor", ...STAFF]) {
    assert.equal(attendanceReadScope(r, ME, ME).kind, "self", r);
    assert.equal(attendanceReadScope(r, ME, null).kind, "self", r);
  }
});

test("read scope: another member's attendance — owner/manager 'any', staff DENIED", () => {
  assert.equal(attendanceReadScope("owner", ME, OTHER).kind, "any");
  assert.equal(attendanceReadScope("supervisor", ME, OTHER).kind, "any");
  for (const r of STAFF) {
    assert.equal(attendanceReadScope(r, ME, OTHER).kind, "deny", r);
  }
});

// --- advances visibility (money — the payroll posture, never widened) -------

test("advances: the member themself may always view their OWN advances", () => {
  for (const r of ["owner", "supervisor", ...STAFF]) {
    assert.equal(canViewAdvances(r, ME, ME, false), true, r);
  }
});

test("advances: another member's advances — owner ONLY, and only PIN-verified", () => {
  assert.equal(canViewAdvances("owner", ME, OTHER, true), true);
  assert.equal(canViewAdvances("owner", ME, OTHER, false), false); // no PIN, no money data
});

test("advances: the MANAGER never sees another member's advances (attendance only)", () => {
  assert.equal(canViewAdvances("supervisor", ME, OTHER, true), false);
  assert.equal(canViewAdvances("supervisor", ME, OTHER, false), false);
  for (const r of STAFF) assert.equal(canViewAdvances(r, ME, OTHER, true), false, r);
});

// --- staff REGISTRATION matrix (the hard matrix) ----------------------------

test("registration: the MANAGER creates floor roles only — cashier/waiter/kitchen/rider", () => {
  for (const r of ["cashier", "waiter", "kitchen", "rider"]) {
    assert.equal(canCreateStaffWithRole("supervisor", r, CANONICAL_WITH_ACCOUNTANT), true, r);
  }
});

test("registration: manager → create OWNER is refused", () => {
  assert.equal(canCreateStaffWithRole("supervisor", "owner", CANONICAL_TODAY), false);
});

test("registration: manager → create ACCOUNTANT is refused (even once the role exists)", () => {
  assert.equal(canCreateStaffWithRole("supervisor", "accountant", CANONICAL_WITH_ACCOUNTANT), false);
});

test("registration: manager → create another MANAGER (supervisor) is refused", () => {
  assert.equal(canCreateStaffWithRole("supervisor", "supervisor", CANONICAL_TODAY), false);
});

test("registration: the OWNER creates any canonical role, incl. manager and accountant", () => {
  for (const r of CANONICAL_WITH_ACCOUNTANT) {
    assert.equal(canCreateStaffWithRole("owner", r, CANONICAL_WITH_ACCOUNTANT), true, r);
  }
});

test("registration: accountant is correctly ABSENT before the role exists (not canonical → nobody)", () => {
  assert.equal(canCreateStaffWithRole("owner", "accountant", CANONICAL_TODAY), false);
  assert.equal(canCreateStaffWithRole("owner", "wizard", CANONICAL_TODAY), false);
});

test("registration: floor roles register nobody", () => {
  for (const r of STAFF) {
    assert.equal(canCreateStaffWithRole(r, "waiter", CANONICAL_TODAY), false, r);
  }
});

// The purchaser (071) — an operational role in the floor tier: he
// works the demand book (buys + receives) but holds no approval,
// report or money powers, so the manager may create/manage one
// exactly like a cashier/waiter/kitchen/rider.
const CANONICAL_WITH_PURCHASER = [...CANONICAL_TODAY, "purchaser"];

test("registration: the PURCHASER is creatable by owner AND manager (operational tier)", () => {
  assert.equal(canCreateStaffWithRole("owner", "purchaser", CANONICAL_WITH_PURCHASER), true);
  assert.equal(canCreateStaffWithRole("supervisor", "purchaser", CANONICAL_WITH_PURCHASER), true);
});

test("registration: purchaser is correctly ABSENT before the role exists (not canonical → nobody)", () => {
  assert.equal(canCreateStaffWithRole("owner", "purchaser", CANONICAL_TODAY), false);
  assert.equal(canCreateStaffWithRole("supervisor", "purchaser", CANONICAL_TODAY), false);
});

test("registration: a purchaser registers nobody (he is not a registrar)", () => {
  for (const target of ["cashier", "purchaser", "owner"]) {
    assert.equal(canCreateStaffWithRole("purchaser", target, CANONICAL_WITH_PURCHASER), false, target);
  }
});

// Section Staff (076) — the per-section login: a junior
// operational role in the same tier as the purchaser, so the
// manager may register and manage him; his mandatory section is
// enforced by the staff API itself, not by this matrix.
const CANONICAL_WITH_SECTION_STAFF = [...CANONICAL_WITH_PURCHASER, "section_staff"];

test("registration: SECTION STAFF is creatable by owner AND manager (operational tier)", () => {
  assert.equal(canCreateStaffWithRole("owner", "section_staff", CANONICAL_WITH_SECTION_STAFF), true);
  assert.equal(canCreateStaffWithRole("supervisor", "section_staff", CANONICAL_WITH_SECTION_STAFF), true);
});

test("registration: section_staff is correctly ABSENT before the role exists (not canonical → nobody)", () => {
  assert.equal(canCreateStaffWithRole("owner", "section_staff", CANONICAL_TODAY), false);
  assert.equal(canCreateStaffWithRole("supervisor", "section_staff", CANONICAL_TODAY), false);
});

test("registration: a section_staff member registers nobody (he is not a registrar)", () => {
  for (const target of ["cashier", "section_staff", "owner"]) {
    assert.equal(canCreateStaffWithRole("section_staff", target, CANONICAL_WITH_SECTION_STAFF), false, target);
  }
});

test("PIN reset / manage: manager may manage a SECTION STAFF member like any floor role", () => {
  assert.equal(canManageStaffMember("supervisor", "section_staff"), true);
  assert.equal(canManageStaffMember("owner", "section_staff"), true);
  assert.equal(canManageStaffMember("section_staff", "cashier"), false);
});

test("PIN reset / manage: manager may manage a PURCHASER like any floor role", () => {
  assert.equal(canManageStaffMember("supervisor", "purchaser"), true);
  assert.equal(canManageStaffMember("owner", "purchaser"), true);
  assert.equal(canManageStaffMember("purchaser", "cashier"), false);
});

test("PIN reset / manage: manager → reset OWNER or ACCOUNTANT PIN is refused; floor roles OK", () => {
  assert.equal(canManageStaffMember("supervisor", "owner"), false);
  assert.equal(canManageStaffMember("supervisor", "accountant"), false);
  assert.equal(canManageStaffMember("supervisor", "supervisor"), false);
  for (const r of ["cashier", "waiter", "kitchen", "rider"]) {
    assert.equal(canManageStaffMember("supervisor", r), true, r);
  }
  assert.equal(canManageStaffMember("owner", "owner"), true);
  assert.equal(canManageStaffMember("owner", "accountant"), true);
  for (const r of STAFF) assert.equal(canManageStaffMember(r, "waiter"), false, r);
});

test("deactivate: manager → deactivate the OWNER is refused; self-deactivation refused for all", () => {
  assert.equal(canSetStaffActive("supervisor", ME, OTHER, "owner"), false);
  assert.equal(canSetStaffActive("supervisor", ME, OTHER, "waiter"), true);
  assert.equal(canSetStaffActive("owner", ME, OTHER, "owner"), true); // another owner account
  assert.equal(canSetStaffActive("owner", ME, ME, "owner"), false); // own account
  assert.equal(canSetStaffActive("supervisor", ME, ME, "supervisor"), false);
});

// --- month summary (payroll counting semantics) -----------------------------

test("summary: counts by status, half = 0.5 paid equiv, leave never absent", () => {
  const s = summarizeAttendance([
    { status: "present", clock_in_at: "2026-10-01T04:00:00Z", clock_out_at: "2026-10-01T12:00:00Z" },
    { status: "present", clock_in_at: null, clock_out_at: null },
    { status: "half", clock_in_at: null, clock_out_at: null },
    { status: "leave", clock_in_at: null, clock_out_at: null },
    { status: "absent", clock_in_at: null, clock_out_at: null },
  ]);
  assert.equal(s.present, 2);
  assert.equal(s.half, 1);
  assert.equal(s.leave, 1);
  assert.equal(s.absent, 1);
  assert.equal(s.markedDays, 5);
  assert.equal(s.paidDayEquiv, 2.5);
  assert.equal(s.workedMinutes, 480);
});

test("summary: open day (in without out) contributes no worked minutes", () => {
  const s = summarizeAttendance([
    { status: "present", clock_in_at: "2026-10-01T04:00:00Z", clock_out_at: null },
  ]);
  assert.equal(s.workedMinutes, 0);
});

// --- correction payload validation ------------------------------------------

const GOOD = {
  userId: ME,
  workDate: "2026-10-19",
  status: "present",
  clockIn: "09:05",
  clockOut: "17:30",
  note: "machine was down",
};

test("validate: a full manual entry passes and keeps its times", () => {
  const v = validateCorrectionInput(GOOD);
  assert.equal(v.ok, true);
  assert.equal(v.value.clockIn, "09:05");
  assert.equal(v.value.clockOut, "17:30");
});

test("validate: status-only entry (no times) passes — a plain present/absent mark", () => {
  const v = validateCorrectionInput({ userId: ME, workDate: "2026-10-19", status: "absent" });
  assert.equal(v.ok, true);
  assert.equal(v.value.clockIn, null);
  assert.equal(v.value.clockOut, null);
});

test("validate: rejects bad status, bad date, bad user, out-before-in", () => {
  assert.equal(validateCorrectionInput({ ...GOOD, status: "late" }).ok, false);
  assert.equal(validateCorrectionInput({ ...GOOD, workDate: "19-10-2026" }).ok, false);
  assert.equal(validateCorrectionInput({ ...GOOD, userId: "not-a-uuid" }).ok, false);
  assert.equal(validateCorrectionInput({ ...GOOD, clockIn: "17:00", clockOut: "09:00" }).ok, false);
  assert.equal(validateCorrectionInput({ ...GOOD, clockIn: "9am" }).ok, false);
  assert.equal(validateCorrectionInput(null).ok, false);
});

test("karachiInstant: HH:MM on a date becomes the +05:00 instant", () => {
  assert.equal(karachiInstant("2026-10-19", "09:05"), "2026-10-19T09:05:00+05:00");
});
