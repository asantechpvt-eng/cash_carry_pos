// Unit tests for the generic section grouping (pure).
// Run: node --test lib/section-grouping.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { groupRowsBySection } from "./section-grouping.ts";
import type { SectionLite } from "./ingredient-sections.ts";

const PAK = "sec-pak";
const BBQ = "sec-bbq";
const BAR = "sec-bar";
const SECTIONS: SectionLite[] = [
  { id: BBQ, name: "BBQ", sort_order: 4 },
  { id: PAK, name: "Pakistani", sort_order: 0 },
  { id: BAR, name: "Bar", sort_order: 5 },
];

type Row = { id: string; sec: string | null };
const row = (id: string, sec: string | null): Row => ({ id, sec });
const secOf = (r: Row) => r.sec;

test("groups come out in section order; rows keep input order inside a group", () => {
  const rows = [row("a", BBQ), row("b", PAK), row("c", BBQ), row("d", PAK)];
  const groups = groupRowsBySection(rows, SECTIONS, secOf);
  assert.deepEqual(groups.map((g) => g.name), ["Pakistani", "BBQ"]);
  assert.deepEqual(groups[0].rows.map((r) => r.id), ["b", "d"]);
  assert.deepEqual(groups[1].rows.map((r) => r.id), ["a", "c"]);
});

test("empty sections are dropped by default, kept with includeEmptySections", () => {
  const rows = [row("a", PAK)];
  assert.deepEqual(
    groupRowsBySection(rows, SECTIONS, secOf).map((g) => g.name),
    ["Pakistani"],
  );
  assert.deepEqual(
    groupRowsBySection(rows, SECTIONS, secOf, { includeEmptySections: true }).map((g) => g.name),
    ["Pakistani", "BBQ", "Bar"],
  );
});

test("unassigned and dead-tagged rows land in a trailing No section group", () => {
  const rows = [row("a", null), row("b", "sec-gone"), row("c", PAK)];
  const groups = groupRowsBySection(rows, SECTIONS, secOf);
  assert.deepEqual(groups.map((g) => g.name), ["Pakistani", "No section"]);
  assert.equal(groups[1].sectionId, null);
  assert.deepEqual(groups[1].rows.map((r) => r.id), ["a", "b"]);
});

test("no No section group when everything is assigned", () => {
  const groups = groupRowsBySection([row("a", PAK)], SECTIONS, secOf);
  assert.deepEqual(groups.map((g) => g.name), ["Pakistani"]);
});

test("no rows at all: no groups by default; all sections with includeEmptySections", () => {
  assert.deepEqual(groupRowsBySection<Row>([], SECTIONS, secOf), []);
  const groups = groupRowsBySection<Row>([], SECTIONS, secOf, { includeEmptySections: true });
  assert.deepEqual(groups.map((g) => g.name), ["Pakistani", "BBQ", "Bar"]);
  assert.ok(groups.every((g) => g.rows.length === 0));
});

test("grouping never adds or drops a row (totals over groups equal totals over input)", () => {
  const rows = [row("a", PAK), row("b", null), row("c", BBQ), row("d", "sec-gone"), row("e", PAK)];
  const flat = groupRowsBySection(rows, SECTIONS, secOf).flatMap((g) => g.rows.map((r) => r.id)).sort();
  assert.deepEqual(flat, ["a", "b", "c", "d", "e"]);
});
