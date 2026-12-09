// FIFO allocation tests (owner Dec 10, 2026 ~02:17).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocatePayment,
  allocationNoteSuffix,
  outstandingPurchases,
} from "./retail-payment-allocation.ts";

const entries = [
  { kind: "purchase", amount_paisa: 10000, ref: "GRN-1", created_at: "2026-12-01T10:00:00Z" },
  { kind: "purchase", amount_paisa: 5000, ref: "GRN-2", created_at: "2026-12-05T10:00:00Z" },
  { kind: "payment", amount_paisa: -4000, ref: null, created_at: "2026-12-06T10:00:00Z" },
];

test("outstanding: oldest purchase paid first, exact remaining", () => {
  const out = outstandingPurchases(entries, ["purchase", "opening"], ["payment", "return"]);
  assert.deepEqual(
    out.map((p) => [p.ref, p.total_paisa, p.paid_paisa, p.remaining_paisa]),
    [
      ["GRN-1", 10000, 4000, 6000],
      ["GRN-2", 5000, 0, 5000],
    ],
  );
});

test("allocate new payment across GRNs oldest-first", () => {
  const out = outstandingPurchases(entries, ["purchase"], ["payment"]);
  const lines = allocatePayment(out, 8000);
  assert.deepEqual(
    lines.map((l) => [l.ref, l.allocated_paisa, l.remaining_after_paisa]),
    [
      ["GRN-1", 6000, 0],
      ["GRN-2", 2000, 3000],
    ],
  );
  assert.equal(allocationNoteSuffix(lines), "Against GRN-1, GRN-2");
});
