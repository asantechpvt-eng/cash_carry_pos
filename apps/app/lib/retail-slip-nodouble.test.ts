// No double print (owner Dec 24, 2026 photo: supplier payment
// receipt SPR-21D18504, Jawad Trader Rs 50 — har line double
// print, overlapping gandi slip).
//
// Wajah: ESC E (emphasized) POS-80 clones par har line ko
// double-strike pass mein print karta hai — doosri strike
// halki si offset par parti hai, poori slip ghost/double ho
// jati hai. Bill slip mein ESC E title / item naam / NET par
// tha aur font weight >= 600 par POORI slip par; payment /
// ledger / GRN slips mein slipTextWithSettings weight >= 600
// par poore document par ESC E lagata tha.
//
// Fix: kisi bhi slip ke text payload mein ESC E / ESC G
// nahi jata, kisi bhi font weight / template / font size par.
// Design (fields, layout, width, alignment, feed) frozen hai —
// sirf double-strike khatam. Ye test har slip type ke asal
// printer payload ko pin karta hai: koi double-strike byte
// nahi, har key line bilkul EK dafa, width ke andar, feed
// ke sath.
// Run: node --test lib/retail-slip-nodouble.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { retailReceiptText } from "./retail-slip-text.ts";
import { retailReceiptToReceiptData } from "./retail-classic-print.ts";
import { shapeRetailReceipt, type RawRetailSale } from "./retail-receipt.ts";
import {
  slipHtmlToText,
  slipTextWithSettings,
} from "./retail-direct-print.ts";
import {
  retailPaymentSlipHtml,
  sampleReceiptInput,
} from "./retail-payment-slip.ts";
import { retailGrnSlipHtml } from "./retail-grn-slip.ts";
import { retailLedgerSlipHtml } from "./retail-ledger-slip.ts";
import {
  applySlipTemplate,
  charsPerLine,
  DEFAULT_PRINTER_SETTINGS,
  normalizePrinterSettings,
  SLIP_TEMPLATES,
  type RetailPrinterSettings,
} from "./retail-printer-settings.ts";

/** Sab se heavy settings: bold weight 800 — purana code isi
 *  par poori slip ESC E mein lapet deta tha. */
const HEAVY: RetailPrinterSettings = normalizePrinterSettings({
  ...DEFAULT_PRINTER_SETTINGS,
  fontWeight: "extrabold",
  fontWeightValue: 800,
  bottomFeedLines: 5,
});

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

function assertNoDoubleStrike(payload: string, label: string) {
  assert.ok(!payload.includes("\x1bE"), `${label}: ESC E double-strike byte mojood hai`);
  assert.ok(!payload.includes("\x1bG"), `${label}: ESC G double-strike byte mojood hai`);
}

function visibleLines(payload: string): string[] {
  return payload
    .replace(/[\x00-\x1f\x7f]/g, (c) => (c === "\n" ? c : ""))
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

function assertOnce(payload: string, needle: string, label: string) {
  const count = visibleLines(payload).filter((l) => l.includes(needle)).length;
  assert.equal(count, 1, `${label}: "${needle}" ${count} dafa aya, 1 dafa ana chahiye tha`);
}

function assertWidth(payload: string, settings: RetailPrinterSettings, label: string) {
  const width = charsPerLine(settings);
  for (const line of visibleLines(payload)) {
    // GS ! double-width NET line aadhi char-ginti mein print
    // hoti hai — us ki visible length width se bari ho sakti
    // hai lekin physical width wahi hai; use skip karo.
    if (line.includes("NET AMOUNT") || line.includes("REFUND")) continue;
    assert.ok(line.length <= width, `${label}: line width ${line.length} > ${width}: ${line}`);
  }
}

test("sale slip: koi double-strike nahi, har line ek dafa, har template par", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  for (const t of SLIP_TEMPLATES) {
    const settings = applySlipTemplate(HEAVY, t.key);
    const text = retailReceiptText(data, { bill: false, settings });
    assertNoDoubleStrike(text, `sale/${t.key}`);
    assertOnce(text, "SALES INVOICE", `sale/${t.key}`);
    // Item naam fixed-width grid mein wrap hota hai — squashed
    // content mein ek dafa hona chahiye.
    const squashed = visibleLines(text).join(" ");
    assert.equal(squashed.split("AISA MUSTRED OIL").length - 1, 1, `sale/${t.key}: item naam ek dafa`);
    assertOnce(text, "Powered by asanaipos.com", `sale/${t.key}`);
  }
  const heavy = retailReceiptText(data, { bill: false, settings: HEAVY });
  assertWidth(heavy, HEAVY, "sale/heavy");
  assert.ok(heavy.endsWith("\n") || heavy.includes("\x1bd"), "sale: bottom feed mojood");
});

test("return slip: koi double-strike nahi", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  const ret = { ...data, is_return: true, refund_paisa: 81000 };
  const text = retailReceiptText(ret, { bill: false, settings: HEAVY });
  assertNoDoubleStrike(text, "return");
  assertOnce(text, "SALES RETURN", "return");
});

test("supplier payment slip: photo wala case — koi double-strike nahi, har line ek dafa", () => {
  const html = retailPaymentSlipHtml({
    ...sampleReceiptInput("supplier_payment", "Alkareem Cash and Carry"),
    slipNo: "SPR-21D18504",
    partyName: "JAWAD TRADER",
    amountPaisa: 5000,
  });
  const payload = slipTextWithSettings(slipHtmlToText(html), HEAVY);
  assertNoDoubleStrike(payload, "supplier payment");
  assertOnce(payload, "SUPPLIER PAYMENT RECEIPT", "supplier payment");
  assertOnce(payload, "JAWAD TRADER", "supplier payment");
  assertOnce(payload, "Powered by asanaipos.com", "supplier payment");
});

test("customer receipt slip: koi double-strike nahi", () => {
  const html = retailPaymentSlipHtml(sampleReceiptInput("customer_receipt", "Alkareem Cash and Carry"));
  const payload = slipTextWithSettings(slipHtmlToText(html), HEAVY);
  assertNoDoubleStrike(payload, "customer receipt");
  assertOnce(payload, "CUSTOMER RECEIPT", "customer receipt");
});

test("GRN / receiving slip: koi double-strike nahi", () => {
  const html = retailGrnSlipHtml({
    shopName: "Alkareem Cash and Carry",
    grn: {
      grn_no: "GRN-1042",
      supplier_name: "Ali Traders",
      created_at: "2026-12-01T10:00:00.000Z",
      total_cost_paisa: 2000000,
      grand_total_paisa: 2000000,
      items: [{ product_id: "p1", qty: 10, cost_paisa: 200000 }],
    },
    lineInfo: { p1: { name: "AISA MUSTRED OIL 500ML", base_unit: "Piece" } },
  });
  const payload = slipTextWithSettings(slipHtmlToText(html), HEAVY);
  assertNoDoubleStrike(payload, "grn");
  assertOnce(payload, "GOODS RECEIVED NOTE", "grn");
  assertOnce(payload, "GRN-1042", "grn");
});

test("ledger slip: koi double-strike nahi", () => {
  const html = retailLedgerSlipHtml({
    shopName: "Alkareem Cash and Carry",
    customerName: "Bilal Super Store",
    entries: [
      {
        kind: "credit_sale",
        amount_paisa: 30000,
        sale_id: "22222222-3333-4444-5555-666666666666",
        created_at: "2026-12-03T03:47:00.000Z",
        balance_after_paisa: 30000,
      },
    ],
    outstandingPaisa: 30000,
    printedAtIso: "2026-12-03T04:00:00.000Z",
  });
  const payload = slipTextWithSettings(slipHtmlToText(html), HEAVY);
  assertNoDoubleStrike(payload, "ledger");
  assertOnce(payload, "CUSTOMER LEDGER", "ledger");
});

test("live design (minimal, weight 300, small) par bhi koi double-strike nahi", () => {
  const live = normalizePrinterSettings({
    ...DEFAULT_PRINTER_SETTINGS,
    template: "minimal",
    fontWeight: "light",
    fontWeightValue: 300,
    fontSize: "small",
  });
  const html = retailPaymentSlipHtml(sampleReceiptInput("supplier_payment", "Alkareem Cash and Carry"));
  const payload = slipTextWithSettings(slipHtmlToText(html), live);
  assertNoDoubleStrike(payload, "supplier payment/live-design");
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  assertNoDoubleStrike(retailReceiptText(data, { bill: false, settings: live }), "sale/live-design");
});
