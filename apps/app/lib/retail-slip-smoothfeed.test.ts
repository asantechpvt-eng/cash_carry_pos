// Smooth feed payload budget (owner Dec 24, 2026: printer se
// slip atak atak kar nikalti hai — jerky feed).
//
// Payload-by-section inventory, live saved design (minimal,
// logo 16mm, Font B small, weight 300, lineSpacing 2.2) par
// naapa gaya (Dec 24):
//   5-item sale slip: text 1,917 bytes / 36 lines
//     header+info 529, items 959, NET->end 427
//   logo raster: 1,182 bytes (73 rows x 16 bytes, GS v 0 m=0
//     native, halftone interior) — job ka ~38%
//   poora job (ESC @ + logo + text + ESC d 10 + cut):
//     5 items = 3,108 bytes, 15 items = 4,308 bytes
// Ye chhota job printer buffer mein ek dafa fit hota hai aur
// embedded printer service (offline/printer.mjs) use EK
// WritePrinter call mein bhejti hai — chunking hamari chain
// mein kahin nahi. Jerky feed ka asal payload bojh ESC E
// double-strike tha (har bold line do head passes) — wo
// retail-slip-nodouble.test.ts se pin hai; ye test bojh ke
// baqi hisse pin karta hai taake koi change khamoshi se job
// dobara bara / chunked na kar de:
//   - logo bytes aur rows ka cap (printed size frozen hai)
//   - text bytes ka cap 5 aur 15 items par
//   - printer.mjs: ek hi WritePrinter call, StartPage nahi,
//     tail mein feed-then-cut
// Design frozen: koi field/layout/width/spacing change nahi.
// Run: node --test lib/retail-slip-smoothfeed.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { retailReceiptText } from "./retail-slip-text.ts";
import { alkareemLogoRasterBase64 } from "./retail-slip-logo.ts";
import { normalizePrinterSettings } from "./retail-printer-settings.ts";

// Live saved shop design, Dec 24 ko live DB se parha gaya.
const liveDesign = normalizePrinterSettings({
  logo: true, fontSize: "small", template: "minimal", fontFamily: "clean",
  fontSizePt: 11, fontWeight: "light", logoWidthMm: 16, lineSpacing: "loose",
  lineSpacingValue: 2.2, leftMarginMm: 2.5, rightMarginMm: 2.5,
  bottomFeedLines: 5, paperWidthMm: 80, billPrinter: "POS-80",
});

function receipt(n: number): any {
  const lines = Array.from({ length: n }, (_, i) => ({
    name: `ITEM NUMBER ${i + 1} HOUSEHOLD 500ML`, name_ur: null, variant: null,
    addons: [], qty: 2, unit_price_paisa: 25000, line_discount_paisa: 1000,
    line_total_paisa: 49000, tax_rate_percent: "0", tax_paisa: 0, kot_round: 0,
  }));
  const total = lines.reduce((s, l) => s + l.line_total_paisa, 0);
  return {
    tenant_name: "Alkareem Cash and Carry", branch_name: "Branch 1",
    branch_address: "Chona wala Road, Hasilpur, 62F", branch_phone: "03218852041",
    header: null, footer: null, currency_symbol: "Rs", paper_width_mm: 80,
    receipt_language: "en", show_tax_breakdown: false, order_number: 3,
    order_label: "1042", trading_day: "", type: "sale", table_name: null,
    status: "paid", status_label: "Paid", cashier_name: "Usman",
    salesperson_name: "usman", created_at: "2026-12-24T10:00:00.000Z", paid_at: null,
    lines, subtotal_paisa: total + 1000 * n,
    discount: { name: null, reason: null, amount_paisa: 1000 * n },
    saved_paisa: 1000 * n, service_charges: [], tax_percent_override: null,
    tax_breakdown: null, tax_total_paisa: 0, grand_total_paisa: total,
    customer: { name: "Walking Customer", phone: "" },
    payments: [{ method: "Cash", type: "cash", amount_paisa: total, tendered_paisa: total + 10000, change_paisa: 10000 }],
    change_paisa: 10000, fbr: null, copies: 1,
  };
}

test("logo raster budget: 16mm native, cap ke andar", () => {
  const raw = Buffer.from(alkareemLogoRasterBase64(16), "base64");
  assert.ok(raw.length <= 1300, `logo ${raw.length} bytes > 1300 cap`);
  assert.equal(raw[4], 0x76); // GS v 0
  assert.equal(raw[6], 0); // m=0 native, firmware scaling nahi
  const rows = raw[9] | (raw[10] << 8);
  assert.ok(rows <= 80, `logo rows ${rows} > 80`);
});

test("text payload budget: 5 aur 15 items", () => {
  const t5 = retailReceiptText(receipt(5), { bill: false, logo: true, settings: liveDesign });
  const t15 = retailReceiptText(receipt(15), { bill: false, logo: true, settings: liveDesign });
  assert.ok(Buffer.byteLength(t5, "utf8") <= 2100, "5-item text budget");
  assert.ok(Buffer.byteLength(t15, "utf8") <= 3400, "15-item text budget");
  assert.ok(!t5.includes("\x1bE") && !t15.includes("\x1bE"), "ESC E kabhi nahi");
});

test("printer service: ek WritePrinter, StartPage nahi, feed-then-cut", () => {
  const src = readFileSync(new URL("../../../offline/printer.mjs", import.meta.url), "utf8");
  const sendBody = src.slice(src.indexOf("public static void Send"), src.indexOf("$bytes ="));
  assert.ok(sendBody.length > 0, "Send body mila");
  assert.ok(!sendBody.includes("StartPagePrinter"), "RAW path mein StartPage nahi");
  assert.equal((sendBody.match(/WritePrinter\(handle/g) || []).length, 1, "ek hi WritePrinter call");
  assert.ok(src.includes("0x1b, 0x64, 10"), "cut se pehle ESC d 10 feed");
});
