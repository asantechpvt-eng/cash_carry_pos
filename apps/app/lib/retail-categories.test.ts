// Unit tests for the retail product-categories shaping
// (lib/retail-categories.ts, Xona full-parity Nov 2026).
// Run: node --test lib/retail-categories.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UNCATEGORISED_LABEL,
  aggregateCategories,
  categoryLabel,
  matchesCategory,
  parseCategoryRename,
  parseNewCategoryName,
} from "./retail-categories.ts";

test("aggregateCategories groups by name with counts and stock values", () => {
  const rows = aggregateCategories([
    { category: "Rice", stock_qty: 50, cost_paisa: 250000, retail_price_paisa: 256000 },
    { category: "Rice", stock_qty: 10, cost_paisa: 100000, retail_price_paisa: 120000 },
    { category: "Flour", stock_qty: 0, cost_paisa: 50000, retail_price_paisa: 60000 },
    { category: null, stock_qty: 2, cost_paisa: 10000, retail_price_paisa: 15000 },
    { category: "  ", stock_qty: 1, cost_paisa: 1000, retail_price_paisa: 2000 },
  ]);
  assert.equal(rows.length, 3);
  const rice = rows.find((r) => r.category === "Rice")!;
  assert.equal(rice.product_count, 2);
  assert.equal(rice.stock_qty, 60);
  assert.equal(rice.cost_value_paisa, 50 * 250000 + 10 * 100000);
  assert.equal(rice.retail_value_paisa, 50 * 256000 + 10 * 120000);
  assert.equal(rice.profit_value_paisa, rice.retail_value_paisa - rice.cost_value_paisa);
  const flour = rows.find((r) => r.category === "Flour")!;
  assert.equal(flour.stock_qty, 0);
  assert.equal(flour.cost_value_paisa, 0);
  // Blank/NULL categories merge into the uncategorised row, last.
  const uncat = rows.find((r) => r.category === "")!;
  assert.equal(uncat.label, UNCATEGORISED_LABEL);
  assert.equal(uncat.product_count, 2);
  assert.equal(rows[rows.length - 1].category, "");
});

test("aggregateCategories sorts alphabetically and is empty-safe", () => {
  assert.deepEqual(aggregateCategories([]), []);
  const rows = aggregateCategories([
    { category: "Sugar", stock_qty: 0, cost_paisa: 0, retail_price_paisa: 0 },
    { category: "Atta", stock_qty: 0, cost_paisa: 0, retail_price_paisa: 0 },
  ]);
  assert.deepEqual(
    rows.map((r) => r.category),
    ["Atta", "Sugar"],
  );
});

test("categoryLabel names the uncategorised row", () => {
  assert.equal(categoryLabel(""), UNCATEGORISED_LABEL);
  assert.equal(categoryLabel("Rice"), "Rice");
});

test("parseCategoryRename accepts a rename and a merge target", () => {
  assert.deepEqual(parseCategoryRename({ from: "Rice", to: "Basmati Rice" }), {
    rename: { from: "Rice", to: "Basmati Rice" },
  });
  // Renaming the uncategorised row assigns a name to those products.
  assert.deepEqual(parseCategoryRename({ from: "", to: "General" }), {
    rename: { from: "", to: "General" },
  });
  // Clearing a name back to uncategorised is a rename to "".
  assert.deepEqual(parseCategoryRename({ from: "Rice", to: "" }), {
    rename: { from: "Rice", to: "" },
  });
});

test("parseCategoryRename rejects same-name and over-long names", () => {
  assert.equal(
    (parseCategoryRename({ from: "Rice", to: " Rice " }) as { error: string }).error,
    "The new name is the same as the current name.",
  );
  const long = "x".repeat(121);
  assert.match(
    (parseCategoryRename({ from: "Rice", to: long }) as { error: string }).error,
    /120 characters/,
  );
  assert.ok("error" in parseCategoryRename({}));
  assert.ok("error" in parseCategoryRename({ from: "Rice" }));
});

test("parseNewCategoryName trims and enforces the limit", () => {
  assert.deepEqual(parseNewCategoryName("  Rice  "), { name: "Rice" });
  assert.ok("error" in parseNewCategoryName(""));
  assert.ok("error" in parseNewCategoryName("   "));
  assert.ok("error" in parseNewCategoryName("x".repeat(121)));
});

test("matchesCategory: null filter matches everything", () => {
  assert.equal(matchesCategory("Rice", null), true);
  assert.equal(matchesCategory("", null), true);
  assert.equal(matchesCategory(null, null), true);
});

test("matchesCategory: exact trimmed match, uncategorised is blank", () => {
  assert.equal(matchesCategory("Rice", "Rice"), true);
  assert.equal(matchesCategory("  Rice  ", "Rice"), true);
  assert.equal(matchesCategory("Rice", "Flour"), false);
  // Case-sensitive, like the catalog's existing client-side filter.
  assert.equal(matchesCategory("Rice", "rice"), false);
  // "" means uncategorised: NULL or blank category only.
  assert.equal(matchesCategory(null, ""), true);
  assert.equal(matchesCategory("   ", ""), true);
  assert.equal(matchesCategory("", ""), true);
  assert.equal(matchesCategory("Rice", ""), false);
});
