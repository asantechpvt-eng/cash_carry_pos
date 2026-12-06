// Unit tests for the Current Stock board search filter (pure).
// Run: node --test lib/stock-search.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterStockGroups,
  filterStockRows,
  normalizeStockQuery,
  stockNameMatches,
} from "./stock-search.ts";
import type { SectionRowGroup } from "./section-grouping.ts";

type Row = { name: string };
const group = (
  name: string,
  rows: string[],
  sectionId: string | null = name,
): SectionRowGroup<Row> => ({
  key: sectionId ?? "no-section",
  sectionId,
  name,
  rows: rows.map((n) => ({ name: n })),
});

const BOARD: SectionRowGroup<Row>[] = [
  group("Pakistani", ["Chicken Boneless", "Adrak", "Chicken Wings"]),
  group("BBQ", ["Chicken Tikka Masala", "Coal"]),
  group("Bar", []),
  group("No section", ["Fish Boneless"], null),
];

test("blank / whitespace query is not searching and preserves identity", () => {
  for (const raw of ["", "   ", "\t"]) {
    const out = filterStockGroups(BOARD, raw);
    assert.equal(out.searching, false);
    assert.equal(out.groups, BOARD);
    assert.equal(out.totalMatches, 6);
  }
});

test("normalizeStockQuery trims and case-folds", () => {
  assert.equal(normalizeStockQuery("  ChicKEN "), "chicken");
  assert.equal(normalizeStockQuery(""), "");
});

test("name match is a case-insensitive substring on the row name", () => {
  assert.equal(stockNameMatches("Chicken Boneless", "chicken"), true);
  assert.equal(stockNameMatches("Chicken Boneless", "BONE"), false); // not normalized here
  assert.equal(stockNameMatches("Chicken Boneless", normalizeStockQuery("BONE")), true);
  assert.equal(stockNameMatches("Adrak", "chicken"), false);
  assert.equal(stockNameMatches("Adrak", ""), false);
});

test("a name query keeps only matching rows; empty groups disappear", () => {
  const out = filterStockGroups(BOARD, "chicken");
  assert.equal(out.searching, true);
  assert.deepEqual(out.groups.map((g) => g.name), ["Pakistani", "BBQ"]);
  assert.deepEqual(
    out.groups[0].rows.map((r) => r.name),
    ["Chicken Boneless", "Chicken Wings"],
  );
  assert.deepEqual(out.groups[1].rows.map((r) => r.name), ["Chicken Tikka Masala"]);
  assert.equal(out.totalMatches, 3);
});

test("a section-name query keeps that whole section, rows untouched", () => {
  const out = filterStockGroups(BOARD, "bbq");
  assert.deepEqual(out.groups.map((g) => g.name), ["BBQ"]);
  assert.deepEqual(out.groups[0].rows.map((r) => r.name), ["Chicken Tikka Masala", "Coal"]);
  assert.equal(out.totalMatches, 2);
});

test("a section-name match keeps an empty section visible", () => {
  const out = filterStockGroups(BOARD, "bar");
  assert.deepEqual(out.groups.map((g) => g.name), ["Bar"]);
  assert.equal(out.groups[0].rows.length, 0);
  assert.equal(out.totalMatches, 0);
});

test("section match is case-insensitive and the query is trimmed", () => {
  const out = filterStockGroups(BOARD, "  pAkIsTaNi ");
  assert.deepEqual(out.groups.map((g) => g.name), ["Pakistani"]);
  assert.equal(out.totalMatches, 3);
});

test("a query matching nothing keeps no groups", () => {
  const out = filterStockGroups(BOARD, "zzz-no-such-thing");
  assert.equal(out.searching, true);
  assert.deepEqual(out.groups, []);
  assert.equal(out.totalMatches, 0);
});

test("the No section group filters by row name like any other", () => {
  const out = filterStockGroups(BOARD, "fish");
  assert.deepEqual(out.groups.map((g) => g.name), ["No section"]);
  assert.equal(out.totalMatches, 1);
});

test("filterStockRows: blank returns input, query filters by name", () => {
  const rows = [{ name: "Chicken" }, { name: "Adrak" }, { name: "Chicken Wings" }];
  assert.equal(filterStockRows(rows, " "), rows);
  assert.deepEqual(
    filterStockRows(rows, "CHICKEN").map((r) => r.name),
    ["Chicken", "Chicken Wings"],
  );
  assert.deepEqual(filterStockRows(rows, "xyz"), []);
});
