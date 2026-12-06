// Unit tests for the canonical section palette (pure).
// Run: node --test lib/section-colors.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_SECTION_COLOR, sectionColorFor } from "./section-colors.ts";
import { DEFAULT_SECTION_NAMES } from "./section-inventory.ts";

test("every standard section gets its own hand-picked colour", () => {
  const accents = DEFAULT_SECTION_NAMES.map((n) => sectionColorFor({ name: n }).accent);
  assert.equal(new Set(accents).size, DEFAULT_SECTION_NAMES.length);
  for (const n of DEFAULT_SECTION_NAMES) {
    const c = sectionColorFor({ id: `id-${n}`, name: n });
    assert.ok(c.accent.length > 0 && c.tint.length > 0, n);
    assert.notEqual(c.accent, NO_SECTION_COLOR.accent, n);
  }
});

test("standard names match trimmed and case-insensitively", () => {
  const bbq = sectionColorFor({ name: "BBQ" });
  assert.deepEqual(sectionColorFor({ name: "  bbq " }), bbq);
  assert.deepEqual(sectionColorFor("Bbq"), bbq);
  assert.deepEqual(sectionColorFor({ name: "Staff Food" }), sectionColorFor({ name: "staff food" }));
});

test("a standard name wins even with a random id", () => {
  assert.deepEqual(
    sectionColorFor({ id: "some-uuid", name: "Tandoor" }),
    sectionColorFor({ name: "Tandoor" }),
  );
});

test("custom sections are deterministic — same section, same colour, every call", () => {
  const a = sectionColorFor({ id: "sec-custom-1", name: "Grill Station" });
  const b = sectionColorFor({ id: "sec-custom-1", name: "Grill Station" });
  assert.deepEqual(a, b);
  // The id drives the fallback: a renamed custom section keeps its colour.
  assert.deepEqual(sectionColorFor({ id: "sec-custom-1", name: "Renamed" }), a);
  // Without an id the name drives it, still deterministically.
  assert.deepEqual(sectionColorFor({ name: "Grill Station" }), sectionColorFor("Grill Station"));
});

test("fallback colours come from the hue rotation and carry a matching tint", () => {
  for (const id of ["a", "b", "c", "sec-1", "sec-2", "xyz"]) {
    const c = sectionColorFor({ id, name: `Custom ${id}` });
    assert.match(c.accent, /^hsl\(\d{1,3} 60% 48%\)$/);
    assert.ok(c.tint.startsWith(c.accent.replace(")", " / 0.12)")), c.tint);
  }
});

test("no section / nothing resolves to the neutral colour", () => {
  assert.deepEqual(sectionColorFor(null), NO_SECTION_COLOR);
  assert.deepEqual(sectionColorFor(undefined), NO_SECTION_COLOR);
  assert.deepEqual(sectionColorFor({}), NO_SECTION_COLOR);
  assert.deepEqual(sectionColorFor({ id: null, name: null }), NO_SECTION_COLOR);
  assert.deepEqual(sectionColorFor(""), NO_SECTION_COLOR);
});

test("the synthetic 'No section' group (name, no id) is neutral — never hashed", () => {
  assert.deepEqual(sectionColorFor({ name: "No section" }), NO_SECTION_COLOR);
  assert.deepEqual(sectionColorFor({ id: null, name: "No section" }), NO_SECTION_COLOR);
  assert.deepEqual(sectionColorFor("No section"), NO_SECTION_COLOR);
  assert.deepEqual(sectionColorFor({ name: "  no SECTION " }), NO_SECTION_COLOR);
  // A real section that happens to be named "No section" carries an
  // id and keeps its own deterministic colour.
  const withId = sectionColorFor({ id: "sec-real-1", name: "No section" });
  assert.notDeepEqual(withId, NO_SECTION_COLOR);
  assert.match(withId.accent, /^hsl\(\d{1,3} 60% 48%\)$/);
});
