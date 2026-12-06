import { test } from "node:test";
import assert from "node:assert/strict";
import {
  batchesAtLocation,
  canTransferAction,
  locationLabel,
  nextTransferStatus,
  parseLocationBody,
  parseTransferBody,
  planDispatchAllocation,
  planReceiveMerges,
  sameLocation,
  totalSourceQty,
  type SourceBatch,
} from "./retail-transfer.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const L1 = "33333333-3333-4333-8333-333333333333";
const L2 = "44444444-4444-4444-8444-444444444444";
const B1 = "55555555-5555-4555-8555-555555555555";
const B2 = "66666666-6666-4666-8666-666666666666";
const B3 = "77777777-7777-4777-8777-777777777777";

function batch(
  id: string,
  qty: number,
  location_id: string | null,
  extra: Partial<SourceBatch> = {},
): SourceBatch {
  return {
    id,
    batch_no: `BN-${id.slice(0, 4)}`,
    expiry_date: null,
    qty_on_hand: qty,
    cost_paisa: 100,
    location_id,
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Locations
// ---------------------------------------------------------------------------

test("sameLocation: NULL (main store) matches only NULL", () => {
  assert.equal(sameLocation(null, null), true);
  assert.equal(sameLocation(L1, L1), true);
  assert.equal(sameLocation(null, L1), false);
  assert.equal(sameLocation(L1, null), false);
  assert.equal(sameLocation(L1, L2), false);
});

test("locationLabel names the main store and resolves ids", () => {
  const names = new Map([[L1, "City Godown"]]);
  assert.equal(locationLabel(null, names), "Main Store");
  assert.equal(locationLabel(L1, names), "City Godown");
  assert.equal(locationLabel(L2, names), "Unknown Location");
});

test("parseLocationBody accepts store/godown and trims the name", () => {
  const parsed = parseLocationBody({ name: "  City Godown  ", kind: "godown" });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.deepEqual(parsed, { name: "City Godown", kind: "godown", branch_id: null });
  const withBranch = parseLocationBody({ name: "Shop", kind: "store", branchId: L1 });
  assert.ok(!("error" in withBranch));
  if (!("error" in withBranch)) assert.equal(withBranch.branch_id, L1);
});

test("parseLocationBody rejects missing name, bad kind and bad branch id", () => {
  assert.ok("error" in parseLocationBody({ kind: "store" }));
  assert.ok("error" in parseLocationBody({ name: "   ", kind: "store" }));
  assert.ok("error" in parseLocationBody({ name: "X", kind: "warehouse" }));
  assert.ok("error" in parseLocationBody({ name: "X", kind: "store", branchId: "nope" }));
});

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

test("state machine: dispatch only from draft, receive only from in_transit", () => {
  assert.equal(canTransferAction("draft", "dispatch"), true);
  assert.equal(canTransferAction("in_transit", "dispatch"), false);
  assert.equal(canTransferAction("received", "dispatch"), false);
  assert.equal(canTransferAction("in_transit", "receive"), true);
  assert.equal(canTransferAction("draft", "receive"), false);
  assert.equal(nextTransferStatus("draft", "dispatch"), "in_transit");
  assert.equal(nextTransferStatus("in_transit", "receive"), "received");
});

test("state machine: cancel from draft or in_transit only; terminal states refuse everything", () => {
  assert.equal(canTransferAction("draft", "cancel"), true);
  assert.equal(canTransferAction("in_transit", "cancel"), true);
  assert.equal(nextTransferStatus("in_transit", "cancel"), "cancelled");
  for (const status of ["received", "cancelled"]) {
    for (const action of ["dispatch", "receive", "cancel"] as const) {
      assert.equal(canTransferAction(status, action), false);
      assert.equal(nextTransferStatus(status, action), null);
    }
  }
});

// ---------------------------------------------------------------------------
// Transfer body parsing
// ---------------------------------------------------------------------------

test("parseTransferBody: omitted locations mean the main store; batch is optional", () => {
  const parsed = parseTransferBody({
    toLocationId: L1,
    items: [{ productId: P1, qty: 5 }],
  });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.from_location_id, null);
  assert.equal(parsed.to_location_id, L1);
  assert.deepEqual(parsed.items, [{ product_id: P1, qty: 5, batch_id: null }]);
  const withBatch = parseTransferBody({
    fromLocationId: L1,
    items: [{ productId: P1, qty: 2.5, batchId: B1 }],
  });
  assert.ok(!("error" in withBatch));
  if (!("error" in withBatch)) assert.equal(withBatch.items[0].batch_id, B1);
});

test("parseTransferBody rejects same source/destination — including two main stores", () => {
  assert.ok("error" in parseTransferBody({ items: [{ productId: P1, qty: 1 }] }));
  assert.ok(
    "error" in
      parseTransferBody({
        fromLocationId: L1,
        toLocationId: L1,
        items: [{ productId: P1, qty: 1 }],
      }),
  );
});

test("parseTransferBody rejects empty items, bad product, bad qty and bad batch id", () => {
  assert.ok("error" in parseTransferBody({ toLocationId: L1, items: [] }));
  assert.ok("error" in parseTransferBody({ toLocationId: L1, items: [{ productId: "x", qty: 1 }] }));
  assert.ok("error" in parseTransferBody({ toLocationId: L1, items: [{ productId: P1, qty: 0 }] }));
  assert.ok("error" in parseTransferBody({ toLocationId: L1, items: [{ productId: P1, qty: 1.0001 }] }));
  assert.ok(
    "error" in
      parseTransferBody({
        toLocationId: L1,
        items: [{ productId: P1, qty: 1, batchId: "nope" }],
      }),
  );
});

// ---------------------------------------------------------------------------
// Dispatch allocation
// ---------------------------------------------------------------------------

test("batchesAtLocation filters by location with NULL matching the main store only", () => {
  const all = [batch(B1, 5, null), batch(B2, 7, L1), batch(B3, 9, L2)];
  assert.deepEqual(batchesAtLocation(all, null).map((b) => b.id), [B1]);
  assert.deepEqual(batchesAtLocation(all, L1).map((b) => b.id), [B2]);
});

test("planDispatchAllocation FEFO splits across batches in order, milli-unit exact", () => {
  const pool = [
    batch(B1, 2.5, null, { expiry_date: "2026-12-01" }),
    batch(B2, 4.25, null, { expiry_date: "2027-03-01" }),
    batch(B3, 10, null, { expiry_date: null }),
  ];
  const plan = planDispatchAllocation(pool, 5.125, null);
  assert.ok(plan);
  assert.deepEqual(
    plan!.map((a) => [a.batch_id, a.qty]),
    [
      [B1, 2.5],
      [B2, 2.625],
    ],
  );
  assert.equal(totalSourceQty(pool), 16.75);
});

test("planDispatchAllocation returns null when the source cannot cover the quantity", () => {
  const pool = [batch(B1, 3, null), batch(B2, 2, null)];
  assert.equal(planDispatchAllocation(pool, 5.001, null), null);
  assert.ok(planDispatchAllocation(pool, 5, null));
  assert.deepEqual(planDispatchAllocation(pool, 0, null), []);
});

test("planDispatchAllocation with a chosen batch uses only that batch", () => {
  const pool = [batch(B1, 10, null), batch(B2, 3, null)];
  const plan = planDispatchAllocation(pool, 2, B2);
  assert.deepEqual(plan!.map((a) => a.batch_id), [B2]);
  // The chosen batch alone cannot cover more than it holds, even
  // though the pool as a whole could.
  assert.equal(planDispatchAllocation(pool, 3.5, B2), null);
  // A batch that is not at the source location is not in the pool.
  assert.equal(planDispatchAllocation(pool, 1, B3), null);
});

// ---------------------------------------------------------------------------
// Receive merge planning
// ---------------------------------------------------------------------------

test("planReceiveMerges merges same product+batch+expiry at the destination and sums qty", () => {
  const plans = planReceiveMerges(
    [
      { product_id: P1, batch_id: B1, batch_no: "BN1", expiry_date: "2027-01-01", cost_paisa: 100, qty: 5 },
      { product_id: P1, batch_id: B2, batch_no: "BN1", expiry_date: "2027-01-01", cost_paisa: 120, qty: 7 },
      { product_id: P1, batch_id: B3, batch_no: "BN1", expiry_date: "2027-06-01", cost_paisa: 100, qty: 3 },
      { product_id: P2, batch_id: B1, batch_no: "BN1", expiry_date: "2027-01-01", cost_paisa: 100, qty: 2 },
    ],
    L2,
  );
  assert.equal(plans.length, 3);
  const merged = plans.find(
    (p) => p.product_id === P1 && p.expiry_date === "2027-01-01",
  );
  assert.equal(merged?.qty, 12);
  // (DoE combined) Weighted average, same rule as GRN merges: 5 @
  // 100 + 7 @ 120 → (500 + 840) / 12 = 111.67 → 112 — the old
  // "latest cost wins" repriced the plan to 120.
  assert.equal(merged?.cost_paisa, 112);
  assert.equal(merged?.location_id, L2);
});

test("planReceiveMerges to the main store carries a NULL location", () => {
  const plans = planReceiveMerges(
    [
      { product_id: P1, batch_id: B1, batch_no: "BN1", expiry_date: null, cost_paisa: 50, qty: 1.5 },
    ],
    null,
  );
  assert.equal(plans.length, 1);
  assert.equal(plans[0].location_id, null);
  assert.equal(plans[0].qty, 1.5);
});
