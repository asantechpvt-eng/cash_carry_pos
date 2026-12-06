// @ts-nocheck — executed by Node's type-stripping test runner; never
// imported by the Next app. Tests for lib/attendance-device.ts — the
// ADMS/iclock punch feed (owner order, Oct 19 2026). Run with:
//   node --test lib/attendance-device.test.ts
// Payloads below are in the recorded ZKTeco ATTLOG wire format
// (tab-separated: PIN, time, state, verify, work code, ...).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dayTimesFromPunches,
  deviceKeyMatches,
  deviceMayWriteDay,
  generateDeviceKey,
  hashDeviceKey,
  parseAttlogBody,
  punchIdentity,
} from "./attendance-device.ts";

const BODY = [
  "12\t2026-10-19 08:57:03\t0\t1\t0",
  "12\t2026-10-19 17:04:41\t1\t1\t0",
  "7\t2026-10-19 09:01:15\t0\t1\t0",
  "",
  "garbage-line-without-tabs",
  "9\tnot-a-time\t0\t1\t0",
].join("\n");

test("parser: reads ATTLOG lines, skips blanks and malformed lines loudly-counted", () => {
  const { punches, skipped } = parseAttlogBody(BODY);
  assert.equal(punches.length, 3);
  assert.equal(skipped, 2);
  assert.equal(punches[0].deviceUserId, "12");
  assert.equal(punches[0].workDate, "2026-10-19");
  assert.equal(punches[0].punchAt, "2026-10-19T08:57:03+05:00");
  assert.equal(punches[0].punchState, 0);
  assert.equal(punches[1].punchState, 1);
  assert.equal(punches[0].verifyMode, 1);
});

test("parser: empty body parses to nothing", () => {
  const { punches, skipped } = parseAttlogBody("");
  assert.equal(punches.length, 0);
  assert.equal(skipped, 0);
});

test("identity: same serial+user+time+state dedupes; a different state does not", () => {
  const p = { deviceUserId: "12", punchAt: "2026-10-19T08:57:03+05:00", punchState: 0 };
  assert.equal(punchIdentity("SN1", p), punchIdentity("SN1", { ...p }));
  assert.notEqual(punchIdentity("SN1", p), punchIdentity("SN1", { ...p, punchState: 1 }));
  assert.notEqual(punchIdentity("SN1", p), punchIdentity("SN2", p));
});

test("day times: first punch in, last punch out, unordered input sorted", () => {
  const t = dayTimesFromPunches([
    { punchAt: "2026-10-19T17:04:41+05:00" },
    { punchAt: "2026-10-19T08:57:03+05:00" },
    { punchAt: "2026-10-19T13:00:00+05:00" },
  ]);
  assert.equal(t.clockInAt, "2026-10-19T08:57:03+05:00");
  assert.equal(t.clockOutAt, "2026-10-19T17:04:41+05:00");
});

test("day times: a single punch is an open day (in only); none is null", () => {
  const t = dayTimesFromPunches([{ punchAt: "2026-10-19T08:57:03+05:00" }]);
  assert.equal(t.clockInAt, "2026-10-19T08:57:03+05:00");
  assert.equal(t.clockOutAt, null);
  assert.equal(dayTimesFromPunches([]), null);
});

test("device write rule: creates new days and refreshes its own days only", () => {
  assert.equal(deviceMayWriteDay(null), true);
  assert.equal(deviceMayWriteDay({ source: "device", status: "present", correctedAt: null }), true);
});

test("device write rule: human days are NEVER overwritten by the machine feed", () => {
  assert.equal(deviceMayWriteDay({ source: "manual", status: "absent", correctedAt: null }), false);
  assert.equal(deviceMayWriteDay({ source: "manual", status: "leave", correctedAt: null }), false);
  assert.equal(deviceMayWriteDay({ source: "correction", status: "present", correctedAt: "2026-10-19T10:00:00Z" }), false);
  // even a device day, once corrected, is frozen for the feed
  assert.equal(deviceMayWriteDay({ source: "device", status: "present", correctedAt: "2026-10-19T10:00:00Z" }), false);
});

test("device keys: generate → hash → match; wrong key and wrong hash fail", () => {
  const key = generateDeviceKey();
  const hash = hashDeviceKey(key);
  assert.notEqual(hash, key);
  assert.equal(deviceKeyMatches(key, hash), true);
  assert.equal(deviceKeyMatches("some-other-key", hash), false);
  assert.equal(deviceKeyMatches(key, hashDeviceKey("another")), false);
  assert.notEqual(generateDeviceKey(), generateDeviceKey());
});
