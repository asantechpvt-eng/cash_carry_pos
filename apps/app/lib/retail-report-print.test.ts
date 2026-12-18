// Unit tests for the retail report print helpers
// (lib/retail-report-print.ts): the print header's period line is
// built from the section's own date/month input values at print
// time, so these pins are what every one of the 30 reports'
// printed period rests on.
// Run: node --test lib/retail-report-print.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatReportPrintDate,
  formatReportPrintMonth,
  reportPrintGeneratedAt,
  reportPrintPeriod,
} from "./retail-report-print.ts";
import { allReports } from "./retail-reports-hub.ts";

test("formatReportPrintDate: real dates print as '3 Dec 2026'", () => {
  assert.equal(formatReportPrintDate("2026-12-03"), "3 Dec 2026");
  assert.equal(formatReportPrintDate("2026-01-31"), "31 Jan 2026");
  assert.equal(formatReportPrintDate("2024-02-29"), "29 Feb 2024"); // leap day
  assert.equal(formatReportPrintDate(" 2026-12-03 "), "3 Dec 2026");
});

test("formatReportPrintDate: impossible or malformed values are null", () => {
  assert.equal(formatReportPrintDate("2026-02-31"), null);
  assert.equal(formatReportPrintDate("2023-02-29"), null); // not a leap year
  assert.equal(formatReportPrintDate("2026-13-01"), null);
  assert.equal(formatReportPrintDate("2026-00-10"), null);
  assert.equal(formatReportPrintDate("03-12-2026"), null);
  assert.equal(formatReportPrintDate(""), null);
  assert.equal(formatReportPrintDate("garbage"), null);
});

test("formatReportPrintMonth: '2026-12' -> 'December 2026'", () => {
  assert.equal(formatReportPrintMonth("2026-12"), "December 2026");
  assert.equal(formatReportPrintMonth("2026-01"), "January 2026");
  assert.equal(formatReportPrintMonth("2026-13"), null);
  assert.equal(formatReportPrintMonth("2026-00"), null);
  assert.equal(formatReportPrintMonth("2026-12-03"), null);
  assert.equal(formatReportPrintMonth(""), null);
});

test("reportPrintPeriod: a month input wins over dates", () => {
  assert.equal(
    reportPrintPeriod({ dates: ["2026-12-01", "2026-12-31"], month: "2026-11" }),
    "November 2026",
  );
});

test("reportPrintPeriod: two dates -> From … to …", () => {
  assert.equal(
    reportPrintPeriod({ dates: ["2026-12-01", "2026-12-31"], month: null }),
    "From 1 Dec 2026 to 31 Dec 2026",
  );
  // Extra date inputs (a section with more than a From/To pair)
  // still print first-to-last, in on-screen order.
  assert.equal(
    reportPrintPeriod({ dates: ["2026-11-01", "2026-11-15", "2026-11-30"], month: null }),
    "From 1 Nov 2026 to 30 Nov 2026",
  );
});

test("reportPrintPeriod: one date -> As of …", () => {
  assert.equal(
    reportPrintPeriod({ dates: ["2026-12-03"], month: null }),
    "As of 3 Dec 2026",
  );
});

test("reportPrintPeriod: unusable inputs are skipped, never invented", () => {
  assert.equal(reportPrintPeriod({ dates: [], month: null }), null);
  assert.equal(reportPrintPeriod({ dates: ["", ""], month: "" }), null);
  assert.equal(reportPrintPeriod({ dates: ["garbage"], month: null }), null);
  // One valid date among blanks still prints.
  assert.equal(
    reportPrintPeriod({ dates: ["", "2026-12-03"], month: null }),
    "As of 3 Dec 2026",
  );
  // A bad month falls back to the dates.
  assert.equal(
    reportPrintPeriod({ dates: ["2026-12-01", "2026-12-31"], month: "2026-13" }),
    "From 1 Dec 2026 to 31 Dec 2026",
  );
});

test("reportPrintGeneratedAt: 'Printed 3 Dec 2026, 4:12 pm' shape", () => {
  const now = new Date(2026, 11, 3, 16, 12, 0); // local time
  assert.equal(reportPrintGeneratedAt(now), "Printed 3 Dec 2026, 4:12 pm");
  const midnight = new Date(2026, 0, 5, 0, 5, 0);
  assert.equal(reportPrintGeneratedAt(midnight), "Printed 5 Jan 2026, 12:05 am");
  const noon = new Date(2026, 5, 15, 12, 0, 0);
  assert.equal(reportPrintGeneratedAt(noon), "Printed 15 Jun 2026, 12:00 pm");
});

test("print header title source: every hub report carries a printable title", () => {
  // The print header prints the hub catalog title verbatim
  // (Candela's exact wording); a report without one would print
  // a blank header, so pin the source here too.
  for (const r of allReports()) {
    assert.ok(r.title.trim().length > 0, `${r.id} has no title for the print header`);
  }
  // Premium filters train (owner Dec 7, 2026): 31 + 9 new — Custom
  // Reports, Account Ledger, Supplier Ledgers, Store Wise Sale
  // Summary, Inventory Average Cost, Inventory Snapshot, Cut Size,
  // Inventory Ageing (Purchase Based), Inventory Ageing (Sale Based).
  // Audit Stock train (owner Dec 8, 2026): +1 — Audit Stock Report.
  // Price change history train (owner Dec 8, 2026): +1 — Price
  // Change History (B).
  // Branch transfers train (owner Dec 8, 2026): +1 — Branch
  // Transfers Report.
  // Bill Wise Gross Profit (owner Dec 9, 2026): +1 — Bill Wise
  // Gross Profit.
  // Deleted/Edited Bill Audit (owner Dec 9, 2026): +1 — Deleted /
  // Edited Bill Audit (B).
  // ACC Account Report (owner Dec 10, 2026): +1 — ACC Account
  // Report.
  // Purchase Return Report (owner Dec 13, 2026): +1 — Purchase
  // Return Report.
  // Counter Session Report (owner Dec 19, 2026): +1 — har counter
  // ka hisaab har session ke hisaab se alag.
  assert.equal(allReports().length, 51, "the hub catalog holds 51 reports");
});
