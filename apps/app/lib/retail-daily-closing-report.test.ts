// Daily Closing Report (owner Dec 31, 2026): EVERY closing —
// manual or auto, shift close or day close — one row each with
// date, counter, opened by, closed by (name or Auto), the
// Manual / Auto marker, opening, sale, expected, counted,
// variance and closing time. Screen, CSV and Excel carry the
// same figures (one table builder behind all three).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildDailyClosingExcelRows,
  buildDailyClosingReportCsv,
  buildDailyClosingRows,
  dailyClosingTotals,
  type DailyClosingInputRow,
} from "./retail-daily-closing-report.ts";

const base = (
  p: Partial<DailyClosingInputRow>,
): DailyClosingInputRow => ({
  id: "c1",
  business_date: "2026-12-30",
  branch_id: "b1",
  branch_name: "Branch 1",
  counter_no: 1,
  opened_by_name: "Counter 1",
  counted_by_name: "Counter 1",
  opened_at: "2026-12-30T02:00:00Z",
  closed_at: "2026-12-30T20:00:00Z",
  opening_float_paisa: 500000,
  sale_paisa: 300000,
  expected_paisa: 790000,
  counted_paisa: 789000,
  variance_paisa: -1000,
  auto_closed: false,
  day_auto_closed: false,
  ...p,
});

// Manual shift close: Counter 1 counted Rs 7,890 against
// expected Rs 7,900 — variance −Rs 10, closed by the cashier.
const manualShift = base({});
// Auto shift close: Counter 2's forgotten shift, counted =
// expected by construction, closed by Auto.
const autoShift = base({
  id: "c2",
  counter_no: 2,
  opened_by_name: "Counter 2",
  counted_by_name: "Waqas",
  opening_float_paisa: 100000,
  sale_paisa: 237000,
  expected_paisa: 337000,
  counted_paisa: 337000,
  variance_paisa: 0,
  auto_closed: true,
});
// Auto DAY close: the pending-day sweep's row for Counter 1 on
// the next day — kind Day Close, closed by Auto.
const autoDay = base({
  id: "c3",
  business_date: "2026-12-31",
  counted_by_name: "Waqas",
  opening_float_paisa: 0,
  sale_paisa: 150000,
  expected_paisa: 150000,
  counted_paisa: 150000,
  variance_paisa: 0,
  auto_closed: true,
  day_auto_closed: true,
});
// An open (uncounted) session is not a closing — never a row.
const openRow = base({ id: "c4", counted_paisa: null, variance_paisa: null });

test("(c) report mein manual aur auto dono rows sahi figures ke sath aati hain", () => {
  const rows = buildDailyClosingRows([autoDay, openRow, autoShift, manualShift]);
  assert.equal(rows.length, 3);
  // Oldest day first, then closing time.
  assert.deepEqual(rows.map((r) => r.id), ["c1", "c2", "c3"]);

  const [m, a, d] = rows;
  assert.equal(m.kind, "Shift Close");
  assert.equal(m.close_method, "Manual");
  assert.equal(m.closed_by_label, "Counter 1");
  assert.equal(m.opening_float_paisa, 500000);
  assert.equal(m.sale_paisa, 300000);
  assert.equal(m.expected_paisa, 790000);
  assert.equal(m.counted_paisa, 789000);
  assert.equal(m.variance_paisa, -1000);

  assert.equal(a.kind, "Shift Close");
  assert.equal(a.close_method, "Auto");
  assert.equal(a.closed_by_label, "Auto");
  assert.equal(a.counted_paisa, a.expected_paisa);

  assert.equal(d.kind, "Day Close");
  assert.equal(d.close_method, "Auto");
  assert.equal(d.closed_by_label, "Auto");
  assert.equal(d.expected_paisa, 150000);
  assert.equal(d.counted_paisa, 150000);
});

test("totals exact — manual/auto counts aur paisa sums visible rows ke", () => {
  const rows = buildDailyClosingRows([manualShift, autoShift, autoDay]);
  const t = dailyClosingTotals(rows);
  assert.equal(t.closings, 3);
  assert.equal(t.manual, 1);
  assert.equal(t.auto, 2);
  assert.equal(t.opening_float_paisa, 600000);
  assert.equal(t.sale_paisa, 687000);
  assert.equal(t.expected_paisa, 1277000);
  assert.equal(t.counted_paisa, 1276000);
  assert.equal(t.variance_paisa, -1000);
});

test("CSV aur Excel screen wali hi rows/figures — Manual/Auto marker dono mein", () => {
  const rows = buildDailyClosingRows([manualShift, autoShift, autoDay]);
  const csv = buildDailyClosingReportCsv(rows);
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 5); // header + 3 rows + total
  assert.match(lines[0], /Date,Branch,Counter,Kind,Opened By,Closed By,Close Method,Opening,Sale,Expected,Counted,Variance,Closed At/);
  assert.match(lines[1], /Shift Close,Counter 1,Counter 1,Manual,5000\.00,3000\.00,7900\.00,7890\.00,-10\.00/);
  assert.match(lines[2], /Shift Close,Counter 2,Auto,Auto,1000\.00,2370\.00,3370\.00,3370\.00,0\.00/);
  assert.match(lines[3], /Day Close,Counter 1,Auto,Auto,0\.00,1500\.00,1500\.00,1500\.00,0\.00/);
  assert.match(lines[4], /^Total,,"3 closings \(1 Manual, 2 Auto\)"/);

  const excel = buildDailyClosingExcelRows(rows);
  assert.equal(excel.length, 5);
  assert.deepEqual(excel[0], [...lines[0].split(",")]);
  // Excel money cells are numeric rupees with the SAME values.
  assert.equal(excel[1][7], 5000);
  assert.equal(excel[1][10], 7890);
  assert.equal(excel[1][11], -10);
  assert.equal(excel[2][6], "Auto");
  assert.equal(excel[3][3], "Day Close");
  assert.equal(excel[4][10], 12760);
});

test("(live-drive fix) store session-window bucketing use karta hai — day-wide SUM wapas nahi aa sakta", () => {
  const store = readFileSync(
    new URL("./retail-daily-closing-report-store.ts", import.meta.url),
    "utf8",
  );
  // The bug: a LATERAL that summed the WHOLE day's sales onto
  // every closing row of the counter (470 + 470 = 940). The
  // store must bucket by session window, Counter History's way.
  assert.doesNotMatch(store, /SUM\(s2\.total_paisa\)/);
  assert.match(store, /counterHistorySaleBuckets/);
  assert.match(store, /session:\$\{row\.id\}/);
});

test("(live-drive shape) do closings, ek din — totals asal day sale ke barabar", () => {
  // Owner's live shape: one counter, two sessions in one day,
  // 3 bills, day net sale Rs 470 — session sales 385 and 85.
  const s1 = base({ id: "s1", sale_paisa: 38500 });
  const s2 = base({
    id: "s2",
    opened_at: "2026-12-30T08:05:00Z",
    closed_at: "2026-12-30T23:00:00Z",
    opening_float_paisa: 38500,
    sale_paisa: 8500,
  });
  const t = dailyClosingTotals(buildDailyClosingRows([s1, s2]));
  assert.equal(t.sale_paisa, 47000);
});

test("hub + route + section pins — Daily Closing Report catalog, tick aur screen", () => {
  const hub = readFileSync(
    new URL("./retail-reports-hub.ts", import.meta.url),
    "utf8",
  );
  assert.match(hub, /id: "daily-closing"/);
  assert.match(hub, /title: "Daily Closing Report"/);
  // The permission tick is generated from the hub catalog
  // (report:daily-closing), like every other report.
  const perms = readFileSync(
    new URL("./retail-permissions-core.ts", import.meta.url),
    "utf8",
  );
  assert.match(perms, /allReports\(\)\.map\(/);
  const app = readFileSync(
    new URL("../app/retail/reports/ReportsApp.tsx", import.meta.url),
    "utf8",
  );
  assert.match(app, /"daily-closing": \(\) => <DailyClosingReportSection \/>/);
  const route = readFileSync(
    new URL("../app/api/retail/reports/daily-closing/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(route, /requireReportAccess\(session, "daily-closing"\)/);
  assert.match(route, /fetchDailyClosingRows/);
});
