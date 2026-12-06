// Unit tests for purchase returns (lib/retail-returns.ts, 059).
// Run: node --test lib/retail-returns.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePurchaseReturnBody,
  returnLineClaimPaisa,
  returnTotalClaimPaisa,
} from "./retail-returns.ts";

const P = "11111111-1111-4111-8111-111111111111";

test("claim math rounds qty x cost to integer paisa", () => {
  assert.equal(returnLineClaimPaisa(2.5, 333), 833);
  assert.equal(returnTotalClaimPaisa([{ qty: 2, cost_paisa: 100 }, { qty: 1.5, cost_paisa: 200 }]), 500);
});

test("parsePurchaseReturnBody validates supplier, items, qty and cost", () => {
  const ok = parsePurchaseReturnBody({ supplierName: "Ali Traders", items: [{ productId: P, qty: 3 }] });
  assert.ok("items" in ok);
  if ("items" in ok) {
    assert.equal(ok.items[0].cost_paisa, null);
    assert.equal(ok.items[0].batch_id, null);
  }
  assert.ok("error" in parsePurchaseReturnBody({ items: [{ productId: P, qty: 1 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [{ productId: P, qty: 0 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [{ productId: P, qty: 1, costPaisa: -5 }] }));
  assert.ok("error" in parsePurchaseReturnBody({ supplierName: "X", items: [{ qty: 1 }] }));
});
