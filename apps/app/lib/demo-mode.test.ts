import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEMO_BRAND_COLOR,
  DEMO_OWNER_USERNAME,
  DEMO_TAGLINE,
  DEMO_TENANT_SLUG,
  DEMO_POWERED_BY,
  DEMO_SHOP_NAME,
  demoConcurrentSessionsAllowed,
  demoPoweredBy,
  demoShopName,
  demoShopNameOr,
  isDemoMode,
} from "./demo-mode.ts";

function withDemo<T>(on: boolean, fn: () => T): T {
  const prevPublic = process.env.NEXT_PUBLIC_DEMO_MODE;
  const prevServer = process.env.DEMO_MODE;
  if (on) process.env.NEXT_PUBLIC_DEMO_MODE = "1";
  else {
    delete process.env.NEXT_PUBLIC_DEMO_MODE;
    delete process.env.DEMO_MODE;
  }
  try {
    return fn();
  } finally {
    if (prevPublic === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE;
    else process.env.NEXT_PUBLIC_DEMO_MODE = prevPublic;
    if (prevServer === undefined) delete process.env.DEMO_MODE;
    else process.env.DEMO_MODE = prevServer;
  }
}

test("demo mode off: names pass through untouched", () => {
  withDemo(false, () => {
    assert.equal(isDemoMode(), false);
    assert.equal(demoShopName("Alkareem Cash and Carry"), "Alkareem Cash and Carry");
    assert.equal(demoShopNameOr(null, "AsanTech Retail POS"), "AsanTech Retail POS");
    assert.equal(demoShopNameOr("My Shop", "Fallback"), "My Shop");
    assert.equal(demoPoweredBy("Powered by asanaipos.com"), "Powered by asanaipos.com");
  });
});

test("demo mode on: only the demo name shows", () => {
  withDemo(true, () => {
    assert.equal(isDemoMode(), true);
    assert.equal(demoShopName("Alkareem Cash and Carry"), DEMO_SHOP_NAME);
    assert.equal(demoShopName(null), DEMO_SHOP_NAME);
    assert.equal(demoShopNameOr("Alkareem Cash and Carry", "x"), DEMO_SHOP_NAME);
    assert.equal(demoPoweredBy("Powered by asanaipos.com"), DEMO_POWERED_BY);
  });
});

test("demo shared login: concurrent demo1 sessions only in demo mode", () => {
  // Live: one account, one active login (unchanged).
  withDemo(false, () => {
    assert.equal(demoConcurrentSessionsAllowed(), false);
  });
  // Demo: every prospect signs in as demo1 — nobody is refused
  // or kicked by another visitor (lib/active-session.ts).
  withDemo(true, () => {
    assert.equal(demoConcurrentSessionsAllowed(), true);
  });
});

test("demo login username is plain demo1, no @ (owner Dec 21)", () => {
  assert.equal(DEMO_OWNER_USERNAME, "demo1");
  assert.ok(!DEMO_OWNER_USERNAME.includes("@"));
});

test("demo identity is Demo Bakery only, English, no branding (Dec 22, 2026)", () => {
  assert.equal(DEMO_SHOP_NAME, "Demo Bakery");
  assert.equal(DEMO_TENANT_SLUG, "demo-bakery");
  assert.equal(DEMO_TAGLINE, "Demo Bakery \u2022 Sample Data");
  assert.equal(DEMO_POWERED_BY, "Demo bakery \u2014 sample data only");
  assert.equal(DEMO_BRAND_COLOR, "#7c4a21");
});
