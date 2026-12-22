// Unit tests for the Xona-measured retail type scale + shell geometry
// (Xona clone, Nov 2026; extended to the whole retail family —
// retail, bakery, department_store — Nov 2026, owner rule 10 Nov
// 2026: the bakery sidebar must look and behave exactly like
// retail's). These pin the retail-family-scoped rules by reading
// the source files — the scale lives in plain CSS (globals.css) and in
// marker classes on the shared components, so string assertions are
// the honest check here (same style as lib/shell-layout.test.ts).
// Run: node --test lib/retail-xona-scale.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const css = read("../app/globals.css");
const ui = read("../app/components/ui.tsx");
const shell = read("../app/components/AppShell.tsx");
const counter = read("../app/retail/counter/CounterApp.tsx");
const stock = read("../app/retail/stock/StockApp.tsx");
const catalog = read("../app/retail/products/ProductsCatalog.tsx");

test("retail type scale lives under .retail-shell and matches Xona's measurements", () => {
  // Page headings ≈28px, section headings ≈20px, KPI numbers ≈22px bold.
  assert.match(css, /\.retail-shell \.page-header h1 \{\n  font-size: 28px;/);
  assert.match(css, /\.retail-shell \.panel-sheen h2 \{\n  font-size: 20px;/);
  assert.match(css, /\.retail-shell \.stat-value \{\n  font-size: 22px;/);
  // Field labels ≈13px semibold, inputs ~48px tall / 14px text.
  assert.match(css, /\.retail-shell \.ui-field \{\n  font-size: 13px;\n  font-weight: 600;/);
  assert.match(css, /\.retail-shell \.field-inset \{\n  min-height: 48px;/);
  // Primary buttons 48px tall, 14px text; sidebar nav 13.5px
  // (was ≈15px — the owner's Dec 1 small-font rule superseded it
  // with the premium sidebar).
  assert.match(css, /\.retail-shell \.btn-primary \{\n  min-height: 48px;\n  font-size: 14px;/);
  assert.match(css, /\.retail-shell \.shell-navlink \{\n  \/\* Small-font rule \(owner, Dec 1\): 15px read big next to the\n     premium compact sidebar — 13\.5px now\. \*\/\n  font-size: 13\.5px;/);
});

test("retail shell geometry is Xona's: 255px sidebar, 75px rail, 30px gutter", () => {
  assert.match(css, /\.retail-shell \.shell-sidebar \{\n    width: 255px;/);
  assert.match(css, /\.retail-shell \.shell-main \{\n    padding-left: 255px;/);
  assert.match(
    css,
    /html\[data-sidebar="collapsed"\] \.retail-shell \.shell-sidebar \{\n    width: 75px;/,
  );
  assert.match(
    css,
    /html\[data-sidebar="collapsed"\] \.retail-shell \.shell-main \{\n    padding-left: 75px;/,
  );
  assert.match(css, /padding-left: 30px;\n    padding-right: 30px;/);
});

test("the scale is retail-family-gated: markers exist and no bare (ungated) rule sets them", () => {
  // Markers on the shared components.
  assert.ok(ui.includes('className="page-header mb-6"'));
  assert.ok(ui.includes("stat-value font-display"));
  assert.ok(ui.includes('className="ui-field block text-sm font-medium text-ink2"'));
  assert.ok(ui.includes('"btn-primary rounded-xl bg-grad-primary'));
  // The shell adds the gate only for retail-family tenants
  // (retail, bakery, department_store — bakery included Nov 2026,
  // owner rule 10 Nov 2026: the bakery sidebar must look and
  // behave exactly like retail's). The old retail-only gate must
  // be gone: a bakery tenant carrying the default 248px/68px
  // sidebar would still not match retail's 255px/75px.
  assert.ok(
    shell.includes(
      'isRetailFamilyBusinessType(me?.businessType) ? " retail-shell" : ""',
    ),
  );
  assert.ok(
    !shell.includes('me?.businessType === "retail" ? " retail-shell"'),
    "the old retail-only retail-shell gate must be gone",
  );
  // No unscoped rule may set these sizes (a bare ".page-header h1"
  // or ".stat-value {" without the .retail-shell prefix would leak
  // the Xona scale onto restaurant/Desi screens).
  for (const line of css.split("\n")) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith(".page-header h1 {") ||
      trimmed.startsWith(".panel-sheen h2 {") ||
      trimmed.startsWith(".stat-value {") ||
      trimmed.startsWith(".ui-field {") ||
      trimmed.startsWith(".btn-primary {")
    ) {
      assert.fail(`ungated retail-scale rule leaked: ${trimmed}`);
    }
  }
});

test("counter matches Xona's split + date chip; stock exports all three formats", () => {
  // Bill rail 420px at xl (Dec 3: wider side cart by default,
  // owner order — was 400px at xl, Xona ≈395px); date beside
  // LIVE SALE.
  assert.ok(counter.includes("xl:w-[420px]"));
  // Date chip must be the Karachi business day, not UTC: the old
  // `new Date().toISOString().slice(0, 10)` showed 13 Nov while
  // Karachi was already 14 Nov (Classic fix, Nov 14). (Dec 22,
  // 2026, owner order: the static date chip became the live
  // TillClock — still Karachi time, pinned in
  // retail-till-clock.test.ts.)
  assert.ok(counter.includes("<TillClock"));
  assert.ok(!counter.includes("new Date().toISOString().slice(0, 10)"));
  // Stock page offers the same CSV/PDF/Excel trio as Reports.
  assert.ok(stock.includes("/api/retail/exports/stock?format=csv"));
  assert.ok(stock.includes("/api/retail/exports/stock?format=pdf"));
  assert.ok(stock.includes("/api/retail/exports/stock?format=xlsx"));
  // Product form: barcode Generate, category suggestions, low-stock field.
  assert.ok(catalog.includes("generateBarcode12()"));
  assert.ok(catalog.includes('list="retail-category-options"'));
  assert.ok(catalog.includes('id="retail-category-options"'));
  assert.ok(catalog.includes('label="Minimum"'));
});
