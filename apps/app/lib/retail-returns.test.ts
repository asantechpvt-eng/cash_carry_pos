// Unit tests for purchase returns (lib/retail-returns.ts, 059).
// Run: node --test lib/retail-returns.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  grnLineRemainingQty,
  parsePurchaseReturnBody,
  returnLineClaimPaisa,
  returnTotalClaimPaisa,
} from "./retail-returns.ts";

const P = "11111111-1111-4111-8111-111111111111";
const G = "22222222-2222-4222-8222-222222222222";

test("claim math rounds qty x cost to integer paisa", () => {
  assert.equal(returnLineClaimPaisa(2.5, 333), 833);
  assert.equal(returnTotalClaimPaisa([{ qty: 2, cost_paisa: 100 }, { qty: 1.5, cost_paisa: 200 }]), 500);
});

test("grnLineRemainingQty is received minus sent-back, never negative", () => {
  assert.equal(grnLineRemainingQty(10, 4), 6);
  assert.equal(grnLineRemainingQty(10, 10), 0);
  assert.equal(grnLineRemainingQty(10, 12), 0);
  assert.equal(grnLineRemainingQty(2.5, 1), 1.5);
});

test("parsePurchaseReturnBody validates supplier, items, qty and cost", () => {
  const ok = parsePurchaseReturnBody({ supplierName: "Ali Traders", reason: "Damaged goods", items: [{ productId: P, qty: 3 }] });
  assert.ok("items" in ok);
  if ("items" in ok) {
    assert.equal(ok.items[0].cost_paisa, null);
    assert.equal(ok.items[0].batch_id, null);
    assert.equal(ok.reason, "Damaged goods");
    assert.equal(ok.grn_id, null);
    assert.equal(ok.items[0].grn_item_id, null);
  }
  assert.ok("error" in parsePurchaseReturnBody({ items: [{ productId: P, qty: 1 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [{ productId: P, qty: 0 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [{ productId: P, qty: 1, costPaisa: -5 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [{ qty: 1 }] }));
});

test("parsePurchaseReturnBody requires a reason (198)", () => {
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [{ productId: P, qty: 1 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", reason: "   ", items: [{ productId: P, qty: 1 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", reason: "x".repeat(201), items: [{ productId: P, qty: 1 }] }));
  const trimmed = parsePurchaseReturnBody({ supplierName: "X", reason: "  Expired stock  ", items: [{ productId: P, qty: 1 }] });
  assert.ok("reason" in trimmed && trimmed.reason === "Expired stock");
});

test("parsePurchaseReturnBody validates the GRN link (198)", () => {
  const ok = parsePurchaseReturnBody({
    supplierName: "X", reason: "Damaged", grnId: G,
    items: [{ productId: P, qty: 1, grnItemId: G }],
  });
  assert.ok("grn_id" in ok && ok.grn_id === G);
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", reason: "r", grnId: "not-a-uuid", items: [{ productId: P, qty: 1 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", reason: "r", items: [{ productId: P, qty: 1, grnItemId: G }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", reason: "r", grnId: G, items: [{ productId: P, qty: 1, grnItemId: "bad" }] }));
});
