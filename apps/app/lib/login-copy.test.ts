// Unit tests for the login-page copy by business type
// (lib/login-copy.ts, Xona parity Phase 0).
// Run: node --test lib/login-copy.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getLoginCopy,
  LOGIN_COPY_NEUTRAL,
  LOGIN_COPY_RESTAURANT,
  LOGIN_COPY_RETAIL,
} from "./login-copy.ts";

test("retail tenants see store wording", () => {
  assert.deepEqual(getLoginCopy("retail"), {
    subtitle: "Sign in to your store",
    emailPlaceholder: "you@store.com",
  });
  assert.equal(LOGIN_COPY_RETAIL.subtitle, "Sign in to your store");
  assert.equal(LOGIN_COPY_RETAIL.emailPlaceholder, "you@store.com");
});

test("restaurant tenants see the unchanged restaurant wording", () => {
  assert.deepEqual(getLoginCopy("restaurant"), {
    subtitle: "Sign in to your restaurant",
    emailPlaceholder: "you@restaurant.com",
  });
  assert.equal(LOGIN_COPY_RESTAURANT.subtitle, "Sign in to your restaurant");
  assert.equal(
    LOGIN_COPY_RESTAURANT.emailPlaceholder,
    "you@restaurant.com",
  );
});

test("desi_restaurant keeps the restaurant wording (restaurant at its core)", () => {
  assert.deepEqual(getLoginCopy("desi_restaurant"), LOGIN_COPY_RESTAURANT);
});

test("bakery and department_store see store wording (retail-engine family, 154)", () => {
  // Owner Dec 5, 2026: no restaurant mention in the retail POS.
  assert.deepEqual(getLoginCopy("bakery"), LOGIN_COPY_RETAIL);
  assert.deepEqual(getLoginCopy("department_store"), LOGIN_COPY_RETAIL);
});

test("unknown / missing business types get the neutral shop wording (audit fix Dec 6)", () => {
  // A device that has never signed in has no tenant signal; the
  // neutral wording names neither suite, so the Cash & Carry login
  // never says "restaurant" and a fresh restaurant device still
  // gets a plain sign-in.
  for (const value of [null, undefined, "bogus", "desi", "store", 42, {}]) {
    assert.deepEqual(getLoginCopy(value), LOGIN_COPY_NEUTRAL, String(value));
  }
  assert.equal(LOGIN_COPY_NEUTRAL.subtitle, "Sign in to your shop");
  assert.equal(LOGIN_COPY_NEUTRAL.emailPlaceholder, "you@shop.com");
});
