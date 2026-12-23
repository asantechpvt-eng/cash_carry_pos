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

const ALKAREEM = "#9c4a44"; // soft AK brick (owner Dec 21)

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

test("resolve: akcc (pos.akcc.pk) with NO scheme renders soft AK, never emerald", () => {
  // Owner Dec 24 2026: the fresh akcc tenant has no saved scheme —
  // it must still paint the Alkareem scheme, not the generic
  // emerald ASAN defaults from the screenshot.
  for (const mode of ["light", "dark"] as const) {
    const vars = resolveColorSchemeVars({
      businessType: "retail",
      colorScheme: null,
      brandColor: null,
      mode,
      tenantSlug: "akcc",
    });
    assert.ok(vars, mode);
    assert.equal(vars["--brand-grad-2"], ALKAREEM, mode);
    assert.equal(vars["--brand-solid"], ALKAREEM, mode);
  }
});

test("resolve: cashcarry with NO scheme still renders soft AK, never emerald", () => {
  // Owner Dec 16 + Dec 21: with nothing saved the soft AK defaults
  // apply (active item = --brand-grad-2), neutral surface tokens
  // replace the mint-green CSS defaults, success stays soft green
  // (Cash+ sense only).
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
    assert.equal(vars["--color-success"], mode === "light" ? "#2e7d5b" : "#3d9970", mode);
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
  // The old Alkareem green — and the saturated 16-Dec red — saved
  // anywhere remap to the soft brick (owner Dec 21).
  const remapped = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: { dark: { primary: "#1fa84a", buttonBg: "#1fa84a" } },
    brandColor: "#1fa84a",
    mode: "dark",
    tenantSlug: "cashcarry",
  });
  assert.equal(remapped?.["--brand-grad-2"], ALKAREEM);
  const softened = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: { dark: { primary: "#c1272d", buttonBg: "#c1272d" } },
    brandColor: "#c1272d",
    mode: "dark",
    tenantSlug: "cashcarry",
  });
  assert.equal(softened?.["--brand-grad-2"], ALKAREEM);
  assert.equal(softened?.["--brand-solid"], ALKAREEM);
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
  assert.equal(vars["--color-accent"], "#c9a86a"); // soft gold
  assert.equal(vars["--color-success"], "#3d9970");
  assert.equal(vars["--color-success-text"], DEFAULT_SUCCESS_TEXT);
  assert.equal(vars["--color-app"], "#171615");
  assert.equal(vars["--color-panel"], "#201e1c");
  assert.equal(vars["--color-ink"], "#f2ede8");
  const light = resolveColorSchemeVars({
    businessType: "retail",
    colorScheme: DEFAULT_COLOR_SCHEME,
    brandColor: ALKAREEM,
    mode: "light",
  });
  assert.ok(light);
  assert.equal(light["--color-accent"], "#8a4038");
  assert.equal(light["--color-app"], "#f4f1ec");
  assert.equal(light["--color-panel"], "#ffffff");
  assert.equal(light["--color-ink"], "#161311");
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
      // Button text clears the full WCAG AA bar (4.5:1) in the
      // soft scheme — white on muted brick is 6.0:1.
      assert.ok(
        contrastRatio(m.buttonText, m.buttonBg) >= 4.5,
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

test("themes: at least 10 soft themes, black text, Cash+ green kept", () => {
  assert.ok(COLOR_SCHEME_PRESETS.length >= 10, "atleast 10 themes");
  const ids = new Set(COLOR_SCHEME_PRESETS.map((p) => p.id));
  assert.equal(ids.size, COLOR_SCHEME_PRESETS.length, "unique theme ids");
  for (const preset of COLOR_SCHEME_PRESETS) {
    // Owner Dec 21: text black kro, off white na hon — light text
    // near-black, contrast on bg/surface strong.
    assert.ok(
      contrastRatio(preset.scheme.light.text, "#ffffff") >= 12,
      `${preset.id} light text near-black`,
    );
    assert.ok(
      contrastRatio(preset.scheme.light.text, preset.scheme.light.background) >= 10,
      `${preset.id} light text clear on background`,
    );
    // Cash+ success stays soft green in both modes.
    assert.equal(preset.scheme.light.success, "#2e7d5b", preset.id);
    assert.equal(preset.scheme.dark.success, "#3d9970", preset.id);
    const vars = resolveColorSchemeVars({
      businessType: "retail",
      colorScheme: preset.scheme,
      mode: "light",
      tenantSlug: "cashcarry",
    });
    assert.ok(vars);
    assert.equal(vars["--color-ink"], preset.scheme.light.text);
    assert.ok(
      contrastRatio(vars["--color-muted"], preset.scheme.light.surface) >= 7,
      `${preset.id} secondary text dark readable`,
    );
    // Owner Dec 21: dark mode icon restored — every theme's dark
    // palette is soft and readable (same theme, dark version).
    const darkVars = resolveColorSchemeVars({
      businessType: "retail",
      colorScheme: preset.scheme,
      mode: "dark",
      tenantSlug: "cashcarry",
    });
    assert.ok(darkVars);
    assert.equal(darkVars["--color-ink"], preset.scheme.dark.text);
    assert.ok(
      contrastRatio(preset.scheme.dark.text, preset.scheme.dark.surface) >= 10,
      `${preset.id} dark text clear on surface`,
    );
    assert.ok(
      contrastRatio(darkVars["--color-muted"], preset.scheme.dark.surface) >= 4.5,
      `${preset.id} dark secondary text readable`,
    );
  }
});
