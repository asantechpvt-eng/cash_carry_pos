import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  applyBuilderExportOptions,
  parseBuilderExportOptions,
} from "./retail-builder-export.ts";
import {
  allItemsExportTable,
  type ExportTable,
} from "./retail-export.ts";

const table: ExportTable = {
  title: "Expenses",
  subtitle: "A long description paragraph that must not print.",
  columns: [
    { key: "expense_date", header: "Date" },
    { key: "category_name", header: "Category" },
    { key: "amount_paisa", header: "Amount (Rs)", format: "money" },
    { key: "note", header: "Note" },
  ],
  rows: [
    ["2026-12-01", "Rent", 500000, "shop"],
    ["2026-12-02", "Utilities", 120000, "bijli"],
    ["2026-12-03", "Rent", 50000, "godown"],
  ],
  totals: ["Total", "", 670000, ""],
};

test("drops the description subtitle, keeps title/filter line only", () => {
  const out = applyBuilderExportOptions(table, {
    title: "Expenses by Category",
    subtitle: "From 2026-12-01 to 2026-12-31",
  });
  assert.equal(out.title, "Expenses by Category");
  assert.equal(out.subtitle, "From 2026-12-01 to 2026-12-31");
  assert.equal(applyBuilderExportOptions(table, {}).subtitle, undefined);
});

test("groups by category with exact sums and totals", () => {
  const out = applyBuilderExportOptions(table, { groupBy: "category_name" });
  assert.deepEqual(
    out.columns.map((c) => c.key),
    ["category_name", "row_count", "amount_paisa"],
  );
  assert.deepEqual(out.rows, [
    ["Rent", 2, 550000],
    ["Utilities", 1, 120000],
  ]);
  assert.deepEqual(out.totals, ["Total", 3, 670000]);
});

test("honours ticked columns and sort", () => {
  const out = applyBuilderExportOptions(table, {
    cols: ["category_name", "amount_paisa"],
    sortBy: "amount_paisa",
    sortDir: "desc",
  });
  assert.deepEqual(
    out.columns.map((c) => c.key),
    ["category_name", "amount_paisa"],
  );
  assert.deepEqual(out.rows[0], ["Rent", 500000]);
  assert.deepEqual(out.totals, ["", 670000]);
});

test("search narrows rows and recomputes totals to tie", () => {
  const out = applyBuilderExportOptions(table, { search: "rent" });
  assert.equal(out.rows.length, 2);
  assert.equal(out.totals?.[2], 550000);
});

test("parses bounded params", () => {
  const opts = parseBuilderExportOptions(
    new URLSearchParams("cols=a,b&group_by=category_name&sort_dir=desc"),
  );
  assert.deepEqual(opts.cols, ["a", "b"]);
  assert.equal(opts.groupBy, "category_name");
  assert.equal(opts.sortDir, "desc");
});

// (Owner Dec 30, 2026) All Items Profit/Loss optional column:
// the export table carries it, and the builder's ticked-columns
// list alone decides whether the file has it — off, the file is
// exactly the report as it was; on, the figure rides along.
const allItemsTable = () =>
  allItemsExportTable([
    {
      sku: "SKU-1", barcode: null, name: "Rice", department_name: null,
      supplier_name: null, base_unit: "piece", cost_paisa: 10000,
      average_cost_paisa: 10000, retail_price_paisa: 14500,
      wholesale_price_paisa: null, total_qty: 10,
      stock_value_paisa: 100000, profit_loss_paisa: 45000,
      status: "In stock",
    },
    {
      sku: "SKU-2", barcode: null, name: "Loss Item", department_name: null,
      supplier_name: null, base_unit: "piece", cost_paisa: 7000,
      average_cost_paisa: 7000, retail_price_paisa: 5000,
      wholesale_price_paisa: null, total_qty: 10,
      stock_value_paisa: 70000, profit_loss_paisa: -20000,
      status: "In stock",
    },
  ]);
const BUILDER_COLS_OFF = [
  "sku", "name", "department_name", "supplier_name", "base_unit",
  "cost_paisa", "average_cost_paisa", "retail_price_paisa",
  "total_qty", "stock_value_paisa", "status",
];

test("All Items Profit/Loss OFF: download has no trace of the column", () => {
  const out = applyBuilderExportOptions(allItemsTable(), {
    cols: BUILDER_COLS_OFF,
  });
  assert.ok(!out.columns.some((c) => c.key === "profit_loss_paisa"));
  assert.deepEqual(
    out.columns.map((c) => c.key),
    BUILDER_COLS_OFF,
  );
  assert.ok(out.rows.every((r) => r.length === BUILDER_COLS_OFF.length));
});

test("All Items Profit/Loss ON: figure rides the download, loss as minus", () => {
  const out = applyBuilderExportOptions(allItemsTable(), {
    cols: [...BUILDER_COLS_OFF.slice(0, 10), "profit_loss_paisa", "status"],
  });
  const idx = out.columns.findIndex((c) => c.key === "profit_loss_paisa");
  assert.ok(idx > 0);
  assert.equal(out.columns[idx].header, "Profit/Loss (Rs)");
  assert.equal(out.rows[0][idx], 45000);
  assert.equal(out.rows[1][idx], -20000);
  // It sits right after Stock Value, like the screen.
  assert.equal(out.columns[idx - 1].key, "stock_value_paisa");
});

test("C-01 source pin: by-day Profit/Margin/Loss columns are opt-in end to end", () => {
  const section = readFileSync(
    new URL("../app/retail/reports/ReportsApp.tsx", import.meta.url),
    "utf8",
  );
  // Default off, chips in the day view, figures requested only
  // when a column is on, and the download query follows.
  assert.ok(section.includes("useState({ profit: false, margin: false, loss: false })"));
  assert.ok(section.includes('if (profitOn && reportType === "day") query.set("profit", "1")'));
  assert.ok(section.includes("profit_cols="));
  const salesRoute = readFileSync(
    new URL("../app/api/retail/reports/sales/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(salesRoute.includes("fetchDailyProductProfit"));
  assert.ok(salesRoute.includes('requirePermission(session, "profit_view")'));
  const exportRoute = readFileSync(
    new URL("../app/api/retail/exports/[kind]/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(exportRoute.includes('url.searchParams.get("profit_cols")'));
  assert.ok(exportRoute.includes("fetchDailyProductProfit"));
});

test("builder source pin: Profit/Loss is an optional, default-off column", () => {
  const src = readFileSync(
    new URL("../app/retail/components/CustomReportBuilder.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    src.includes('{ key: "profit_loss_paisa", label: "Profit/Loss", numeric: true, money: true, optional: true }'),
  );
  assert.ok(src.includes("dataset.columns.filter((c) => !c.optional)"));
});
