// Unit tests for the bakery P1 leftover write-off pure rules
// (lib/bakery-leftovers.ts, 164). Run:
// npm test lib/bakery-leftovers.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LEFTOVER_REASONS,
  isLeftoverReason,
  parseLeftoverBody,
} from "./bakery-leftovers.ts";

const PRODUCT = "11111111-1111-4111-8111-111111111111";
const BATCH = "22222222-2222-4222-8222-222222222222";

test("the five standard reasons exist and match exactly", () => {
  assert.deepEqual([...LEFTOVER_REASONS], ["Stale", "Damaged", "Expired", "Unsold", "Other"]);
  for (const reason of LEFTOVER_REASONS) {
    assert.equal(isLeftoverReason(reason), true);
  }
  assert.equal(isLeftoverReason("stale"), false);
});

test("write-off body: a valid write-off parses; the batch is optional (FEFO without it)", () => {
  const withBatch = parseLeftoverBody({
    writeoffDate: "2026-11-10",
    productId: PRODUCT,
    batchId: BATCH,
    qty: 2.5,
    reason: "Stale",
  });
  assert.equal("writeoff" in withBatch, true);
  const withoutBatch = parseLeftoverBody({
    writeoffDate: "2026-11-10",
    productId: PRODUCT,
    qty: 1,
    reason: "Left unsold at closing",
  });
  assert.equal("writeoff" in withoutBatch, true);
  if ("writeoff" in withoutBatch) {
    assert.equal(withoutBatch.writeoff.batchId, null);
  }
});

test("write-off body: no reason, no quantity, or a bad date refuses — in plain words", () => {
  assert.match(
    (parseLeftoverBody({ writeoffDate: "2026-11-10", productId: PRODUCT, qty: 1, reason: "  " }) as { error: string }).error,
    /reason/,
  );
  assert.match(
    (parseLeftoverBody({ writeoffDate: "2026-11-10", productId: PRODUCT, qty: 0, reason: "Stale" }) as { error: string }).error,
    /qty/,
  );
  assert.match(
    (parseLeftoverBody({ writeoffDate: "10-11-2026", productId: PRODUCT, qty: 1, reason: "Stale" }) as { error: string }).error,
    /YYYY-MM-DD/,
  );
  assert.match(
    (parseLeftoverBody({ writeoffDate: "2026-11-10", productId: "nope", qty: 1, reason: "Stale" }) as { error: string }).error,
    /product/,
  );
});
