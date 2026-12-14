// Unit tests for the retail slip TEXT (lib/retail-slip-text.ts) —
// the AsanPrint silent-print payload (owner Dec 14, 2026: direct
// printer integration). The text slip must carry the exact same
// figures as the HTML slip: items, line discount, NET AMOUNT,
// cash paid, balance, YOU HAVE SAVED — and no restaurant wording.
// Run: node --test lib/retail-slip-text.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { retailReceiptText } from "./retail-slip-text.ts";
import { retailReceiptToReceiptData } from "./retail-classic-print.ts";
import { shapeRetailReceipt, type RawRetailSale } from "./retail-receipt.ts";

function sale(over: Partial<RawRetailSale> = {}): RawRetailSale {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    counter_no: 1,
    payment_method: "cash",
    subtotal_paisa: 90000,
    discount_paisa: 9000,
    total_paisa: 81000,
    given_paisa: 100000,
    change_paisa: 19000,
    created_at: "2026-12-14T10:00:00.000Z",
    tenant_name: "Alkareem Cash and Carry",
    branch_name: "Branch 1",
    cashier_name: "Usman",
    items: [
      {
        product_name: "AISA MUSTRED OIL 500ML",
        unit_name: "Piece",
        qty: 3,
        unit_price_paisa: 30000,
        discount_paisa: 9000,
        line_total_paisa: 81000,
      },
    ],
    ...over,
  } as RawRetailSale;
}

test("text slip: shop, item, discount and totals exact", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  const text = retailReceiptText(data, { bill: false });
  assert.match(text, /Alkareem Cash and Carry/);
  assert.match(text, /SALES INVOICE/);
  assert.match(text, /AISA MUSTRED OIL 500ML/);
  assert.match(text, /ITEM GROSS AMOUNT\s+900/);
  assert.match(text, /ITEM LEVEL DISCOUNT\s+-90/);
  assert.match(text, /NET AMOUNT\s+Rs 810/);
  assert.match(text, /CASH PAID \(Cash\+\)\s+1,000/);
  assert.match(text, /BALANCE\s+190/);
  assert.match(text, /YOU HAVE SAVED Rs\. 90/);
  assert.doesNotMatch(text, /restaurant|kitchen|takeaway|dine/i);
  for (const line of text.split("\n")) {
    assert.ok(line.length <= 42, `line too wide (${line.length}): ${line}`);
  }
});

test("text slip: credit sale shows Added to Credit + outstanding", () => {
  const data = retailReceiptToReceiptData(
    shapeRetailReceipt(
      sale({ payment_method: "credit", given_paisa: 0, change_paisa: 0 }),
    ),
  );
  const text = retailReceiptText(data, { bill: false });
  assert.match(text, /Added to Credit\s+810/);
  const noBalance = retailReceiptText(data, { bill: false, printBalance: false });
  assert.doesNotMatch(noBalance, /Outstanding Balance/);
});

test("text slip: in-progress bill is marked not paid", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  const text = retailReceiptText(data, { bill: true });
  assert.match(text, /BILL - NOT A PAID RECEIPT/);
  assert.doesNotMatch(text, /CASH PAID/);
});
