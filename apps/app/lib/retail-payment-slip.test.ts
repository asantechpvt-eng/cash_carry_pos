// Payment slip builder tests (owner Dec 10, 2026 ~01:41).
import { test } from "node:test";
import assert from "node:assert/strict";
import { retailPaymentSlipHtml } from "./retail-payment-slip.ts";

test("supplier payment slip: shop, supplier, amount, Owner Capital, balance, paid by", () => {
  const html = retailPaymentSlipHtml({
    kind: "supplier_payment",
    shopName: "Alkareem Cash and Carry",
    partyName: "ZZ Supplier",
    date: "2026-12-10",
    amountPaisa: 6100,
    methodLabel: "Owner Capital",
    balanceAfterPaisa: 93900,
    paidByName: "Owner",
  });
  for (const s of [
    "Alkareem Cash and Carry",
    "SUPPLIER PAYMENT",
    "ZZ Supplier",
    "2026-12-10",
    "Owner Capital",
    "Balance payable",
    "Paid by",
    "Signature",
  ]) {
    assert.ok(html.includes(s), `slip has ${s}`);
  }
  assert.ok(!html.includes("Owner Pocket"));
});

test("customer receipt slip: received + balance remaining, bank named", () => {
  const html = retailPaymentSlipHtml({
    kind: "customer_receipt",
    shopName: "Shop",
    partyName: "Bilal",
    date: "2026-12-10",
    amountPaisa: 4300,
    methodLabel: "Bank Transfer",
    bankName: "MEEZAN",
    balanceAfterPaisa: 1211000,
  });
  assert.ok(html.includes("PAYMENT RECEIVED"));
  assert.ok(html.includes("Bank Transfer — MEEZAN"));
  assert.ok(html.includes("Balance remaining"));
});
