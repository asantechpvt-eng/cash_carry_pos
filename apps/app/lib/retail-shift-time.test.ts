import { test } from "node:test";
import assert from "node:assert/strict";
import {
  currentShiftDate,
  parseShiftPatch,
  resolveShiftSettings,
  shiftBucketRange,
  shiftDateFor,
  shiftDateSql,
  shiftPresetRange,
  shiftRange,
} from "./retail-shift-time.ts";

// Karachi wall-clock instant helper (UTC+5).
const pkt = (iso: string) => new Date(`${iso}+05:00`);

// shiftDateFor 07:00-03:00 (owner Dec 10)
  test("boundary minutes", () => {
    assert.equal(shiftDateFor(pkt("2026-12-10T06:59:00")), "2026-12-10"); // gap -> upcoming
    assert.equal(shiftDateFor(pkt("2026-12-10T07:00:00")), "2026-12-10"); // shift starts
    assert.equal(shiftDateFor(pkt("2026-12-11T02:59:00")), "2026-12-10"); // after midnight, same shift
    assert.equal(shiftDateFor(pkt("2026-12-11T03:00:00")), "2026-12-11"); // gap -> upcoming shift
  });
  test("midnight and late evening", () => {
    assert.equal(shiftDateFor(pkt("2026-12-11T00:30:00")), "2026-12-10");
    assert.equal(shiftDateFor(pkt("2026-12-10T23:30:00")), "2026-12-10");
    assert.equal(shiftDateFor(pkt("2026-12-10T01:30:00")), "2026-12-09");
    assert.equal(shiftDateFor(pkt("2026-12-10T05:00:00")), "2026-12-10");
    assert.equal(shiftDateFor(pkt("2026-12-10T07:30:00")), "2026-12-10");
  });
  test("custom settings change attribution", () => {
    const s = { shift_start_time: "09:00", shift_end_time: "05:00" };
    assert.equal(shiftDateFor(pkt("2026-12-11T04:30:00"), s), "2026-12-10");
    assert.equal(shiftDateFor(pkt("2026-12-11T05:30:00"), s), "2026-12-11");
    assert.equal(currentShiftDate(pkt("2026-12-10T22:30:00")), "2026-12-10");
  });

// shift ranges and presets
  test("shiftRange is 07:00 to next 03:00", () => {
    const r = shiftRange("2026-12-10");
    assert.equal(r.start.toISOString(), "2026-12-10T02:00:00.000Z");
    assert.equal(r.end.toISOString(), "2026-12-10T22:00:00.000Z");
  });
  test("bucket is contiguous [03:00, next 03:00)", () => {
    const a = shiftBucketRange("2026-12-10");
    const b = shiftBucketRange("2026-12-11");
    assert.equal(a.start.toISOString(), "2026-12-09T22:00:00.000Z");
    assert.equal(a.end.getTime(), b.start.getTime());
  });
  test("presets use shift date at 01:30 AM", () => {
    const now = pkt("2026-12-11T01:30:00"); // shift of Dec 10 (Thursday)
    assert.deepEqual(shiftPresetRange("today", now), { from: "2026-12-10", to: "2026-12-10" });
    assert.deepEqual(shiftPresetRange("yesterday", now), { from: "2026-12-09", to: "2026-12-09" });
    assert.deepEqual(shiftPresetRange("thisWeek", now), { from: "2026-12-07", to: "2026-12-10" });
    assert.deepEqual(shiftPresetRange("thisMonth", now), { from: "2026-12-01", to: "2026-12-10" });
  });

// settings resolve/parse + SQL
  test("defaults 07:00-03:00, invalid falls back", () => {
    assert.deepEqual(resolveShiftSettings(null), { shift_start_time: "07:00", shift_end_time: "03:00" });
    assert.deepEqual(resolveShiftSettings({ retail_shift_start_time: "bad" }), {
      shift_start_time: "07:00",
      shift_end_time: "03:00",
    });
    assert.deepEqual(parseShiftPatch({ shiftStartTime: "08:00" }), { patch: { shift_start_time: "08:00" } });
    assert.equal("error" in parseShiftPatch({ shiftStartTime: "25:00" }), true);
  });
  test("SQL mirrors the helper", () => {
    assert.ok(shiftDateSql("s.created_at").includes("::time < '03:00'::time"));
    assert.ok(shiftDateSql("s.created_at").includes("::date - 1"));
  });
