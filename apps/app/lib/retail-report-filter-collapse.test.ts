import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

// Owner Dec 19, 2026: report filter collapse lagao, fields
// unprofessional, 2nd column fields upar wale se door, over
// spaces — filter design premium, kam space, har report ke
// filter mein collapse. These pins keep that design: whole-panel
// collapse starting collapsed, ONE aligned compact grid, no
// separate Less/More second row, every report filter bar
// default-collapsed.

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const nimbus = read("../app/retail/components/NimbusReportFilter.tsx");
const premium = read("../app/retail/components/PremiumFilterBar.tsx");
const globals = read("../app/globals.css");
const reportsApp = read("../app/retail/reports/ReportsApp.tsx");
const reportSections = read("../app/retail/components/ReportSections.tsx");
const builder = read("../app/retail/components/CustomReportBuilder.tsx");
const counterSession = read(
  "../app/retail/reports/CounterSessionReportSection.tsx",
);

test("report filter panel starts collapsed, header actions stay visible", () => {
  assert.match(nimbus, /useState\(true\)/);
  assert.match(nimbus, /aria-expanded=\{!collapsed\}/);
  assert.match(nimbus, /Tap to open/);
  // DOWNLOAD / GENERATE live in the header, outside the collapsed body.
  const header = nimbus.slice(0, nimbus.indexOf("{!collapsed && ("));
  assert.match(header, /DOWNLOAD/);
  assert.match(header, /GENERATE REPORT/);
  // Active-filter chips render even while collapsed.
  assert.match(nimbus, /Filtered by:/);
});

test("no separate Less/More second row — one aligned grid", () => {
  assert.doesNotMatch(nimbus, /Less Option|More Options|showMore/);
  assert.equal(nimbus.match(/filterGridCls/g)?.length, 2); // import + one grid
  assert.match(premium, /gap-x-2\.5 gap-y-2/);
});

test("filter fields are one compact premium height", () => {
  assert.match(premium, /export const filterFieldCls =\s*\n?\s*"mt-1 h-9 /);
  assert.match(premium, /export const filterGhostBtnCls =\s*\n?\s*"inline-flex h-9 /);
  // Extra fields passed in with the shared input class compact too.
  assert.match(
    globals,
    /\.retail-shell \.premium-filter \.field-inset \{\s*\n\s*min-height: 36px;/,
  );
  assert.match(nimbus, /className="premium-filter /);
  assert.match(premium, /className="premium-filter /);
});

test("every report filter bar starts collapsed", () => {
  for (const [name, src] of [
    ["ReportsApp", reportsApp],
    ["ReportSections", reportSections],
    ["CounterSessionReportSection", counterSession],
  ] as const) {
    const bars = src.match(/<PremiumFilterBar\b[^>]*>/g) ?? [];
    assert.ok(bars.length > 0, `${name} has filter bars`);
    for (const bar of bars) {
      assert.match(bar, /defaultCollapsed/, `${name}: ${bar}`);
    }
  }
  // Report Builder: the Filters step collapses; the Report type
  // step is the primary choice and stays open.
  assert.match(builder, /<PremiumFilterBar defaultCollapsed\s*\n\s*title="2 · Filters"/);
  assert.match(builder, /<PremiumFilterBar\s*\n\s*title="1 · Report type"/);
});

test("filter wording stays simple English", () => {
  for (const src of [nimbus, premium]) {
    assert.doesNotMatch(src, /\b(karo|kijiye|wala|wali|nahi|hai|chahye)\b/i);
  }
});
