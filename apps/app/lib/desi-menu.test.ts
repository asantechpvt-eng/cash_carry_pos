// Unit tests for the desi menu fields' shared pure logic
// (lib/desi-menu.ts, schema 043): the allowed kitchen-section
// values, the request-body validation the menu items API applies,
// and the section grouping the printed KOT slip renders.
// Run: node --test lib/desi-menu.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KITCHEN_SECTIONS,
  KITCHEN_SECTION_LABELS,
  groupByKitchenSection,
  isKitchenSection,
  kitchenSectionLabel,
  kitchenSectionOf,
  parseKitchenSection,
} from "./desi-menu.ts";

test("the allowed kitchen sections are exactly the six, in display order", () => {
  assert.deepEqual([...KITCHEN_SECTIONS], [
    "karahi",
    "bbq",
    "tandoor",
    "rice",
    "chinese",
    "general",
  ]);
  assert.deepEqual(KITCHEN_SECTION_LABELS, {
    karahi: "Karahi",
    bbq: "BBQ",
    tandoor: "Tandoor",
    rice: "Rice",
    chinese: "Chinese",
    general: "General",
  });
});

test("isKitchenSection accepts only the canonical lowercase values", () => {
  for (const s of KITCHEN_SECTIONS) assert.equal(isKitchenSection(s), true);
  assert.equal(isKitchenSection("Karahi"), false);
  assert.equal(isKitchenSection("grill"), false);
  assert.equal(isKitchenSection(""), false);
  assert.equal(isKitchenSection(null), false);
  assert.equal(isKitchenSection(undefined), false);
  assert.equal(isKitchenSection(3), false);
});

test("unset / unknown stored values read as General", () => {
  assert.equal(kitchenSectionOf(null), "general");
  assert.equal(kitchenSectionOf(undefined), "general");
  assert.equal(kitchenSectionOf("bogus"), "general");
  assert.equal(kitchenSectionOf("bbq"), "bbq");
  assert.equal(kitchenSectionLabel(null), "General");
  assert.equal(kitchenSectionLabel("tandoor"), "Tandoor");
});

test("parseKitchenSection: absent, null and blank all mean unset", () => {
  assert.deepEqual(parseKitchenSection(undefined), { ok: true, value: null });
  assert.deepEqual(parseKitchenSection(null), { ok: true, value: null });
  assert.deepEqual(parseKitchenSection(""), { ok: true, value: null });
  assert.deepEqual(parseKitchenSection("   "), { ok: true, value: null });
});

test("parseKitchenSection: every allowed value passes through exactly", () => {
  for (const s of KITCHEN_SECTIONS) {
    assert.deepEqual(parseKitchenSection(s), { ok: true, value: s });
  }
});

test("parseKitchenSection: anything else is a validation failure (the API 400s)", () => {
  for (const bad of ["grill", "Karahi", "KARAHI", " karahi", 42, true, {}, []]) {
    assert.deepEqual(parseKitchenSection(bad), { ok: false });
  }
});

interface Line {
  name: string;
  kitchenSection?: string | null;
}
const sectionOf = (l: Line) => l.kitchenSection;

test("groupByKitchenSection groups in canonical order, preserving line order", () => {
  const lines: Line[] = [
    { name: "Seekh Kabab", kitchenSection: "bbq" },
    { name: "Chicken Karahi Half", kitchenSection: "karahi" },
    { name: "Naan", kitchenSection: "tandoor" },
    { name: "Chicken Karahi Full", kitchenSection: "karahi" },
    { name: "Zeera Rice", kitchenSection: "rice" },
  ];
  const groups = groupByKitchenSection(lines, sectionOf);
  assert.deepEqual(
    groups.map((g) => [g.section, g.label, g.items.map((i) => i.name)]),
    [
      ["karahi", "Karahi", ["Chicken Karahi Half", "Chicken Karahi Full"]],
      ["bbq", "BBQ", ["Seekh Kabab"]],
      ["tandoor", "Tandoor", ["Naan"]],
      ["rice", "Rice", ["Zeera Rice"]],
    ],
  );
});

test("groupByKitchenSection puts unset and unknown sections under General, last", () => {
  const lines: Line[] = [
    { name: "Salad", kitchenSection: null },
    { name: "Raita" },
    { name: "Mystery", kitchenSection: "bogus" },
    { name: "Egg Fried Rice", kitchenSection: "chinese" },
  ];
  const groups = groupByKitchenSection(lines, sectionOf);
  assert.deepEqual(groups.map((g) => g.section), ["chinese", "general"]);
  assert.deepEqual(
    groups[1].items.map((i) => i.name),
    ["Salad", "Raita", "Mystery"],
  );
  assert.equal(groups[1].label, "General");
});

test("groupByKitchenSection omits empty groups and handles no lines", () => {
  assert.deepEqual(groupByKitchenSection([], sectionOf), []);
  const groups = groupByKitchenSection(
    [{ name: "Only Karahi", kitchenSection: "karahi" }],
    sectionOf,
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].section, "karahi");
});
