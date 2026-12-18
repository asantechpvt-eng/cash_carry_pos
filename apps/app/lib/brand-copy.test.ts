// Unit tests for the product brand copy by business type
// (lib/brand-copy.ts, retail rename 9 Nov 2026).
// Run: node --test lib/brand-copy.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getBrandCopy,
  BRAND_COPY_NEUTRAL,
  BRAND_COPY_RESTAURANT,
  BRAND_COPY_RETAIL,
  RETAIL_BRAND_FULL_NAME,
} from "./brand-copy.ts";

test("retail tenants see the new Asan POS Billing brand", () => {
  assert.deepEqual(getBrandCopy("retail"), {
    title: "Asan POS Billing",
    subtitle: "Inventory Management Software",
    fullName: "Asan POS Billing + Inventory Management Software",
  });
  assert.equal(
    RETAIL_BRAND_FULL_NAME,
    "Asan POS Billing + Inventory Management Software",
  );
  // The two lockup lines read as the full name.
  assert.equal(
    `${BRAND_COPY_RETAIL.title} + ${BRAND_COPY_RETAIL.subtitle}`,
    RETAIL_BRAND_FULL_NAME,
  );
});

test("restaurant tenants see the unchanged AsanTech POS brand", () => {
  assert.deepEqual(getBrandCopy("restaurant"), {
    title: "AsanTech POS",
    subtitle: "Restaurant Suite",
    fullName: "AsanTech POS",
  });
  assert.equal(BRAND_COPY_RESTAURANT.title, "AsanTech POS");
  assert.equal(BRAND_COPY_RESTAURANT.subtitle, "Restaurant Suite");
});

test("desi_restaurant keeps the restaurant brand (restaurant at its core)", () => {
  assert.deepEqual(getBrandCopy("desi_restaurant"), BRAND_COPY_RESTAURANT);
});

test("bakery and department_store carry the retail brand (retail-engine family, 154)", () => {
  // Owner Dec 5, 2026: no restaurant mention in the retail POS —
  // the family types that joined after the rename must not fall
  // back to "Restaurant Suite".
  assert.deepEqual(getBrandCopy("bakery"), BRAND_COPY_RETAIL);
  assert.deepEqual(getBrandCopy("department_store"), BRAND_COPY_RETAIL);
});

test("unknown / missing business types get neutral branding, never Restaurant Suite", () => {
  // Owner Dec 18, 2026: a counter whose /api/me had not answered
  // (businessType still unknown) showed "Restaurant Suite" on the
  // Cash & Carry sign-in / sidebar. Unknown names neither suite.
  for (const value of [null, undefined, "bogus", "desi", "store", 42, {}]) {
    assert.deepEqual(getBrandCopy(value), BRAND_COPY_NEUTRAL, String(value));
    assert.notEqual(getBrandCopy(value).subtitle, "Restaurant Suite");
  }
});
