// Unit tests for the bakery settings helpers (lib/bakery-settings.ts,
// 144, Phase B/D1). Defaults: karkhana ON, shelf life 7 days.
// Run: node --test lib/bakery-settings.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BAKERY_SHELF_LIFE_DEFAULT_DAYS,
  parseBakeryOnboarding,
  resolveBakerySettings,
} from "./bakery-settings.ts";

test("the default shelf life is 7 days", () => {
  assert.equal(BAKERY_SHELF_LIFE_DEFAULT_DAYS, 7);
});

test("resolveBakerySettings defaults to karkhana ON and 7 days", () => {
  assert.deepEqual(resolveBakerySettings(null), {
    bakery_karkhana_enabled: true,
    bakery_shelf_life_default_days: 7,
  });
  assert.deepEqual(resolveBakerySettings(undefined), {
    bakery_karkhana_enabled: true,
    bakery_shelf_life_default_days: 7,
  });
  assert.deepEqual(resolveBakerySettings({}), {
    bakery_karkhana_enabled: true,
    bakery_shelf_life_default_days: 7,
  });
});

test("resolveBakerySettings keeps a stored karkhana OFF and a stored shelf life", () => {
  assert.deepEqual(
    resolveBakerySettings({
      bakery_karkhana_enabled: false,
      bakery_shelf_life_default_days: 3,
    }),
    { bakery_karkhana_enabled: false, bakery_shelf_life_default_days: 3 },
  );
  assert.deepEqual(
    resolveBakerySettings({
      bakery_karkhana_enabled: true,
      bakery_shelf_life_default_days: 365,
    }),
    { bakery_karkhana_enabled: true, bakery_shelf_life_default_days: 365 },
  );
});

test("resolveBakerySettings falls back to 7 for an out-of-range or non-numeric shelf life", () => {
  assert.equal(
    resolveBakerySettings({ bakery_shelf_life_default_days: 0 })
      .bakery_shelf_life_default_days,
    7,
  );
  assert.equal(
    resolveBakerySettings({ bakery_shelf_life_default_days: 366 })
      .bakery_shelf_life_default_days,
    7,
  );
  assert.equal(
    resolveBakerySettings({ bakery_shelf_life_default_days: "abc" })
      .bakery_shelf_life_default_days,
    7,
  );
  // A numeric string from the DB still parses.
  assert.equal(
    resolveBakerySettings({ bakery_shelf_life_default_days: "14" })
      .bakery_shelf_life_default_days,
    14,
  );
});

test("parseBakeryOnboarding defaults to karkhana ON and 7 days when nothing is sent", () => {
  assert.deepEqual(parseBakeryOnboarding({}), {
    karkhanaEnabled: true,
    shelfLifeDefaultDays: 7,
  });
  assert.deepEqual(
    parseBakeryOnboarding({ bakeryKarkhanaEnabled: undefined }),
    { karkhanaEnabled: true, shelfLifeDefaultDays: 7 },
  );
});

test("parseBakeryOnboarding accepts an explicit karkhana OFF and a shelf life in 1–365", () => {
  assert.deepEqual(
    parseBakeryOnboarding({
      bakeryKarkhanaEnabled: false,
      bakeryShelfLifeDefaultDays: 30,
    }),
    { karkhanaEnabled: false, shelfLifeDefaultDays: 30 },
  );
  assert.deepEqual(
    parseBakeryOnboarding({ bakeryShelfLifeDefaultDays: 1 }),
    { karkhanaEnabled: true, shelfLifeDefaultDays: 1 },
  );
  assert.deepEqual(
    parseBakeryOnboarding({ bakeryShelfLifeDefaultDays: 365 }),
    { karkhanaEnabled: true, shelfLifeDefaultDays: 365 },
  );
  // snake_case keys from a raw body work too.
  assert.deepEqual(
    parseBakeryOnboarding({
      bakery_karkhana_enabled: false,
      bakery_shelf_life_default_days: 5,
    }),
    { karkhanaEnabled: false, shelfLifeDefaultDays: 5 },
  );
});

test("parseBakeryOnboarding rejects a bad shelf life with a plain message", () => {
  for (const bad of [0, 366, -1, 1.5, "7", true, NaN]) {
    const parsed = parseBakeryOnboarding({ bakeryShelfLifeDefaultDays: bad });
    assert.ok("error" in parsed, JSON.stringify(bad));
    assert.match(parsed.error, /1 and 365/);
  }
});

test("parseBakeryOnboarding rejects a non-boolean karkhana flag", () => {
  const parsed = parseBakeryOnboarding({ bakeryKarkhanaEnabled: "yes" });
  assert.ok("error" in parsed);
  assert.match(parsed.error, /boolean/);
});
