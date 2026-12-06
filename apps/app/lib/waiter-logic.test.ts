// Unit tests for the waiter-surface rules (lib/waiter-logic.ts).
// Run: node --test lib/waiter-logic.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findWaiterForbiddenOrderField,
  validateWaiterLines,
  kitchenBadgeText,
  isDeadOrderStatus,
  waiterOrderState,
  pickWaiterName,
  resolveCreatorWaiterId,
} from "./waiter-logic.ts";

const ITEM = "11111111-1111-4111-8111-111111111111";
const ADDON = "22222222-2222-4222-8222-222222222222";

test("order body: a plain waiter create body is clean", () => {
  assert.equal(
    findWaiterForbiddenOrderField({
      branchId: "b",
      tableId: "t",
      customerId: ITEM,
      reservationId: null,
      lines: [],
    }),
    null,
  );
});

test("order body: every money field is refused, nulls are not fields", () => {
  for (const field of [
    "discountRuleId",
    "discount",
    "discountReasonId",
    "couponCode",
    "loyaltyRedeemPoints",
    "servicePercentOverride",
    "taxPercentOverride",
    "deliveryFeePaisa",
  ]) {
    assert.equal(
      findWaiterForbiddenOrderField({ [field]: field === "discount" ? { type: "percent", valuePercent: 50 } : "x" }),
      field,
      field,
    );
    assert.equal(findWaiterForbiddenOrderField({ [field]: null }), null, field);
  }
});

test("lines: the tablet's own payload shape passes", () => {
  assert.equal(
    validateWaiterLines([
      { itemId: ITEM, variantId: null, qty: 2, addons: [{ id: ADDON, qty: 1 }] },
      { itemId: ITEM, qty: 1 },
    ]),
    null,
  );
  // Not an array is prepareOrder's error to name, not this gate's.
  assert.equal(validateWaiterLines(undefined), null);
});

test("lines: client-priced and discounted lines are refused", () => {
  for (const bad of [
    { itemId: ITEM, lineDiscountPaisa: 500 },
    { itemId: ITEM, lineDiscount: 5 },
    { itemId: ITEM, price: 1 },
    { itemId: ITEM, pricePaisa: 1 },
    { itemId: ITEM, dealId: ITEM },
    { itemId: ITEM, kotRound: 9 },
  ]) {
    assert.match(validateWaiterLines([bad]) ?? "", /Line 1/, JSON.stringify(bad));
  }
});

test("lines: a free line (no itemId) is refused", () => {
  assert.match(validateWaiterLines([{ name: "Misc", qty: 1 }]) ?? "", /menu items/);
  assert.match(validateWaiterLines([{ qty: 1 }]) ?? "", /menu items/);
});

test("lines: free-priced or id-less addons are refused", () => {
  assert.match(
    validateWaiterLines([{ itemId: ITEM, addons: [{ name: "Extra", pricePaisa: 100, qty: 1 }] }]) ?? "",
    /addon/,
  );
  assert.match(
    validateWaiterLines([{ itemId: ITEM, addons: [{ qty: 1 }] }]) ?? "",
    /addon/,
  );
});

test("kitchen badge words match the Orders board exactly", () => {
  assert.equal(kitchenBadgeText("in_kitchen", false), "In kitchen — awaiting ack");
  assert.equal(kitchenBadgeText("in_kitchen", true), "Kitchen ✓ acknowledged");
  assert.equal(kitchenBadgeText("ready", true), "Ready");
  assert.equal(kitchenBadgeText("served", true), "Served");
  assert.equal(kitchenBadgeText("cancelled", false), "Kitchen cancelled");
  assert.equal(kitchenBadgeText("not_sent", false), "Not sent to kitchen");
});

test("dead order statuses are voided/refunded only — paid still owes service", () => {
  for (const s of ["voided", "refunded"]) {
    assert.equal(isDeadOrderStatus(s), true, s);
  }
  for (const s of ["paid", "open", "held", null, undefined, ""]) {
    assert.equal(isDeadOrderStatus(s), false, String(s));
  }
});

test("order state: the served order names the cashier as who takes payment", () => {
  const s = waiterOrderState({
    status: "open",
    kitchen: { state: "served", acknowledged: true },
  });
  assert.equal(s.kind, "served");
  assert.match(s.label, /waiting for the cashier to take payment/i);
});

test("order state: kitchen chain — not sent, sent, being made, ready", () => {
  assert.equal(
    waiterOrderState({ status: "open", kitchen: { state: "not_sent", acknowledged: false } }).kind,
    "not_sent",
  );
  assert.equal(waiterOrderState({ status: "open", kitchen: null }).kind, "not_sent");
  const sent = waiterOrderState({
    status: "open",
    kitchen: { state: "in_kitchen", acknowledged: false },
  });
  assert.equal(sent.kind, "in_kitchen");
  assert.match(sent.label, /Sent to the kitchen/);
  const making = waiterOrderState({
    status: "open",
    kitchen: { state: "in_kitchen", acknowledged: true },
  });
  assert.match(making.label, /being made/);
  const ready = waiterOrderState({
    status: "open",
    kitchen: { state: "ready", acknowledged: true },
  });
  assert.equal(ready.kind, "ready");
  assert.match(ready.label, /take it to the table/);
});

test("order state: bill requested outranks served — the cashier is the next move", () => {
  const s = waiterOrderState({
    status: "open",
    bill_requested: true,
    kitchen: { state: "served", acknowledged: true },
  });
  assert.equal(s.kind, "bill_requested");
  assert.match(s.label, /cashier will take the payment/);
});

test("order state: paid beats everything and names the cashier", () => {
  for (const o of [
    { status: "paid", kitchen: { state: "in_kitchen", acknowledged: false } },
    { status: "open", paid_at: "2026-10-24T00:00:00Z", bill_requested: true },
  ]) {
    const s = waiterOrderState(o);
    assert.equal(s.kind, "paid");
    assert.match(s.label, /cashier has taken the payment/);
  }
});

test("order state: held and dead orders read as parked / closed", () => {
  assert.equal(waiterOrderState({ status: "held" }).kind, "held");
  for (const status of ["voided", "refunded"]) {
    const s = waiterOrderState({ status, bill_requested: true });
    assert.equal(s.kind, "closed", status);
    assert.match(s.label, new RegExp(status));
  }
  assert.equal(
    waiterOrderState({ status: "open", kitchen: { state: "cancelled", acknowledged: false } }).kind,
    "closed",
  );
});

test("waiter attribution: picked waiter wins over the creator", () => {
  assert.equal(pickWaiterName("Ahmed", "Bilal", true), "Ahmed");
  assert.equal(pickWaiterName("Ahmed", "Bilal", false), "Ahmed");
});

test("waiter attribution: creator counts only when the creator is a waiter", () => {
  assert.equal(pickWaiterName(null, "Bilal", true), "Bilal");
  assert.equal(pickWaiterName(null, "Bilal", false), null);
  assert.equal(pickWaiterName(undefined, "Cashier A", false), null);
});

test("waiter attribution: blank names never render a blank line", () => {
  assert.equal(pickWaiterName("   ", "Bilal", true), "Bilal");
  assert.equal(pickWaiterName(null, "   ", true), null);
  assert.equal(pickWaiterName(null, null, true), null);
  assert.equal(pickWaiterName(null, null, false), null);
});

test("creator waiter id: a waiter creator resolves to himself", async () => {
  const client = {
    query: async () => ({ rows: [{ id: "waiter-1" }] }),
  };
  assert.equal(await resolveCreatorWaiterId(client, "waiter-1"), "waiter-1");
});

test("creator waiter id: a non-waiter creator resolves to nothing", async () => {
  const client = {
    query: async () => ({ rows: [] }),
  };
  assert.equal(await resolveCreatorWaiterId(client, "cashier-1"), null);
});

test("creator waiter id: the role check reaches the database", async () => {
  // The helper must ask for the WAITER role, not just any active
  // user — a cashier ringing through the waiter route must not
  // be stamped as the order's waiter.
  const seen: { text: string; params?: unknown[] }[] = [];
  const client = {
    query: async (text: string, params?: unknown[]) => {
      seen.push({ text, params });
      return { rows: [] };
    },
  };
  await resolveCreatorWaiterId(client, "someone");
  assert.equal(seen.length, 1);
  assert.match(seen[0].text, /r\.name = 'waiter'/);
  assert.deepEqual(seen[0].params, ["someone"]);
});
