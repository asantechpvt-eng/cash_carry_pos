// Unit tests for stock counts + adjustments (lib/retail-stock-counts.ts, 057).
// Run: node --test lib/retail-stock-counts.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeVariance,
  parseAdjustmentBody,
  parseBatchEditBody,
  parseBinCode,
  parseCountEntryBody,
  parseCreateCountBody,
  planFefoDelta,
  shapeCountLineForView,
} from "./retail-stock-counts.ts";

const P = "11111111-1111-4111-8111-111111111111";
const B1 = "22222222-2222-4222-8222-222222222222";
const B2 = "33333333-3333-4333-8333-333333333333";

test("computeVariance is counted minus expected at 3dp", () => {
  assert.equal(computeVariance(10, 8), -2);
  assert.equal(computeVariance(2.5, 2.75), 0.25);
  assert.equal(computeVariance(0, 0), 0);
});

test("planFefoDelta: additions land on the last batch; removals go FEFO", () => {
  const batches = [{ id: B1, qty_on_hand: 5 }, { id: B2, qty_on_hand: 7 }];
  assert.deepEqual(planFefoDelta(batches, 3), [{ batch_id: B2, delta: 3 }]);
  assert.deepEqual(planFefoDelta(batches, -8), [
    { batch_id: B1, delta: -5 },
    { batch_id: B2, delta: -3 },
  ]);
  assert.equal(planFefoDelta(batches, -20), null);
  assert.deepEqual(planFefoDelta([], 2), []);
  assert.deepEqual(planFefoDelta(batches, 0), []);
});

test("blind view hides expected and variance until finalized", () => {
  const line = { id: "x", expected_qty: 10, counted_qty: 8, variance_qty: -2 };
  const hidden = shapeCountLineForView(line, { blind: true, status: "draft" });
  assert.equal(hidden.expected_qty, null);
  assert.equal(hidden.variance_qty, null);
  assert.equal(hidden.counted_qty, 8);
  assert.equal(shapeCountLineForView(line, { blind: true, status: "finalized" }).expected_qty, 10);
  assert.equal(shapeCountLineForView(line, { blind: false, status: "draft" }).expected_qty, 10);
});

test("parseCreateCountBody / parseCountEntryBody validate shapes", () => {
  assert.deepEqual(parseCreateCountBody({}), { location_id: null, count_type: "full", blind: null });
  assert.ok("error" in parseCreateCountBody({ countType: "partial" }));
  assert.ok("error" in parseCreateCountBody({ locationId: "nope" }));
  const entry = parseCountEntryBody({ lines: [{ lineId: B1, countedQty: 0 }] });
  assert.ok("lines" in entry);
  assert.ok("error" in parseCountEntryBody({ lines: [{ lineId: B1, countedQty: -1 }] }));
  assert.ok("error" in parseCountEntryBody({ lines: [] }));
});

test("parseAdjustmentBody requires reason, rejects zero delta and count_variance", () => {
  const ok = parseAdjustmentBody({ productId: P, qtyDelta: -2, reasonCode: "damage", note: "  broken  " });
  assert.ok("product_id" in ok);
  if ("product_id" in ok) {
    assert.equal(ok.qty_delta, -2);
    assert.equal(ok.note, "broken");
  }
  assert.ok("error" in parseAdjustmentBody({ productId: P, qtyDelta: 0, reasonCode: "damage" }));
  assert.ok("error" in parseAdjustmentBody({ productId: P, qtyDelta: 1, reasonCode: "count_variance" }));
  assert.ok("error" in parseAdjustmentBody({ productId: P, qtyDelta: 1, reasonCode: "magic" }));
  assert.ok("error" in parseAdjustmentBody({ qtyDelta: 1, reasonCode: "damage" }));
});

test("parseBinCode trims, clears on empty, caps length", () => {
  assert.deepEqual(parseBinCode("  A-12 "), { bin_code: "A-12" });
  assert.deepEqual(parseBinCode(""), { bin_code: null });
  assert.deepEqual(parseBinCode(null), { bin_code: null });
  assert.ok("error" in parseBinCode("x".repeat(61)));
  assert.ok("error" in parseBinCode(42));
});

test("parseBatchEditBody: cost / expiry / bin edits, expiry clear, rejects junk", () => {
  const today = "2026-12-07";
  const full = parseBatchEditBody(
    { batchId: B1, costPaisa: 165000, expiryDate: "2027-06-01", binCode: " A-1 " },
    today,
  );
  assert.deepEqual(full, { batch_id: B1, bin_code: "A-1", cost_paisa: 165000, expiry_date: "2027-06-01" });
  // Cost-only edit; expiry untouched.
  assert.deepEqual(parseBatchEditBody({ batchId: B1, costPaisa: 0 }, today), {
    batch_id: B1,
    cost_paisa: 0,
  });
  // Explicit null clears the expiry.
  assert.deepEqual(parseBatchEditBody({ batchId: B1, expiryDate: null }, today), {
    batch_id: B1,
    expiry_date: null,
  });
  assert.deepEqual(parseBatchEditBody({ batchId: B1, expiryDate: "" }, today), {
    batch_id: B1,
    expiry_date: null,
  });
  // Bin-only edit keeps the bin path working.
  assert.deepEqual(parseBatchEditBody({ batchId: B1, binCode: "" }, today), {
    batch_id: B1,
    bin_code: null,
  });
  // MFG (owner Dec 12, 2026 sticker MFG): set, clear, rejects a
  // future date and a malformed one.
  assert.deepEqual(parseBatchEditBody({ batchId: B1, mfgDate: "2026-11-01" }, today), {
    batch_id: B1,
    mfg_date: "2026-11-01",
  });
  assert.deepEqual(parseBatchEditBody({ batchId: B1, mfgDate: null }, today), {
    batch_id: B1,
    mfg_date: null,
  });
  assert.deepEqual(parseBatchEditBody({ batchId: B1, mfgDate: "" }, today), {
    batch_id: B1,
    mfg_date: null,
  });
  assert.ok("error" in parseBatchEditBody({ batchId: B1, mfgDate: "2026-12-08" }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1, mfgDate: "2026-02-31" }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1, mfgDate: "last week" }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1 }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: "nope", costPaisa: 100 }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1, costPaisa: -5 }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1, costPaisa: 10.5 }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1, expiryDate: "2026-12-06" }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1, expiryDate: "2026-02-31" }, today));
  assert.ok("error" in parseBatchEditBody({ batchId: B1, expiryDate: "tomorrow" }, today));
});
