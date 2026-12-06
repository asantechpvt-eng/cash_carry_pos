// Candela C2 — grouping parse helpers (lib/retail-product-grouping.ts).
import test from "node:test";
import assert from "node:assert/strict";
import {
  GROUPING_TABLES,
  groupingInsertSql,
  groupingListSql,
  isGroupingKind,
  parseGroupingName,
  parseGroupingParentId,
  parseGroupingWrite,
} from "./retail-product-grouping.ts";

test("grouping kinds are the three hierarchy levels", () => {
  assert.equal(isGroupingKind("line-item"), true);
  assert.equal(isGroupingKind("subcategory"), true);
  assert.equal(isGroupingKind("product-group"), true);
  assert.equal(isGroupingKind("category"), false);
});

test("grouping name: trims, rejects empty and over-long names", () => {
  assert.deepEqual(parseGroupingName("  Grocery "), { name: "Grocery" });
  assert.ok("error" in parseGroupingName(""));
  assert.ok("error" in parseGroupingName("   "));
  assert.ok("error" in parseGroupingName("x".repeat(121)));
  assert.ok("error" in parseGroupingName(42));
});

test("grouping parent: empty is top-level, anything else must be a UUID", () => {
  assert.deepEqual(parseGroupingParentId(""), { parentId: null });
  assert.deepEqual(parseGroupingParentId(null), { parentId: null });
  assert.deepEqual(parseGroupingParentId("11111111-2222-3333-4444-555555555555"), {
    parentId: "11111111-2222-3333-4444-555555555555",
  });
  assert.ok("error" in parseGroupingParentId("not-a-uuid"));
});

test("grouping write body parses kind + name + parent together", () => {
  const parsed = parseGroupingWrite({
    kind: "subcategory",
    name: "Basmati",
    parentId: "11111111-2222-3333-4444-555555555555",
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.equal(parsed.kind, "subcategory");
    assert.equal(parsed.name, "Basmati");
    assert.equal(parsed.parentId, "11111111-2222-3333-4444-555555555555");
  }
  assert.ok("error" in parseGroupingWrite({ kind: "category", name: "Rice" }));
  assert.ok("error" in parseGroupingWrite({ kind: "line-item", name: "" }));
});

// REGRESSION (drive, Nov 21): the line item is the TOP of the
// hierarchy — it has no parent column. An earlier TABLES mapping
// gave it parentCol "line_item_id", so the list query selected
// t.line_item_id from retail_line_items (42703) and the create
// tried to INSERT a line_item_id column into retail_line_items
// (42703) — the categories page could never save a line item.
test("grouping tables: line item has no parent column; children point at their parent", () => {
  assert.equal(GROUPING_TABLES["line-item"].parentCol, null);
  assert.equal(GROUPING_TABLES["line-item"].table, "retail_line_items");
  assert.equal(GROUPING_TABLES["line-item"].productCol, "line_item_id");
  assert.equal(GROUPING_TABLES.subcategory.parentCol, "line_item_id");
  assert.equal(GROUPING_TABLES["product-group"].parentCol, "subcategory_id");
});

test("grouping list SQL: line item reads NULL as parent_id, never t.line_item_id", () => {
  const lineSql = groupingListSql("line-item");
  assert.match(lineSql, /NULL AS parent_id/);
  assert.doesNotMatch(lineSql, /t\.line_item_id/);
  assert.match(lineSql, /FROM retail_line_items t/);
  assert.match(lineSql, /p\.line_item_id = t\.id/);
  const subSql = groupingListSql("subcategory");
  assert.match(subSql, /t\.line_item_id AS parent_id/);
  assert.match(subSql, /p\.subcategory_id = t\.id/);
  const grpSql = groupingListSql("product-group");
  assert.match(grpSql, /t\.subcategory_id AS parent_id/);
  assert.match(grpSql, /p\.product_group_id = t\.id/);
});

test("grouping insert SQL: line item inserts two columns only", () => {
  const lineSql = groupingInsertSql("line-item");
  assert.match(lineSql, /INSERT INTO retail_line_items \(tenant_id, name\)/);
  assert.doesNotMatch(lineSql, /line_item_id/);
  assert.match(lineSql, /VALUES \(\$1, \$2\)/);
  const subSql = groupingInsertSql("subcategory");
  assert.match(subSql, /INSERT INTO retail_subcategories \(tenant_id, name, line_item_id\)/);
  assert.match(subSql, /VALUES \(\$1, \$2, \$3\)/);
});
