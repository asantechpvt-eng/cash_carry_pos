// Slip preview = print parity (owner Dec 23, 2026: "slip wala
// msla check kro, hr cheez ki slip ka preview bilkul thk hona
// chahye" + "proper achhi tarah set karo, bug na chhorna").
//
// The owner checks the PREVIEW (Settings slip design / on-screen
// slip / designer) and the paper must read exactly the same.
// The sale slip previews as HTML but prints as ESC/POS text;
// the payment / ledger / GRN slips preview as HTML and print
// as text converted from that HTML; the labels page previews
// React and prints an HTML document. These tests pin the
// visible content of every pair so the two can never drift
// apart again.
// Run: node --test lib/retail-slip-parity.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { retailReceiptHtml } from "./retail-slip-html.ts";
import { retailReceiptText } from "./retail-slip-text.ts";
import { retailReceiptToReceiptData } from "./retail-classic-print.ts";
import { shapeRetailReceipt, type RawRetailSale } from "./retail-receipt.ts";
import {
  SLIP_CENTER_MARK,
  SLIP_RIGHT_MARK,
  slipHtmlHasAlkareemLogo,
  slipHtmlToText,
  slipTextWithSettings,
} from "./retail-direct-print.ts";
import {
  retailPaymentSlipHtml,
  sampleReceiptInput,
} from "./retail-payment-slip.ts";
import { retailGrnSlipHtml } from "./retail-grn-slip.ts";
import { retailStickersHtml } from "./retail-stickers.ts";
import { DEFAULT_PRINTER_SETTINGS } from "./retail-printer-settings.ts";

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

/** Visible text of an HTML document: tags off, entities decoded,
 *  one line per block, whitespace collapsed. */
function htmlVisibleText(html: string): string {
  return slipHtmlToText(html)
    .split("\n")
    .map((l) => l.replace(/^[\x02\x03]/, "").trim())
    .filter(Boolean)
    .join("\n");
}

/** Printable text of an ESC/POS payload: control codes off. */
function textVisibleText(text: string): string {
  return text
    .replace(/[\x00-\x1f\x7f]/g, (c) => (c === "\n" ? c : ""))
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

test("sale slip parity: preview (HTML) aur print (text) ke figures/labels same", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  // Squashed: the text slip wraps a long item name across two
  // lines (fixed-width grid) — content parity is what is pinned.
  const preview = htmlVisibleText(retailReceiptHtml(data, { bill: false })).replace(/\n/g, " ");
  const print = textVisibleText(retailReceiptText(data, { bill: false })).replace(/\n/g, " ");
  for (const both of [
    "SALES INVOICE",
    "NO RETURN OR EXCHANGE WITHOUT BILL",
    "AISA MUSTRED OIL",
    "500ML",
    "ITEM GROSS AMOUNT",
    "ITEM LEVEL DISCOUNT",
    "NET AMOUNT",
    "Rs 810",
    "CASH PAID (Cash+)",
    "BALANCE",
    "YOU HAVE SAVED Rs. 90",
    "PLEASE VISIT AGAIN ...... THANKS",
    "Powered by asanaipos.com",
  ]) {
    assert.ok(preview.includes(both), `preview missing: ${both}`);
    assert.ok(print.includes(both), `print missing: ${both}`);
  }
  // NET figure ek hi form dono par: "NET AMOUNT ... Rs 810".
  assert.match(preview, /NET AMOUNT\s+Rs 810/);
  assert.match(print, /NET AMOUNT\s+Rs 810/);
});

test("return slip parity: REFUND Rs ke sath dono par", () => {
  const data = retailReceiptToReceiptData(
    shapeRetailReceipt(
      sale({
        payment_method: "cash",
        subtotal_paisa: 45000,
        discount_paisa: 1000,
        total_paisa: 44000,
      }),
    ),
  );
  const ret = { ...data, is_return: true, refund_paisa: 44000 };
  const preview = htmlVisibleText(retailReceiptHtml(ret, { bill: false }));
  const print = textVisibleText(retailReceiptText(ret, { bill: false }));
  assert.match(preview, /REFUND\s+Rs 440/);
  assert.match(print, /REFUND\s+Rs 440/);
});

test("payment slip parity: text print preview ki centre alignment rakhta hai", () => {
  const html = retailPaymentSlipHtml(
    sampleReceiptInput("supplier_payment", "Alkareem Cash and Carry"),
  );
  const text = slipHtmlToText(html);
  const lines = text.split("\n");
  const title = lines.find((l) => l.includes("SUPPLIER PAYMENT RECEIPT")) ?? "";
  assert.ok(
    title.startsWith(SLIP_CENTER_MARK),
    "title band centred marker ke sath aaye",
  );
  const thankYou = lines.find((l) => l.includes("Thank you.")) ?? "";
  assert.ok(thankYou.startsWith(SLIP_CENTER_MARK), "Thank you centred");
  // Figures exact, koi tag nahi bacha.
  assert.match(text, /AMOUNT PAID/);
  assert.match(text, /Rs 5,000/);
  assert.doesNotMatch(text, /</);
  // Settings wrap ke baad title asal centre mein padta hai.
  const wrapped = slipTextWithSettings(text, DEFAULT_PRINTER_SETTINGS);
  const titleLine =
    wrapped.split("\n").find((l) => l.includes("SUPPLIER PAYMENT RECEIPT")) ?? "";
  assert.ok(titleLine.startsWith(" "), "title line centre pad ke sath");
  assert.ok(!wrapped.includes(SLIP_CENTER_MARK), "marker paper par nahi");
  assert.ok(!wrapped.includes(SLIP_RIGHT_MARK), "right marker paper par nahi");
});

test("payment slip parity: logo preview mein hai to print path pehchanta hai", () => {
  const withLogo = retailPaymentSlipHtml(
    sampleReceiptInput("customer_receipt", "Alkareem Cash and Carry"),
  );
  assert.equal(slipHtmlHasAlkareemLogo(withLogo), true);
  const noLogo = retailPaymentSlipHtml(
    sampleReceiptInput("customer_receipt", "Some Other Shop"),
  );
  assert.equal(slipHtmlHasAlkareemLogo(noLogo), false);
});

test("GRN slip parity: header centred, figures exact", () => {
  const html = retailGrnSlipHtml({
    shopName: "Alkareem Cash and Carry",
    grn: {
      grn_no: "GRN-1042",
      supplier_name: "Ali Traders",
      created_at: "2026-12-01T10:00:00.000Z",
      total_cost_paisa: 2000000,
      grand_total_paisa: 2000000,
      items: [
        { product_id: "p1", qty: 10, cost_paisa: 200000 },
      ],
    },
    lineInfo: { p1: { name: "Rice 5kg", base_unit: "Piece" } },
  });
  const text = slipHtmlToText(html);
  const title = text.split("\n").find((l) => l.includes("GOODS RECEIVED NOTE")) ?? "";
  assert.ok(title.startsWith(SLIP_CENTER_MARK), "GRN title centred");
  assert.match(text, /GRN #:\s+GRN-1042/);
  assert.match(text, /Rice 5kg/);
  assert.match(text, /TOTAL COST:\s+20,000/);
  assert.equal(slipHtmlHasAlkareemLogo(html), true);
});

test("label parity: preview ki Bin line aur size print document mein bhi", () => {
  const html = retailStickersHtml([
    { name: "Rice 5kg", pricePaisa: 150000, code: "1234567890123", binCodes: ["A-01", "A-02"] },
    { name: "Sugar 1kg", pricePaisa: 18000, code: "9876543210987" },
  ]);
  assert.match(html, /Bin A-01, A-02/);
  assert.match(html, /width: 52mm; height: 34mm/);
  assert.match(html, /Rice 5kg/);
  assert.match(html, /Rs 1,500/);
  // Bin-less label par koi Bin line nahi.
  const sugar = html.split("Sugar 1kg")[1] ?? "";
  assert.ok(!sugar.includes("Bin"), "dusri label par bin nahi");
});
