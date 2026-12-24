// Slip overlap + footer-kata pins (owner Dec 24, 2026 test-print
// photo; diagnosis hidden_files/slip-overlap-testprint-dec24).
// Teen wajahen, teen band darwaze:
//  1. fontSize "large" poori slip ko GS ! double-height karta
//     tha, line spacing waisi hi chhoti — har line agli par
//     charhi hui. Ab double-height SIRF NET AMOUNT par, aur
//     large par ESC 3 spacing >= 54 dots lazmi.
//  2. Negative bottomFeedLines ESC e (reverse feed) bhejta
//     tha — footer cutter se peeche kat jata tha, agli slip
//     ke upar print hota tha. Ab builders kabhi ESC e nahi
//     bhejte; negative = 0 feed.
//  3. Test print saved design fetch hi nahi karta tha — PC ki
//     purani local setting paper par jaati thi. Ab test print
//     bhi bill path ki tarah fresh fetch + merge karta hai,
//     aur Printers screen par active template ka naam saaf
//     dikhta hai.
// Run: node --test lib/retail-slip-overlap.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { retailReceiptText } from "./retail-slip-text.ts";
import { slipTextWithSettings } from "./retail-direct-print.ts";
import { retailReceiptToReceiptData } from "./retail-classic-print.ts";
import { shapeRetailReceipt, type RawRetailSale } from "./retail-receipt.ts";
import { normalizePrinterSettings } from "./retail-printer-settings.ts";

function sale(): RawRetailSale {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    counter_no: 1,
    payment_method: "cash",
    subtotal_paisa: 90000,
    discount_paisa: 9000,
    total_paisa: 81000,
    given_paisa: 100000,
    change_paisa: 19000,
    created_at: "2026-12-24T10:00:00.000Z",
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
  } as RawRetailSale;
}

test("bill slip: font size large kaha jaye to bhi fixed design (Dec 25 templates khatam)", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  const text = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ fontSize: "large" }),
  });
  // Fixed design: "large" naam ki koi setting printer tak
  // jaati hi nahi — slip hamesha normal-height Font A hai,
  // NET AMOUNT sirf double-WIDTH (\x1d!\x10), spacing
  // hamesha ESC 3 30. Overlap ka rasta hi band.
  assert.ok(
    text.startsWith("\x1ba\x00\x1dL"),
    "prefix mein koi GS ! nahi — slip normal height se shuru hoti hai",
  );
  assert.match(text, /\x1d!\x10NET AMOUNT/, "NET AMOUNT double width only");
  assert.ok(!text.includes("\x1d!\x11"), "double-height kahin nahi");
  assert.match(text, /NET AMOUNT[\s\S]*?\x1d!\x00/, "NET ke baad size reset");
  const esc3 = text.indexOf("\x1b3");
  assert.ok(esc3 >= 0, "ESC 3 hamesha jaye");
  assert.equal(text.charCodeAt(esc3 + 2), 30, "fixed spacing 30 dots");
});

test("bill slip: typed spacing 2.2 par bhi fixed spacing 30 hi jata hai", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  const text = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({
      fontSize: "large",
      lineSpacingValue: 2.2,
    }),
  });
  const esc3 = text.indexOf("\x1b3");
  assert.ok(esc3 >= 0 && text.charCodeAt(esc3 + 2) === 30);
});

test("bill slip: negative bottom feed bhi fixed feed 5 deta hai, ESC e kabhi nahi", () => {
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));
  const text = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ bottomFeedLines: -30 }),
  });
  assert.ok(!text.includes("\x1be"), "reverse feed (ESC e) band");
  assert.ok(text.endsWith("\x1bd\x05"), "fixed bottom feed 5 hamesha");
  const ok = retailReceiptText(data, {
    bill: false,
    settings: normalizePrinterSettings({ bottomFeedLines: 5 }),
  });
  assert.ok(ok.endsWith("\x1bd\x05"), "positive bottom feed pehle ki tarah");
  assert.equal(ok, text, "negative aur positive — ek hi fixed slip");
});

test("payment slip builder: large par bhi GS ! \\x00, ESC e kabhi nahi", () => {
  const large = slipTextWithSettings(
    "Supplier Payment\nAmount 500",
    normalizePrinterSettings({ fontSize: "large", bottomFeedLines: -30 }),
  );
  assert.ok(large.includes("\x1d!\x00"), "GS ! reset hi jaye");
  assert.ok(!large.includes("\x1d!\x01"), "double-height poori slip par nahi");
  assert.ok(!large.includes("\x1be"), "reverse feed band");
  assert.ok(large.includes("\x1bd\x05"), "fixed bottom feed 5 (negative bhi pinned)");
  const pos = slipTextWithSettings(
    "Supplier Payment\nAmount 500",
    normalizePrinterSettings({ bottomFeedLines: 5 }),
  );
  assert.ok(pos.includes("\x1bd\x05"), "positive bottom feed barkarar");
});

test("test print saved design fresh fetch karta hai (source pin)", () => {
  const src = readFileSync(
    new URL("./retail-direct-print.ts", import.meta.url),
    "utf8",
  );
  const fn = src.slice(src.indexOf("export async function sendPrinterTestPrint"));
  const body = fn.slice(0, fn.indexOf("const kind ="));
  assert.match(body, /fetchShopSlipDesign\(\)/, "test print design fetch kare");
  assert.match(body, /withShopSlipDesign\(/, "test print design merge kare");
});

test("Printers screen: templates khatam — standard slip saaf likha hai (source pin)", () => {
  const card = readFileSync(
    new URL("../app/retail/settings/PrintersCard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(card, /Standard slip — one fixed design/);
  assert.doesNotMatch(card, /Active slip template:/);
  assert.doesNotMatch(card, /SLIP_TEMPLATES/);
});
