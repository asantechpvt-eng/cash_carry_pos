import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Owner Dec 26, 2026: "shift close wala page bht scroll krna prta h
// or kuch smj ni ati owner ko yaha kya krna kya ni — please is page
// ko redesign kro." Pin the redesign contract on DayCloseApp:
//   1) Two views only — "Close Shift — 3 steps" (default) and
//      "Day Details (tables)".
//   2) Close view = ONE screen grid: Today's Summary (compact) on
//      the left, Session card + steps card on the right.
//   3) Every long section (Cash Drawer Note, cash movements, Z
//      report, per-branch/per-counter/per-cashier tables, Sales)
//      renders ONLY in the details view — never in the close view.
//   4) The page summary uses EasySummary compact (the same figures
//      as the popup), no formula/endpoint change.
const src = readFileSync(
  new URL("../app/retail/day-close/DayCloseApp.tsx", import.meta.url),
  "utf8",
);

test("shift close page has exactly two views, close is default", () => {
  assert.match(src, /useState<"close" \| "details">\("close"\)/);
  assert.match(src, /Close Shift — 3 steps/);
  assert.match(src, /Day Details \(tables\)/);
});

test("close view is a one-screen grid: summary left, session + steps right", () => {
  const closeBlock = src.slice(
    src.indexOf('{view === "close" && data && c && ('),
    src.indexOf('{view === "details" && data && c && ('),
  );
  assert.match(closeBlock, /lg:grid-cols-5/);
  assert.match(closeBlock, /<EasySummary bucket=\{c\} easy=\{data\.easy\} compact \/>/);
  assert.match(closeBlock, /<SessionCard/);
  assert.match(closeBlock, /<DayCloseSteps/);
  // No long section may leak into the close view.
  for (const long of [
    "CashDrawerNote",
    "CashMovementsCard",
    "ZReportButton",
    "Per-Cashier Summary",
    'title="Sales"',
  ]) {
    assert.ok(!closeBlock.includes(long), `${long} must not render in the close view`);
  }
});

test("long sections render only in the details view", () => {
  const detailsStart = src.indexOf('view === "details"');
  const details = src.slice(detailsStart);
  for (const long of [
    "CashDrawerNote",
    "CashMovementsCard",
    "ZReportButton",
    "Per-Cashier Summary",
    'title="Sales"',
    "DepartmentStockIssuedToday",
  ]) {
    assert.ok(details.includes(long), `${long} must render in the details view`);
  }
  // The detail tables block itself is gated on the details view.
  assert.match(src, /\{view === "details" && data && c && \(/);
});

test("header subtitle states the 3 steps plainly", () => {
  assert.match(
    src,
    /3 easy steps: 1\) Count the cash in the drawer\. 2\) Write it in the box\. 3\) Press Shift Close\./,
  );
});
