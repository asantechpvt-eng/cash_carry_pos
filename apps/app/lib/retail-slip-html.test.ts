// Unit tests for the retail slip HTML (lib/retail-slip-html.ts) —
// the Candela-style retail slip (Dec 2, 2026, owner order: no
// restaurant wording on the retail slip, layout per his ACC
// Cash & Carry reference photo). The QZ direct print and the
// F4-bill browser fallback render through this builder; the
// browser slip (app/retail/components/RetailReceipt.tsx) renders
// the same content and is source-pinned at the bottom of this
// file (the established component-pin pattern).
// Run: node --test lib/retail-slip-html.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  retailReceiptHtml,
  retailSlipDate,
  retailSlipQty,
} from "./retail-slip-html.ts";
import {
  retailBillToReceiptData,
  retailReceiptToReceiptData,
} from "./retail-classic-print.ts";
import {
  shapeRetailReceipt,
  shapeReturnReceipt,
  type RawRetailSale,
} from "./retail-receipt.ts";

function cashSale(): RawRetailSale {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    counter_no: 7,
    payment_method: "cash",
    subtotal_paisa: 179500,
    discount_paisa: 0,
    total_paisa: 179500,
    given_paisa: 229500,
    change_paisa: 50000,
    created_at: "2026-11-14T10:00:00.000Z",
    tenant_name: "Cashcarry Demo",
    branch_name: "Main Branch",
    branch_address: "62/F Puli Chonawala Road Hasilpur",
    branch_phone: "0321-8852041",
    cashier_name: "Hassan",
    items: [
      {
        product_name: "Sugar 1kg",
        unit_name: "Pack",
        qty: 1,
        unit_price_paisa: 14500,
        line_total_paisa: 14500,
      },
      {
        product_name: "Rice 5kg",
        unit_name: "Pack",
        qty: 5,
        unit_price_paisa: 33000,
        line_total_paisa: 165000,
      },
    ],
  };
}

const RESTAURANT_WORDS = /Takeaway|Dine-in|Waiter|KOT|Restaurant|\bTable\b|Order #|Order\s+\d/;

test("cash slip: reference layout — header, info box, table, counts, NET AMOUNT, CASH PAID, BALANCE", () => {
  const receipt = shapeRetailReceipt(cashSale(), { receiptSettings: null });
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  // Side space kam (owner Dec 15 14:28): 364px content + 4px padding.
  assert.match(html, /width:364px;margin:0 auto 0px;padding:8px 4px 0;/);
  // Header: shop, branch, address, phone, no-return line.
  assert.match(html, /Cashcarry Demo/);
  assert.match(html, /Main Branch/);
  assert.match(html, /62\/F Puli Chonawala Road Hasilpur/);
  assert.match(html, /Phone: 0321-8852041/);
  assert.match(html, /NO RETURN OR EXCHANGE WITHOUT BILL/);
  // Info box.
  assert.match(html, /INVOICE #/);
  assert.match(html, /11111111/);
  assert.match(html, /DATE:<\/span><strong[^>]*>14\/11\/26/);
  assert.match(html, /CUST NAME/);
  assert.match(html, /Walking Customer/);
  assert.doesNotMatch(html, /REFERENCE/);
  assert.doesNotMatch(html, /MOP/);
  assert.match(html, /COUNTER:<\/span><strong[^>]*>7/);
  // Table.
  assert.match(html, /ITEM NAME/);
  assert.match(html, /RATE/);
  assert.match(html, /QTY/);
  assert.match(html, /TOTAL/);
  assert.match(html, /Sugar 1kg \(Pack\)/);
  assert.match(html, /145/);
  assert.match(html, /1\.00/);
  assert.match(html, /Rice 5kg \(Pack\)/);
  assert.match(html, /1,650/);
  // Counts: 2 lines, 1 + 5 units.
  assert.match(html, /ITEMS: 2/);
  assert.match(html, /UNITS: 6\.00/);
  // Totals + payment.
  assert.doesNotMatch(html, /USER NAME/);
  assert.match(html, /NET AMOUNT<\/td><td[^>]*>Rs 1,795/);
  assert.match(html, /CASH PAID/);
  assert.match(html, /2,295/);
  assert.match(html, /BALANCE/);
  assert.match(html, /500/);
  assert.match(html, /PLEASE VISIT AGAIN \.\.\.\.\.\. THANKS/);
  // A plain bill carries no breakdown (Subtotal would repeat
  // the NET AMOUNT — the dedup rule).
  assert.doesNotMatch(html, /Subtotal/);
  assert.doesNotMatch(html, /BILL — NOT A PAID RECEIPT/);
});

test("cash slip: NO restaurant wording anywhere", () => {
  const receipt = shapeRetailReceipt(cashSale(), { receiptSettings: null });
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.doesNotMatch(html, RESTAURANT_WORDS);
});

test("credit slip: Added to Credit + Outstanding Balance, no CASH PAID", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      payment_method: "credit",
      given_paisa: null,
      change_paisa: null,
      credit_outstanding_paisa: 1394000,
      customer_name: "Bilal Super Store",
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /CUST NAME/);
  assert.match(html, /Bilal Super Store/);
  assert.match(html, /Added to Credit/);
  assert.match(html, /Outstanding Balance/);
  assert.match(html, /13,940/);
  assert.doesNotMatch(html, /CASH PAID/);
  assert.doesNotMatch(html, RESTAURANT_WORDS);
});

test("partial cash slip: BALANCE ON CREDIT is the unpaid remainder", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      payment_status: "partial",
      given_paisa: 100000,
      change_paisa: 0,
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /CASH PAID/);
  assert.match(html, /1,000/);
  assert.match(html, /BALANCE ON CREDIT/);
  assert.match(html, /795/);
});

test("Print Balance unticked: credit slip omits Outstanding Balance, keeps Added to Credit", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      payment_method: "credit",
      given_paisa: null,
      change_paisa: null,
      credit_outstanding_paisa: 1394000,
      customer_name: "Bilal Super Store",
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
    printBalance: false,
  });
  assert.match(html, /Added to Credit/);
  assert.doesNotMatch(html, /Outstanding Balance/);
  assert.doesNotMatch(html, /13,940/);
  // The ticked (default) slip is unchanged.
  const ticked = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
    printBalance: true,
  });
  assert.match(ticked, /Outstanding Balance/);
  assert.match(ticked, /13,940/);
});

test("Print Balance unticked: partial slip omits BALANCE ON CREDIT, keeps CASH PAID; cash change BALANCE stays", () => {
  const partial = shapeRetailReceipt(
    {
      ...cashSale(),
      payment_status: "partial",
      given_paisa: 100000,
      change_paisa: 0,
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(partial), {
    bill: false,
    printBalance: false,
  });
  assert.match(html, /CASH PAID/);
  assert.match(html, /1,000/);
  assert.doesNotMatch(html, /BALANCE ON CREDIT/);
  // A plain cash slip's change BALANCE is this bill's own figure,
  // not the khata standing — it prints either way.
  const cash = shapeRetailReceipt(cashSale(), { receiptSettings: null });
  const cashHtml = retailReceiptHtml(retailReceiptToReceiptData(cash), {
    bill: false,
    printBalance: false,
  });
  assert.match(cashHtml, /BALANCE/);
  assert.match(cashHtml, /500/);
});

test("discount + GST slip: breakdown rows reconcile to NET AMOUNT", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      discount_paisa: 5000,
      total_paisa: 174500,
      given_paisa: 174500,
      change_paisa: 0,
      tax_paisa: 2000,
      tax_rate_percent: 18,
      tax_inclusive: false,
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /Subtotal/);
  assert.match(html, /Discount/);
  assert.match(html, /−50/);
  assert.match(html, /GST 18%/);
  assert.match(html, /NET AMOUNT<\/td><td[^>]*>Rs 1,745/);
  assert.match(html, /BALANCE/);
});

test("return slip: RETURN marker, REFUND total, refund split", () => {
  const sale = cashSale();
  const receipt = shapeReturnReceipt(
    sale,
    {
      return_no: "RET-1",
      reason: "Damaged pack",
      total_paisa: 14500,
      refund_paisa: 14500,
      credit_reversed_paisa: 0,
      gross_paisa: 14500,
      discount_paisa: 0,
      created_at: "2026-11-14T11:00:00.000Z",
      items: [{ sale_item_id: "pos-0", qty: 1, amount_paisa: 14500 }],
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /\*\*\* RETURN \*\*\*/);
  assert.match(html, /RET-1/);
  assert.match(html, /Reason: Damaged pack/);
  assert.match(html, /REFUND<\/td><td[^>]*>Rs 145/);
  assert.match(html, /Cash refund/);
  assert.match(html, /ITEMS: 1/);
  assert.doesNotMatch(html, /CASH PAID/);
  assert.doesNotMatch(html, RESTAURANT_WORDS);
});

test("in-progress bill: BILL banner, no payment block, reference layout", () => {
  const data = retailBillToReceiptData({
    shopName: "Cashcarry Demo",
    branchName: "Main Branch",
    branchAddress: "62/F Puli Chonawala Road Hasilpur",
    branchPhone: "0321-8852041",
    cashierName: "Hassan",
    customerName: null,
    lines: [
      {
        name: "Sugar 1kg",
        unitName: "Pack",
        qty: 2,
        unitPricePaisa: 14500,
        lineTotalPaisa: 29000,
      },
    ],
    subtotalPaisa: 29000,
    discountPaisa: 0,
    taxPaisa: 0,
    taxRatePercent: 0,
    totalPaisa: 29000,
    createdAt: "2026-11-14T10:00:00.000Z",
  });
  const html = retailReceiptHtml(data, { bill: true });
  assert.match(html, /BILL — NOT A PAID RECEIPT/);
  assert.match(html, /NO RETURN OR EXCHANGE WITHOUT BILL/);
  assert.match(html, /ITEM NAME/);
  assert.match(html, /Sugar 1kg/);
  assert.match(html, /ITEMS: 1/);
  assert.match(html, /UNITS: 2\.00/);
  assert.match(html, /NET AMOUNT<\/td><td[^>]*>Rs 290/);
  assert.doesNotMatch(html, /CASH PAID/);
  assert.doesNotMatch(html, /BALANCE/);
  assert.match(html, /Please pay at the counter/);
  assert.doesNotMatch(html, RESTAURANT_WORDS);
});

test("void + duplicate markers print; offline line never prints (removed)", () => {
  const receipt = shapeRetailReceipt(
    { ...cashSale(), status: "void" },
    { receiptSettings: null, forceDuplicate: true, offlineQueued: true },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /\*\*\* VOID \*\*\*/);
  assert.match(html, /\*\* DUPLICATE \*\*/);
  assert.doesNotMatch(html, /OFFLINE/);
  assert.doesNotMatch(html, /WILL SYNC/);
});

test("custom thank-you note rides the footer; default prints the reference line", () => {
  const custom = shapeRetailReceipt(cashSale(), {
    receiptSettings: {
      shopName: null,
      logoUrl: null,
      thankYouNote: "Shukriya! Phir zaroor aayein.",
      qrTitle: "Scan to Pay",
      qrImageUrl: null,
    },
  });
  const html = retailReceiptHtml(retailReceiptToReceiptData(custom), {
    bill: false,
  });
  assert.match(html, /Shukriya! Phir zaroor aayein\./);
  assert.doesNotMatch(html, /PLEASE VISIT AGAIN/);
});

test("note prints as REFERENCE; salesperson row prints when set", () => {
  const receipt = shapeRetailReceipt(
    { ...cashSale(), note: "Gate 2 delivery", salesperson_name: "Ahmed" },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /REFERENCE/);
  assert.match(html, /Gate 2 delivery/);
  assert.match(html, /SALES PERSON/);
  assert.match(html, /Ahmed/);
});

test("no address/phone set: header prints shop name only, nothing invented", () => {
  const receipt = shapeRetailReceipt(
    { ...cashSale(), branch_address: null, branch_phone: null },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.doesNotMatch(html, /MOB:/);
  assert.match(html, /Cashcarry Demo/);
});

test("retailSlipDate: dd/mm/yy HH:mm, invalid input passes through", () => {
  // Asia/Karachi PKT always (Dec 15 audit): 05:20 UTC = 10:20 PKT.
  assert.equal(retailSlipDate("2026-12-15T05:20:00.000Z"), "15/12/26 10:20");
  assert.equal(retailSlipDate("2026-11-14T10:05:00.000Z"), "14/11/26 15:05");
  assert.equal(retailSlipDate("not-a-date"), "not-a-date");
});

test("retailSlipQty: two decimals, third decimal never rounds away", () => {
  assert.equal(retailSlipQty(1), "1.00");
  assert.equal(retailSlipQty(0.5), "0.50");
  assert.equal(retailSlipQty(0.345), "0.345");
  assert.equal(retailSlipQty(-2), "-2.00");
  assert.equal(retailSlipQty(Number.NaN), "0.00");
});

// (193) Slip shop name + Powered by footer (owner Dec 3: "slip k
// upar alkareem cash and carry likha ho chota kr k or nechy bottom
// pr b powered by asanaipos.com").

test("slip shop name: the setting prints small at the top, Powered by closes the slip", () => {
  const shaped = shapeRetailReceipt(cashSale(), {
    receiptSettings: {
      shopName: "Alkareem Cash and Carry",
      logoUrl: null,
      thankYouNote: "Thank you for shopping with us.",
      qrTitle: "Scan to Pay",
      qrImageUrl: null,
    },
  });
  const html = retailReceiptHtml(retailReceiptToReceiptData(shaped), {
    bill: false,
  });
  // Owner Dec 15: logo instead of the shop name at the top.
  assert.match(html, /<img src="data:image\/png;base64,/);
  assert.doesNotMatch(html, />Alkareem Cash and Carry</);
  // The Business Name does not also print — one name at the top.
  assert.doesNotMatch(html, /Cashcarry Demo/);
  // The Powered by footer is the very last line, after the
  // closing line.
  assert.match(html, /Powered by <span[^>]*>asanaipos\.com<\/span>/);
  assert.ok(
    html.indexOf("PLEASE VISIT AGAIN") < html.indexOf("Powered by"),
  );
});

test("slip shop name: unset keeps the tenant's own Business Name large (no hardcode)", () => {
  const html = retailReceiptHtml(
    retailReceiptToReceiptData(shapeRetailReceipt(cashSale())),
    { bill: false },
  );
  assert.match(html, /font-size:17px;font-weight:800;">Cashcarry Demo</);
  assert.match(html, /Powered by/);
  // A different tenant renders its own name.
  const other = retailReceiptHtml(
    retailReceiptToReceiptData(
      shapeRetailReceipt({ ...cashSale(), tenant_name: "Bakery Demo Store" }),
    ),
    { bill: false },
  );
  assert.match(other, /Bakery Demo Store/);
  assert.doesNotMatch(other, /Alkareem/);
});

test("powered-by footer also closes the in-progress bill", () => {
  const data = retailBillToReceiptData({
    shopName: "Alkareem Cash and Carry",
    shopNameSmall: true,
    branchName: "Main Branch",
    cashierName: "Hassan",
    customerName: null,
    lines: [
      {
        name: "Sugar 1kg",
        unitName: "Pack",
        qty: 1,
        unitPricePaisa: 14500,
        lineTotalPaisa: 14500,
      },
    ],
    subtotalPaisa: 14500,
    discountPaisa: 0,
    taxPaisa: 0,
    taxRatePercent: 0,
    totalPaisa: 14500,
    createdAt: "2026-12-03T10:00:00.000Z",
  });
  const html = retailReceiptHtml(data, { bill: true });
  assert.match(html, /<img src="data:image\/png;base64,/);
  assert.match(html, /Powered by/);
});

// --- Browser slip (RetailReceipt.tsx) source pins -------------------
// The component renders in the browser only; the established
// pattern pins its slip wording at source level so the browser
// slip and the QZ slip can never drift apart.

test("browser slip carries the same reference layout + no restaurant wording", () => {
  const src = readFileSync(
    new URL("../app/retail/components/RetailReceipt.tsx", import.meta.url),
    "utf8",
  );
  assert.match(src, /NO RETURN OR EXCHANGE WITHOUT BILL/);
  assert.match(src, /INVOICE #/);
  assert.match(src, /CUST NAME/);
  assert.match(src, /REFERENCE/);
  assert.match(src, /ITEM NAME/);
  // (194, owner Dec 3) The DISC. column + ACC totals + the
  // boxed saving line — the same wording as the QZ slip.
  assert.match(src, /DISC\./);
  assert.match(src, /ITEM GROSS AMOUNT/);
  assert.match(src, /ITEM LEVEL DISCOUNT/);
  assert.match(src, /YOU HAVE SAVED Rs\./);
  assert.match(src, /ITEMS:/);
  assert.match(src, /UNITS:/);
  assert.doesNotMatch(src, /USER NAME/);
  assert.doesNotMatch(src, /label="MOP"/);
  assert.match(src, /NET AMOUNT/);
  assert.match(src, /CASH PAID/);
  assert.match(src, /BALANCE/);
  assert.match(src, /PLEASE VISIT AGAIN \.\.\.\.\.\. THANKS/);
  assert.match(src, /Outstanding Balance/);
  // (193) The slip shop name prints small when set, and every
  // slip closes with the Powered by footer — same as the QZ slip.
  assert.match(src, /receipt\.shopNameSmall \? "text-sm" : "text-base"/);
  assert.match(src, /Powered by/);
  assert.match(src, /asanaipos\.com/);
  // (Dec 2, Candela rail) "Print Balance" gates the two balance
  // rows in the browser slip exactly as in the QZ builder.
  assert.match(src, /printBalance && payment\.outstandingPaisa !== null/);
  assert.match(src, /\{printBalance && \(/);
  // No restaurant wording in the rendered strings (comments
  // about the restaurant pack are not slip output).
  const strings = src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(strings, /Takeaway|Dine-in|Waiter|KOT|Restaurant/);
  // (194, owner Dec 3 ~21:51) The words "Default discount" never
  // print on the slip — the saving shows only in the DISC.
  // column + the ITEM LEVEL DISCOUNT total.
  assert.doesNotMatch(strings, /Default discount/);
});

// --- DISC. column + ACC totals (194, owner Dec 3) ------------------
// The owner's TAPAL JAR case: Rs 450 with a Rs 10 Default
// Discount. The slip must show the 10 in the DISC. column, the
// line TOTAL 440, ITEM GROSS AMOUNT / ITEM LEVEL DISCOUNT, and
// the boxed YOU HAVE SAVED line — and the words "Default
// discount" must NEVER appear (owner Dec 3 ~21:51).

function defaultDiscountSale(): RawRetailSale {
  return {
    ...cashSale(),
    subtotal_paisa: 45000,
    discount_paisa: 1000,
    total_paisa: 44000,
    given_paisa: 44000,
    change_paisa: 0,
    schemes_applied: [
      {
        scheme_id: "dd1",
        scheme_name: "Default discount — TAPAL JAR 200G",
        discount_paisa: 1000,
      },
    ],
    items: [
      {
        product_name: "TAPAL JAR 200G",
        unit_name: null,
        qty: 1,
        unit_price_paisa: 45000,
        line_total_paisa: 45000,
        discount_paisa: 0,
        scheme_discount_paisa: 1000,
      },
    ],
  };
}

test("default-discount slip (194): DISC. column, ITEM GROSS/ITEM LEVEL, YOU HAVE SAVED, no Default-discount words", () => {
  const receipt = shapeRetailReceipt(defaultDiscountSale(), {
    receiptSettings: null,
  });
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  // The ACC columns.
  assert.match(html, /ITEM NAME/);
  assert.match(html, /RATE/);
  assert.match(html, /QTY/);
  assert.match(html, /DISC\./);
  assert.match(html, /TOTAL/);
  // The line: RATE 450, QTY 1.00, DISC. 10, TOTAL 440.
  assert.match(html, /TAPAL JAR 200G/);
  assert.match(html, />450</);
  assert.match(html, />10</);
  assert.match(html, />440</);
  // ACC totals block.
  assert.match(html, /ITEM GROSS AMOUNT/);
  assert.match(html, /ITEM LEVEL DISCOUNT/);
  assert.match(html, /−10/);
  assert.match(html, /NET AMOUNT<\/td><td[^>]*>Rs 440/);
  assert.match(html, /YOU HAVE SAVED Rs\. 10/);
  // The owner's words: no "Default discount" on the slip, and
  // the old sub-row wording is gone.
  assert.doesNotMatch(html, /Default discount/);
  assert.doesNotMatch(html, /line discount/);
  assert.doesNotMatch(html, RESTAURANT_WORDS);
});

test("manual + scheme + bill discount (194): DISC combines, Discount row carries the bill-level remainder", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      subtotal_paisa: 45000,
      // 500 manual + 1000 scheme (item-level 1500) + 1000
      // bill-level = 2500 total discount.
      discount_paisa: 2500,
      total_paisa: 42500,
      given_paisa: 42500,
      change_paisa: 0,
      items: [
        {
          product_name: "TAPAL JAR 200G",
          unit_name: null,
          qty: 1,
          unit_price_paisa: 45000,
          line_total_paisa: 44500, // gross − 500 manual
          discount_paisa: 500,
          scheme_discount_paisa: 1000,
        },
      ],
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  // DISC. 15 (5 manual + 10 scheme), TOTAL 435 (450 − 15).
  assert.match(html, />15</);
  assert.match(html, />435</);
  assert.match(html, /ITEM LEVEL DISCOUNT/);
  assert.match(html, /−15/);
  // The bill-level remainder prints as the plain Discount row.
  assert.match(html, /Discount/);
  assert.match(html, /−10/);
  // YOU HAVE SAVED = item-level + bill-level.
  assert.match(html, /YOU HAVE SAVED Rs\. 25/);
  assert.match(html, /NET AMOUNT<\/td><td[^>]*>Rs 425/);
  assert.doesNotMatch(html, /Default discount/);
});

test("bill-level discount only (194): Subtotal block stays, YOU HAVE SAVED prints, no ITEM LEVEL line", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      discount_paisa: 5000,
      total_paisa: 174500,
      given_paisa: 174500,
      change_paisa: 0,
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /Subtotal/);
  assert.match(html, /Discount/);
  assert.match(html, /−50/);
  assert.doesNotMatch(html, /ITEM GROSS AMOUNT/);
  assert.doesNotMatch(html, /ITEM LEVEL DISCOUNT/);
  assert.match(html, /YOU HAVE SAVED Rs\. 50/);
  // The DISC. column exists with 0s on undiscounted lines.
  assert.match(html, /DISC\./);
});

test("plain bill (194): no breakdown, no saved line", () => {
  const receipt = shapeRetailReceipt(cashSale(), { receiptSettings: null });
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.doesNotMatch(html, /ITEM GROSS AMOUNT/);
  assert.doesNotMatch(html, /YOU HAVE SAVED/);
  assert.match(html, /DISC\./);
  assert.match(html, /NET AMOUNT<\/td><td[^>]*>Rs 1,795/);
});

test("return slip (194): DISC. column prints 0, no YOU HAVE SAVED", () => {
  const receipt = shapeReturnReceipt(
    cashSale(),
    {
      return_no: "RET-1",
      reason: "Damaged pack",
      total_paisa: 14500,
      refund_paisa: 14500,
      credit_reversed_paisa: 0,
      gross_paisa: 14500,
      discount_paisa: 0,
      created_at: "2026-11-14T11:00:00.000Z",
      items: [{ sale_item_id: "pos-0", qty: 1, amount_paisa: 14500 }],
    },
    { receiptSettings: null },
  );
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.match(html, /DISC\./);
  assert.doesNotMatch(html, /YOU HAVE SAVED/);
  assert.doesNotMatch(html, /ITEM LEVEL DISCOUNT/);
});

test("slip duplicates: child name once + user name once (owner Dec 14)", () => {
  const sale = cashSale();
  sale.cashier_name = "Usman";
  sale.salesperson_name = "usman";
  sale.items = [
    {
      product_name: "ACC KAJU 1KG",
      unit_name: "ACC KAJU 250G",
      qty: 1,
      unit_price_paisa: 70000,
      line_total_paisa: 67500,
      discount_paisa: 2500,
    },
  ];
  sale.subtotal_paisa = 70000;
  sale.discount_paisa = 2500;
  sale.total_paisa = 67500;
  const receipt = shapeRetailReceipt(sale, { receiptSettings: null });
  const html = retailReceiptHtml(retailReceiptToReceiptData(receipt), {
    bill: false,
  });
  assert.equal(html.split("ACC KAJU 250G").length - 1, 1);
  assert.match(html, /SALES PERSON/);
  assert.doesNotMatch(html, /USER NAME/);
  assert.doesNotMatch(html, /MOP|REFERENCE/);
  assert.equal(html.toLowerCase().split("usman").length - 1, 1);
});
