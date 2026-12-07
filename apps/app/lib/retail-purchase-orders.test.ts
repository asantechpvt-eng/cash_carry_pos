// Purchase orders (167, Phase 1) — pure parse / status / totals.
// Run: npm test (apps/app/package.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parsePoBody,
  poStatusAfterApprove,
  poStatusAfterReceive,
  poTotalPaisa,
  isPoStatus,
  PO_CANCELLABLE,
} from "./retail-purchase-orders.ts";

const UUID = "11111111-2222-3333-4444-555555555555";
const UUID2 = "66666666-7777-8888-9999-000000000000";

test("parsePoBody accepts a full camelCase body and trims names", () => {
  const parsed = parsePoBody({
    supplierName: "  Ali Traders ",
    supplierId: UUID,
    branchId: UUID2,
    note: "Urgent",
    items: [
      { productId: UUID, qty: 10, costPaisa: 13800, batchNo: "M-DEC", expiryDate: "2027-01-01" },
      { productId: UUID2, qty: 2.5, costPaisa: 34000, expiryDate: "2027-01-01" },
    ],
  });
  assert.ok(!("error" in parsed));
  assert.equal(parsed.supplierName, "Ali Traders");
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[1].qty, 2.5);
  assert.equal(parsed.items[1].batchNo, null);
});

test("parsePoBody accepts snake_case spellings too", () => {
  const parsed = parsePoBody({
    supplier_name: "Ali Traders",
    items: [{ product_id: UUID, qty: "5", cost_paisa: 100, expiry_date: "2027-01-01" }],
  });
  assert.ok(!("error" in parsed));
  assert.equal(parsed.items[0].qty, 5);
});

test("parsePoBody refuses an empty supplier, no items, bad qty, bad cost", () => {
  assert.equal((parsePoBody({ supplierName: " ", items: [{ productId: UUID, qty: 1, costPaisa: 1 }] }) as { error: string }).error, "Supplier name is required.");
  assert.equal((parsePoBody({ supplierName: "Ali", items: [] }) as { error: string }).error, "Add at least one item to the order.");
  assert.equal((parsePoBody({ supplierName: "Ali", items: [{ productId: UUID, qty: 0, costPaisa: 1 }] }) as { error: string }).error, "Each order line needs a quantity greater than 0.");
  assert.equal((parsePoBody({ supplierName: "Ali", items: [{ productId: UUID, qty: 1, costPaisa: -5 }] }) as { error: string }).error, "Each order line needs a cost of 0 or more.");
  assert.equal((parsePoBody({ supplierName: "Ali", items: [{ productId: "not-a-uuid", qty: 1, costPaisa: 1 }] }) as { error: string }).error, "Each order line needs a valid product.");
  assert.equal((parsePoBody({ supplierName: "Ali", items: [{ productId: UUID, qty: 1, costPaisa: 1, expiryDate: "01-01-2027" }] }) as { error: string }).error, "Expiry date must be YYYY-MM-DD.");
  // Expiry is optional (owner Dec 7, 2026) — a line without one
  // parses with expiryDate null.
  const noExpiry = parsePoBody({ supplierName: "Ali", items: [{ productId: UUID, qty: 1, costPaisa: 1 }] });
  assert.ok(!("error" in noExpiry));
  if (!("error" in noExpiry)) assert.equal(noExpiry.items[0].expiryDate, null);
  assert.equal((parsePoBody({ supplierName: "Ali", items: [{ productId: UUID, qty: 1, costPaisa: 1, expiryDate: "2020-01-01" }] }) as { error: string }).error, "Expiry date must be today or later — expired stock cannot be ordered.");
});

test("poTotalPaisa rounds per line like GRNs (fractional qty)", () => {
  assert.equal(poTotalPaisa([{ qty: 1.25, costPaisa: 13800 }]), 17250);
  assert.equal(
    poTotalPaisa([
      { qty: 10, costPaisa: 13800 },
      { qty: 2.5, costPaisa: 34000 },
    ]),
    138000 + 85000,
  );
});

test("poStatusAfterReceive: all lines done → received, some → partly", () => {
  assert.equal(
    poStatusAfterReceive([
      { qty: 10, qtyReceived: 10 },
      { qty: 2.5, qtyReceived: 2.5 },
    ]),
    "received",
  );
  assert.equal(
    poStatusAfterReceive([
      { qty: 10, qtyReceived: 10 },
      { qty: 2.5, qtyReceived: 1 },
    ]),
    "partially_received",
  );
  // Fractional rounding: 2.499 received against 2.5 ordered is not done.
  assert.equal(
    poStatusAfterReceive([{ qty: 2.5, qtyReceived: 2.499 }]),
    "partially_received",
  );
});

test("poStatusAfterApprove: approval on → approved, off → ordered", () => {
  assert.equal(poStatusAfterApprove(true), "approved");
  assert.equal(poStatusAfterApprove(false), "ordered");
});

test("isPoStatus + cancellable: received can never be cancelled", () => {
  assert.equal(isPoStatus("received"), true);
  assert.equal(isPoStatus("shipped"), false);
  assert.ok(PO_CANCELLABLE.includes("draft"));
  assert.ok(PO_CANCELLABLE.includes("ordered"));
  assert.ok(!PO_CANCELLABLE.includes("received"));
  assert.ok(!PO_CANCELLABLE.includes("partially_received"));
});
