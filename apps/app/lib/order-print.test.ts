// Unit tests for the shared order detail's print mapping
// (lib/order-print.ts): which slip an order prints. The unpaid
// guest-check bill (stamped NOT A PAID RECEIPT, "please pay at the
// counter") may ONLY ever be chosen for a genuinely open/held
// order; every settled or terminal state prints the stored receipt
// whose status badge states the order's truth.
// Run: node --test lib/order-print.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { orderPrintChoice } from "./order-print.ts";

test("paid prints the stored receipt as a reprint", () => {
  const c = orderPrintChoice("paid");
  assert.equal(c.kind, "receipt");
  assert.equal(c.label, "Print receipt");
  assert.equal(c.overlayTitle(2), "Receipt — order #2 (reprint)");
});

test("open and held print the unpaid guest-check bill", () => {
  for (const status of ["open", "held"]) {
    const c = orderPrintChoice(status);
    assert.equal(c.kind, "bill", status);
    assert.equal(c.label, "Print bill", status);
    assert.equal(c.overlayTitle(9), "Bill — order #9 (not paid)", status);
  }
});

test("voided and refunded print the stored receipt — never the pay-at-the-counter bill", () => {
  for (const status of ["voided", "refunded"]) {
    const c = orderPrintChoice(status);
    assert.equal(c.kind, "receipt", status);
    assert.equal(c.label, "Print receipt", status);
    assert.equal(c.overlayTitle(4), "Receipt — order #4 (reprint)", status);
  }
});

test("rejected prints the stored receipt (its badge states the rejection)", () => {
  const c = orderPrintChoice("rejected");
  assert.equal(c.kind, "receipt");
  assert.equal(c.label, "Print receipt");
});

test("an unknown or empty status can never fall through to the bill", () => {
  for (const status of ["settled", "completed", "", "  "]) {
    const c = orderPrintChoice(status);
    assert.equal(c.kind, "receipt", JSON.stringify(status));
    assert.equal(c.label, "Print receipt", JSON.stringify(status));
  }
});

test("status matching tolerates case and surrounding whitespace", () => {
  assert.equal(orderPrintChoice(" Paid ").kind, "receipt");
  assert.equal(orderPrintChoice("OPEN").kind, "bill");
  assert.equal(orderPrintChoice("Held").kind, "bill");
  assert.equal(orderPrintChoice("VOIDED").kind, "receipt");
});
