import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEMO_POWERED_BY,
  DEMO_SHOP_NAME,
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
