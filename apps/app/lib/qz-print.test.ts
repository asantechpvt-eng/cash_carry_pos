// Unit tests for QZ Tray routing decisions + payloads
// (lib/qz-print.ts). The QZ-present legs prove the PLAN — which
// printer gets which document — and the payload contents; printing
// on real hardware is proven on the owner's PC after promotion (no
// printers exist here).
// Run: node --test lib/qz-print.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KITCHEN_SET_PARTS,
  UNPAID_BILL_SET_PARTS,
  kotItemsTotalPaisa,
  kotSlipHtml,
  normalizePrinterName,
  planBillPrint,
  planKitchenPrint,
  printSetSummary,
  printerNamesFromSettings,
  receiptHtml,
  slipBillTotalsRows,
  validatePrinterNameInput,
  type KotHtmlTicket,
  type PrinterNames,
} from "./qz-print.ts";
import type { ReceiptData } from "./client.ts";

const BOTH: PrinterNames = { kitchen: "Kitchen Printer", cashier: "Cashier Printer" };
const NONE: PrinterNames = { kitchen: null, cashier: null };

// --- names ---------------------------------------------------------------

test("printer names normalize: trim, blank = not configured", () => {
  assert.equal(normalizePrinterName("  EPSON TM-T20  "), "EPSON TM-T20");
  assert.equal(normalizePrinterName("   "), null);
  assert.equal(normalizePrinterName(""), null);
  assert.equal(normalizePrinterName(null), null);
  assert.equal(normalizePrinterName(42), null);
  assert.deepEqual(
    printerNamesFromSettings({
      kitchen_printer_name: " K ",
      cashier_printer_name: null,
    }),
    { kitchen: "K", cashier: null },
  );
  assert.deepEqual(printerNamesFromSettings(null), NONE);
  assert.deepEqual(printerNamesFromSettings(undefined), NONE);
});

test("settings validation: string <= 200, blank clears, junk refused", () => {
  assert.deepEqual(validatePrinterNameInput("Till Printer"), { name: "Till Printer" });
  assert.deepEqual(validatePrinterNameInput("  "), { name: null });
  assert.deepEqual(validatePrinterNameInput(null), { name: null });
  assert.ok("error" in validatePrinterNameInput(7));
  assert.ok("error" in validatePrinterNameInput("x".repeat(201)));
});

// --- kitchen plan ----------------------------------------------------------

test("QZ present + both names (paper) -> silent split: kitchen copy to kitchen, cashier copy to cashier", () => {
  assert.deepEqual(
    planKitchenPrint({ qzAvailable: true, names: BOTH, paperMode: true }),
    {
      route: "qz",
      jobs: [
        { printer: "Kitchen Printer", doc: "kitchen-copy" },
        { printer: "Cashier Printer", doc: "cashier-copy" },
      ],
    },
  );
});

test("QZ absent -> browser, even with names configured", () => {
  assert.deepEqual(
    planKitchenPrint({ qzAvailable: false, names: BOTH, paperMode: true }),
    { route: "browser", reason: "qz-unavailable" },
  );
  assert.deepEqual(
    planBillPrint({ qzAvailable: false, names: BOTH }),
    { route: "browser", reason: "qz-unavailable" },
  );
});

test("paper mode without a KITCHEN name keeps the browser (the slip has nowhere silent to go)", () => {
  for (const names of [{ kitchen: null, cashier: "C" }, NONE]) {
    assert.deepEqual(
      planKitchenPrint({ qzAvailable: true, names, paperMode: true }),
      { route: "browser", reason: "printers-not-configured" },
    );
  }
});

test("single printer: kitchen name only -> BOTH copies to the kitchen printer, each exactly once", () => {
  // Owner's real KKR setup (Oct 23, 2026): one printer, in the
  // kitchen. The cashier copy follows the kitchen copy there —
  // never skipped, never doubled.
  assert.deepEqual(
    planKitchenPrint({
      qzAvailable: true,
      names: { kitchen: "Kitchen Printer", cashier: null },
      paperMode: true,
    }),
    {
      route: "qz",
      jobs: [
        { printer: "Kitchen Printer", doc: "kitchen-copy" },
        { printer: "Kitchen Printer", doc: "cashier-copy" },
      ],
    },
  );
});

test("single printer: the SAME name in both fields -> two jobs to that printer, one per copy", () => {
  const plan = planKitchenPrint({
    qzAvailable: true,
    names: { kitchen: "Only Printer", cashier: "Only Printer" },
    paperMode: true,
  });
  assert.deepEqual(plan, {
    route: "qz",
    jobs: [
      { printer: "Only Printer", doc: "kitchen-copy" },
      { printer: "Only Printer", doc: "cashier-copy" },
    ],
  });
});

test("single printer: the bill follows the CASHIER name only — never the kitchen name on its own", () => {
  // Both fields the same name: the bill naturally goes there too.
  assert.deepEqual(
    planBillPrint({
      qzAvailable: true,
      names: { kitchen: "Only Printer", cashier: "Only Printer" },
    }),
    { route: "qz", jobs: [{ printer: "Only Printer", doc: "bill" }] },
  );
  // Kitchen name set, cashier blank: the bill is NOT silently sent
  // to the kitchen printer — it keeps the on-screen presentation.
  assert.deepEqual(
    planBillPrint({
      qzAvailable: true,
      names: { kitchen: "Kitchen Printer", cashier: null },
    }),
    { route: "browser", reason: "printers-not-configured" },
  );
});

test("KDS kitchen plan: the single kitchen copy to the kitchen printer", () => {
  assert.deepEqual(
    planKitchenPrint({ qzAvailable: true, names: BOTH, paperMode: false }),
    { route: "qz", jobs: [{ printer: "Kitchen Printer", doc: "kitchen-copy" }] },
  );
  assert.deepEqual(
    planKitchenPrint({
      qzAvailable: true,
      names: { kitchen: null, cashier: "C" },
      paperMode: false,
    }),
    { route: "browser", reason: "printers-not-configured" },
  );
});

// --- bill plan -------------------------------------------------------------

test("bill plan: cashier printer only — the kitchen never gets the bill", () => {
  assert.deepEqual(planBillPrint({ qzAvailable: true, names: BOTH }), {
    route: "qz",
    jobs: [{ printer: "Cashier Printer", doc: "bill" }],
  });
  assert.deepEqual(
    planBillPrint({
      qzAvailable: true,
      names: { kitchen: "K", cashier: null },
    }),
    { route: "browser", reason: "printers-not-configured" },
  );
});

// --- payloads --------------------------------------------------------------

const TICKET: KotHtmlTicket = {
  stationName: "Grill",
  round: 2,
  firedAt: "2026-10-22T10:00:00.000Z",
  items: [
    { qty: 2, name: "Chicken Karahi", variant: "Full", addons: [{ name: "Extra Masala", qty: 1 }] },
    { qty: 4, name: "Naan", variant: null, addons: [] },
  ],
};

const META = {
  tenantName: "KKR Restaurant",
  branchName: "Main Branch",
  paperWidthMm: 80,
  orderNumber: 17,
  orderType: "dine_in",
  tableName: "GH4",
  deliveryAddress: null,
};

test("kitchen payload: copy label, banner, station, items — and never a price", () => {
  const html = kotSlipHtml(META, TICKET, "CASHIER COPY", { kind: "additional" });
  assert.match(html, /CASHIER COPY/);
  assert.match(html, /ADDITIONAL — MORE ITEMS/);
  assert.match(html, /Grill/);
  assert.match(html, /2 × Chicken Karahi \(Full\)/);
  assert.match(html, /\+ Extra Masala ×1/);
  // Owner, Oct 25, 2026 — the daily order sequence appears on NO
  // printed slip, kitchen/cashier copies included.
  assert.doesNotMatch(html, /Order #/);
  assert.doesNotMatch(html, /Rs|paisa|TOTAL/);
});

test("kitchen payload: the Token row stays — it is the ticket's identifier, not the order sequence", () => {
  const html = kotSlipHtml({ ...META, tokenNo: 42 }, TICKET, "KITCHEN COPY", null);
  assert.match(html, /Token/);
  assert.match(html, /42/);
  assert.doesNotMatch(html, /Order #/);
});

test("kitchen payload: UPDATED banner carries the banner words; CANCEL says DO NOT COOK", () => {
  const updated = kotSlipHtml(META, TICKET, "KITCHEN COPY", {
    kind: "updated",
    at: "2026-10-22T10:05:00.000Z",
  });
  assert.match(updated, /UPDATED — ORDER CHANGED/);
  assert.match(updated, /Changed at/);
  const cancel = kotSlipHtml(META, TICKET, "KITCHEN COPY", { kind: "cancel" });
  assert.match(cancel, /CANCELLED — DO NOT COOK/);
});

// --- print-logic perfection (Oct 23, 2026): REPRINT + set summary ---

test("kitchen payload: REPRINT mark only when the copy is a reprint", () => {
  const fresh = kotSlipHtml(META, TICKET, "KITCHEN COPY", null);
  assert.doesNotMatch(fresh, /REPRINT/);
  const reprint = kotSlipHtml(META, TICKET, "KITCHEN COPY", null, true);
  assert.match(reprint, /↻ REPRINT/);
  assert.match(reprint, /already sent to the kitchen/);
  // A reprint keeps its banner too (the marks are orthogonal).
  const reprintUpdated = kotSlipHtml(
    META,
    TICKET,
    "CASHIER COPY",
    { kind: "updated", at: "2026-10-22T10:05:00.000Z" },
    true,
  );
  assert.match(reprintUpdated, /↻ REPRINT/);
  assert.match(reprintUpdated, /UPDATED — ORDER CHANGED/);
});

// --- slip prices (owner decision, Oct 23, 2026) ---------------------------
// Prices ride BOTH kitchen copies, from the order lines' stored
// snapshots (unit_price_paisa × qty), with the slip footing its own
// lines' total. The all-or-nothing rule: one unpriced line and the
// slip prints no amounts at all — a price is never guessed.

const PRICED_TICKET: KotHtmlTicket = {
  stationName: "Grill",
  round: 1,
  firedAt: "2026-10-23T10:00:00.000Z",
  items: [
    { qty: 2, name: "Chicken Karahi", variant: "Full", addons: [], unitPricePaisa: 240000 },
    { qty: 1, name: "Chicken Karahi", variant: "Half", addons: [], unitPricePaisa: 130000 },
    { qty: 4, name: "Naan", variant: null, addons: [], unitPricePaisa: 5000 },
  ],
};

test("items total: null for empty or any-unpriced lines, the snapshot sum otherwise", () => {
  assert.equal(kotItemsTotalPaisa([]), null);
  assert.equal(kotItemsTotalPaisa([{ qty: 1, unitPricePaisa: null }]), null);
  assert.equal(
    kotItemsTotalPaisa([
      { qty: 2, unitPricePaisa: 100 },
      { qty: 1 },
    ]),
    null,
  );
  assert.equal(
    kotItemsTotalPaisa([
      { qty: 2, unitPricePaisa: 240000 },
      { qty: 1, unitPricePaisa: 130000 },
      { qty: 4, unitPricePaisa: 5000 },
    ]),
    630000,
  );
});

test("kitchen payload: priced lines show amounts, variants and the Items total", () => {
  const html = kotSlipHtml(META, PRICED_TICKET, "KITCHEN COPY", null);
  assert.match(html, /2 × Chicken Karahi \(Full\)/);
  assert.match(html, /1 × Chicken Karahi \(Half\)/);
  // Line amounts are qty × unit_price_paisa, bill-style (no symbol).
  assert.match(html, /4,800/);
  assert.match(html, /1,300/);
  assert.match(html, /200/);
  // The slip foots its own lines only — never the bill grand total.
  assert.match(html, /Items total/);
  assert.match(html, /Rs 6,300/);
  assert.doesNotMatch(html, /no prices/);
  assert.doesNotMatch(html, /Service|Tax|Discount/);
  // The cashier copy prices identically.
  const cashier = kotSlipHtml(META, PRICED_TICKET, "CASHIER COPY", null);
  assert.match(cashier, /Items total/);
  assert.match(cashier, /Rs 6,300/);
});

test("kitchen payload: a priced CANCEL slip keeps DO NOT COOK and its prices", () => {
  const html = kotSlipHtml(META, PRICED_TICKET, "KITCHEN COPY", { kind: "cancel" });
  assert.match(html, /CANCELLED — DO NOT COOK/);
  assert.match(html, /Rs 6,300/);
});

test("kitchen payload: one unpriced line makes the whole slip priceless", () => {
  const mixed: KotHtmlTicket = {
    ...PRICED_TICKET,
    items: [
      ...PRICED_TICKET.items,
      { qty: 1, name: "Salad", variant: null, addons: [] },
    ],
  };
  const html = kotSlipHtml(META, mixed, "KITCHEN COPY", null);
  assert.doesNotMatch(html, /Rs|Items total/);
  assert.match(html, /no prices/);
});

test("print set summary: one plain line naming every slip and its printer", () => {
  assert.equal(printSetSummary([]), "");
  assert.equal(
    printSetSummary([{ label: "Receipt", destination: "cashier printer" }]),
    "Print sends 1 slip: Receipt → cashier printer",
  );
  assert.equal(
    printSetSummary(KITCHEN_SET_PARTS),
    "Print sends 2 slips: Kitchen copy → kitchen printer · Cashier copy → cashier printer",
  );
  // The unpaid bill's set: the bill PLUS both kitchen copies.
  assert.equal(
    printSetSummary(UNPAID_BILL_SET_PARTS),
    "Print sends 3 slips: Bill → cashier printer · Kitchen copy → kitchen printer · Cashier copy → cashier printer",
  );
});

function receiptFixture(over: Partial<ReceiptData> = {}): ReceiptData {
  return {
    tenant_name: "KKR Restaurant",
    branch_name: "Main Branch",
    branch_address: null,
    branch_phone: null,
    header: null,
    footer: null,
    currency_symbol: "Rs",
    paper_width_mm: 80,
    receipt_language: "english",
    show_tax_breakdown: true,
    order_number: 17,
    trading_day: "2026-10-22",
    type: "dine_in",
    table_name: "GH4",
    status: "paid",
    status_label: "Paid",
    cashier_name: "Ali",
    created_at: "2026-10-22T10:00:00.000Z",
    paid_at: "2026-10-22T10:20:00.000Z",
    lines: [
      {
        name: "Chicken Karahi",
        name_ur: null,
        variant: "Full",
        addons: [],
        qty: 1,
        unit_price_paisa: 240000,
        line_discount_paisa: 0,
        line_total_paisa: 240000,
        tax_rate_percent: "0",
        tax_paisa: 0,
        kot_round: 1,
      },
    ],
    subtotal_paisa: 240000,
    discount: null,
    service_charges: [{ name: "Service", amount_paisa: 19200 }],
    tax_breakdown: [],
    tax_total_paisa: 0,
    grand_total_paisa: 259200,
    payments: [
      { method: "Cash", type: "cash", amount_paisa: 259200, tendered_paisa: 260000, change_paisa: 800 },
    ],
    change_paisa: 800,
    fbr: { invoice_no: "FBR-123", status: "submitted", qr_svg: "", payload: "" },
    ...over,
  } as ReceiptData;
}

test("bill payload: NOT A PAID RECEIPT, totals — and no payments, no FBR", () => {
  const html = receiptHtml(receiptFixture(), { bill: true });
  assert.match(html, /BILL — NOT A PAID RECEIPT/);
  assert.match(html, /Chicken Karahi/);
  assert.match(html, /TOTAL/);
  assert.match(html, /2,592/);
  assert.doesNotMatch(html, /FBR Invoice/);
  assert.doesNotMatch(html, /Change/);
});

test("receipt payload: payments, change and the stored FBR number", () => {
  const html = receiptHtml(receiptFixture(), { bill: false });
  assert.match(html, /Cash/);
  assert.match(html, /Change/);
  assert.match(html, /FBR Invoice No: <strong>FBR-123<\/strong>/);
  assert.doesNotMatch(html, /NOT A PAID RECEIPT/);
});

// --- no order number on any printed slip (owner, Oct 25, 2026) --------
// A customer reading "#1" or "#347" learns how many orders the day
// has done — the daily sequence stays internal (KDS, boards,
// records, APIs) and appears on NO printed slip: not the bill, not
// the receipt, not the kitchen/cashier copies.

test("bill + receipt payloads: no daily order sequence on any customer document", () => {
  const bill = receiptHtml(receiptFixture(), { bill: true });
  assert.doesNotMatch(bill, /Order #/);
  assert.match(bill, /BILL — NOT A PAID RECEIPT/);
  assert.match(bill, /Chicken Karahi/);
  const receipt = receiptHtml(receiptFixture(), { bill: false });
  assert.doesNotMatch(receipt, /Order #/);
  // The stored FBR invoice number is a separate identity — it stays.
  assert.match(receipt, /FBR Invoice No: <strong>FBR-123<\/strong>/);
  assert.match(receipt, /Cash/);
});

test("receipt payload: an order label still renders (offline receipts keep their label)", () => {
  const html = receiptHtml(receiptFixture({ order_label: "OFFLINE · QUEUED" }), {
    bill: false,
  });
  assert.match(html, /Order/);
  assert.match(html, /OFFLINE · QUEUED/);
  assert.doesNotMatch(html, /Order #/);
});

// --- cashier name is the payer, never the waiter (owner, Oct 25, 2026) --
// The receipt's Cashier row names the person who TOOK the payment
// (first payment's created_by); a waiter-created order must never
// read "Cashier: <waiter>". When the payer cannot be determined the
// row is omitted entirely — never blank, never wrong.
test("receiptHtml: Cashier row shows the payer, Waiter row the waiter", () => {
  const html = receiptHtml(
    receiptFixture({ cashier_name: "Test Cashier", waiter_name: "Test Waiter" }),
    { bill: false },
  );
  assert.match(html, /Cashier/);
  assert.match(html, /Test Cashier/);
  assert.match(html, /Waiter/);
  assert.match(html, /Test Waiter/);
});

test("receiptHtml: NO Cashier row at all when the payer is unknown (null)", () => {
  const html = receiptHtml(
    receiptFixture({ cashier_name: null, waiter_name: "Test Waiter" }),
    { bill: false },
  );
  assert.doesNotMatch(html, /Cashier/);
  assert.match(html, /Waiter/);
  assert.match(html, /Test Waiter/);
});

// --- cashier-copy bill totals (owner, Oct 24, 2026) -----------------------
// "is copy m b full bill ho": the CASHIER COPY carries the order's
// full bill picture (Subtotal / Discount / Service / Tax / TOTAL)
// from the order's receipt payload, row for row as the bill shows
// it. The KITCHEN COPY carries the same block too (owner, Oct 24,
// 2026) — but only when its lines are priced.

const TOTALS_RECEIPT = () =>
  receiptFixture({
    subtotal_paisa: 240000,
    discount: { name: "Staff Meal", reason: "Manager approved", amount_paisa: 24000 },
    service_charges: [{ name: "Service", amount_paisa: 17280 }],
    tax_total_paisa: 0,
    grand_total_paisa: 233280,
  });

test("cashier copy: the full bill totals block under its priced lines", () => {
  const html = kotSlipHtml(
    META,
    { ...PRICED_TICKET, billTotals: TOTALS_RECEIPT() },
    "CASHIER COPY",
    null,
  );
  // Its own lines still foot the slip's Items total…
  assert.match(html, /Items total/);
  assert.match(html, /Rs 6,300/);
  // …and the bill block follows, tied to the receipt's figures.
  assert.match(html, /Subtotal/);
  assert.match(html, /2,400/);
  assert.match(html, /Discount \(Staff Meal\) — Manager approved/);
  assert.match(html, /− 240/);
  assert.match(html, /Service/);
  assert.match(html, /172\.80/);
  assert.match(html, /TOTAL/);
  assert.match(html, /Rs 2,332\.80/);
});

test("kitchen copy: the same ticket renders the bill block under its priced lines", () => {
  const html = kotSlipHtml(
    META,
    { ...PRICED_TICKET, billTotals: TOTALS_RECEIPT() },
    "KITCHEN COPY",
    null,
  );
  // Its own lines still foot the slip's Items total…
  assert.match(html, /Items total/);
  assert.match(html, /Rs 6,300/);
  // …and the bill block follows, tied to the receipt's figures —
  // the same block the cashier copy carries (owner, Oct 24, 2026).
  assert.match(html, /Subtotal/);
  assert.match(html, /2,400/);
  assert.match(html, /Discount \(Staff Meal\) — Manager approved/);
  assert.match(html, /− 240/);
  assert.match(html, /Service/);
  assert.match(html, /172\.80/);
  assert.match(html, /TOTAL/);
  assert.match(html, /Rs 2,332\.80/);
});

test("kitchen copy: price-less lines + billTotals renders NO bill block (all-or-nothing fallback preserved)", () => {
  const html = kotSlipHtml(
    META,
    { ...TICKET, billTotals: TOTALS_RECEIPT() },
    "KITCHEN COPY",
    null,
  );
  assert.doesNotMatch(html, /Subtotal|Discount|Service|TOTAL/);
  assert.match(html, /no prices/);
});

test("kitchen copy: tax > 0 order shows Tax + TOTAL tying to the paisa", () => {
  const taxed = receiptFixture({
    discount: null,
    service_charges: [{ name: "Service", amount_paisa: 17280 }],
    tax_total_paisa: 36000,
    subtotal_paisa: 240000,
    grand_total_paisa: 293280,
  });
  const html = kotSlipHtml(
    META,
    { ...PRICED_TICKET, billTotals: taxed },
    "KITCHEN COPY",
    null,
  );
  assert.match(html, /Subtotal/);
  assert.match(html, /2,400/);
  assert.match(html, /Service/);
  assert.match(html, /172\.80/);
  assert.match(html, /Tax/);
  assert.match(html, / 360/);
  assert.match(html, /TOTAL/);
  assert.match(html, /Rs 2,932\.80/);
});

test("bill totals rows: the bill's own zero presentation, mirrored", () => {
  const zero = receiptFixture({
    type: "takeaway",
    table_name: null,
    discount: null,
    service_charges: [],
    tax_total_paisa: 0,
    subtotal_paisa: 240000,
    grand_total_paisa: 240000,
  });
  const rows = slipBillTotalsRows(zero);
  assert.deepEqual(
    rows.map((r) => r.label),
    ["Subtotal", "Tax", "TOTAL"],
  );
  // (formatPaisa with an empty symbol leaves its slot blank —
  // the same strings the bill itself renders.)
  assert.deepEqual(
    rows.map((r) => r.amount),
    [" 2,400", " 0", "Rs 2,400"],
  );
  // The bill itself shows no Discount row for the same payload —
  // the mirror invents nothing the bill hides.
  assert.doesNotMatch(receiptHtml(zero, { bill: true }), /Discount/);
  // A delivery order at a zero fee shows FREE, like the bill.
  const delivery = slipBillTotalsRows(
    receiptFixture({ type: "delivery", delivery_fee_paisa: 0 }),
  );
  assert.ok(
    delivery.some((r) => r.label === "Delivery fee" && r.amount === "FREE"),
  );
});

test("cashier copy: totals stand even when the lines are unpriced", () => {
  // The totals are the ORDER RECORD's figures (the receipt
  // payload), not a sum of the slip's lines — an unpriced ticket
  // (a price genuinely unknown) still carries them, and its
  // footer no longer claims "no prices".
  const html = kotSlipHtml(
    META,
    { ...TICKET, billTotals: TOTALS_RECEIPT() },
    "CASHIER COPY",
    null,
  );
  assert.match(html, /Subtotal/);
  assert.match(html, /Rs 2,332\.80/);
  assert.doesNotMatch(html, /no prices/);
});

// --- Candela C5: return slip + duplicate marker + salesperson -----------

test("C5: return slip renders RETURN banner, reason, refund split — no payment block", () => {
  const html = receiptHtml(
    receiptFixture({
      is_return: true,
      return_no: "RET-1",
      original_bill_ref: "9F1C2AB4",
      return_reason: "Damaged pack",
      refund_paisa: 14500,
      credit_reversed_paisa: 0,
      lines: [
        {
          name: "Sugar 1kg",
          name_ur: null,
          variant: null,
          addons: [],
          qty: -1,
          unit_price_paisa: 14500,
          line_discount_paisa: 0,
          line_total_paisa: -14500,
          tax_rate_percent: "0",
          tax_paisa: 0,
          kot_round: 1,
        },
      ],
      subtotal_paisa: 14500,
      grand_total_paisa: 14500,
      payments: [],
    }),
    { bill: false },
  );
  assert.match(html, /RETURN/);
  assert.match(html, /RET-1/);
  assert.match(html, /Original bill 9F1C2AB4/);
  assert.match(html, /Damaged pack/);
  assert.match(html, /REFUND/);
  assert.match(html, /Cash refund/);
  assert.doesNotMatch(html, /Change/);
});

test("C5: duplicate receipt renders DUPLICATE, salesperson + note print", () => {
  const html = receiptHtml(
    receiptFixture({
      receipt_type: "duplicate",
      salesperson_name: "Ahmed",
      note: "Gift wrap",
      additional_note: "Deliver after 6pm",
    }),
    { bill: false },
  );
  assert.match(html, /DUPLICATE/);
  assert.match(html, /Ahmed/);
  assert.match(html, /Gift wrap/);
  assert.match(html, /Deliver after 6pm/);
});
