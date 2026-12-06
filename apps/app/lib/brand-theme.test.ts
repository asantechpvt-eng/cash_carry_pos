// Unit tests for whole-dashboard brand theming (lib/brand-theme.ts,
// owner correction 19 Oct 2026: the tenant brand colour themes the
// whole dashboard, not just the Desi till).
// Run: node --test lib/brand-theme.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BRAND_CACHE_KEY,
  BRAND_THEME_VAR_NAMES,
  TILL_SNAPSHOT_KEY,
  brandThemeVars,
  loadCachedBrandColor,
  readTillSnapshotBrandColor,
  resolveBrandTheme,
  saveCachedBrandColor,
} from "./brand-theme.ts";
import { MemoryKeyValueStorage } from "./boot-identity.ts";
import { brandRgba, relativeLuminance } from "./brand-color.ts";

const CRIMSON = "#C8102E";
const ROYAL_BLUE = "#1D4ED8";

test("a set colour resolves a full variable map built from the palette", () => {
  const vars = brandThemeVars(CRIMSON, "dark");
  assert.ok(vars);
  // The accent itself drives the gradient mid-stop and solid fills.
  assert.equal(vars["--brand-grad-2"], "#c8102e");
  assert.equal(vars["--brand-solid"], "#c8102e");
  assert.equal(vars["--brand-focus-border"], "#c8102e");
  // Alpha surfaces come from brandRgba of the same colour.
  assert.equal(vars["--brand-nav-hover"], brandRgba(CRIMSON, 0.07));
  assert.equal(vars["--brand-shadow-25"], brandRgba(CRIMSON, 0.25));
  assert.equal(vars["--brand-ring-soft"], brandRgba(CRIMSON, 0.3));
  // Every emitted value is a concrete CSS value, and the map is
  // exactly the applier's cleanup list.
  for (const [name, value] of Object.entries(vars)) {
    assert.equal(typeof value, "string", name);
    assert.ok(value.length > 0, name);
  }
  assert.deepEqual(
    Object.keys(vars).sort(),
    [...BRAND_THEME_VAR_NAMES].sort(),
  );
});

test("the guarded accent text differs per mode for a deep colour", () => {
  const dark = brandThemeVars(ROYAL_BLUE, "dark");
  const light = brandThemeVars(ROYAL_BLUE, "light");
  assert.ok(dark && light);
  // On the dark panel the text step must lighten to stay readable;
  // on white it stays deep. The two modes never share one value.
  assert.notEqual(dark["--color-accent"], light["--color-accent"]);
  assert.ok(
    relativeLuminance(dark["--color-accent"]) >
      relativeLuminance(light["--color-accent"]),
  );
  // The glow keeps the theme's own alpha per mode.
  assert.equal(dark["--brand-glow-color"], brandRgba(ROYAL_BLUE, 0.45));
  assert.equal(light["--brand-glow-color"], brandRgba(ROYAL_BLUE, 0.35));
});

test("unset colour emits NO variable overrides", () => {
  for (const unset of [null, undefined, "", "   ", 42, {}, []]) {
    assert.equal(brandThemeVars(unset, "dark"), null);
    assert.equal(brandThemeVars(unset, "light"), null);
  }
});

test("a junk stored value normalizes to the default orange, like the till", () => {
  const vars = brandThemeVars("not-a-color", "dark");
  assert.ok(vars);
  assert.equal(vars["--brand-grad-2"], "#f97316");
});

test("resolveBrandTheme: desi + retail-family tenants with a colour are themed", () => {
  const base = { brandColor: CRIMSON, mode: "dark" as const };
  assert.ok(resolveBrandTheme({ ...base, businessType: "desi_restaurant" }));
  // Retail family joined the gate with the Alkareem branding
  // order (6 Dec 2026) — cashcarry themes from its saved colour.
  assert.ok(resolveBrandTheme({ ...base, businessType: "retail" }));
  assert.ok(resolveBrandTheme({ ...base, businessType: "bakery" }));
  assert.ok(resolveBrandTheme({ ...base, businessType: "department_store" }));
  // Restaurant tenants still get NOTHING — even hypothetically
  // carrying a value (their settings payloads never carry the
  // key at all).
  assert.equal(resolveBrandTheme({ ...base, businessType: "restaurant" }), null);
  assert.equal(resolveBrandTheme({ ...base, businessType: null }), null);
  assert.equal(resolveBrandTheme({ ...base, businessType: undefined }), null);
  assert.equal(resolveBrandTheme({ ...base, businessType: "DESI_RESTAURANT" }), null);
  // A tenant with no saved colour stays on the defaults.
  assert.equal(
    resolveBrandTheme({ businessType: "desi_restaurant", brandColor: null, mode: "dark" }),
    null,
  );
  assert.equal(
    resolveBrandTheme({ businessType: "retail", brandColor: null, mode: "dark" }),
    null,
  );
});

test("brand cache round-trips per tenant slug", () => {
  const s = new MemoryKeyValueStorage();
  saveCachedBrandColor(s, "kkrrestaurant", CRIMSON);
  assert.equal(loadCachedBrandColor(s, "kkrrestaurant"), "#c8102e");
  // Another tenant on the same device never inherits the colour.
  assert.equal(loadCachedBrandColor(s, "cheezenes"), null);
  assert.equal(loadCachedBrandColor(s, null), null);
  assert.ok(s.get(BRAND_CACHE_KEY));
  // Reset to default removes the slot outright.
  saveCachedBrandColor(s, "kkrrestaurant", null);
  assert.equal(loadCachedBrandColor(s, "kkrrestaurant"), null);
  assert.equal(s.get(BRAND_CACHE_KEY), null);
  // A junk value is never cached.
  saveCachedBrandColor(s, "kkrrestaurant", "junk");
  assert.equal(loadCachedBrandColor(s, "kkrrestaurant"), null);
});

test("the till offline snapshot is a readable fallback channel", () => {
  const s = new MemoryKeyValueStorage();
  assert.equal(readTillSnapshotBrandColor(s), null);
  s.set(
    TILL_SNAPSHOT_KEY,
    JSON.stringify({ settings: { brand_color: "#166534" } }),
  );
  assert.equal(readTillSnapshotBrandColor(s), "#166534");
  s.set(TILL_SNAPSHOT_KEY, "{not json");
  assert.equal(readTillSnapshotBrandColor(s), null);
  s.set(TILL_SNAPSHOT_KEY, JSON.stringify({ settings: { brand_color: "junk" } }));
  assert.equal(readTillSnapshotBrandColor(s), null);
  s.set(TILL_SNAPSHOT_KEY, JSON.stringify({ settings: null }));
  assert.equal(readTillSnapshotBrandColor(s), null);
});
