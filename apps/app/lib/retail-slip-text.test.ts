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
  assert.match(text, /AISA MUSTRED OIL/); assert.match(text, /500ML/);
  assert.doesNotMatch(text, /\(Piece\)/);
  assert.match(text, /ITEM GROSS AMOUNT\s+900/);
  assert.match(text, /ITEM LEVEL DISCOUNT\s+-90/);
  assert.match(text, /NET AMOUNT\s+Rs 810/);
  assert.match(text, /CASH PAID \(Cash\+\)\s+1,000/);
  assert.match(text, /BALANCE\s+190/);
  assert.match(text, /YOU HAVE SAVED Rs\. 90/);
  assert.doesNotMatch(text, /restaurant|kitchen|takeaway|dine/i);
  // ESC/POS bold/Font A prefix (owner Dec 15 01:29).
  assert.ok(text.startsWith("\x1ba\x00\x1dL\x0c\x00"), "minimal prefix: alignment reset + margin only (smooth round 3)");
  const printable = text.replace(/[\x1b\x1d][^\n]{0,2}/g, "");
  for (const line of printable.split("\n")) {
    // Premium Font B grid: 63 chars x 9 dots + 4/5-dot margins
    // = 576 printable, full width, amounts fully inside.
    assert.ok(line.length <= 46, `line too wide (${line.length}): ${line}`);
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

test("text slip clean (owner Dec 14 photo): nested name once, no MOP/REFERENCE/USER NAME, SALES PERSON once, feed at end", () => {
  const data = retailReceiptToReceiptData(
    shapeRetailReceipt(
      sale({
        salesperson_name: "usman",
        subtotal_paisa: 140000,
        discount_paisa: 5000,
        total_paisa: 135000,
        given_paisa: 135000,
        change_paisa: 0,
        items: [
          {
            product_name: "ACC KAJU 1KG",
            unit_name: "ACC KAJU 500G",
            qty: 1,
            unit_price_paisa: 140000,
            discount_paisa: 5000,
            line_total_paisa: 135000,
          },
        ],
      }),
    ),
  );
  const text = retailReceiptText(data, { bill: false });
  assert.equal(text.split("ACC KAJU 500G").length - 1, 1);
  assert.doesNotMatch(text, /MOP|REFERENCE|USER NAME|TEST PRINT/);
  assert.equal(text.split("SALES PERSON").length - 1, 1);
  assert.equal(text.toLowerCase().split("usman").length - 1, 1);
  assert.match(text, /NET AMOUNT\s+Rs 1,350/);
  assert.match(text, /CASH PAID \(Cash\+\)\s+1,350/);
  assert.match(text, /YOU HAVE SAVED Rs\. 50/);
  // Fixed design (owner Dec 25, 2026): default slip par bhi
  // fixed bottom feed 5 (ESC d 5) — settings wali slip se
  // byte-for-byte ek hi tail.
  assert.ok(text.endsWith("Powered by asanaipos.com\n\x1bd\x05") && !text.endsWith("\n\n"), "fixed bottom feed 5, no blank tail");
  // Amounts complete at the right edge, never cut (Dec 15:
  // CASH PAID 220 printed "20" at 48 chars).
  const cashLine = text.split("\n").find((l) => l.includes("CASH PAID")) ?? "";
  assert.ok(cashLine.endsWith("1,350") && cashLine.length === 46, cashLine);
});

test("test print is a separate payload with feed, bill has no test header", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./retail-direct-print.ts", import.meta.url), "utf8");
  assert.match(src, /TEST PRINT - \$\{input\.roleLabel\}/);
  assert.match(src, /Direct printing is working\.\\n/);
});

test("text slip clean: card + credit + note REFERENCE only when present", () => {
  const card = retailReceiptText(
    retailReceiptToReceiptData(shapeRetailReceipt(sale({ payment_method: "card", given_paisa: 81000, change_paisa: 0, note: "Gate 2" }))),
    { bill: false },
  );
  assert.doesNotMatch(card, /MOP|USER NAME/);
  assert.match(card, /REFERENCE:\s+Gate 2/);
  assert.match(card, /NET AMOUNT\s+Rs 810/);
  const credit = retailReceiptText(
    retailReceiptToReceiptData(shapeRetailReceipt(sale({ payment_method: "credit", given_paisa: 0, change_paisa: 0 }))),
    { bill: false },
  );
  assert.doesNotMatch(credit, /MOP|REFERENCE|USER NAME/);
  assert.match(credit, /Added to Credit\s+810/);
});

test("text slip: branch address + phones under header, long item name wraps full (owner Dec 15)", () => {
  const data = retailReceiptToReceiptData(
    shapeRetailReceipt(
      sale({
        branch_address: "Chona wala road, Hasilpur, 62F",
        branch_phone: "03218852041, 03014862590",
        items: [
          {
            product_name: "LOUD BB POLISH EXTRA SHINE FAMILY PACK 500ML BOTTLE",
            unit_name: null,
            qty: 1,
            unit_price_paisa: 9800,
            discount_paisa: 0,
            line_total_paisa: 9800,
          },
          {
            product_name: "..",
            unit_name: null,
            qty: 1,
            unit_price_paisa: 9800,
            discount_paisa: 0,
            line_total_paisa: 9800,
          },
        ],
      }),
    ),
  );
  const text = retailReceiptText(data, { bill: false });
  const lines = text.split("\n").map((l) => l.trim());
  const addrIdx = lines.findIndex((l) => l.includes("Chona wala road, Hasilpur, 62F"));
  const phoneIdx = lines.findIndex((l) => l.includes("03218852041, 03014862590"));
  const titleIdx = lines.findIndex((l) => l.includes("SALES INVOICE"));
  assert.ok(addrIdx > 0 && phoneIdx > addrIdx && titleIdx > phoneIdx, text);
  // Full long name present across wrapped lines, never truncated.
  const joined = lines.join(" ");
  for (const word of ["LOUD","BB","POLISH","EXTRA","SHINE","FAMILY","PACK","500ML","BOTTLE"])
    assert.ok(joined.includes(word), `long name word ${word} present`);
  assert.ok(lines.some((l) => l.includes("..")), "short dot name prints as-is");
  // Bold/Font A prefix + double-height NET (owner Dec 15
  // 01:29: font bold karo clear nahi aata).
  assert.ok(text.startsWith("\x1ba\x00\x1dL\x0c\x00"), "minimal Font A prefix");
  assert.match(text, /\x1d!\x10NET AMOUNT.*\x1d!\x00/);
  const printable = text.replace(/[\x1b\x1d][^\n]{0,2}/g, "");
  for (const line of printable.split("\n")) assert.ok(line.length <= 46, line);
});

test("slip logo (owner Dec 15): Alkareem logo instead of name, branch details below", async () => {
  const { premiumSlipHeaderHtml } = await import("./retail-premium-slip.ts");
  const { ALKAREEM_SLIP_LOGO_RASTER_BASE64, isAlkareemShopName } =
    await import("./retail-slip-logo.ts");
  assert.ok(isAlkareemShopName("Alkareem Cash and Carry"));
  assert.ok(!isAlkareemShopName("Some Other Shop"));
  const html = premiumSlipHeaderHtml({
    shopName: "Alkareem Cash and Carry",
    branchName: "Branch 1",
    branchAddress: "Chona wala road, Hasilpur, 62F",
    branchPhone: "03218852041, 03014862590",
    title: "SALES INVOICE",
  });
  assert.match(html, /<img src="data:image\/png;base64,/);
  assert.doesNotMatch(html, />Alkareem Cash and Carry</);
  assert.match(html, /Chona wala road, Hasilpur, 62F/);
  assert.match(html, /03218852041, 03014862590/);
  // Raster: ESC a centre + GS v 0 m=1 (double width only,
  // native height) + ESC a reset. Smooth print round 2
  // (owner Dec 20 15:19: 1.1.112 par bhi slip rukti hai):
  // m=3 firmware scaling hata diya, pad bytes khatam, printed
  // logo wohi size/position (~226x139 dots), data 2,099 bytes.
  assert.match(html, /width:160px/);
  const raster = Buffer.from(ALKAREEM_SLIP_LOGO_RASTER_BASE64, "base64");
  assert.deepEqual([...raster.subarray(0, 3)], [0x1b, 0x61, 0x01]);
  assert.deepEqual([...raster.subarray(3, 7)], [0x1d, 0x76, 0x30, 0x00]);
  assert.equal(raster[7] + raster[8] * 256, 30);
  assert.equal(raster[9] + raster[10] * 256, 137);
  assert.equal(raster.length, 3 + 8 + 30 * 137 + 3);
  assert.ok(raster.length < 4_500, "logo raster native m=0, still small");
  assert.deepEqual([...raster.subarray(raster.length - 3)], [0x1b, 0x61, 0x00]);
  // Text slip with logo: name line skipped, branch details stay.
  const data = retailReceiptToReceiptData(
    shapeRetailReceipt(
      sale({
        branch_address: "Chona wala road, Hasilpur, 62F",
        branch_phone: "03218852041, 03014862590",
      }),
    ),
  );
  const text = retailReceiptText(data, { bill: false, logo: true });
  assert.doesNotMatch(text, /Alkareem Cash and Carry/);
  assert.match(text, /Branch 1/);
  assert.match(text, /Chona wala road, Hasilpur, 62F/);
});

test("text slip premium grid (owner Dec 15 03:55): full width, two-column info, one right edge", () => {
  const text = retailReceiptText(
    retailReceiptToReceiptData(shapeRetailReceipt(sale({}))),
    { bill: false },
  );
  const lines = text
    .replace(/\x1ba\x00\x1dL\x0c\x00/, "")
    .replace(/\x1b[ME][\x00\x01]/g, "")
    .replace(/\x1d![\x00\x10]/g, "")
    .split("\n");
  // Box borders span the full grid; title/NET rules are spaced
  // (smooth feed round 3, half the ink, same width).
  assert.ok(lines.some((l) => l === "+" + "-".repeat(44) + "+"));
  assert.ok(lines.some((l) => l === "= ".repeat(23).trimEnd()));
  // Two-column info: invoice + date share one line.
  const inv = lines.find((l) => l.includes("INVOICE #")) ?? "";
  assert.match(inv, /INVOICE #:.*DATE:/);
  const cust = lines.find((l) => l.includes("CUST NAME")) ?? "";
  assert.match(cust, /CUST NAME:.*COUNTER:/);
  // Item header/figures share column ends at col 63; the item
  // name and figures share one line.
  const head = lines.find((l) => l.includes("ITEM NAME")) ?? "";
  assert.equal(head.length, 46, head);
  assert.ok(head.endsWith("TOTAL|"), head);
  assert.equal(head.indexOf("RATE") + 4, 27, head);
  assert.equal(head.indexOf("QTY") + 3, 32, head);
  assert.equal(head.indexOf("DISC.") + 5, 38, head);
  const figures = lines.find((l) => /300\s+3\.00\s+90\s+810\|$/.test(l)) ?? "";
  assert.equal(figures.length, 46, figures);
  // CASH / BALANCE amounts on the same right edge (col 63);
  // NET is Font A 47 chars (564 dots, same visual edge).
  for (const label of ["CASH PAID", "BALANCE"]) {
    const line = lines.find((l) => l.includes(label)) ?? "";
    assert.equal(line.length, 46, line);
  }
  const net = lines.find((l) => l.includes("NET AMOUNT")) ?? "";
  assert.equal(net.length, 23, net);
});

test("info box premium alignment + NO RETURN smaller (owner Dec 15 10:01)", () => {
  const text = retailReceiptText(
    retailReceiptToReceiptData(shapeRetailReceipt(sale({}))),
    { bill: false },
  );
  // NO RETURN plain; NET sirf GS ! double-width se prominent
  // hai — ESC E kahin nahi (Dec 24 double-strike rule).
  assert.match(text, /NO RETURN OR EXCHANGE WITHOUT BILL/);
  assert.match(text, /\x1d!\x10NET AMOUNT/);
  assert.ok(!text.includes("\x1bE"), "no ESC E anywhere");
  const lines = text.replace(/[\x1b\x1d][\s\S]/g, "").split("\n");
  const inv = lines.find((l) => l.includes("INVOICE #")) ?? "";
  const cust = lines.find((l) => l.includes("CUST NAME")) ?? "";
  // Left values start col 14, right values col 42 (31 + 11).
  assert.match(inv, /^\|INVOICE #: {2}\S.*DATE:\s+\S.*\|$/);
  assert.match(cust, /^\|CUST NAME: {2}\S.*COUNTER:\s+\S.*\|$/);
});

test("item rows differentiate + Rate/QTY/Disc columns exact har template par (owner Dec 23)", async () => {
  const { applySlipTemplate, DEFAULT_PRINTER_SETTINGS, SLIP_TEMPLATES, charsPerLine } =
    await import("./retail-printer-settings.ts");
  const data = retailReceiptToReceiptData(
    shapeRetailReceipt(
      sale({
        subtotal_paisa: 383500,
        discount_paisa: 1250000 / 100,
        total_paisa: 371000,
        given_paisa: 371000,
        change_paisa: 0,
        items: [
          { product_name: "AISA MUSTRED OIL 500ML", unit_name: "Piece", qty: 3, unit_price_paisa: 30000, discount_paisa: 9000, line_total_paisa: 81000 },
          { product_name: "SUGAR 1KG", unit_name: "Piece", qty: 2.5, unit_price_paisa: 18500, discount_paisa: 1250000 / 100 - 9000, line_total_paisa: 42750 },
          { product_name: "RICE BASMATI PREMIUM LONG GRAIN 5KG BAG", unit_name: "Piece", qty: 1, unit_price_paisa: 247250, discount_paisa: 0, line_total_paisa: 247250 },
        ],
      }),
    ),
  );
  for (const t of SLIP_TEMPLATES) {
    const settings = applySlipTemplate(DEFAULT_PRINTER_SETTINGS, t.key);
    const text = retailReceiptText(data, { bill: false, logo: true, settings });
    // Item naam plain (Dec 24: ESC E bold khatam), figures normal.
    assert.match(text, /AISA/, t.key);
    assert.ok(!text.includes("\x1bE"), `${t.key}: no ESC E`);
    const lines = text.replace(/\x1b[ME][\x00\x01]/g, "").replace(/\x1d![\x00\x10\x11]/g, "")
      .replace(/\x1dL..\x00/g, "").replace(/\x1b3./g, "").split("\n");
    const width = charsPerLine(settings);
    const head = lines.find((l) => l.includes("ITEM NAME")) ?? "";
    assert.equal(head.length, width, `${t.key} header width: ${head}`);
    // Header ke column ends = figures ke column ends, har item.
    const ends = ["RATE", "QTY", "DISC.", "TOTAL"].map((h) => head.indexOf(h) + h.length);
    const itemLines = lines.filter((l) => /810|427\.50|2,472\.50/.test(l) && !l.includes("NET") && !l.includes("CASH") && !l.includes("BALANCE") && !l.includes("GROSS") && !l.includes("DISCOUNT"));
    assert.equal(itemLines.length, 3, `${t.key}: ${itemLines.join(" / ")}`);
    for (const l of itemLines) assert.equal(l.length, width, `${t.key} item width: ${l}`);
    // TOTAL right edge exact (box par | se pehle).
    for (const l of itemLines) assert.ok(l.replace(/\|$/, "").length === ends[3] || l.length - 1 === ends[3], `${t.key} total edge: ${l} ends=${ends}`);
    // Items ke darmiyan KOI dotted separator nahi (owner
    // Dec 24: lines slip ko bakwas banati thi) — har template.
    const itemSection = lines.slice(lines.findIndex((l) => l.includes("ITEM NAME")), lines.findIndex((l) => l.startsWith("ITEMS:")));
    assert.equal(itemSection.filter((l) => /^\|?(\. )+\.?\|?$/.test(l.trimEnd())).length, 0, t.key);
    // Bottom space default 5.
    assert.equal(settings.bottomFeedLines, 5, t.key);
    assert.ok(text.includes("\x1bd\x05"), t.key);
  }
});

test("smooth feed payload budget (owner Dec 23: slip atak atak)", () => {
  // Whole job (logo + text) must stay light enough for a cheap
  // POS-80 buffer: no trailing-space padding, no per-item
  // separator lines, and the half-pool logo (pinned separately).
  const data = retailReceiptToReceiptData(shapeRetailReceipt(sale({})));
  const text = retailReceiptText(data, { bill: false, logo: true });
  for (const line of text.split("\n")) {
    assert.equal(line, line.trimEnd(), `no trailing padding: ${JSON.stringify(line)}`);
  }
  assert.ok(Buffer.byteLength(text) < 1_600, `text light: ${Buffer.byteLength(text)}`);
});
