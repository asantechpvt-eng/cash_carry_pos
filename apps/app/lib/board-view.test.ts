// Unit tests for the Live Orders board view rules (lib/board-view.ts).
// Run: node --test lib/board-view.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  showKitchenBadge,
  isPaidNoKitchenWorkOutstanding,
  liveBoardOrders,
  type BoardViewOrder,
} from "./board-view.ts";

const KITCHEN_STATES = ["in_kitchen", "ready", "served", "cancelled", "not_sent"];

function row(status: string, state: string): BoardViewOrder {
  return { status, kitchen: { state } };
}

test("showKitchenBadge: a paid card NEVER carries a kitchen tag, whatever the kitchen state", () => {
  for (const state of KITCHEN_STATES) {
    assert.equal(showKitchenBadge(row("paid", state)), false, `paid/${state}`);
  }
});

test("showKitchenBadge: open and held cards keep their kitchen tag in every state", () => {
  for (const status of ["open", "held"]) {
    for (const state of KITCHEN_STATES) {
      assert.equal(showKitchenBadge(row(status, state)), true, `${status}/${state}`);
    }
  }
});

test("isPaidNoKitchenWorkOutstanding: paid + served / not_sent / cancelled — no kitchen work remains", () => {
  for (const state of ["served", "not_sent", "cancelled"]) {
    assert.equal(isPaidNoKitchenWorkOutstanding(row("paid", state)), true, `paid/${state}`);
  }
});

test("isPaidNoKitchenWorkOutstanding: paid + in_kitchen / ready still has kitchen work outstanding", () => {
  for (const state of ["in_kitchen", "ready"]) {
    assert.equal(isPaidNoKitchenWorkOutstanding(row("paid", state)), false, `paid/${state}`);
  }
});

test("isPaidNoKitchenWorkOutstanding: an unpaid order is never clear, whatever the kitchen state", () => {
  for (const status of ["open", "held", "voided", "refunded"]) {
    for (const state of KITCHEN_STATES) {
      assert.equal(
        isPaidNoKitchenWorkOutstanding(row(status, state)),
        false,
        `${status}/${state}`,
      );
    }
  }
});

test("liveBoardOrders: removes exactly the paid orders with no kitchen work outstanding", () => {
  const orders = [
    row("open", "in_kitchen"),
    row("paid", "in_kitchen"), // paid, kitchen still working — stays, tagless
    row("paid", "served"), // served — leaves
    row("held", "not_sent"),
    row("paid", "ready"), // cooked but not handed over — stays
    row("paid", "not_sent"), // no ticket ever fired — leaves (extension)
    row("paid", "cancelled"), // every ticket cancelled — leaves (extension)
    row("open", "served"), // unpaid is never filtered, even if served
    row("open", "not_sent"), // unpaid, never sent — stays
    row("held", "cancelled"), // unpaid, tickets cancelled — stays
  ];
  const live = liveBoardOrders(orders);
  assert.equal(live.length, orders.length - 3);
  assert.deepEqual(
    live,
    orders.filter((o) => !isPaidNoKitchenWorkOutstanding(o)),
  );
  assert.equal(live.includes(orders[2]), false);
  assert.equal(live.includes(orders[5]), false);
  assert.equal(live.includes(orders[6]), false);
});

test("liveBoardOrders: empty input and no-op cases", () => {
  assert.deepEqual(liveBoardOrders([]), []);
  const orders = [row("open", "not_sent"), row("held", "in_kitchen")];
  assert.deepEqual(liveBoardOrders(orders), orders);
});
