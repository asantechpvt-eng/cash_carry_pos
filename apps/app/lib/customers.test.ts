// Unit tests for the customer date-of-birth parser (schema 033) and the
// mandatory-customer helpers (recognition + offline match-or-create).
// Run: node --test lib/customers.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chooseOfflineCustomerAction,
  parseDateOfBirth,
  recognitionFromStats,
} from "./customers.ts";

const TODAY = "2026-10-15";

test("unset values parse to null (not set / clear)", () => {
  assert.deepEqual(parseDateOfBirth(undefined, TODAY), { ok: true, value: null });
  assert.deepEqual(parseDateOfBirth(null, TODAY), { ok: true, value: null });
  assert.deepEqual(parseDateOfBirth("", TODAY), { ok: true, value: null });
  assert.deepEqual(parseDateOfBirth("   ", TODAY), { ok: true, value: null });
});

test("valid dates pass through (trimmed)", () => {
  assert.deepEqual(parseDateOfBirth("1990-03-12", TODAY), { ok: true, value: "1990-03-12" });
  assert.deepEqual(parseDateOfBirth(" 1990-03-12 ", TODAY), { ok: true, value: "1990-03-12" });
  assert.deepEqual(parseDateOfBirth("1900-01-01", TODAY), { ok: true, value: "1900-01-01" });
  assert.deepEqual(parseDateOfBirth("2024-02-29", TODAY), { ok: true, value: "2024-02-29" }); // leap day
  assert.deepEqual(parseDateOfBirth(TODAY, TODAY), { ok: true, value: TODAY }); // born today is fine
});

test("future dates are rejected", () => {
  assert.deepEqual(parseDateOfBirth("2026-10-16", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("2999-01-01", TODAY), { ok: false });
});

test("years before 1900 are rejected", () => {
  assert.deepEqual(parseDateOfBirth("1899-12-31", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("0001-01-01", TODAY), { ok: false });
});

test("impossible calendar dates are rejected", () => {
  assert.deepEqual(parseDateOfBirth("2023-02-29", TODAY), { ok: false }); // 2023 not a leap year
  assert.deepEqual(parseDateOfBirth("1990-04-31", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("1990-13-01", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("1990-00-10", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("1990-01-00", TODAY), { ok: false });
});

test("malformed values are rejected", () => {
  assert.deepEqual(parseDateOfBirth("12-03-1990", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("1990-3-2", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("1990/03/12", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth("abc", TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth(19900312, TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth(true, TODAY), { ok: false });
  assert.deepEqual(parseDateOfBirth({}, TODAY), { ok: false });
});

// ---------------------------------------------------------------------------
// recognitionFromStats — the till strip's repeat/new decision. visits is
// the PAID-order count; the sale being rung is visit #(visits + 1).
// ---------------------------------------------------------------------------

test("recognition: zero paid visits is a new customer, next visit #1", () => {
  assert.deepEqual(
    recognitionFromStats({ visits: 0, totalSpentPaisa: 0, lastVisitAt: null }),
    { isRepeat: false, nextVisitNo: 1 },
  );
});

test("recognition: one paid visit is a repeat, next visit #2", () => {
  assert.deepEqual(
    recognitionFromStats({ visits: 1, totalSpentPaisa: 38000, lastVisitAt: "2026-10-01T10:00:00Z" }),
    { isRepeat: true, nextVisitNo: 2 },
  );
});

test("recognition: many visits count up; junk counts clamp to new", () => {
  assert.deepEqual(
    recognitionFromStats({ visits: 7, totalSpentPaisa: 999, lastVisitAt: null }),
    { isRepeat: true, nextVisitNo: 8 },
  );
  assert.deepEqual(
    recognitionFromStats({ visits: -3, totalSpentPaisa: 0, lastVisitAt: null }),
    { isRepeat: false, nextVisitNo: 1 },
  );
  assert.deepEqual(
    recognitionFromStats({ visits: Number.NaN, totalSpentPaisa: 0, lastVisitAt: null }),
    { isRepeat: false, nextVisitNo: 1 },
  );
});

// ---------------------------------------------------------------------------
// chooseOfflineCustomerAction — sync-time resolution order for a customer
// captured offline: phone match > create (needs a valid phone — the
// column is NOT NULL) > unambiguous exact-name match > unmatched.
// ---------------------------------------------------------------------------

test("offline customer: a phone match always wins", () => {
  assert.equal(
    chooseOfflineCustomerAction({ phoneMatchId: "c1", validPhone: true, nameMatchIds: ["c2"] }),
    "phone",
  );
  assert.equal(
    chooseOfflineCustomerAction({ phoneMatchId: "c1", validPhone: false, nameMatchIds: [] }),
    "phone",
  );
});

test("offline customer: a valid phone with no match creates the record", () => {
  assert.equal(
    chooseOfflineCustomerAction({ phoneMatchId: null, validPhone: true, nameMatchIds: [] }),
    "create",
  );
  assert.equal(
    chooseOfflineCustomerAction({ phoneMatchId: null, validPhone: true, nameMatchIds: ["c9", "c8"] }),
    "create",
  );
});

test("offline customer: no phone links only an UNAMBIGUOUS name match", () => {
  assert.equal(
    chooseOfflineCustomerAction({ phoneMatchId: null, validPhone: false, nameMatchIds: ["c3"] }),
    "name",
  );
  assert.equal(
    chooseOfflineCustomerAction({ phoneMatchId: null, validPhone: false, nameMatchIds: ["c3", "c4"] }),
    "unmatched",
  );
  assert.equal(
    chooseOfflineCustomerAction({ phoneMatchId: null, validPhone: false, nameMatchIds: [] }),
    "unmatched",
  );
});
