// Unit tests for the Ingredients-tab section grouping (pure).
// Run: node --test lib/ingredient-sections.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupIngredientsBySection, type SectionLite } from "./ingredient-sections.ts";

type Row = { id: string; section_id: string | null };

const PAK = "sec-pak";
const BBQ = "sec-bbq";
const STAFF = "sec-staff";
const SECTIONS: SectionLite[] = [
  { id: BBQ, name: "BBQ", sort_order: 4 },
  { id: PAK, name: "Pakistani", sort_order: 0 },
  { id: STAFF, name: "Staff Food", sort_order: 6 },
];

const row = (id: string, section_id: string | null): Row => ({ id, section_id });
const noValue = () => 0;

test("groups come out in section sort order, not input order", () => {
  const groups = groupIngredientsBySection<Row>([], [], SECTIONS, noValue);
  assert.deepEqual(
    groups.map((g) => g.name),
    ["Pakistani", "BBQ", "Staff Food"],
  );
});

test("every section gets a group even when completely empty", () => {
  const groups = groupIngredientsBySection<Row>([], [], SECTIONS, noValue);
  assert.equal(groups.length, 3);
  for (const g of groups) {
    assert.deepEqual(g.rows, []);
    assert.equal(g.totalCount, 0);
    assert.equal(g.valuePaisa, 0);
  }
});

test("rows land in their section, input order preserved", () => {
  const all = [row("a", BBQ), row("b", PAK), row("c", BBQ), row("d", PAK)];
  const groups = groupIngredientsBySection<Row>(all, all, SECTIONS, noValue);
  const pak = groups.find((g) => g.sectionId === PAK)!;
  const bbq = groups.find((g) => g.sectionId === BBQ)!;
  assert.deepEqual(pak.rows.map((r) => r.id), ["b", "d"]);
  assert.deepEqual(bbq.rows.map((r) => r.id), ["a", "c"]);
  assert.equal(pak.totalCount, 2);
  assert.equal(bbq.totalCount, 2);
});

test("unassigned rows form the last group — and only when they exist", () => {
  const withGap = [row("a", PAK), row("b", null)];
  const groups = groupIngredientsBySection<Row>(withGap, withGap, SECTIONS, noValue);
  const last = groups[groups.length - 1];
  assert.equal(last.sectionId, null);
  assert.equal(last.name, "No section");
  assert.equal(last.key, "no-section");
  assert.deepEqual(last.rows.map((r) => r.id), ["b"]);

  const noGap = [row("a", PAK)];
  const groups2 = groupIngredientsBySection<Row>(noGap, noGap, SECTIONS, noValue);
  assert.equal(groups2.some((g) => g.sectionId === null), false);
});

test("a tag pointing at an unknown section counts as unassigned", () => {
  const all = [row("a", "sec-deactivated")];
  const groups = groupIngredientsBySection<Row>(all, all, SECTIONS, noValue);
  const last = groups[groups.length - 1];
  assert.equal(last.sectionId, null);
  assert.equal(last.totalCount, 1);
  assert.deepEqual(last.rows.map((r) => r.id), ["a"]);
});

test("totalCount counts the full list; rows are the visible subset", () => {
  const all = [row("a", PAK), row("b", PAK), row("c", null)];
  const visible = [row("a", PAK)]; // b inactive-hidden, c inactive-hidden
  const groups = groupIngredientsBySection<Row>(visible, all, SECTIONS, noValue);
  const pak = groups.find((g) => g.sectionId === PAK)!;
  assert.equal(pak.totalCount, 2);
  assert.deepEqual(pak.rows.map((r) => r.id), ["a"]);
  // The gap stays visible in the totals even while its only row is hidden.
  const last = groups[groups.length - 1];
  assert.equal(last.sectionId, null);
  assert.equal(last.totalCount, 1);
  assert.deepEqual(last.rows, []);
});

test("valuePaisa sums the caller's value over visible rows only", () => {
  const values: Record<string, number> = { a: 1500, b: 2500, c: 4000 };
  const all = [row("a", PAK), row("b", PAK), row("c", BBQ)];
  const visible = [row("a", PAK), row("c", BBQ)]; // b hidden — its value stays out
  const groups = groupIngredientsBySection<Row>(visible, all, SECTIONS, (r) => values[r.id] ?? 0);
  assert.equal(groups.find((g) => g.sectionId === PAK)!.valuePaisa, 1500);
  assert.equal(groups.find((g) => g.sectionId === BBQ)!.valuePaisa, 4000);
});

test("no sections at all: everything is one No-section group", () => {
  const all = [row("a", null), row("b", PAK)];
  const groups = groupIngredientsBySection<Row>(all, all, [], noValue);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].sectionId, null);
  assert.equal(groups[0].totalCount, 2);
  assert.deepEqual(groups[0].rows.map((r) => r.id), ["a", "b"]);
});
