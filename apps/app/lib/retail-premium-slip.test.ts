// Unit tests for the premium slip design language
// (lib/retail-premium-slip.ts) and the A4 invoice figures
// (lib/retail-a4-invoice.ts).
// Run: node --test lib/retail-premium-slip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  premiumSlipFooterHtml,
  premiumSlipHeaderHtml,
  premiumSlipTitleHtml,
} from "./retail-premium-slip.ts";
import {
  a4InvoiceMopLabel,
  a4InvoiceTotals,
  formatA4InvoiceDate,
} from "./retail-a4-invoice.ts";
import type { RetailReceipt } from "./retail-receipt.ts";

test("premium title band carries the document type, bold and ruled", () => {
  const html = premiumSlipTitleHtml("SALES INVOICE");
  assert.match(html, /SALES INVOICE/);
  assert.match(html, /border-top:2px solid #111/);
  assert.match(html, /border-bottom:2px solid #111/);
  assert.match(html, /font-weight:800/);
});

test("premium header: shop, branch, address, phone, then the title", () => {
  const html = premiumSlipHeaderHtml({
    shopName: "Alkareem Cash and Carry",
    branchName: "Branch 1",
    branchAddress: "Bahawalpur Road",
    branchPhone: "03001234567",
    title: "GOODS RECEIVED NOTE",
  });
  assert.match(html, /Alkareem Cash and Carry/);
  assert.match(html, /Bahawalpur Road/);
  assert.match(html, /MOB: 03001234567/);
  assert.match(html, /GOODS RECEIVED NOTE/);
  assert.ok(
    html.indexOf("Alkareem Cash and Carry") < html.indexOf("GOODS RECEIVED NOTE"),
  );
  // No Nimbus branding anywhere in the shared language.
  assert.doesNotMatch(html, /Nimbus/i);
});

test("premium footer: Thank you, then Powered by asanaipos.com only", () => {
  const html = premiumSlipFooterHtml();
  assert.match(html, /PLEASE VISIT AGAIN/);
  assert.match(html, /Powered by <span[^>]*>asanaipos\.com<\/span>/);
  assert.ok(html.indexOf("PLEASE VISIT AGAIN") < html.indexOf("Powered by"));
  assert.doesNotMatch(html, /Nimbus/i);
  assert.match(premiumSlipFooterHtml("Thank you."), /Thank you\./);
});

test("premium helpers escape user text", () => {
  const html = premiumSlipHeaderHtml({
    shopName: "A & B <Test>",
    title: "SALES INVOICE",
  });
  assert.match(html, /A &amp; B &lt;Test&gt;/);
  assert.doesNotMatch(html, /A & B <Test>/);
});

// --- A4 invoice figures -------------------------------------------------

function baseReceipt(overrides: Partial<RetailReceipt> = {}): RetailReceipt {
  return {
    shopName: "Alkareem Cash and Carry",
    shopNameSmall: false,
    branchName: "Branch 1",
    branchAddress: "Bahawalpur Road",
    branchPhone: "03001234567",
    billRef: "9F1C2AB4",
    createdAt: "2026-11-22T13:03:19+05:00",
    counterNo: 1,
    cashierName: "Usman",
    customerName: "MEGA MART HSP",
    isVoid: false,
    logoUrl: null,
    thankYouNote: "PLEASE VISIT AGAIN ...... THANKS",
    qrTitle: "",
    qrImageUrl: null,
    lines: [
      { name: "MS HOT CHILLI PEPPER HAND COOKED CHIPS 50*40", unitName: null, qty: 20, unitPricePaisa: 4300, discountPaisa: 0, lineTotalPaisa: 86000, salespersonCode: null },
      { name: "MS CHEESE & JALAPENO HAND COOKED CHIP 100*24", unitName: null, qty: 6, unitPricePaisa: 8600, discountPaisa: 0, lineTotalPaisa: 51600, salespersonCode: null },
    ],
    subtotalPaisa: 137600,
    discountPaisa: 0,
    savedPaisa: 0,
    itemLevelDiscountPaisa: 0,
    schemeDiscounts: [],
    totalPaisa: 137600,
    taxPaisa: 0,
    taxRatePercent: 0,
    taxInclusive: false,
    taxAuthority: null,
    offlineQueued: false,
    payment: { kind: "credit", customerName: "MEGA MART HSP", outstandingPaisa: 137600 },
    salespersonName: null,
    note: null,
    partialCreditPaisa: 0,
    adjustmentPaisa: 0,
    adjustmentNote: null,
    additionalNote: null,
    receiptType: "primary",
    copies: 1,
    isReturn: false,
    returnNo: null,
    returnReason: null,
    originalBillRef: null,
    refundPaisa: 0,
    creditReversedPaisa: 0,
    returnLines: [],
    returnTotalPaisa: 0,
    returnCreditReversedPaisa: 0,
    cashRefundPaisa: 0,
    mixedReturnNo: null,
    mixedOriginalBillRef: null,
    mixedReturnReason: null,
    ...overrides,
  };
}

test("A4 totals: reference-style credit bill ties exactly", () => {
  // Reference photo shape: 20 x 43 = 860, 6 x 86 = 516, net 1,376.
  const t = a4InvoiceTotals(baseReceipt());
  assert.equal(t.lines.length, 2);
  assert.equal(t.qtyTotal, 26);
  assert.equal(t.qtyTotalText, "26");
  assert.equal(t.discountTotalPaisa, 0);
  assert.equal(t.linesAmountPaisa, 137600);
  assert.equal(t.grossPaisa, 137600);
  assert.equal(t.discountPaisa, 0);
  assert.equal(t.netPaisa, 137600);
  assert.equal(t.creditPaisa, 137600);
  assert.deepEqual(
    t.payments.map((p) => p.label),
    ["Credit Amount", "Outstanding Balance"],
  );
  assert.equal(a4InvoiceMopLabel(baseReceipt()), "Credit");
});

test("A4 totals: cash bill with discount and change", () => {
  const t = a4InvoiceTotals(
    baseReceipt({
      discountPaisa: 10000,
      totalPaisa: 127600,
      payment: { kind: "cash", givenPaisa: 130000, changePaisa: 2400 },
      lines: [
        { name: "Sugar 1kg", unitName: null, qty: 10, unitPricePaisa: 13760, discountPaisa: 10000, lineTotalPaisa: 127600, salespersonCode: null },
      ],
      subtotalPaisa: 137600,
    }),
  );
  assert.equal(t.qtyTotal, 10);
  assert.equal(t.discountTotalPaisa, 10000);
  assert.equal(t.linesAmountPaisa, 127600);
  assert.equal(t.grossPaisa, 137600);
  assert.equal(t.netPaisa, 127600);
  assert.deepEqual(
    t.payments.map((p) => [p.label, p.amountPaisa]),
    [["Cash Paid", 130000], ["Balance", 2400]],
  );
  assert.equal(a4InvoiceMopLabel(baseReceipt({ payment: { kind: "cash", givenPaisa: 130000, changePaisa: 2400 } })), "Cash");
});

test("A4 totals: split bill — cash + card + credit legs, credit is the khata part", () => {
  const t = a4InvoiceTotals(
    baseReceipt({
      totalPaisa: 100000,
      payment: {
        kind: "split",
        givenPaisa: 40000,
        changePaisa: 0,
        legs: [
          { method: "cash", amountPaisa: 40000 },
          { method: "card", amountPaisa: 30000 },
          { method: "credit", amountPaisa: 30000 },
        ],
        outstandingPaisa: 167600,
      },
    }),
  );
  assert.equal(t.creditPaisa, 30000);
  assert.deepEqual(
    t.payments.map((p) => [p.label, p.amountPaisa]),
    [
      ["Cash Paid", 40000],
      ["Card Paid", 30000],
      ["Credit Amount", 30000],
      ["Outstanding Balance", 167600],
    ],
  );
  assert.equal(
    a4InvoiceMopLabel(
      baseReceipt({
        payment: { kind: "split", givenPaisa: 0, changePaisa: 0, legs: [], outstandingPaisa: null },
      }),
    ),
    "Split",
  );
});

test("A4 date: reference form 22/Nov/2026 01:03:19 PM", () => {
  assert.equal(
    formatA4InvoiceDate("2026-11-22T13:03:19+05:00"),
    "22/Nov/2026 01:03:19 PM",
  );
  assert.equal(formatA4InvoiceDate("not-a-date"), "not-a-date");
});

test("A4 line name: child name once, no parenthetical repeat (owner Dec 14)", () => {
  const t = a4InvoiceTotals(
    baseReceipt({
      lines: [
        { name: "ACC KAJU 250G", unitName: "ACC KAJU 250G", qty: 1, unitPricePaisa: 70000, discountPaisa: 2500, lineTotalPaisa: 67500, salespersonCode: null },
        { name: "Sugar 1kg", unitName: "Pack", qty: 1, unitPricePaisa: 14500, discountPaisa: 0, lineTotalPaisa: 14500, salespersonCode: null },
      ],
    }),
  );
  assert.equal(t.lines[0].name, "ACC KAJU 250G");
  assert.equal(t.lines[1].name, "Sugar 1kg (Pack)");
});
