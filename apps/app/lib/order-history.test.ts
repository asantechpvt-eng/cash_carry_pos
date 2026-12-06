// Unit tests for the Orders → History list helpers
// (lib/order-history.ts): the at-a-glance items summary and the
// "Handled by" label. Run: node --test lib/order-history.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  composeLineName,
  formatItemsSummary,
  handledByLabel,
  HISTORY_ITEMS_PREVIEW,
} from "./order-history.ts";

// ---- composeLineName -------------------------------------------------------

test("composeLineName: a plain line keeps its bare name", () => {
  assert.equal(composeLineName("Naan", null), "Naan");
  assert.equal(composeLineName("Naan", undefined), "Naan");
  assert.equal(composeLineName("Naan", ""), "Naan");
});

test("composeLineName: a variant rides in parentheses, like the detail view", () => {
  assert.equal(composeLineName("Zinger Burger", "Large"), "Zinger Burger (Large)");
  assert.equal(composeLineName("Chicken Karahi", "Full"), "Chicken Karahi (Full)");
});

// ---- formatItemsSummary ----------------------------------------------------

test("formatItemsSummary: an order with no lines yields the empty string", () => {
  assert.equal(formatItemsSummary([], 0), "");
});

test("formatItemsSummary: a single line is name ×qty", () => {
  assert.equal(formatItemsSummary([{ name: "Naan", qty: 4 }], 1), "Naan ×4");
});

test("formatItemsSummary: exactly the preview count shows every line, no tail", () => {
  const lines = [
    { name: "Chicken Karahi", qty: 1 },
    { name: "Naan", qty: 4 },
    { name: "Mint Margarita", qty: 2 },
  ];
  assert.equal(lines.length, HISTORY_ITEMS_PREVIEW);
  assert.equal(
    formatItemsSummary(lines, 3),
    "Chicken Karahi ×1, Naan ×4, Mint Margarita ×2",
  );
});

test("formatItemsSummary: lines beyond the preview become a count, never an ellipsis", () => {
  const lines = [
    { name: "Chicken Karahi", qty: 1 },
    { name: "Naan", qty: 4 },
    { name: "Mint Margarita", qty: 2 },
  ];
  const s = formatItemsSummary(lines, 5);
  assert.equal(s, "Chicken Karahi ×1, Naan ×4, Mint Margarita ×2 +2 more");
  assert.ok(!s.includes("…") && !s.includes("..."));
});

test("formatItemsSummary: extra lines handed in are still capped at the preview", () => {
  const lines = [
    { name: "A", qty: 1 },
    { name: "B", qty: 1 },
    { name: "C", qty: 1 },
    { name: "D", qty: 1 },
    { name: "E", qty: 1 },
  ];
  assert.equal(formatItemsSummary(lines, 5), "A ×1, B ×1, C ×1 +2 more");
});

test("formatItemsSummary: item names are carried WHOLE — never cut mid-word", () => {
  const longName = "KKR Special Chicken Karahi with Extra Green Chillies";
  const s = formatItemsSummary(
    [
      { name: longName, qty: 1 },
      { name: "Raita", qty: 2 },
    ],
    2,
  );
  assert.equal(s, `${longName} ×1, Raita ×2`);
  assert.ok(s.includes(longName));
});

test("formatItemsSummary: a stale total below the shown lines never yields a negative tail", () => {
  const lines = [
    { name: "Naan", qty: 4 },
    { name: "Raita", qty: 1 },
  ];
  const s = formatItemsSummary(lines, 1);
  assert.equal(s, "Naan ×4, Raita ×1");
  assert.ok(!s.includes("+"));
});

// ---- handledByLabel --------------------------------------------------------

test("handledByLabel: a cashier-created order shows the cashier's name", () => {
  assert.equal(handledByLabel("Ali Raza"), "Ali Raza");
});

test("handledByLabel: a waiter-created order keeps the WAITER's name (attribution survives cashier payment)", () => {
  // The history route resolves created_by_name from orders.created_by —
  // the user who rang the order. A waiter order paid later by a cashier
  // still carries the waiter here; the label passes that name through.
  assert.equal(handledByLabel("Bilal Ahmed"), "Bilal Ahmed");
});

test("handledByLabel: no recorded handler shows a truthful dash, never an invented name", () => {
  assert.equal(handledByLabel(null), "—");
  assert.equal(handledByLabel(undefined), "—");
  assert.equal(handledByLabel(""), "—");
  assert.equal(handledByLabel("   "), "—");
});
