import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyBuilderExportOptions,
  parseBuilderExportOptions,
} from "./retail-builder-export.ts";
import type { ExportTable } from "./retail-export.ts";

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
