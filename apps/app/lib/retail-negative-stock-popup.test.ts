// Unit tests for the negative-stock punch-time decision
// (lib/retail-negative-stock-popup.ts, owner Dec 9 2026 ~08:38
// Nimbus-style Yes/No popup).
// Run: node --test lib/retail-negative-stock-popup.test.ts
// (Owner Jan 1 2027 flipped the popup default to OFF: an absent
// popupEnabled now means NO popup. The original ask-path tests
// below therefore pass popupEnabled: true explicitly — they pin
// the popup-ON decision and its figures, unchanged.)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  negativeStockAddDecision,
  punchApprovalsCover,
} from "./retail-negative-stock-popup.ts";

test("0 stock, toggle ON (allow): ask Yes/No", () => {
  const d = negativeStockAddDecision({
    mode: "allow",
    stockQty: 0,
    alreadyInBillBaseQty: 0,
    addBaseQty: 1,
    popupEnabled: true,
  });
  assert.equal(d.action, "ask");
  assert.equal(d.required, 1);
  assert.equal(d.available, 0);
  assert.equal(d.shortfall, 1);
});

test("0 stock, warn mode: ask Yes/No at punch time", () => {
  const d = negativeStockAddDecision({
    mode: "warn",
    stockQty: 0,
    alreadyInBillBaseQty: 0,
    addBaseQty: 1,
    popupEnabled: true,
  });
  assert.equal(d.action, "ask");
});

test("0 stock, toggle OFF (block): refuse, no Yes path", () => {
  const d = negativeStockAddDecision({
    mode: "block",
    stockQty: 0,
    alreadyInBillBaseQty: 0,
    addBaseQty: 1,
  });
  assert.equal(d.action, "refuse");
});

test("sufficient stock: add silently in every mode", () => {
  for (const mode of ["block", "warn", "allow"] as const) {
    const d = negativeStockAddDecision({
      mode,
      stockQty: 10,
      alreadyInBillBaseQty: 0,
      addBaseQty: 3,
    });
    assert.equal(d.action, "add", mode);
    assert.equal(d.shortfall, 0);
  }
});

test("exactly at stock: add silently (not short)", () => {
  const d = negativeStockAddDecision({
    mode: "allow",
    stockQty: 5,
    alreadyInBillBaseQty: 2,
    addBaseQty: 3,
  });
  assert.equal(d.action, "add");
  assert.equal(d.required, 5);
});

test("qty exceeds stock (stock 2, add 5): ask with exact figures", () => {
  const d = negativeStockAddDecision({
    mode: "allow",
    stockQty: 2,
    alreadyInBillBaseQty: 0,
    addBaseQty: 5,
    popupEnabled: true,
  });
  assert.equal(d.action, "ask");
  assert.equal(d.required, 5);
  assert.equal(d.available, 2);
  assert.equal(d.shortfall, 3);
});

test("re-scan growth past stock asks again", () => {
  // 2 already on the bill (stock was 2, no ask then); one more
  // scan takes the bill to 3 > 2.
  const d = negativeStockAddDecision({
    mode: "allow",
    stockQty: 2,
    alreadyInBillBaseQty: 2,
    addBaseQty: 1,
    popupEnabled: true,
  });
  assert.equal(d.action, "ask");
  assert.equal(d.required, 3);
  assert.equal(d.shortfall, 1);
});

test("already-negative stock: any add asks", () => {
  const d = negativeStockAddDecision({
    mode: "allow",
    stockQty: -5,
    alreadyInBillBaseQty: 0,
    addBaseQty: 1,
    popupEnabled: true,
  });
  assert.equal(d.action, "ask");
  assert.equal(d.available, -5);
  assert.equal(d.shortfall, 6);
});

test("pack unit base qty: carton of 12 against stock 10 asks", () => {
  const d = negativeStockAddDecision({
    mode: "allow",
    stockQty: 10,
    alreadyInBillBaseQty: 0,
    addBaseQty: 12,
    popupEnabled: true,
  });
  assert.equal(d.action, "ask");
  assert.equal(d.shortfall, 2);
});

test("fractional (scale) qty milli-exact: 0.5 kg against 0.4 asks, against 0.5 adds", () => {
  assert.equal(
    negativeStockAddDecision({
      mode: "allow",
      stockQty: 0.4,
      alreadyInBillBaseQty: 0,
      addBaseQty: 0.5,
      popupEnabled: true,
    }).action,
    "ask",
  );
  assert.equal(
    negativeStockAddDecision({
      mode: "allow",
      stockQty: 0.5,
      alreadyInBillBaseQty: 0,
      addBaseQty: 0.5,
    }).action,
    "add",
  );
});

test("non-positive add never asks and is never refused", () => {
  for (const mode of ["block", "warn", "allow"] as const) {
    assert.equal(
      negativeStockAddDecision({
        mode,
        stockQty: 0,
        alreadyInBillBaseQty: 0,
        addBaseQty: 0,
      }).action,
      "add",
      mode,
    );
    assert.equal(
      negativeStockAddDecision({
        mode,
        stockQty: 0,
        alreadyInBillBaseQty: 5,
        addBaseQty: -2,
      }).action,
      "add",
      mode,
    );
  }
});

test("punchApprovalsCover: approved shortfall does not double-ask", () => {
  const approvals = new Map([["p1", 5]]);
  assert.equal(
    punchApprovalsCover(approvals, [{ productId: "p1", required: 5 }]),
    true,
  );
  // Bill later grew past the approved qty (grid edit): ask again.
  assert.equal(
    punchApprovalsCover(approvals, [{ productId: "p1", required: 6 }]),
    false,
  );
  // A product never approved at punch time: ask.
  assert.equal(
    punchApprovalsCover(approvals, [{ productId: "p2", required: 1 }]),
    false,
  );
  // No shortfalls: trivially covered.
  assert.equal(punchApprovalsCover(approvals, []), true);
});

test("popup OFF (owner Jan 1 2027): a short add lands directly in warn and allow, shortfall still measured", () => {
  for (const mode of ["warn", "allow"] as const) {
    const d = negativeStockAddDecision({
      mode,
      stockQty: 0,
      alreadyInBillBaseQty: 0,
      addBaseQty: 2,
      popupEnabled: false,
    });
    assert.equal(d.action, "add", mode);
    assert.equal(d.shortfall, 2, mode);
    assert.equal(d.required, 2, mode);
  }
});

test("popup OFF: block mode still refuses — block is not a popup", () => {
  const d = negativeStockAddDecision({
    mode: "block",
    stockQty: 0,
    alreadyInBillBaseQty: 0,
    addBaseQty: 1,
    popupEnabled: false,
  });
  assert.equal(d.action, "refuse");
});

test("popup ON (explicit true): a short add asks, exactly as before", () => {
  const d = negativeStockAddDecision({
    mode: "warn",
    stockQty: 1,
    alreadyInBillBaseQty: 0,
    addBaseQty: 3,
    popupEnabled: true,
  });
  assert.equal(d.action, "ask");
});

test("popup absent: the owner's default is OFF (Jan 1 2027) — a short add lands directly", () => {
  const d = negativeStockAddDecision({
    mode: "warn",
    stockQty: 1,
    alreadyInBillBaseQty: 0,
    addBaseQty: 3,
    popupEnabled: undefined,
  });
  assert.equal(d.action, "add");
  assert.equal(d.shortfall, 2);
});

test("popup OFF with enough stock: plain add, no shortfall", () => {
  const d = negativeStockAddDecision({
    mode: "warn",
    stockQty: 10,
    alreadyInBillBaseQty: 0,
    addBaseQty: 3,
    popupEnabled: false,
  });
  assert.equal(d.action, "add");
  assert.equal(d.shortfall, 0);
});
