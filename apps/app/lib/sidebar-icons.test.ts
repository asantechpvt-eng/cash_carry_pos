// Sidebar icon guard (owner Dec 16, 2026: "Sidebar icons bakwas
// lag rahe hain, icons ka bg nahi hona chahye... premium animated
// type icon"). Rule: sidebar group/item icons are BARE duotone
// animated glyphs — no filled circle/chip background — AK
// red/gold, hover pop, active float, reduced-motion off.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const APP_DIR = join(import.meta.dirname, "..", "app");
const shell = readFileSync(join(APP_DIR, "components", "AppShell.tsx"), "utf8");
const css = readFileSync(join(APP_DIR, "globals.css"), "utf8");

test("sidebar icons carry no filled circle/chip background", () => {
  assert.ok(!shell.includes("shell-navchip"), "nav chip class is back");
  assert.ok(
    !/ak-navgroup-icon[^"]*rounded-full/.test(shell),
    "group icon rounded-full bg is back",
  );
  assert.ok(
    !/ak-navicon[^"]*rounded-full/.test(shell),
    "item icon rounded-full bg is back",
  );
  assert.ok(
    !css.includes(".ak-shell .shell-navchip"),
    "chip background CSS is back",
  );
  // The old red medallion gradient must stay gone.
  assert.ok(
    !/\.ak-navgroup-icon\s*\{[^}]*linear-gradient/.test(css),
    "group icon medallion gradient is back",
  );
  assert.match(
    css,
    /\.ak-navgroup-icon,\s*\.ak-shell \.ak-navicon\s*\{[^}]*background:\s*transparent/,
    "bare icon rule must keep background transparent",
  );
});

test("sidebar icons are duotone animated soft AK brick/gold", () => {
  assert.ok(shell.includes("ak-navicon"), "item icon class missing");
  assert.ok(shell.includes("ak-navicon-active"), "active icon class missing");
  // Duotone soft fill inside the glyph.
  assert.match(css, /\.ak-navgroup-icon svg,\s*\.ak-shell \.ak-navicon svg\s*\{[^}]*fill:\s*rgb\(176 141 87/);
  // Hover pop with spring + gold glow.
  assert.match(css, /\.shell-navlink:hover \.ak-navicon[^{]*\{[^}]*scale\(1\.18\)/);
  assert.match(css, /drop-shadow\(0 3px 5px rgb\(176 141 87/);
  // Active float animation, accent glyph (soft brick/gold).
  assert.match(css, /@keyframes ak-icon-float/);
  assert.match(css, /\.ak-navicon-active\s*\{[^}]*color:\s*var\(--color-accent\)/);
  assert.match(css, /\.ak-navicon-active\s*\{[^}]*animation:\s*ak-icon-float/);
  // Reduced motion turns the animation off.
  const reduced = css.slice(css.lastIndexOf("prefers-reduced-motion: reduce"));
  assert.match(reduced, /\.ak-navicon-active\s*\{\s*animation:\s*none/);
});
