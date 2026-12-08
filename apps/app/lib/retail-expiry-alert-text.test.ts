// Retail near-expiry alert text tests — run: node --test
// lib/retail-expiry-alert-text.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRetailExpiryAlert,
  daysUntilExpiry,
} from "./retail-expiry-alert-text.ts";

test("daysUntilExpiry: date-only math, today = 0", () => {
  assert.equal(daysUntilExpiry("2026-12-12", "2026-12-12"), 0);
  assert.equal(daysUntilExpiry("2026-12-16", "2026-12-12"), 4);
  assert.equal(daysUntilExpiry("2026-12-13", "2026-12-12"), 1);
  assert.equal(daysUntilExpiry("2026-12-11", "2026-12-12"), -1);
  assert.equal(daysUntilExpiry("not-a-date", "2026-12-12"), null);
});

test("buildRetailExpiryAlert: title counts, body names nearest with days left + qty", () => {
  const out = buildRetailExpiryAlert({
    expiring: [
      { product_name: "Basmati Rice 5kg", expiry_date: "2026-12-16", qty_on_hand: 12 },
      { product_name: "Cooking Oil 1L", expiry_date: "2026-12-13", qty_on_hand: 3 },
    ],
    expiredCount: 0,
    today: "2026-12-12",
  });
  assert.equal(out.title, "2 items expiring soon");
  assert.equal(out.totalCount, 2);
  assert.match(out.body, /Basmati Rice 5kg — expires Dec 16 \(4 days left\), 12 units/);
  assert.match(out.body, /Cooking Oil 1L — expires tomorrow, 3 units/);
});

test("buildRetailExpiryAlert: today / tomorrow wording, singular item", () => {
  const out = buildRetailExpiryAlert({
    expiring: [{ product_name: "Milk 1L", expiry_date: "2026-12-12", qty_on_hand: 1 }],
    expiredCount: 0,
    today: "2026-12-12",
  });
  assert.equal(out.title, "1 item expiring soon");
  assert.match(out.body, /Milk 1L — expires today, 1 unit/);
});

test("buildRetailExpiryAlert: more than 3 items fold into 'and N more'", () => {
  const out = buildRetailExpiryAlert({
    expiring: [1, 2, 3, 4, 5].map((n) => ({
      product_name: `Item ${n}`,
      expiry_date: "2026-12-20",
      qty_on_hand: n,
    })),
    expiredCount: 0,
    today: "2026-12-12",
  });
  assert.equal(out.title, "5 items expiring soon");
  assert.match(out.body, /and 2 more/);
  assert.doesNotMatch(out.body, /Item 4/);
});

test("buildRetailExpiryAlert: expired count joins the title and the body", () => {
  const out = buildRetailExpiryAlert({
    expiring: [{ product_name: "Tea 500g", expiry_date: "2026-12-14", qty_on_hand: 2 }],
    expiredCount: 2,
    today: "2026-12-12",
  });
  assert.equal(out.title, "2 items expired · 1 item expiring soon");
  assert.match(out.body, /2 items already expired/);
});

test("buildRetailExpiryAlert: expired-only has a clear-the-stock body", () => {
  const out = buildRetailExpiryAlert({
    expiring: [],
    expiredCount: 1,
    today: "2026-12-12",
  });
  assert.equal(out.title, "1 item expired");
  assert.match(out.body, /open Stock to clear them/);
});
