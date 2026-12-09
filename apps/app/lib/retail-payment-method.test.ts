// (213) Payment method rules: parse, journal account, drawer sense.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isDrawerMethod,
  methodNeedsBank,
  parsePaymentMethod,
  paymentMethodAccountCode,
} from "./retail-payment-method.ts";

test("parse: absent reads as cash (legacy rows)", () => {
  assert.equal(parsePaymentMethod(undefined), "cash");
  assert.equal(parsePaymentMethod(null), "cash");
  assert.equal(parsePaymentMethod(""), "cash");
});

test("parse: UI labels and codes", () => {
  assert.equal(parsePaymentMethod("Cash"), "cash");
  assert.equal(parsePaymentMethod("Bank Transfer"), "bank_transfer");
  assert.equal(parsePaymentMethod("bank"), "bank_transfer");
  assert.equal(parsePaymentMethod("Cheque"), "cheque");
  assert.equal(parsePaymentMethod("Card"), "card");
  assert.equal(parsePaymentMethod("JazzCash"), "jazzcash");
  assert.equal(parsePaymentMethod("EasyPaisa"), "easypaisa");
  assert.equal(parsePaymentMethod("bitcoin"), null);
});

test("journal account per method", () => {
  assert.equal(paymentMethodAccountCode("cash"), "1000");
  assert.equal(paymentMethodAccountCode("bank_transfer"), "1040");
  assert.equal(paymentMethodAccountCode("cheque"), "1040");
  assert.equal(paymentMethodAccountCode("card"), "1010");
  assert.equal(paymentMethodAccountCode("jazzcash"), "1020");
});

test("only cash touches the drawer; bank methods name a bank", () => {
  assert.equal(isDrawerMethod("cash"), true);
  assert.equal(isDrawerMethod("bank_transfer"), false);
  assert.equal(methodNeedsBank("bank_transfer"), true);
  assert.equal(methodNeedsBank("cheque"), true);
  assert.equal(methodNeedsBank("cash"), false);
});
