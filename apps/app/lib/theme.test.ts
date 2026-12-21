// Unit tests for light/dark mode preference (lib/theme.ts).
// Owner Dec 21 2026: header dark mode icon restored alongside the
// 12 Settings themes — light default black text, dark is each
// user's own choice on the device.
// Run: node --test lib/theme.test.ts (from apps/app).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveRetailTheme,
  retailThemeStorageKey,
  RETAIL_THEME_LAST_KEY,
} from "./theme.ts";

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
