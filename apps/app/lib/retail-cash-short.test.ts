import test from "node:test";
import assert from "node:assert/strict";
import {
  isCashShortPaid,
  paymentShortPaisa,
  splitShortPaisa,
} from "./retail-cash-short.ts";

test("bill Rs 2,005 cash Rs 200 -> short Rs 1,805, blocked", () => {
  assert.equal(paymentShortPaisa(200500, 20000), 180500);
  assert.equal(
    isCashShortPaid({
      method: "cash",
      paymentStatus: "paid",
      totalPaisa: 200500,
      receivedPaisa: 20000,
    }),
    true,
  );
});

test("bill Rs 8,000 cash Rs 5,000 -> short Rs 3,000, blocked", () => {
  assert.equal(paymentShortPaisa(800000, 500000), 300000);
});

test("full cash and extra cash (balance) pass, no tolerance either way", () => {
  assert.equal(paymentShortPaisa(200500, 200500), 0);
  assert.equal(paymentShortPaisa(200500, 250000), 0);
  // One paisa short is still short — no rounding tolerance.
  assert.equal(paymentShortPaisa(200500, 200499), 1);
});

test("credit / partial explicit flow never blocked as cash short", () => {
  for (const paymentStatus of ["unpaid", "partial"]) {
    assert.equal(
      isCashShortPaid({
        method: "cash",
        paymentStatus,
        totalPaisa: 800000,
        receivedPaisa: 500000,
      }),
      false,
    );
  }
  assert.equal(
    isCashShortPaid({
      method: "card",
      paymentStatus: "paid",
      totalPaisa: 800000,
      receivedPaisa: 500000,
    }),
    false,
  );
});

test("split legs short; nothing typed is not short", () => {
  assert.equal(splitShortPaisa(800000, 500000), 300000);
  assert.equal(splitShortPaisa(800000, 800000), 0);
  assert.equal(splitShortPaisa(800000, 0), 0);
});

test("cash zyada: diff Rs 4,999 allow, Rs 5,000 block (bill 2005)", async () => {
  const { isCashOverPaid, paymentOverPaisa, splitOverPaisa } = await import(
    "./retail-cash-short.ts"
  );
  // Cash Rs 7,004 on Rs 2,005 = diff 4,999 -> allow.
  assert.equal(paymentOverPaisa(200500, 700400), 499900);
  assert.equal(
    isCashOverPaid({
      method: "cash",
      paymentStatus: "paid",
      totalPaisa: 200500,
      receivedPaisa: 700400,
    }),
    false,
  );
  // Cash Rs 7,005 = diff 5,000 -> block.
  assert.equal(
    isCashOverPaid({
      method: "cash",
      paymentStatus: "paid",
      totalPaisa: 200500,
      receivedPaisa: 700500,
    }),
    true,
  );
  assert.equal(splitOverPaisa(200500, 700400), 0);
  assert.equal(splitOverPaisa(200500, 700500), 500000);
});
