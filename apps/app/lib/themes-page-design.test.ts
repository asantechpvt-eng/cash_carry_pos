import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Owner Dec 24, 2026 (photo): Themes page "bht basic" thi — preset
// cards par Save badge theme name ke upar overlap kar raha tha aur
// neeche colour fields bina labels ke thay, samajh nahi aata tha kis
// cheez ka colour hai. Ye pin page ke professional layout ko lock
// karta hai: har colour field ka label + "used for" hint lazmi,
// groups by job, preset card mein badge overlap mumkin nahi (name
// row preview se alag, koi absolute-positioned badge nahi).
const card = readFileSync(
  new URL(
    "../app/retail/settings/ColorSchemeCard.tsx",
    import.meta.url,
  ),
  "utf8",
);

const re = (text: string) =>
  new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

test("every colour field carries a plain label and a used-for hint", () => {
  for (const label of [
    "Main brand colour",
    "Accent colour",
    "Button colour",
    "Button text colour",
    "Page background",
    "Card colour",
    "Text colour",
    "Cash+ / success colour",
  ]) {
    assert.match(card, re(label));
  }
  for (const hint of [
    "Sidebar, headings and the selected menu item",
    "Main buttons such as Save and Add",
    "The empty area behind every screen",
    "Boxes, cards, tables and popups",
    "Cash+ amounts, Paid badges and success messages",
  ]) {
    assert.match(card, re(hint));
  }
});

test("colour fields are grouped by job", () => {
  for (const group of ["Brand colours", "Buttons", "Screens", "Status"]) {
    assert.match(card, new RegExp(group));
  }
  assert.match(card, /FIELD_GROUPS/);
});

test("preset cards cannot overlap the theme name with a badge", () => {
  // No absolutely positioned element anywhere in the card — the old
  // overlap came from the Save pill sitting over the name row.
  assert.doesNotMatch(card, /absolute/);
  // The name lives in its own footer row under the preview.
  assert.match(card, /border-t border-line px-2\.5 py-2/);
  assert.match(card, /Selected/);
});

test("theme building is easy: steps, copy-mode and a sticky save bar", () => {
  assert.match(card, /1\. Ready themes/);
  assert.match(card, /2\. Your own colours/);
  assert.match(card, /3\. Live preview/);
  assert.match(card, /Copy \{mode\} colours to/);
  assert.match(card, /sticky bottom-2/);
  assert.match(card, /You have unsaved changes/);
});

test("both modes stay editable and every field stays offered", () => {
  assert.match(card, /\(\["light", "dark"\] as const\)/);
  assert.match(card, /draft\[mode\]\[field\]/);
  assert.match(card, /type="color"/);
});
