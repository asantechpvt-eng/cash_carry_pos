import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Owner Dec 24, 2026 (laptop photo): Themes popup mein right
// side ke fields popup se bahar kat rahe thay, horizontal
// scroll aa raha tha. Asal wajah: hex input par shared
// inputCls ka w-full tha jo w-24 ko hara kar poori row le
// leta tha — strip bahar, column blow out. Ye pin usi ki
// wapsi rokta hai, aur popup ke andar ki grids ko min-w-0
// par lock rakhta hai taake koi column popup se bahar na jaye.

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const themes = read("../app/retail/settings/ColorSchemeCard.tsx");
const settingsCard = read("../app/retail/settings/SettingsCard.tsx");

test("the hex box never carries the full-width shared input class", () => {
  const field = themes.slice(
    themes.indexOf("function ColorField"),
    themes.indexOf("function ModePreview"),
  );
  assert.doesNotMatch(field, /inputCls/);
  assert.match(field, /w-24 shrink-0/);
  assert.match(field, /min-w-0 flex-1/);
});

test("colour field cards and popup grids can shrink to fit", () => {
  assert.match(themes, /min-w-0 rounded-xl border border-line bg-inset/);
  assert.ok(
    (themes.match(/\[&>\*\]:min-w-0/g) ?? []).length >= 3,
    "preset, colour and preview grids all guard their items",
  );
});

test("the settings popup body never scrolls sideways", () => {
  assert.match(settingsCard, /overflow-y-auto overflow-x-hidden/);
  assert.match(settingsCard, /max-w-4xl/);
});
