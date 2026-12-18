// Counter sidebar restaurant leakage (owner Dec 18, 2026 urgent
// client complaint): GENERAL Home, SALES POS Till / Orders,
// OPERATIONS Menu, STAFF Roster / Karigar Performance appeared on
// a retail counter. Root cause: unresolved business type failed
// OPEN to the ungated restaurant core, and unknown coerced to
// "restaurant" in the shell. These pins keep it permanently gone.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COUNTER_FORBIDDEN_NAV_HREFS,
  navHiddenByBusinessType,
  resolveBusinessTypeOrNull,
} from "./business-type.ts";

const LEAKED = [
  "/till",
  "/orders",
  "/menu",
  "/staff/roster",
  "/bakery/performance",
] as const;

test("unknown business type hides every nav entry (fail closed)", () => {
  for (const href of ["/", ...LEAKED, "/retail/counter", "/retail/dashboard"]) {
    assert.equal(navHiddenByBusinessType(href, null), true, href);
    assert.equal(navHiddenByBusinessType(href, undefined), true, href);
  }
});

test("retail hides the leaked restaurant/bakery entries", () => {
  for (const href of LEAKED) {
    assert.equal(navHiddenByBusinessType(href, "retail"), true, href);
  }
  assert.equal(navHiddenByBusinessType("/retail/counter", "retail"), false);
});

test("restaurant keeps its own core (no regression)", () => {
  for (const href of ["/till", "/orders", "/menu"]) {
    assert.equal(navHiddenByBusinessType(href, "restaurant"), false, href);
    assert.equal(navHiddenByBusinessType(href, "desi_restaurant"), false, href);
  }
});

test("counter forbidden set covers the whole leaked menu", () => {
  for (const href of LEAKED) {
    assert.ok(COUNTER_FORBIDDEN_NAV_HREFS.has(href), href);
  }
  // Retail counter work itself is never forbidden.
  for (const href of ["/retail/counter", "/retail/day-close", "/my-salary"]) {
    assert.ok(!COUNTER_FORBIDDEN_NAV_HREFS.has(href), href);
  }
});

test("unknown business type resolves to null, never restaurant", () => {
  assert.equal(resolveBusinessTypeOrNull(null), null);
  assert.equal(resolveBusinessTypeOrNull(undefined), null);
  assert.equal(resolveBusinessTypeOrNull("bogus"), null);
  assert.equal(resolveBusinessTypeOrNull("retail"), "retail");
  assert.equal(resolveBusinessTypeOrNull("restaurant"), "restaurant");
});
