// No lines between items + template lazmi print par (owner
// Dec 24, 2026 photo, slip design popup): "items name k bech
// mn jo lines lga rhy ho uski vja sy slip bht bkwas bnti h
// please wo line htao or slip smooth nikly atak atak ni
// niklni chahye or ye template lazmi apply hona chye jo yaha
// sy selct kryn".
//
// Dec 23 ko items differentiate karne ke liye har item ke
// neeche dotted line ayi thi — teen jagah: ESC/POS text slip
// (spaced-dots separator), HTML/QZ slip (har cell par dotted
// border-bottom) aur screen receipt (border-b border-dotted).
// Owner ne teeno reject kar di: lines gayab, har print path
// par. Section rules (header ke upar/neeche, NET, footer box)
// design ka hissa hain — wo barkarar hain, sirf ITEMS KE
// DARMIYAN wali lines gayi hain.
//
// Template apply: har template ka asal printer payload
// Classic se mukhtalif hona lazmi pin hai — jo template
// popup se select ho wahi paper par nikle, sirf preview par
// nahi. HTML path par bhi har template ka title band apna
// style rakhta hai.
// Run: node --test lib/retail-slip-nolines.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { retailReceiptText } from "./retail-slip-text.ts";
import { retailReceiptHtml } from "./retail-slip-html.ts";
import { retailReceiptToReceiptData } from "./retail-classic-print.ts";
import { shapeRetailReceipt, type RawRetailSale } from "./retail-receipt.ts";
import {
  applySlipTemplate,
  DEFAULT_PRINTER_SETTINGS,
  SLIP_TEMPLATES,
} from "./retail-printer-settings.ts";

function sale(over: Partial<RawRetailSale> = {}): RawRetailSale {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    counter_no: 1,
    payment_method: "cash",
    subtotal_paisa: 218500,
    discount_paisa: 5000,
    total_paisa: 213500,
    given_paisa: 220000,
    change_paisa: 6500,
    created_at: "2026-12-14T10:00:00.000Z",
    tenant_name: "Alkareem Cash and Carry",
    branch_name: "Branch 1",
    cashier_name: "Usman",
    items: [
      { product_name: "AISA MUSTRED OIL 500ML", unit_name: "Piece", qty: 3, unit_price_paisa: 30000, discount_paisa: 9000, line_total_paisa: 81000 },
      { product_name: "SUGAR 1KG", unit_name: "Piece", qty: 2.5, unit_price_paisa: 18500, discount_paisa: 0, line_total_paisa: 46250 },
      { product_name: "RICE BASMATI PREMIUM LONG GRAIN 5KG BAG", unit_name: "Piece", qty: 1, unit_price_paisa: 91250, discount_paisa: 0, line_total_paisa: 91250 },
    ],
    ...over,
  } as RawRetailSale;
}

const data = retailReceiptToReceiptData(shapeRetailReceipt(sale()));

test("text slip: items ke darmiyan koi separator line nahi, har template par", () => {
  for (const t of SLIP_TEMPLATES) {
    const settings = applySlipTemplate(DEFAULT_PRINTER_SETTINGS, t.key);
    const text = retailReceiptText(data, { bill: false, settings });
    const lines = text.split("\n");
    const start = lines.findIndex((l) => l.includes("ITEM NAME"));
    const end = lines.findIndex((l) => l.startsWith("ITEMS:"));
    assert.ok(start >= 0 && end > start, `${t.key}: item section mila`);
    const section = lines.slice(start + 1, end);
    // Item rows ke darmiyan sirf item rows (aur wrapped naam
    // ki dusri line) hain — dots/dashes wali separator line
    // ek bhi nahi. (Pehli line header ki neeche wali section
    // rule hai aur aakhri table-close rule — dono design
    // hain, items ke DARMIYAN nahi.)
    const body = section.slice(1, -1);
    for (const l of body) {
      assert.ok(!/^[|\s]*(\.[\s.]*)+$/.test(l), `${t.key}: dotted separator line reh gayi: ${JSON.stringify(l)}`);
      assert.ok(!/^[|\s]*(-[\s-]*)+$/.test(l), `${t.key}: dashed separator line reh gayi: ${JSON.stringify(l)}`);
    }
    // Teeno item naam mojood, har ek ek dafa.
    for (const name of ["AISA MUSTRED OIL", "SUGAR 1KG", "RICE BASMATI"]) {
      assert.equal(text.split(name).length - 1, 1, `${t.key}: ${name} ek dafa`);
    }
  }
});

test("HTML slip: item rows par koi dotted border nahi, har template par", () => {
  for (const t of SLIP_TEMPLATES) {
    const settings = applySlipTemplate(DEFAULT_PRINTER_SETTINGS, t.key);
    const html = retailReceiptHtml(data, { bill: false, settings });
    // Sirf ITEM TABLE ka hissa: footer ke upar wali dotted
    // divider design hai, items ke darmiyan wali line gayab.
    const start = html.indexOf("ITEM NAME");
    const end = html.indexOf("ITEMS:");
    assert.ok(start >= 0 && end > start, `${t.key}: item table mila`);
    const table = html.slice(start, end);
    assert.ok(!table.includes("dotted"), `${t.key}: item rows mein dotted line reh gayi`);
    assert.ok(html.includes("AISA MUSTRED OIL"), `${t.key}: item mojood`);
  }
});

test("template apply: har template ka printer payload Classic se mukhtalif", () => {
  const payloads = new Map<string, string>();
  for (const t of SLIP_TEMPLATES) {
    const settings = applySlipTemplate(DEFAULT_PRINTER_SETTINGS, t.key);
    payloads.set(t.key, retailReceiptText(data, { bill: false, settings }));
  }
  const classic = payloads.get("classic")!;
  for (const t of SLIP_TEMPLATES) {
    if (t.key === "classic") continue;
    assert.notEqual(payloads.get(t.key), classic, `${t.key}: payload Classic jaisa hai — template print par apply nahi ho raha`);
  }
  // Aur saare payloads aapas mein bhi mukhtalif hon — koi
  // template chupke se dusre par fall back nahi karta.
  const unique = new Set(payloads.values());
  assert.equal(unique.size, SLIP_TEMPLATES.length, "har template ka apna payload");
});

test("template apply: HTML title band har template ka apna style", () => {
  const bands = new Map<string, string>();
  for (const t of SLIP_TEMPLATES) {
    const settings = applySlipTemplate(DEFAULT_PRINTER_SETTINGS, t.key);
    const html = retailReceiptHtml(data, { bill: false, settings });
    const m = html.match(/SALES INVOICE<\/div>/);
    assert.ok(m, `${t.key}: title band mila`);
    bands.set(t.key, html.slice(Math.max(0, (m.index ?? 0) - 400), m.index));
  }
  const unique = new Set(bands.values());
  assert.equal(unique.size, SLIP_TEMPLATES.length, "har template ka apna title band style");
});
