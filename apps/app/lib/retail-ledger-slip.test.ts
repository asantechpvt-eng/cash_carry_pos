// Unit tests for the Customer Ledger slip prints
// (lib/retail-ledger-slip.ts) — owner Dec 3, 2026: per-bill
// print, all bills on one slip, one-click Print All Slips.
// Run: node --test lib/retail-ledger-slip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ledgerBills,
  ledgerSlipTotals,
  retailLedgerSlipHtml,
  retailLedgerSlipsBatchHtml,
  type LedgerSlipEntry,
} from "./retail-ledger-slip.ts";
import { billRefForSale, shapeRetailReceipt, type RawRetailSale } from "./retail-receipt.ts";
import { retailReceiptToReceiptData } from "./retail-classic-print.ts";

const SALE_A = "aaaaaaaa-1111-2222-3333-444444444444";
const SALE_B = "bbbbbbbb-1111-2222-3333-444444444444";
const SALE_C = "cccccccc-1111-2222-3333-444444444444";

// Newest-first, as the API returns them.
function entries(): LedgerSlipEntry[] {
  return [
    { kind: "credit_sale", amount_paisa: 32000, sale_id: SALE_C, created_at: "2026-12-03T03:52:00.000Z", balance_after_paisa: 432000 },
    { kind: "credit_sale", amount_paisa: 30000, sale_id: SALE_B, created_at: "2026-12-03T03:48:00.000Z", balance_after_paisa: 400000 },
    { kind: "credit_sale", amount_paisa: 185000, sale_id: SALE_A, created_at: "2026-12-03T03:47:00.000Z", balance_after_paisa: 370000 },
    { kind: "opening", amount_paisa: 185000, sale_id: null, created_at: "2026-12-02T19:01:00.000Z", balance_after_paisa: 185000 },
  ];
}

test("ledgerBills: only credit sales with a sale, oldest first, with bill refs", () => {
  const bills = ledgerBills(entries());
  assert.equal(bills.length, 3);
  assert.deepEqual(bills.map((b) => b.saleId), [SALE_A, SALE_B, SALE_C]);
  assert.equal(bills[0].billRef, billRefForSale(SALE_A));
  assert.equal(bills[0].amountPaisa, 185000);
});

test("ledgerBills: a split bill carries its legs + full total (Dec 3)", () => {
  const bills = ledgerBills([
    {
      kind: "credit_sale",
      amount_paisa: 30000,
      sale_id: SALE_A,
      created_at: "2026-12-03T03:47:00.000Z",
      balance_after_paisa: 30000,
      split_legs: [
        { method: "cash", amountPaisa: 100000, paymentBankId: null },
        { method: "credit", amountPaisa: 30000, paymentBankId: null },
      ],
      sale_total_paisa: 130000,
    },
  ]);
  assert.equal(bills.length, 1);
  assert.deepEqual(bills[0].splitLegs, [
    { method: "cash", amountPaisa: 100000, paymentBankId: null },
    { method: "credit", amountPaisa: 30000, paymentBankId: null },
  ]);
  assert.equal(bills[0].saleTotalPaisa, 130000);
  // Plain bills carry nulls.
  assert.equal(ledgerBills(entries())[0].splitLegs, null);
});

test("retailLedgerSlipHtml: a split bill prints its tender breakdown under the row", () => {
  const html = retailLedgerSlipHtml({
    shopName: "Asan POS Billing + Inventory Management Software",
    customerName: "ali",
    entries: [
      {
        kind: "credit_sale",
        amount_paisa: 30000,
        sale_id: SALE_A,
        created_at: "2026-12-03T03:47:00.000Z",
        balance_after_paisa: 30000,
        split_legs: [
          { method: "cash", amountPaisa: 100000, paymentBankId: null },
          { method: "card", amountPaisa: 50000, paymentBankId: null },
          { method: "credit", amountPaisa: 30000, paymentBankId: null },
        ],
        sale_total_paisa: 180000,
      },
    ],
    outstandingPaisa: 30000,
    printedAtIso: "2026-12-03T04:00:00.000Z",
  });
  assert.match(html, /Split: Cash 1,000 · Card 500 · Credit 300 \(bill 1,800\)/);
});

test("ledgerBills: a credit_sale without a sale_id is not a printable bill", () => {
  const bills = ledgerBills([
    { kind: "credit_sale", amount_paisa: 100, sale_id: null, created_at: "2026-12-01T00:00:00.000Z", balance_after_paisa: 100 },
  ]);
  assert.equal(bills.length, 0);
});

test("ledgerSlipTotals: bills total + payments total (payments stored negative)", () => {
  const t = ledgerSlipTotals([
    ...entries(),
    { kind: "payment", amount_paisa: -50000, sale_id: null, created_at: "2026-12-03T04:00:00.000Z", balance_after_paisa: 382000 },
  ]);
  assert.equal(t.billCount, 3);
  assert.equal(t.billsTotalPaisa, 32000 + 30000 + 185000);
  assert.equal(t.paymentsTotalPaisa, 50000);
});

test("retailLedgerSlipHtml: every bill + totals + outstanding on one slip", () => {
  const html = retailLedgerSlipHtml({
    shopName: "Asan POS Billing + Inventory Management Software",
    customerName: "ali",
    customerPhone: "03022222222",
    entries: entries(),
    outstandingPaisa: 432000,
    printedAtIso: "2026-12-03T04:00:00.000Z",
  });
  assert.ok(html.includes("CUSTOMER LEDGER"));
  assert.ok(html.includes("ali"));
  assert.ok(html.includes("03022222222"));
  for (const id of [SALE_A, SALE_B, SALE_C]) {
    assert.ok(html.includes(billRefForSale(id)), `missing bill ref for ${id}`);
  }
  assert.ok(html.includes("TOTAL BILLS (3):"));
  assert.ok(html.includes("2,470"), "bills total 247000 paisa");
  assert.ok(html.includes("TO RECEIVE FROM CUSTOMER:"), "plain positive summary (Dec 22)");
  assert.ok(html.includes("4,320"), "outstanding 432000 paisa");
  assert.ok(!html.includes("PAYMENTS"), "no payments section without payments");
});

test("retailLedgerSlipHtml: payments section + TOTAL PAID when payments exist", () => {
  const html = retailLedgerSlipHtml({
    shopName: "Shop",
    customerName: "Bilal",
    entries: [
      ...entries(),
      { kind: "payment", amount_paisa: -50000, sale_id: null, created_at: "2026-12-03T04:00:00.000Z", balance_after_paisa: 382000 },
    ],
    outstandingPaisa: 382000,
    printedAtIso: "2026-12-03T05:00:00.000Z",
  });
  assert.ok(html.includes("PAYMENTS"));
  assert.ok(html.includes("TOTAL PAID:"));
  assert.ok(html.includes("500"), "payment 50000 paisa");
});

function sale(id: string, totalPaisa: number): RawRetailSale {
  return {
    id,
    counter_no: 1,
    payment_method: "credit",
    subtotal_paisa: totalPaisa,
    discount_paisa: 0,
    total_paisa: totalPaisa,
    given_paisa: 0,
    change_paisa: 0,
    created_at: "2026-12-03T03:47:00.000Z",
    tenant_name: "Asan POS",
    branch_name: "Main Branch",
    branch_address: null,
    branch_phone: null,
    cashier_name: "Usman",
    customer_name: "ali",
    items: [
      {
        product_name: "Basmati Rice 5kg",
        unit_name: "Pcs",
        qty: 1,
        unit_price_paisa: totalPaisa,
        line_total_paisa: totalPaisa,
      },
    ],
  } as unknown as RawRetailSale;
}

test("retailLedgerSlipsBatchHtml: one slip body per receipt, page breaks between", () => {
  const receipts = [SALE_A, SALE_B, SALE_C].map((id, i) =>
    retailReceiptToReceiptData(
      shapeRetailReceipt(sale(id, 10000 * (i + 1)), { forceDuplicate: true }),
    ),
  );
  const html = retailLedgerSlipsBatchHtml(receipts);
  const slips = html.split("NO RETURN OR EXCHANGE WITHOUT BILL").length - 1;
  assert.equal(slips, 3, "batch holds one slip per bill");
  const breaks = html.split("page-break-after:always").length - 1;
  assert.equal(breaks, 2, "page break after every slip but the last");
  for (const id of [SALE_A, SALE_B, SALE_C]) {
    assert.ok(html.includes(billRefForSale(id)), `missing slip for ${id}`);
  }
});

// Source pins: the ledger screen wires all three prints.
test("CreditApp wires per-bill, one-slip and print-all prints", () => {
  const src = readFileSync(
    new URL("../app/retail/credit/CreditApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(src.includes("printBill"), "per-bill print handler");
  assert.ok(src.includes("Print All Bills"), "one-slip button");
  assert.ok(src.includes("Print All Slips"), "batch button");
  assert.ok(src.includes("retailLedgerSlipHtml"), "one-slip builder used");
  assert.ok(src.includes("retailLedgerSlipsBatchHtml"), "batch builder used");
  assert.ok(src.includes("forceDuplicate"), "reprints are DUPLICATE slips");
  assert.ok(src.includes("Print Statement"), "A4 statement kept");
});

// (193) Slip shop-name consistency: the ledger statement slips
// carry the same header rule as the sale slip (the slip's own
// shop-name setting prints small; the Business Name large) and
// close with the same Powered by asanaipos.com footer.
test("retailLedgerSlipHtml: shopNameSmall prints the name small + brand footer", () => {
  const html = retailLedgerSlipHtml({
    shopName: "Alkareem Cash and Carry",
    shopNameSmall: true,
    customerName: "ali",
    entries: entries(),
    outstandingPaisa: 432000,
    printedAtIso: "2026-12-03T04:00:00.000Z",
  });
  assert.ok(html.includes('font-size:13px;font-weight:800;">Alkareem Cash and Carry'));
  assert.ok(html.includes("Powered by <span"));
  assert.ok(html.includes("asanaipos.com</span>"));
});

test("retailLedgerSlipHtml: no shopNameSmall keeps the large Business Name", () => {
  const html = retailLedgerSlipHtml({
    shopName: "Asan POS Billing + Inventory Management Software",
    customerName: "ali",
    entries: entries(),
    outstandingPaisa: 432000,
    printedAtIso: "2026-12-03T04:00:00.000Z",
  });
  assert.ok(html.includes('font-size:17px;font-weight:800;">Asan POS Billing'));
  assert.ok(html.includes("asanaipos.com</span>"));
});
