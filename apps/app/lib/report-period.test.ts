// Unit tests for the Reports URL period params (audit fix,
// Oct 2026 — §06 I-5): ?from=/?to= are honoured as the page's
// initial period when they are real YYYY-MM-DD dates, and fall
// back per-field to the blank default when they are not.
// Run: node --test lib/report-period.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { initialReportPeriod, validReportDate } from "./report-period.ts";

test("valid dates pass through untouched", () => {
  assert.equal(validReportDate("2019-01-01"), "2019-01-01");
  assert.equal(validReportDate("2026-10-21"), "2026-10-21");
  assert.equal(validReportDate("2024-02-29"), "2024-02-29"); // leap day is real
});

test("misshapen or impossible dates fall back to blank", () => {
  for (const bad of [
    "2019-02-30", // not a real date
    "2023-02-29", // not a leap year
    "2019-13-01", // month 13
    "2019-00-10",
    "2019-1-1", // not zero-padded
    "01/01/2019",
    "20190101",
    "garbage",
    "",
    " 2019-01-01",
  ]) {
    assert.equal(validReportDate(bad), "", bad);
  }
  assert.equal(validReportDate(null), "");
  assert.equal(validReportDate(undefined), "");
});

test("the pair: both params honoured (the audit's 2019 link)", () => {
  assert.deepEqual(initialReportPeriod("?from=2019-01-01&to=2019-01-31"), {
    from: "2019-01-01",
    to: "2019-01-31",
  });
  assert.deepEqual(initialReportPeriod("from=2026-10-01&to=2026-10-21"), {
    from: "2026-10-01",
    to: "2026-10-21",
  });
  assert.deepEqual(
    initialReportPeriod(new URLSearchParams("from=2026-10-01&to=2026-10-21")),
    { from: "2026-10-01", to: "2026-10-21" },
  );
});

test("each side falls back independently; absent params stay blank", () => {
  assert.deepEqual(initialReportPeriod("?from=garbage&to=2026-10-21"), {
    from: "",
    to: "2026-10-21",
  });
  assert.deepEqual(initialReportPeriod("?from=2026-10-01"), {
    from: "2026-10-01",
    to: "",
  });
  assert.deepEqual(initialReportPeriod(""), { from: "", to: "" });
  assert.deepEqual(initialReportPeriod("?branch=main"), { from: "", to: "" });
});
