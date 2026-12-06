// Unit tests for the Desi till brand colour (lib/brand-color.ts,
// schema 045). Run: node --test lib/brand-color.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRAND_COLOR_PRESETS,
  DEFAULT_BRAND_COLOR,
  DEFAULT_BRAND_DEEP,
  brandPalette,
  brandRgba,
  contrastRatio,
  normalizeBrandColor,
  onAccentColor,
  relativeLuminance,
  validateBrandColorInput,
} from "./brand-color.ts";

const LIGHT_SURFACE = "#ffffff";
const DARK_SURFACE = "#14211a"; // the app dark --color-panel

test("validateBrandColorInput: accepts clean hex, normalizes case", () => {
  assert.deepEqual(validateBrandColorInput("#F97316"), { color: "#f97316" });
  assert.deepEqual(validateBrandColorInput(" #166534 "), { color: "#166534" });
});

test("validateBrandColorInput: rejects junk", () => {
  for (const bad of ["red", "#12345", "#1234567", "F97316", "", 42, null, undefined, {}]) {
    const out = validateBrandColorInput(bad);
    assert.ok("error" in out, `expected error for ${String(bad)}`);
  }
});

test("normalizeBrandColor: junk and NULL fall back to the default orange", () => {
  assert.equal(normalizeBrandColor(null), "#f97316");
  assert.equal(normalizeBrandColor(undefined), "#f97316");
  assert.equal(normalizeBrandColor("not-a-color"), "#f97316");
  assert.equal(normalizeBrandColor("#C8102E"), "#c8102e");
});

test("default palette in LIGHT mode = the approved pre-045 literals", () => {
  const p = brandPalette(null, LIGHT_SURFACE);
  assert.equal(p.accent, "#f97316");
  assert.equal(p.deep, DEFAULT_BRAND_DEEP); // #ea580c
  assert.equal(p.hover, DEFAULT_BRAND_DEEP); // Pay Now hover was bg-[#ea580c]
  assert.equal(p.text, "#f97316"); // prices/star were text-[#F97316]
  assert.equal(p.onAccent, "#ffffff"); // white text on the orange
  assert.equal(p.soft, "rgba(249,115,22,0.1)");
  assert.equal(p.ring, "rgba(249,115,22,0.4)");
});

test("default palette in DARK mode keeps the orange (dark gains surfaces, not a new accent)", () => {
  const p = brandPalette(undefined, DARK_SURFACE);
  assert.equal(p.accent, "#f97316");
  assert.equal(p.text, "#f97316");
  assert.ok(contrastRatio(p.text, DARK_SURFACE) >= 3);
});

test("custom colour: palette follows the tenant's hex", () => {
  const p = brandPalette("#166534", LIGHT_SURFACE);
  assert.equal(p.accent, "#166534");
  assert.equal(p.onAccent, "#ffffff");
  assert.equal(p.soft, "rgba(22,101,52,0.1)");
  assert.notEqual(p.deep, p.accent); // deep is a darker step
  assert.ok(relativeLuminance(p.deep) < relativeLuminance(p.accent));
});

test("luminance guard: a light brand colour gets dark text ON it, never white-on-yellow", () => {
  const yellow = "#FACC15";
  assert.equal(onAccentColor(yellow), "#1e2a4a");
  const p = brandPalette(yellow, LIGHT_SURFACE);
  assert.equal(p.onAccent, "#1e2a4a");
});

test("text guard: a too-light colour is darkened until it reads on white", () => {
  const p = brandPalette("#FACC15", LIGHT_SURFACE);
  assert.ok(
    contrastRatio(p.text, LIGHT_SURFACE) >= 3.0,
    `guarded text ${p.text} must reach 3:1 on white`,
  );
});

test("text guard: a too-dark colour is lightened until it reads on the dark panel", () => {
  const navy = "#1E3A8A";
  const p = brandPalette(navy, DARK_SURFACE);
  assert.ok(
    contrastRatio(p.text, DARK_SURFACE) >= 3.0,
    `guarded text ${p.text} must reach 3:1 on the dark panel`,
  );
});

test("text guard: a colour that already reads is returned from its deep step unchanged in hue family", () => {
  const p = brandPalette("#C8102E", LIGHT_SURFACE);
  assert.ok(contrastRatio(p.text, LIGHT_SURFACE) >= 3.0);
  assert.ok(p.text.startsWith("#")); // a hex, in the crimson family
  const { r, g, b } = { r: parseInt(p.text.slice(1, 3), 16), g: parseInt(p.text.slice(3, 5), 16), b: parseInt(p.text.slice(5, 7), 16) };
  assert.ok(r > g && r > b, "crimson stays red-dominant");
});

test("brandRgba clamps alpha and formats without spaces", () => {
  assert.equal(brandRgba("#F97316", 2), "rgba(249,115,22,1)");
  assert.equal(brandRgba("#F97316", -1), "rgba(249,115,22,0)");
});

test("presets: the default orange is first and every preset is a valid hex", () => {
  assert.equal(BRAND_COLOR_PRESETS[0].hex, DEFAULT_BRAND_COLOR);
  for (const preset of BRAND_COLOR_PRESETS) {
    assert.ok("color" in validateBrandColorInput(preset.hex), preset.hex);
  }
});

test("contrastRatio: black on white is 21, a colour on itself is 1", () => {
  assert.equal(Math.round(contrastRatio("#000000", "#ffffff")), 21);
  assert.equal(contrastRatio("#F97316", "#F97316"), 1);
});
