// Unit tests for the retail receipt shaping helper
// (lib/retail-receipt.ts): the view-model behind the counter's
// printed 80mm receipt. The helper passes the server's figures
// through untouched — these tests pin WHAT the receipt shows per
// payment method: cash tendered/change, card, credit (with the new
// outstanding only when the sale carries it), the discount row
// figure, pack-unit labels and the bill reference.
// Run: node --test lib/retail-receipt.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  billRefForSale,
  printedInvoiceRefForSale,
  formatReceiptQty,
  shapeManualReturnReceipt,
  shapeRetailReceipt,
  shapeReturnReceipt,
  type RawRetailSale,
} from "./retail-receipt.ts";

const SALE_ID = "9f1c2ab4-1111-4222-8333-444444444444";

function baseSale(overrides: Partial<RawRetailSale> = {}): RawRetailSale {
  return {
    id: SALE_ID,
    counter_no: 1,
    payment_method: "cash",
    status: "completed",
    subtotal_paisa: 45000,
    discount_paisa: 0,
    total_paisa: 45000,
    given_paisa: 50000,
    change_paisa: 5000,
    created_at: "2026-10-18T18:54:00.000Z",
    items: [
      { product_name: "Sugar 1kg Bag", unit_name: null, qty: 2, unit_price_paisa: 14500, line_total_paisa: 29000 },
      { product_name: "Coca-Cola 1.5L", unit_name: null, qty: 1, unit_price_paisa: 16000, line_total_paisa: 16000 },
    ],
    ...overrides,
  };
}

test("scheme savings shape into named rows inside the discount (Dec 2)", () => {
  // Owner's example: Rs 70 item with a Rs 5 Default Discount.
  const r = shapeRetailReceipt(
    baseSale({
      subtotal_paisa: 7000,
      discount_paisa: 500,
      total_paisa: 6500,
      schemes_applied: [
        { scheme_id: "s1", scheme_name: "Default discount — Item", discount_paisa: 500 },
      ],
    }),
  );
  assert.deepEqual(r.schemeDiscounts, [
    { name: "Default discount — Item", discountPaisa: 500 },
  ]);
  assert.equal(r.discountPaisa, 500);
  // No schemes on the bill → no rows; zero rows never print.
  assert.deepEqual(shapeRetailReceipt(baseSale()).schemeDiscounts, []);
  assert.deepEqual(
    shapeRetailReceipt(
      baseSale({ schemes_applied: [{ scheme_name: "X", discount_paisa: 0 }] }),
    ).schemeDiscounts,
    [],
  );
  // A missing name falls back to "Scheme", never blank.
  assert.deepEqual(
    shapeRetailReceipt(
      baseSale({ schemes_applied: [{ discount_paisa: 100 }] }),
    ).schemeDiscounts,
    [{ name: "Scheme", discountPaisa: 100 }],
  );
});

test("bill reference is a stable short form of the sale id", () => {
  assert.equal(billRefForSale(SALE_ID), "9F1C2AB4");
  assert.equal(billRefForSale(SALE_ID), billRefForSale(SALE_ID));
});

test("quantities print plain when whole and trimmed when fractional", () => {
  assert.equal(formatReceiptQty(2), "2");
  assert.equal(formatReceiptQty(2.5), "2.5");
  assert.equal(formatReceiptQty(0.25), "0.25");
  assert.equal(formatReceiptQty(1.125), "1.125");
});

test("cash receipt carries totals, tendered and change untouched", () => {
  const r = shapeRetailReceipt(baseSale(), {
    tenantName: "cash and carry",
    branchName: "Main Branch",
    cashierName: "Usman",
  });
  assert.equal(r.shopName, "cash and carry");
  assert.equal(r.branchName, "Main Branch");
  assert.equal(r.cashierName, "Usman");
  assert.equal(r.billRef, "9F1C2AB4");
  assert.equal(r.counterNo, 1);
  assert.equal(r.subtotalPaisa, 45000);
  assert.equal(r.discountPaisa, 0);
  assert.equal(r.totalPaisa, 45000);
  assert.deepEqual(r.payment, { kind: "cash", givenPaisa: 50000, changePaisa: 5000 });
  assert.equal(r.customerName, null);
  assert.equal(r.isVoid, false);
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].name, "Sugar 1kg Bag");
});

test("card receipt shows the card payment block and no tendered figures", () => {
  const r = shapeRetailReceipt(
    baseSale({ payment_method: "card", given_paisa: 0, change_paisa: 0 }),
  );
  assert.deepEqual(r.payment, { kind: "card" });
});

test("credit receipt names the customer and carries the new outstanding when the sale has it", () => {
  const r = shapeRetailReceipt(
    baseSale({
      payment_method: "credit",
      given_paisa: 0,
      change_paisa: 0,
      credit_outstanding_paisa: 893000,
    }),
    { customerName: "Bilal Super Store" },
  );
  assert.equal(r.customerName, "Bilal Super Store");
  assert.deepEqual(r.payment, {
    kind: "credit",
    customerName: "Bilal Super Store",
    outstandingPaisa: 893000,
  });
});

test("credit reprint without outstanding data omits the balance (null, never invented)", () => {
  const r = shapeRetailReceipt(
    baseSale({
      payment_method: "credit",
      customer_name: "Bilal Super Store",
    }),
  );
  assert.deepEqual(r.payment, {
    kind: "credit",
    customerName: "Bilal Super Store",
    outstandingPaisa: null,
  });
});

test("the sale's own names win over the caller context", () => {
  const r = shapeRetailReceipt(
    baseSale({ customer_name: "Stored Name", tenant_name: "Stored Shop" }),
    { customerName: "Context Name", tenantName: "Context Shop" },
  );
  assert.equal(r.customerName, "Stored Name");
  assert.equal(r.shopName, "Stored Shop");
});

test("discount figure passes through for the receipt's discount row", () => {
  const r = shapeRetailReceipt(
    baseSale({ subtotal_paisa: 50000, discount_paisa: 5000, total_paisa: 45000 }),
  );
  assert.equal(r.discountPaisa, 5000);
  assert.equal(r.totalPaisa, 45000);
});

test("pack lines keep their unit label and string quantities are coerced", () => {
  const r = shapeRetailReceipt(
    baseSale({
      items: [
        { product_name: "Coca-Cola 1.5L", unit_name: "Pack", qty: "2.500", unit_price_paisa: "93000", line_total_paisa: "186000" },
      ],
    }),
  );
  assert.equal(r.lines[0].unitName, "Pack");
  assert.equal(r.lines[0].qty, 2.5);
  assert.equal(r.lines[0].unitPricePaisa, 93000);
  assert.equal(r.lines[0].lineTotalPaisa, 186000);
});

test("split sales shape to the split block with tendered and change", () => {
  // Legacy split (no stored legs): legs empty, renderers keep
  // the old single-line block.
  const r = shapeRetailReceipt(baseSale({ payment_method: "split" }));
  assert.deepEqual(r.payment, {
    kind: "split",
    givenPaisa: 50000,
    changePaisa: 5000,
    legs: [],
    outstandingPaisa: null,
  });
});

test("split sales shape their stored legs (Dec 3, rail split)", () => {
  const r = shapeRetailReceipt(
    baseSale({
      payment_method: "split",
      given_paisa: 45000,
      change_paisa: 0,
      split_legs: [
        { method: "cash", amountPaisa: 30000, paymentBankId: null },
        { method: "card", amountPaisa: 15000, paymentBankId: "b1" },
      ],
    }),
  );
  assert.deepEqual(r.payment, {
    kind: "split",
    givenPaisa: 45000,
    changePaisa: 0,
    legs: [
      { method: "cash", amountPaisa: 30000 },
      { method: "card", amountPaisa: 15000 },
    ],
    outstandingPaisa: null,
  });
});

test("split with a Credit leg carries the khata balance when the sale has it", () => {
  const r = shapeRetailReceipt(
    baseSale({
      payment_method: "split",
      given_paisa: 30000,
      change_paisa: 0,
      credit_outstanding_paisa: 123456,
      split_legs: [
        { method: "cash", amountPaisa: 30000, paymentBankId: null },
        { method: "credit", amountPaisa: 15000, paymentBankId: null },
      ],
    }),
  );
  assert.equal(r.payment.kind, "split");
  if (r.payment.kind === "split") {
    assert.equal(r.payment.outstandingPaisa, 123456);
    assert.deepEqual(r.payment.legs[1], { method: "credit", amountPaisa: 15000 });
  }
});

test("bank transfer and cash on delivery shape to their own payment blocks", () => {
  const bt = shapeRetailReceipt(baseSale({ payment_method: "bank_transfer" }));
  assert.deepEqual(bt.payment, { kind: "bank_transfer" });
  const cod = shapeRetailReceipt(baseSale({ payment_method: "cash_on_delivery" }));
  assert.deepEqual(cod.payment, { kind: "cash_on_delivery" });
});

test("checkout fields: salesperson + note shape through; a partial sale carries its credit remainder", () => {
  const r = shapeRetailReceipt(
    baseSale({
      payment_method: "cash",
      payment_status: "partial",
      given_paisa: 20000,
      change_paisa: 0,
      total_paisa: 45000,
      salesperson_name: "Ahmed",
      note: "Deliver after 5pm",
    }),
  );
  assert.equal(r.salespersonName, "Ahmed");
  assert.equal(r.note, "Deliver after 5pm");
  // Remainder = total − received, so the slip never looks fully paid.
  assert.equal(r.partialCreditPaisa, 25000);
  assert.deepEqual(r.payment, { kind: "cash", givenPaisa: 20000, changePaisa: 0 });
  // A fully paid sale carries no remainder, no salesperson, no note.
  const paid = shapeRetailReceipt(baseSale());
  assert.equal(paid.partialCreditPaisa, 0);
  assert.equal(paid.salespersonName, null);
  assert.equal(paid.note, null);
});

test("a voided sale is flagged so the reprint can mark it VOID", () => {
  const r = shapeRetailReceipt(baseSale({ status: "void" }));
  assert.equal(r.isVoid, true);
});

// Receipt customisation (092, Xona parity Phase 6): the shaped
// receipt carries the resolved logo / thank-you note / QR, with
// today's behaviour preserved when nothing is set.
test("no receipt settings: today's receipt exactly — default note, no logo, no QR", () => {
  const r = shapeRetailReceipt(baseSale());
  assert.equal(r.logoUrl, null);
  assert.equal(r.thankYouNote, "Thank you for shopping with us.");
  assert.equal(r.qrTitle, "Scan to Pay");
  assert.equal(r.qrImageUrl, null);
});

test("receipt settings: logo + custom note + QR title + QR image all shape through", () => {
  const r = shapeRetailReceipt(baseSale(), {
    receiptSettings: {
      shopName: null,
      logoUrl: "/api/media/t/11111111-2222-3333-4444-555555555555.png",
      thankYouNote: "Shukriya — phir tashreef laayein!",
      qrTitle: "JazzCash se pay karein",
      qrImageUrl: "/api/media/t/66666666-7777-8888-9999-000000000000.png",
    },
  });
  assert.equal(r.logoUrl, "/api/media/t/11111111-2222-3333-4444-555555555555.png");
  assert.equal(r.thankYouNote, "Shukriya — phir tashreef laayein!");
  assert.equal(r.qrTitle, "JazzCash se pay karein");
  assert.equal(r.qrImageUrl, "/api/media/t/66666666-7777-8888-9999-000000000000.png");
});

// (193) The slip shop-name setting wins over the Business Name
// (tenants.name) and marks the name small; unset = the tenant's
// own name at today's size — never a hardcoded shop name.
test("slip shop name: the setting wins over the Business Name and marks small", () => {
  const r = shapeRetailReceipt(baseSale(), {
    tenantName: "Asan POS Billing + Inventory Management Software",
    receiptSettings: {
      shopName: "Alkareem Cash and Carry",
      logoUrl: null,
      thankYouNote: "Thank you for shopping with us.",
      qrTitle: "Scan to Pay",
      qrImageUrl: null,
    },
  });
  assert.equal(r.shopName, "Alkareem Cash and Carry");
  assert.equal(r.shopNameSmall, true);
});

test("slip shop name: unset = the tenant's own Business Name, not small", () => {
  const r = shapeRetailReceipt(baseSale(), {
    tenantName: "Bakery Demo Store",
  });
  assert.equal(r.shopName, "Bakery Demo Store");
  assert.equal(r.shopNameSmall, false);
});

test("receipt settings: QR image without a title still gets the default title", () => {
  const r = shapeRetailReceipt(baseSale(), {
    receiptSettings: {
      shopName: null,
      logoUrl: null,
      thankYouNote: "Thank you for shopping with us.",
      qrTitle: "Scan to Pay",
      qrImageUrl: "/api/media/t/66666666-7777-8888-9999-000000000000.png",
    },
  });
  assert.equal(r.qrImageUrl, "/api/media/t/66666666-7777-8888-9999-000000000000.png");
  assert.equal(r.qrTitle, "Scan to Pay");
  assert.equal(r.logoUrl, null);
});

// (173, Candela C5) Receipt adjustment, additional comments,
// receipt type / copies, and the return slip.
test("C5: adjustment row carries the signed amount + note, type + copies pass through", () => {
  const r = shapeRetailReceipt(
    baseSale({
      receipt_adjustment_paisa: -5000,
      receipt_adjustment_note: "Damaged pack",
      additional_note: "Deliver after 6pm",
      receipt_type: "duplicate",
      receipt_copies: 2,
      salesperson_name: "Ahmed",
      note: "Gift wrap",
    }),
    {},
  );
  assert.equal(r.adjustmentPaisa, -5000);
  assert.equal(r.adjustmentNote, "Damaged pack");
  assert.equal(r.additionalNote, "Deliver after 6pm");
  assert.equal(r.receiptType, "duplicate");
  assert.equal(r.copies, 2);
  assert.equal(r.salespersonName, "Ahmed");
  assert.equal(r.note, "Gift wrap");
});

test("C5: no adjustment means no adjustment row (0, not null)", () => {
  const r = shapeRetailReceipt(baseSale(), {});
  assert.equal(r.adjustmentPaisa, 0);
  assert.equal(r.adjustmentNote, null);
  assert.equal(r.receiptType, "primary");
  assert.equal(r.copies, 1);
});

test("C5: a reprint forces Duplicate without changing the stored type", () => {
  const r = shapeRetailReceipt(baseSale({ receipt_type: "primary" }), {
    forceDuplicate: true,
  });
  assert.equal(r.receiptType, "duplicate");
});

test("C5: copies clamp to 1–5", () => {
  assert.equal(shapeRetailReceipt(baseSale({ receipt_copies: 0 }), {}).copies, 1);
  assert.equal(shapeRetailReceipt(baseSale({ receipt_copies: 9 }), {}).copies, 5);
  assert.equal(shapeRetailReceipt(baseSale({ receipt_copies: "3" }), {}).copies, 3);
});

test("C5: return slip shows negative lines, RETURN marker, refund split", () => {
  const sale = baseSale({
    items: [
      { id: "item-sugar", product_name: "Sugar 1kg Bag", unit_name: null, qty: 2, unit_price_paisa: 14500, line_total_paisa: 29000 },
      { id: "item-coke", product_name: "Coca-Cola 1.5L", unit_name: null, qty: 1, unit_price_paisa: 16000, line_total_paisa: 16000 },
    ],
  });
  const r = shapeReturnReceipt(
    sale,
    {
      return_no: "RET-1",
      reason: "Damaged pack",
      total_paisa: 14500,
      refund_paisa: 14500,
      credit_reversed_paisa: 0,
      gross_paisa: 14500,
      discount_paisa: 0,
      created_at: "2026-11-22T00:00:00.000Z",
      items: [{ sale_item_id: "item-sugar", qty: 1, amount_paisa: 14500 }],
    },
    {},
  );
  assert.equal(r.isReturn, true);
  assert.equal(r.returnNo, "RET-1");
  assert.equal(r.returnReason, "Damaged pack");
  assert.equal(r.originalBillRef, "9F1C2AB4");
  assert.equal(r.refundPaisa, 14500);
  assert.equal(r.creditReversedPaisa, 0);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].qty, -1);
  assert.equal(r.lines[0].lineTotalPaisa, -14500);
  // The slip's subtotal / REFUND stay positive magnitudes under
  // the RETURN header — the refund is the amount handed back.
  assert.equal(r.subtotalPaisa, 14500);
  assert.equal(r.totalPaisa, 14500);
});

test("owner Dec 6: return slip of a Default-Discount line shows the discount, totals reconcile", () => {
  // TAPAL JAR shape: Rs 450 line sold at Rs 440 (Rs 10 scheme
  // saving stored per line since migration 194). The return slip
  // must show RATE 450, DISC 10, TOTAL −440 — and the totals block
  // ITEM GROSS 450 − ITEM LEVEL DISCOUNT 10 = REFUND 440.
  const sale = baseSale({
    items: [
      {
        id: "item-tapal",
        product_name: "TAPAL JAR 200G",
        unit_name: null,
        qty: 1,
        unit_price_paisa: 45000,
        line_total_paisa: 45000,
        discount_paisa: 0,
        scheme_discount_paisa: 1000,
      },
    ],
  });
  const r = shapeReturnReceipt(
    sale,
    {
      return_no: "RET-10",
      reason: "Customer changed mind",
      total_paisa: 44000,
      refund_paisa: 44000,
      credit_reversed_paisa: 0,
      gross_paisa: 45000,
      discount_paisa: 1000,
      created_at: "2026-12-06T00:00:00.000Z",
      items: [{ sale_item_id: "item-tapal", qty: 1, amount_paisa: 44000 }],
    },
    {},
  );
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].unitPricePaisa, 45000);
  assert.equal(r.lines[0].discountPaisa, 1000);
  assert.equal(r.lines[0].lineTotalPaisa, -44000);
  assert.equal(r.subtotalPaisa, 45000);
  assert.equal(r.discountPaisa, 1000);
  assert.equal(r.totalPaisa, 44000);
  // The ACC totals block reads gross − discount = refund.
  assert.equal(r.subtotalPaisa - r.discountPaisa, r.totalPaisa);
});

test("C5: return slip of a credit sale splits refund vs credit reversal", () => {
  const sale = baseSale({
    payment_method: "credit",
    items: [
      { id: "item-sugar", product_name: "Sugar 1kg Bag", unit_name: null, qty: 2, unit_price_paisa: 14500, line_total_paisa: 29000 },
    ],
  });
  const r = shapeReturnReceipt(
    sale,
    {
      return_no: "RET-2",
      reason: "Customer changed mind",
      total_paisa: 14500,
      refund_paisa: 5000,
      credit_reversed_paisa: 9500,
      gross_paisa: 14500,
      discount_paisa: 0,
      created_at: "2026-11-22T00:00:00.000Z",
      items: [{ sale_item_id: "item-sugar", qty: 1, amount_paisa: 14500 }],
    },
    {},
  );
  assert.equal(r.refundPaisa, 5000);
  assert.equal(r.creditReversedPaisa, 9500);
});

test("per-line SP Code (188): code wins, name is the fallback, absent stays null", () => {
  const r = shapeRetailReceipt(baseSale({
    items: [
      { product_name: "Sugar 1kg Bag", unit_name: null, qty: 1, unit_price_paisa: 14500, line_total_paisa: 14500, salesperson_code: "SP1", salesperson_name: "Bilal" },
      { product_name: "Coca-Cola 1.5L", unit_name: null, qty: 1, unit_price_paisa: 16000, line_total_paisa: 16000, salesperson_name: "Ahmed" },
      { product_name: "Surf 500g", unit_name: null, qty: 1, unit_price_paisa: 9000, line_total_paisa: 9000 },
    ],
  }));
  assert.equal(r.lines[0].salespersonCode, "SP1");
  assert.equal(r.lines[1].salespersonCode, "Ahmed");
  assert.equal(r.lines[2].salespersonCode, null);
  // Money untouched by the display-only field.
  assert.equal(r.lines[0].lineTotalPaisa, 14500);
  assert.equal(r.totalPaisa, 45000);
});

test("return receipt carries the original line's SP Code (188)", () => {
  const sale = baseSale({
    items: [
      { product_name: "Sugar 1kg Bag", unit_name: null, qty: 2, unit_price_paisa: 14500, line_total_paisa: 29000, salesperson_code: "SP1", salesperson_name: "Bilal" },
    ],
  });
  const r = shapeReturnReceipt(
    sale,
    {
      return_no: "RET-9",
      reason: "Damaged pack",
      total_paisa: 14500,
      refund_paisa: 14500,
      credit_reversed_paisa: 0,
      gross_paisa: 14500,
      discount_paisa: 0,
      created_at: "2026-12-01T00:00:00.000Z",
      items: [{ sale_item_id: "pos-0", qty: 1, amount_paisa: 14500 }],
    },
    {},
  );
  assert.equal(r.lines[0].salespersonCode, "SP1");
});

// ---------------------------------------------------------------------------
// (189, Candela completion T6) Mixed bill: the receipt shows the
// sale lines, the return lines (negative), the Returns / Credit
// reversed rows, and the TOTAL is the net payable.
// ---------------------------------------------------------------------------

test("mixed bill: TOTAL is the net payable and return lines print negative", () => {
  const r = shapeRetailReceipt(
    baseSale({
      // Sale Rs 450; returns Rs 145 netted fully (walk-in bill).
      return_total_paisa: 14500,
      return_offset_paisa: 14500,
      given_paisa: 30500,
      change_paisa: 0,
      mixed_returns: [
        {
          return_no: "RET-7",
          reason: "Damaged pack",
          total_paisa: 14500,
          refund_paisa: 0,
          credit_reversed_paisa: 0,
          netted_paisa: 14500,
          original_bill_ref: "AAAA1111",
          items: [
            {
              sale_item_id: "i1",
              qty: 1,
              amount_paisa: 14500,
              product_name: "Sugar 1kg Bag",
              unit_name: null,
              unit_price_paisa: 14500,
            },
          ],
        },
      ],
    }),
    {},
  );
  assert.equal(r.totalPaisa, 30500);
  assert.equal(r.returnTotalPaisa, 14500);
  assert.equal(r.returnCreditReversedPaisa, 0);
  assert.equal(r.cashRefundPaisa, 0);
  assert.equal(r.returnLines.length, 1);
  assert.equal(r.returnLines[0].qty, -1);
  assert.equal(r.returnLines[0].lineTotalPaisa, -14500);
  assert.equal(r.returnLines[0].name, "Sugar 1kg Bag");
  assert.equal(r.mixedReturnNo, "RET-7");
  assert.equal(r.mixedOriginalBillRef, "AAAA1111");
  assert.equal(r.mixedReturnReason, "Damaged pack");
  assert.equal(r.isReturn, false);
});

test("mixed bill: khata reversal reads as its own figure; excess is the cash refund", () => {
  // Sale Rs 450; returns Rs 600: Rs 90 reversed on the khata,
  // Rs 450 netted, Rs 60 back in cash. return_offset = 510.
  const r = shapeRetailReceipt(
    baseSale({
      return_total_paisa: 60000,
      return_offset_paisa: 51000,
      given_paisa: 0,
      change_paisa: 0,
      mixed_returns: [
        {
          return_no: "RET-8",
          reason: "Wrong item",
          total_paisa: 60000,
          refund_paisa: 6000,
          credit_reversed_paisa: 9000,
          netted_paisa: 45000,
          original_bill_ref: "BBBB2222",
          items: [
            {
              sale_item_id: "i2",
              qty: 2,
              amount_paisa: 60000,
              product_name: "Rice 5kg",
              unit_name: "Bag",
              unit_price_paisa: 30000,
            },
          ],
        },
      ],
    }),
    {},
  );
  assert.equal(r.totalPaisa, 0);
  assert.equal(r.returnTotalPaisa, 60000);
  assert.equal(r.returnCreditReversedPaisa, 9000);
  assert.equal(r.cashRefundPaisa, 6000);
});

test("plain sale: the mixed block is empty and the total is untouched", () => {
  const r = shapeRetailReceipt(baseSale(), {});
  assert.equal(r.totalPaisa, 45000);
  assert.deepEqual(r.returnLines, []);
  assert.equal(r.returnTotalPaisa, 0);
  assert.equal(r.cashRefundPaisa, 0);
  assert.equal(r.mixedReturnNo, null);
});

// ----------------------------------------------------------------------------
// (192) Manual (bill-less) return slip — owner order Dec 2, 2026.
// ----------------------------------------------------------------------------

test("manual return slip: negative lines, no original bill, refund split", () => {
  const r = shapeManualReturnReceipt(
    {
      returnId: "ret-1",
      returnNo: "RET-7",
      reason: "Customer brought it back",
      createdAt: "2026-12-02T00:00:00.000Z",
      counterNo: 2,
      lines: [
        { productName: "Sugar", unitLabel: "kg", qty: 2, ratePaisa: 15000, amountPaisa: 30000 },
        { productName: "Rice", unitLabel: "kg", qty: 1, ratePaisa: 38000, amountPaisa: 38000 },
      ],
      totalPaisa: 68000,
      refundPaisa: 48000,
      creditReversedPaisa: 20000,
    },
    { tenantName: "Al Kareem", cashierName: "Ali", customerName: "Bilal" },
  );
  assert.equal(r.isReturn, true);
  assert.equal(r.returnNo, "RET-7");
  assert.equal(r.billRef, "RET-7");
  assert.equal(r.originalBillRef, null);
  assert.equal(r.returnReason, "Customer brought it back");
  assert.equal(r.counterNo, 2);
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].qty, -2);
  assert.equal(r.lines[0].lineTotalPaisa, -30000);
  assert.equal(r.lines[0].unitPricePaisa, 15000);
  assert.equal(r.lines[0].unitName, "kg");
  // Positive magnitudes under the RETURN header (the
  // bill-referenced slip's convention).
  assert.equal(r.subtotalPaisa, 68000);
  assert.equal(r.totalPaisa, 68000);
  assert.equal(r.refundPaisa, 48000);
  assert.equal(r.creditReversedPaisa, 20000);
  assert.equal(r.shopName, "Al Kareem");
  assert.equal(r.customerName, "Bilal");
});

test("manual return slip: defaults without context", () => {
  const r = shapeManualReturnReceipt({
    returnId: "ret-2",
    returnNo: "RET-8",
    reason: "x",
    createdAt: "2026-12-02T00:00:00.000Z",
    lines: [{ productName: "Sugar", unitLabel: null, qty: 1, ratePaisa: 15000, amountPaisa: 15000 }],
    totalPaisa: 15000,
    refundPaisa: 15000,
    creditReversedPaisa: 0,
  });
  assert.equal(r.counterNo, 1);
  assert.equal(r.shopName, "AsanTech Retail POS");
  assert.equal(r.lines[0].unitName, null);
});

test("per-line discount (194): DISC = manual + scheme, TOTAL fully net, item-level total", () => {
  // Owner's case (Dec 3): TAPAL JAR 200G at Rs 450 with a
  // Rs 10 Default Discount — the slip's DISC. column must read
  // 10 and the line TOTAL 440.
  const r = shapeRetailReceipt(
    baseSale({
      subtotal_paisa: 45000,
      discount_paisa: 1000,
      total_paisa: 44000,
      items: [
        {
          product_name: "TAPAL JAR 200G",
          unit_name: null,
          qty: 1,
          unit_price_paisa: 45000,
          // Stored: gross − manual (manual 0 here).
          line_total_paisa: 45000,
          discount_paisa: 0,
          scheme_discount_paisa: 1000,
        },
      ],
    }),
  );
  assert.equal(r.lines[0].discountPaisa, 1000);
  assert.equal(r.lines[0].lineTotalPaisa, 44000);
  assert.equal(r.itemLevelDiscountPaisa, 1000);

  // Manual + scheme combine; the stored line total is already
  // net of the manual slice, so only the scheme slice comes off.
  const r2 = shapeRetailReceipt(
    baseSale({
      subtotal_paisa: 90000,
      discount_paisa: 3000,
      total_paisa: 87000,
      items: [
        {
          product_name: "A",
          unit_name: null,
          qty: 2,
          unit_price_paisa: 45000,
          line_total_paisa: 88000, // 90000 − 2000 manual
          discount_paisa: 2000,
          scheme_discount_paisa: 1000,
        },
      ],
    }),
  );
  assert.equal(r2.lines[0].discountPaisa, 3000);
  assert.equal(r2.lines[0].lineTotalPaisa, 87000);
  assert.equal(r2.itemLevelDiscountPaisa, 3000);

  // Old sales carry no per-line fields: DISC 0, TOTAL untouched,
  // item-level 0 (the plain Subtotal block prints as before).
  const r3 = shapeRetailReceipt(baseSale());
  assert.equal(r3.lines[0].discountPaisa, 0);
  assert.equal(r3.lines[0].lineTotalPaisa, 29000);
  assert.equal(r3.itemLevelDiscountPaisa, 0);

  // String bigints (raw pg rows) coerce like every other figure.
  const r4 = shapeRetailReceipt(
    baseSale({
      items: [
        {
          product_name: "B",
          unit_name: null,
          qty: "1",
          unit_price_paisa: "45000",
          line_total_paisa: "45000",
          discount_paisa: "0",
          scheme_discount_paisa: "1000",
        },
      ],
    }),
  );
  assert.equal(r4.lines[0].discountPaisa, 1000);
  assert.equal(r4.lines[0].lineTotalPaisa, 44000);
});

// Slice D (249): printed reference shows only when sync
// renumbered the bill; same number stays silent.
test("printedInvoiceRefForSale: renumbered only", () => {
  assert.equal(printedInvoiceRefForSale({ invoice_no: 140, printed_invoice_no: 105 }), "105");
  assert.equal(printedInvoiceRefForSale({ invoice_no: 105, printed_invoice_no: 105 }), null);
  assert.equal(printedInvoiceRefForSale({ invoice_no: 105, printed_invoice_no: null }), null);
  assert.equal(printedInvoiceRefForSale({ invoice_no: "140", printed_invoice_no: "105" }), "105");
});
