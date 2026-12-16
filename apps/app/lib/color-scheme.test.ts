// Unit tests for the Color Scheme builder (lib/color-scheme.ts,
// owner order 8 Dec 2026: the retail owner builds the light + dark
// colour scheme himself from Settings -> System Configuration).
// Run: node --test lib/color-scheme.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COLOR_SCHEME_CACHE_KEY,
  COLOR_SCHEME_CHANGED_EVENT,
  COLOR_SCHEME_PRESETS,
  DEFAULT_COLOR_SCHEME,
  DEFAULT_SUCCESS_TEXT,
  loadCachedColorScheme,
  parseColorScheme,
  resolveColorSchemeDefaults,
  resolveColorSchemeVars,
  saveCachedColorScheme,
  validateColorSchemeInput,
} from "./color-scheme.ts";
import { MemoryKeyValueStorage } from "./boot-identity.ts";
import { contrastRatio } from "./brand-color.ts";

const ALKAREEM = "#c1272d"; // AK red (owner Dec 16)

test("validate: a full scheme normalizes to lowercase hex", () => {
  const parsed = validateColorSchemeInput({
    light: { primary: "#1FA84A", buttonText: "#FFFFFF" },
    dark: { surface: "#14211A" },
  });
  assert.ok(!("error" in parsed));
  assert.deepEqual(parsed.scheme, {
    light: { primary: "#1fa84a", buttonText: "#ffffff" },
    dark: { surface: "#14211a" },
  });
});

test("validate: null means reset; unknown keys and junk hex are refused", () => {
  assert.deepEqual(validateColorSchemeInput(null), { scheme: null });
  assert.ok("error" in validateColorSchemeInput({ sepia: {} }));
  assert.ok(
    "error" in
      validateColorSchemeInput({ light: { primary: "green" } }),
  );
  assert.ok(
    "error" in
      validateColorSchemeInput({ light: { sparkle: "#123456" } }),
  );
  assert.ok("error" in validateColorSchemeInput("not-an-object"));
  assert.ok("error" in validateColorSchemeInput({ light: "blue" }));
});

test("parse: junk reads as null, never throws", () => {
  assert.equal(parseColorScheme(undefined), null);
  assert.equal(parseColorScheme("junk"), null);
  assert.equal(parseColorScheme({ light: { primary: "nope" } }), null);
  assert.deepEqual(parseColorScheme({ dark: { primary: ALKAREEM } }), {
    dark: { primary: ALKAREEM },
  });
});

test("defaults: no scheme resolves to exactly the Alkareem look", () => {
  assert.deepEqual(resolveColorSchemeDefaults(null), DEFAULT_COLOR_SCHEME);
  assert.deepEqual(
    resolveColorSchemeDefaults({ light: { primary: "#1d4ed8" } }),
    {
      light: { ...DEFAULT_COLOR_SCHEME.light, primary: "#1d4ed8" },
      dark: DEFAULT_COLOR_SCHEME.dark,
    },
  );
});

test("resolve: null for other business types and for a missing mode", () => {
  assert.equal(
    resolveColorSchemeVars({
      businessType: "restaurant",
      colorScheme: DEFAULT_COLOR_SCHEME,
      mode: "dark",
    }),
    null,
  );
  assert.equal(
    resolveColorSchemeVars({
      businessType: "retail",
      colorScheme: null,
      mode: "dark",
    }),
    null,
  );
  // A light-only scheme never repaints dark mode.
  assert.equal(
    resolveColorSchemeVars({
      businessType: "retail",
      colorScheme: { light: { primary: "#1d4ed8" } },
      mode: "dark",
    }),
    null,
  );
});

test("resolve: cashcarry with NO scheme still renders AK red/gold, never emerald", () => {
  // Owner Dec 16: active menu green fix — with nothing saved the
  // AK defaults apply (active item = --brand-grad-2), warm surface
  // tokens replace the mint-green CSS defaults, success stays
  // green (Cash+ sense only).
  for (const mode of ["light", "dark"] as const) {
    const vars = resolveColorSchemeVars({
      businessType: "retail",
      colorScheme: null,
      brandColor: null,
      mode,
      tenantSlug: "cashcarry",
    });
    assert.ok(vars, mode);
    assert.equal(vars["--brand-grad-2"], ALKAREEM, mode);
    assert.equal(vars["--brand-solid"], ALKAREEM, mode);
    assert.equal(vars["--color-success"], "#10b981", mode);
    assert.ok(vars["--color-line"], mode);
    assert.notEqual(vars["--color-line"], "#d7ecdd", mode);
    assert.notEqual(vars["--color-line"], "#274233", mode);
  }
  // A light-only saved scheme still gives dark mode the AK look.
  const dark = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: { light: { primary: "#1d4ed8" } },
    mode: "dark",
    tenantSlug: "cashcarry",
  });
  assert.equal(dark?.["--brand-grad-2"], ALKAREEM);
  // The old Alkareem green saved anywhere remaps to AK red.
  const remapped = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: { dark: { primary: "#1fa84a", buttonBg: "#1fa84a" } },
    brandColor: "#1fa84a",
    mode: "dark",
    tenantSlug: "cashcarry",
  });
  assert.equal(remapped?.["--brand-grad-2"], ALKAREEM);
  // Other tenants unchanged: no scheme = null (emerald defaults).
  assert.equal(
    resolveColorSchemeVars({
      businessType: "retail",
      colorScheme: null,
      mode: "dark",
      tenantSlug: "bakery-demo",
    }),
    null,
  );
});

test("resolve: the default scheme reproduces the Alkareem tokens", () => {
  const vars = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: DEFAULT_COLOR_SCHEME,
    brandColor: ALKAREEM,
    mode: "dark",
  });
  assert.ok(vars);
  assert.equal(vars["--brand-solid"], ALKAREEM);
  assert.equal(vars["--brand-grad-2"], ALKAREEM);
  assert.equal(vars["--brand-button-text"], "#ffffff");
  assert.equal(vars["--color-accent"], "#e0a83c"); // AK gold
  assert.equal(vars["--color-success"], "#10b981");
  assert.equal(vars["--color-success-text"], DEFAULT_SUCCESS_TEXT);
  assert.equal(vars["--color-app"], "#140d0d");
  assert.equal(vars["--color-panel"], "#211414");
  assert.equal(vars["--color-ink"], "#f7ecec");
  const light = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: DEFAULT_COLOR_SCHEME,
    brandColor: ALKAREEM,
    mode: "light",
  });
  assert.ok(light);
  assert.equal(light["--color-accent"], "#a31621");
  assert.equal(light["--color-app"], "#fbf3ec");
  assert.equal(light["--color-panel"], "#ffffff");
  assert.equal(light["--color-ink"], "#2a1414");
});

test("resolve: a custom primary repaints the brand derivation per mode", () => {
  const scheme = {
    light: { primary: "#1d4ed8" },
    dark: { primary: "#7c3aed" },
  };
  const light = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: scheme,
    brandColor: ALKAREEM,
    mode: "light",
  });
  const dark = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: scheme,
    brandColor: ALKAREEM,
    mode: "dark",
  });
  assert.ok(light && dark);
  assert.equal(light["--brand-solid"], "#1d4ed8");
  assert.equal(dark["--brand-solid"], "#7c3aed");
  // Buttons follow the primary when buttonBg is unset.
  assert.equal(light["--brand-grad-2"], "#1d4ed8");
});

test("resolve: explicit button colours override the gradient, guarded", () => {
  const vars = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: {
      dark: { buttonBg: "#b45309", buttonText: "#fef3c7" },
    },
    mode: "dark",
  });
  assert.ok(vars);
  assert.equal(vars["--brand-solid"], "#b45309");
  assert.equal(vars["--brand-grad-2"], "#b45309");
  assert.equal(vars["--brand-button-text"], "#fef3c7");
  // A pale button text on a pale button is repaired, never shipped.
  const repaired = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: {
      light: { buttonBg: "#fef9c3", buttonText: "#fefce8" },
    },
    mode: "light",
  });
  assert.ok(repaired);
  assert.ok(
    contrastRatio(repaired["--brand-button-text"], "#fef9c3") >= 4.5,
    "button text must read on its button",
  );
});

test("resolve: custom text is contrast-guarded on both surfaces", () => {
  const vars = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: {
      dark: { text: "#14211a" }, // near-black ink on the dark scheme
    },
    mode: "dark",
  });
  assert.ok(vars);
  assert.ok(
    contrastRatio(vars["--color-ink"], vars["--color-app"]) >= 4.5,
    "text must read on the background",
  );
  assert.ok(
    contrastRatio(vars["--color-ink"], vars["--color-panel"]) >= 4.5,
    "text must read on the surface",
  );
});

test("resolve: a partial scheme keeps the brand colour as primary", () => {
  const vars = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: { dark: { surface: "#1b2a21" } },
    brandColor: ALKAREEM,
    mode: "dark",
  });
  assert.ok(vars);
  assert.equal(vars["--brand-solid"], ALKAREEM);
  assert.equal(vars["--color-panel"], "#1b2a21");
});

test("presets: Alkareem first, every preset a full two-mode scheme", () => {
  assert.equal(COLOR_SCHEME_PRESETS[0].id, "alkareem");
  assert.deepEqual(
    COLOR_SCHEME_PRESETS[0].scheme,
    DEFAULT_COLOR_SCHEME,
  );
  for (const preset of COLOR_SCHEME_PRESETS) {
    for (const mode of ["light", "dark"] as const) {
      const m = preset.scheme[mode];
      assert.ok(/^#[0-9a-f]{6}$/.test(m.primary), `${preset.id} ${mode}`);
      assert.ok(/^#[0-9a-f]{6}$/.test(m.buttonBg), `${preset.id} ${mode}`);
      // Button text is bold large text (WCAG large-text bar 3:1) —
      // the live Alkareem look itself is white on AK red #c1272d.
      assert.ok(
        contrastRatio(m.buttonText, m.buttonBg) >= 3.0,
        `${preset.id} ${mode} button text reads`,
      );
      assert.ok(
        contrastRatio(m.text, m.background) >= 4.5,
        `${preset.id} ${mode} text reads on background`,
      );
      assert.ok(
        contrastRatio(m.text, m.surface) >= 4.5,
        `${preset.id} ${mode} text reads on surface`,
      );
    }
    // A preset must resolve (never null) in both modes.
    assert.ok(
      resolveColorSchemeVars({
        businessType: "retail",
        colorScheme: preset.scheme,
        mode: "light",
      }),
    );
    assert.ok(
      resolveColorSchemeVars({
        businessType: "retail",
        colorScheme: preset.scheme,
        mode: "dark",
      }),
    );
  }
});

test("cache: slug-scoped round trip, other tenant never reads it", () => {
  const storage = new MemoryKeyValueStorage();
  saveCachedColorScheme(storage, "cashcarry", {
    dark: { primary: "#1d4ed8" },
  });
  assert.deepEqual(loadCachedColorScheme(storage, "cashcarry"), {
    dark: { primary: "#1d4ed8" },
  });
  assert.equal(loadCachedColorScheme(storage, "other"), null);
  saveCachedColorScheme(storage, "cashcarry", null);
  assert.equal(storage.get(COLOR_SCHEME_CACHE_KEY), null);
  assert.equal(loadCachedColorScheme(storage, "cashcarry"), null);
});

test("changed event name is stable", () => {
  assert.equal(
    COLOR_SCHEME_CHANGED_EVENT,
    "asantech:color-scheme-changed",
  );
});
