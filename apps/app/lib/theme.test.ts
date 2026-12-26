// Unit tests for light/dark mode preference (lib/theme.ts).
// Owner Dec 21 2026: header dark mode icon restored alongside the
// 12 Settings themes — light default black text, dark is each
// user's own choice on the device.
// Owner Dec 26 2026: page load par purani dark theme ka jhatka —
// the pre-paint script must resolve the RETAIL choice (per-user
// key / device mirror), not only the platform key.
// Run: node --test lib/theme.test.ts (from apps/app).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveRetailTheme,
  retailThemeStorageKey,
  retailThemeKeyFromBootIdentity,
  resolvePrePaintTheme,
  BOOT_IDENTITY_STORAGE_KEY,
  RETAIL_FAMILY_TYPES,
  RETAIL_THEME_LAST_KEY,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
} from "./theme.ts";
import { BOOT_IDENTITY_KEY } from "./boot-identity.ts";
import { RETAIL_FAMILY_BUSINESS_TYPES } from "./business-type.ts";

test("retail default is light; only explicit dark opens dark", () => {
  assert.equal(resolveRetailTheme(null), "light");
  assert.equal(resolveRetailTheme(undefined), "light");
  assert.equal(resolveRetailTheme("light"), "light");
  assert.equal(resolveRetailTheme("dark"), "dark");
  assert.equal(resolveRetailTheme("junk"), "light");
});

test("retail preference is per tenant + user, case-insensitive", () => {
  const owner = retailThemeStorageKey("cashcarry", "Usman");
  const counter = retailThemeStorageKey("cashcarry", "counter1");
  assert.notEqual(owner, counter);
  assert.equal(owner, retailThemeStorageKey("CashCarry", "usman"));
  assert.ok(owner.startsWith("asantech-theme-retail:"));
  assert.notEqual(owner, RETAIL_THEME_LAST_KEY);
});

test("pre-paint literals stay in sync with their source modules", () => {
  assert.equal(BOOT_IDENTITY_STORAGE_KEY, BOOT_IDENTITY_KEY);
  assert.deepEqual(
    [...RETAIL_FAMILY_TYPES],
    [...RETAIL_FAMILY_BUSINESS_TYPES],
  );
  assert.ok(THEME_INIT_SCRIPT.includes(BOOT_IDENTITY_KEY));
  assert.ok(THEME_INIT_SCRIPT.includes(RETAIL_THEME_LAST_KEY));
  assert.ok(THEME_INIT_SCRIPT.includes(THEME_STORAGE_KEY));
});

function bootRaw(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    v: 1,
    savedAt: "2026-12-26T00:00:00.000Z",
    tenant: { id: "t1", name: "Alkareem", slug: "cashcarry" },
    user: { id: "u1", full_name: "Usman", email: "Usman" },
    role: "owner",
    features: null,
    pinVerified: true,
    subscription: null,
    businessType: "retail",
    ...overrides,
  });
}

test("boot identity resolves to that user's own retail key", () => {
  assert.equal(
    retailThemeKeyFromBootIdentity(bootRaw()),
    retailThemeStorageKey("cashcarry", "usman"),
  );
  assert.equal(
    retailThemeKeyFromBootIdentity(bootRaw({ businessType: "bakery" })),
    retailThemeStorageKey("cashcarry", "usman"),
  );
  // Restaurant/platform identities never take the retail path.
  assert.equal(
    retailThemeKeyFromBootIdentity(bootRaw({ businessType: "restaurant" })),
    null,
  );
  assert.equal(
    retailThemeKeyFromBootIdentity(bootRaw({ businessType: "desi_restaurant" })),
    null,
  );
  assert.equal(retailThemeKeyFromBootIdentity(bootRaw({ tenant: null })), null);
  assert.equal(retailThemeKeyFromBootIdentity(bootRaw({ user: null })), null);
  assert.equal(retailThemeKeyFromBootIdentity(null), null);
  assert.equal(retailThemeKeyFromBootIdentity("not json"), null);
});

test("pre-paint resolution order: per-user, then mirror, then platform", () => {
  // Retail user with an explicit dark choice opens dark — even if
  // the platform key says light.
  assert.equal(
    resolvePrePaintTheme({ retailStored: "dark", retailLast: "light", platform: "light" }),
    "dark",
  );
  // Retail user who never toggled opens LIGHT (retail default) —
  // the exact case that used to flash dark on every load.
  assert.equal(
    resolvePrePaintTheme({ retailStored: null, retailLast: null, platform: null }),
    "light",
  );
  assert.equal(
    resolvePrePaintTheme({ retailStored: "light", platform: "dark" }),
    "light",
  );
  // No boot identity: the mirror (login screen source) decides.
  assert.equal(resolvePrePaintTheme({ retailLast: "dark", platform: "light" }), "dark");
  assert.equal(resolvePrePaintTheme({ retailLast: "light", platform: "dark" }), "light");
  // No retail trace at all: platform rule unchanged.
  assert.equal(resolvePrePaintTheme({ retailLast: null, platform: "light" }), "light");
  assert.equal(resolvePrePaintTheme({ retailLast: null, platform: "dark" }), "dark");
  assert.equal(resolvePrePaintTheme({}), "dark");
});

/** Run THEME_INIT_SCRIPT against a fake DOM/storage and return the
 *  resulting data-theme attribute (undefined = dark default). */
function runInitScript(entries: Record<string, string>): string | undefined {
  const store = new Map(Object.entries(entries));
  const fakeWindow = {
    localStorage: {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    },
  };
  const fakeDocument = { documentElement: { dataset: {} as Record<string, string> } };
  const fn = new Function("window", "document", THEME_INIT_SCRIPT);
  fn(fakeWindow, fakeDocument);
  return fakeDocument.documentElement.dataset.theme;
}

test("init script: retail device opens light pre-paint (no dark flash)", () => {
  // Owner who never toggled: only the boot identity exists.
  assert.equal(runInitScript({ [BOOT_IDENTITY_KEY]: bootRaw() }), "light");
  // Counter whose own choice is dark opens dark from first paint.
  assert.equal(
    runInitScript({
      [BOOT_IDENTITY_KEY]: bootRaw(),
      [retailThemeStorageKey("cashcarry", "usman")]: "dark",
    }),
    undefined,
  );
  // Boot identity cleared: the device mirror still resolves retail.
  assert.equal(runInitScript({ [RETAIL_THEME_LAST_KEY]: "light" }), "light");
  assert.equal(runInitScript({ [RETAIL_THEME_LAST_KEY]: "dark" }), undefined);
});

test("init script: platform/restaurant behaviour is unchanged", () => {
  assert.equal(runInitScript({}), undefined);
  assert.equal(runInitScript({ [THEME_STORAGE_KEY]: "light" }), "light");
  assert.equal(runInitScript({ [THEME_STORAGE_KEY]: "dark" }), undefined);
  // A restaurant boot identity must NOT trigger the retail default.
  assert.equal(
    runInitScript({ [BOOT_IDENTITY_KEY]: bootRaw({ businessType: "restaurant" }) }),
    undefined,
  );
  // A corrupt boot identity falls through to the platform rule.
  assert.equal(
    runInitScript({ [BOOT_IDENTITY_KEY]: "{broken", [THEME_STORAGE_KEY]: "light" }),
    "light",
  );
});
