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
  // ESC/POS bold/Font A prefix (owner Dec 15 01:29).
  assert.ok(text.startsWith("\x1dL\x04\x00\x1bM\x01\x1bE\x01"));
  const printable = text.replace(/[\x1b\x1d][^\n]{0,2}/g, "");
  for (const line of printable.split("\n")) {
    // Premium Font B grid: 63 chars x 9 dots + 4/5-dot margins
    // = 576 printable, full width, amounts fully inside.
    assert.ok(line.length <= 63, `line too wide (${line.length}): ${line}`);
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
  assert.ok(text.endsWith("Powered by asanaipos.com\n") && !text.endsWith("\n\n"), "no blank tail (owner Dec 15 16:00 bottom space khatam)");
  // Amounts complete at the right edge, never cut (Dec 15:
  // CASH PAID 220 printed "20" at 48 chars).
  const cashLine = text.split("\n").find((l) => l.includes("CASH PAID")) ?? "";
  assert.ok(cashLine.endsWith("1,350") && cashLine.length === 63, cashLine);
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
  assert.ok(lines.some((l) => l.startsWith("..")), "short dot name prints as-is");
  // Bold/Font A prefix + double-height NET (owner Dec 15
  // 01:29: font bold karo clear nahi aata).
  assert.ok(text.startsWith("\x1dL\x04\x00\x1bM\x01\x1bE\x01"), "premium Font B prefix");
  assert.match(text, /\x1bM\x00\x1d!\x01NET AMOUNT.*\x1d!\x00\x1bM\x01/);
  const printable = text.replace(/[\x1b\x1d][^\n]{0,2}/g, "");
  for (const line of printable.split("\n")) assert.ok(line.length <= 63, line);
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
  // Raster is a GS v 0 command (owner Dec 15 01:29: logo
  // chota — 272 dots + 152-dot pad). Smooth print (owner
  // Dec 20: slip atak atak kar nikalti hai): half resolution
  // m=3 (double width + double height) with blank rows
  // cropped — same printed size/position, data 10,131 ->
  // 1,925 bytes so the job fits the POS-80 buffer and feeds
  // in one go. Never grow this back to full resolution.
  assert.match(html, /width:160px/);
  const raster = Buffer.from(ALKAREEM_SLIP_LOGO_RASTER_BASE64, "base64");
  assert.deepEqual([...raster.subarray(0, 4)], [0x1d, 0x76, 0x30, 0x03]);
  assert.equal(raster[4] + raster[5] * 256, 27);
  assert.equal(raster[6] + raster[7] * 256, 71);
  assert.equal(raster.length, 8 + 27 * 71);
  assert.ok(raster.length < 2_500, "logo raster stays small for smooth feed");
  // Printed size unchanged: 27 bytes x 8 x 2 = 432 dots wide
  // (152 pad + 272 logo + guard), 71 x 2 = 142 dots tall.
  assert.equal(27 * 8 * 2, 432);
  // No blank feed rows at top/bottom (was 28 + 26 blank).
  const rowBytes = 27;
  const blankRow = (i: number) =>
    raster.subarray(8 + i * rowBytes, 8 + (i + 1) * rowBytes).every((b) => b === 0);
  let blankTop = 0;
  while (blankTop < 71 && blankRow(blankTop)) blankTop++;
  let blankBottom = 0;
  while (blankBottom < 71 && blankRow(70 - blankBottom)) blankBottom++;
  assert.ok(blankTop <= 2, `blank top rows ${blankTop}`);
  assert.ok(blankBottom <= 2, `blank bottom rows ${blankBottom}`);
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
    .replace(/\x1dL\x04\x00\x1bM\x01\x1bE\x01/, "")
    .replace(/\x1bM[\x00\x01]/g, "")
    .replace(/\x1d![\x00\x01]/g, "")
    .split("\n");
  // Rules span the full 63-char grid (right space gone).
  assert.ok(lines.some((l) => l === "-".repeat(63)));
  assert.ok(lines.some((l) => l === "=".repeat(63)));
  // Two-column info: invoice + date share one line.
  const inv = lines.find((l) => l.includes("INVOICE #")) ?? "";
  assert.match(inv, /INVOICE #:.*DATE:/);
  const cust = lines.find((l) => l.includes("CUST NAME")) ?? "";
  assert.match(cust, /CUST NAME:.*COUNTER:/);
  // Item header/figures share column ends at col 63; the item
  // name and figures share one line.
  const head = lines.find((l) => l.includes("ITEM NAME")) ?? "";
  assert.equal(head.length, 63, head);
  assert.ok(head.endsWith("TOTAL"), head);
  assert.equal(head.indexOf("RATE") + 4, 37, head);
  assert.equal(head.indexOf("QTY") + 3, 44, head);
  assert.equal(head.indexOf("DISC.") + 5, 52, head);
  const figures = lines.find((l) => /300\s+3\.00\s+90\s+810$/.test(l)) ?? "";
  assert.equal(figures.length, 63, figures);
  // CASH / BALANCE amounts on the same right edge (col 63);
  // NET is Font A 47 chars (564 dots, same visual edge).
  for (const label of ["CASH PAID", "BALANCE"]) {
    const line = lines.find((l) => l.includes(label)) ?? "";
    assert.equal(line.length, 63, line);
  }
  const net = lines.find((l) => l.includes("NET AMOUNT")) ?? "";
  assert.equal(net.length, 47, net);
});

test("info box premium alignment + NO RETURN smaller (owner Dec 15 10:01)", () => {
  const text = retailReceiptText(
    retailReceiptToReceiptData(shapeRetailReceipt(sale({}))),
    { bill: false },
  );
  // NO RETURN bold off (smaller/lighter), bold restored after.
  assert.match(text, /\x1bE\x00\s*NO RETURN OR EXCHANGE WITHOUT BILL\s*\x1bE\x01/);
  const lines = text.replace(/[\x1b\x1d][\s\S]/g, "").split("\n");
  const inv = lines.find((l) => l.includes("INVOICE #")) ?? "";
  const cust = lines.find((l) => l.includes("CUST NAME")) ?? "";
  // Left values start col 14, right values col 42 (31 + 11).
  assert.equal(inv.indexOf("DATE:"), 31, inv);
  assert.match(inv, /^INVOICE #: {4}\S/);
  assert.match(inv.slice(31), /^DATE: {6}\S/);
  assert.match(cust, /^CUST NAME: {4}\S/);
  assert.match(cust.slice(31), /^COUNTER: {3}\S/);
});
