// Unit tests for the split-leg reporting helpers
// (lib/retail-split-legs.ts): stored-JSON parsing, per-tender
// totals, and the per-bill detail line.
// Run: node --test lib/retail-split-legs.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatSplitLegsDetail,
  parseStoredSplitLegs,
  summarizeSplitLegs,
} from "./retail-split-legs.ts";

test("parse: parsed JSONB array and JSON text both read", () => {
  const legs = [
    { method: "cash", amountPaisa: 50000, paymentBankId: null },
    { method: "card", amountPaisa: 30000, paymentBankId: "bank-1" },
  ];
  assert.deepEqual(parseStoredSplitLegs(legs), [
    { method: "cash", amountPaisa: 50000 },
    { method: "card", amountPaisa: 30000 },
  ]);
  assert.deepEqual(parseStoredSplitLegs(JSON.stringify(legs)), [
    { method: "cash", amountPaisa: 50000 },
    { method: "card", amountPaisa: 30000 },
  ]);
});

test("parse: junk reads as no legs", () => {
  assert.deepEqual(parseStoredSplitLegs(null), []);
  assert.deepEqual(parseStoredSplitLegs("not json"), []);
  assert.deepEqual(parseStoredSplitLegs({ method: "cash" }), []);
  assert.deepEqual(parseStoredSplitLegs([{ method: "cash", amountPaisa: 0 }, { amountPaisa: 5 }, "x"]), []);
});

test("summarize: per-tender totals, biggest first, labels", () => {
  const out = summarizeSplitLegs([
    [{ method: "cash", amountPaisa: 50000 }, { method: "card", amountPaisa: 30000 }],
    [{ method: "cash", amountPaisa: 20000 }, { method: "bank_transfer", amountPaisa: 90000 }],
  ]);
  assert.deepEqual(out, [
    { method: "bank_transfer", label: "Bank Transfer", amount_paisa: 90000 },
    { method: "cash", label: "Cash", amount_paisa: 70000 },
    { method: "card", label: "Card", amount_paisa: 30000 },
  ]);
});

test("detail line: Cash Rs X + Card Rs Y", () => {
  assert.equal(
    formatSplitLegsDetail([
      { method: "cash", amountPaisa: 50000 },
      { method: "card", amountPaisa: 30050 },
    ]),
    "Cash Rs 500.00 + Card Rs 300.50",
  );
  assert.equal(formatSplitLegsDetail([]), "");
});
