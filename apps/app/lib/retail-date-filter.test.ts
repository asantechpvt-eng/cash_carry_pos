import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseDateRange, presetRange, matchPreset, dateRangeLabel, inDateRange,
} from "./retail-date-filter.ts";

const TODAY = "2026-12-17";

test("presets exact: today/yesterday/last7/thisMonth", () => {
  assert.deepEqual(presetRange("today", TODAY), { from: "2026-12-17", to: "2026-12-17" });
  assert.deepEqual(presetRange("yesterday", TODAY), { from: "2026-12-16", to: "2026-12-16" });
  assert.deepEqual(presetRange("last7", TODAY), { from: "2026-12-11", to: "2026-12-17" });
  assert.deepEqual(presetRange("thisMonth", TODAY), { from: "2026-12-01", to: "2026-12-17" });
  // month/year boundary yesterday
  assert.deepEqual(presetRange("yesterday", "2027-01-01"), { from: "2026-12-31", to: "2026-12-31" });
});

test("parse defaults today, rejects bad/reversed", () => {
  assert.deepEqual(parseDateRange(null, null, TODAY), { range: { from: TODAY, to: TODAY } });
  assert.deepEqual(parseDateRange("2026-12-01", "2026-12-10", TODAY), { range: { from: "2026-12-01", to: "2026-12-10" } });
  assert.ok("error" in parseDateRange("2026-13-01", TODAY, TODAY));
  assert.ok("error" in parseDateRange("17-12-2026", TODAY, TODAY));
  assert.ok("error" in parseDateRange("2026-12-10", "2026-12-01", TODAY));
});

test("match + label + inclusive range", () => {
  assert.equal(matchPreset({ from: TODAY, to: TODAY }, TODAY), "today");
  assert.equal(matchPreset({ from: "2026-12-16", to: "2026-12-16" }, TODAY), "yesterday");
  assert.equal(matchPreset({ from: "2026-12-02", to: "2026-12-09" }, TODAY), "custom");
  assert.equal(dateRangeLabel({ from: "2026-12-16", to: "2026-12-16" }, TODAY), "Yesterday · 2026-12-16");
  assert.equal(inDateRange("2026-12-11", { from: "2026-12-11", to: "2026-12-17" }), true);
  assert.equal(inDateRange("2026-12-17", { from: "2026-12-11", to: "2026-12-17" }), true);
  assert.equal(inDateRange("2026-12-10", { from: "2026-12-11", to: "2026-12-17" }), false);
});
