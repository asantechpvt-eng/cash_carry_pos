// Payment slip builder tests (owner Dec 10, 2026 ~01:41).
import { test } from "node:test";
import assert from "node:assert/strict";
import { amountInWords, parseReceiptDesign, retailPaymentSlipHtml, DEFAULT_RECEIPT_DESIGN } from "./retail-payment-slip.ts";

test("supplier payment slip: shop, supplier, amount, Card, balance, paid by", () => {
  const html = retailPaymentSlipHtml({
    kind: "supplier_payment",
    shopName: "Alkareem Cash and Carry",
    partyName: "ZZ Supplier",
    date: "2026-12-10",
    amountPaisa: 6100,
    methodLabel: "Card",
    balanceAfterPaisa: 93900,
    paidByName: "Owner",
  });
  for (const s of [
    "AL-KAREEM CASH &amp; CARRY",
    "SUPPLIER PAYMENT RECEIPT",
    "ZZ Supplier",
    "2026-12-10",
    "Card",
    "To pay supplier",
    "Paid by",
    "Received By",
  ]) {
    assert.ok(html.includes(s), `slip has ${s}`);
  }
  assert.ok(!html.includes("Owner Pocket"));
  assert.ok(!html.includes("ACC Account"));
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
  assert.ok(html.includes("CUSTOMER RECEIPT"));
  assert.ok(html.includes("Bank Transfer — MEEZAN"));
  assert.ok(html.includes("To receive from customer"));
});

test("amount in words + all details on slip", () => {
  assert.equal(amountInWords(1254000), "Twelve Thousand Five Hundred Forty Rupees Only");
  const html = retailPaymentSlipHtml({
    kind: "supplier_payment", shopName: "Shop", branchName: "Branch 1",
    partyName: "Sup", partyPhone: "0300", date: "2026-12-10T10:00:00Z",
    amountPaisa: 4000, methodLabel: "Cash", balanceAfterPaisa: 6000,
    paidByName: "Owner",
    allocations: [{ ref: "GRN-1", date: "2026-12-01", total_paisa: 10000, paid_before_paisa: 0, allocated_paisa: 4000, remaining_after_paisa: 6000 }],
  });
  for (const s of ["Branch 1","0300","Cash","Forty Rupees Only","GRN-1","Bill total","This payment","Remaining","Paid by","Owner","Received By"]) {
    assert.ok(html.includes(s), `slip has ${s}`);
  }
});

test("designer: Paid before OFF by default, tick brings it back; unticked fields vanish", () => {
  assert.equal(DEFAULT_RECEIPT_DESIGN.paidBefore, false);
  const base = {
    kind: "supplier_payment" as const, shopName: "Shop", branchName: "Branch 1",
    shopPhone: "0300 111", slipNo: "SPR-1", partyName: "Sup", partyPhone: "0300",
    date: "2026-12-10", amountPaisa: 4000, methodLabel: "Cash",
    balanceAfterPaisa: 6000, paidByName: "Owner", note: "Ref X",
    allocations: [{ ref: "GRN-1", date: "2026-12-01", total_paisa: 10000, paid_before_paisa: 2000, allocated_paisa: 4000, remaining_after_paisa: 4000 }],
  };
  const def = retailPaymentSlipHtml(base);
  assert.ok(!def.includes("Paid before"), "paid before skipped by default");
  for (const x of ["SPR-1","0300 111","Ref X","Received By"]) assert.ok(def.includes(x), x);
  const ticked = retailPaymentSlipHtml({ ...base, design: { paidBefore: true } });
  assert.ok(ticked.includes("Paid before"));
  const bare = retailPaymentSlipHtml({ ...base, design: { shopName: false, amountWords: false, source: false, signature: false, remainingBalance: false, partyPhone: false } });
  for (const x of ["In words", "Payment source", "Received By", "To pay supplier"]) {
    assert.ok(!bare.includes(x), `unticked ${x} gone`);
  }
  // parse: junk falls back to defaults, unknown keys dropped
  assert.deepEqual(parseReceiptDesign("junk"), DEFAULT_RECEIPT_DESIGN);
  assert.equal(parseReceiptDesign({ paidBefore: true, nope: true }).paidBefore, true);
});
