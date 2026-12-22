// Unit tests for the GRN slip + Supplier Ledger prints
// (lib/retail-grn-slip.ts, lib/retail-ledger-slip.ts) — owner
// Dec 3, 2026 add-on: "or hr supplier ka b" (the Supplier
// Ledger gets the same three prints as the Customer Ledger).
// Run: node --test lib/retail-grn-slip.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  retailGrnSlipHtml,
  retailGrnSlipsBatchHtml,
  type GrnSlipGrn,
} from "./retail-grn-slip.ts";
import {
  retailSupplierLedgerSlipHtml,
  supplierLedgerBills,
  type SupplierSlipEntry,
} from "./retail-ledger-slip.ts";

function grn(grnNo: string, totalPaisa: number): GrnSlipGrn {
  return {
    grn_no: grnNo,
    supplier_name: "Ali Traders",
    created_at: "2026-12-01T10:00:00.000Z",
    posted_at: "2026-12-01T10:05:00.000Z",
    invoice_no: "INV-9",
    total_cost_paisa: totalPaisa,
    grand_total_paisa: totalPaisa,
    items: [
      { product_id: "p1", qty: 2, cost_paisa: Math.round(totalPaisa / 2) },
    ],
  };
}

const INFO = { p1: { name: "Sugar 1kg", base_unit: "Pack" } };

test("retailGrnSlipHtml: GRN header, item line, total cost", () => {
  const html = retailGrnSlipHtml({
    shopName: "Asan POS",
    grn: grn("GRN-101", 29000),
    lineInfo: INFO,
  });
  assert.ok(html.includes("GOODS RECEIVED NOTE"));
  assert.ok(html.includes("GRN-101"));
  assert.ok(html.includes("Ali Traders"));
  assert.ok(html.includes("INV-9"));
  assert.ok(html.includes("Sugar 1kg (Pack)"));
  assert.ok(html.includes("TOTAL COST:"));
  assert.ok(html.includes("290"), "total 29000 paisa");
  assert.ok(!html.includes("GRAND TOTAL:"), "no grand row when equal");
});

test("retailGrnSlipHtml: string qty (pg numeric) prints real qty + amount", () => {
  const g = grn("GRN-103", 29000);
  g.items = [{ product_id: "p1", qty: "2.000", cost_paisa: 14500 }];
  const html = retailGrnSlipHtml({ shopName: "Asan POS", grn: g, lineInfo: INFO });
  assert.ok(html.includes("2.00"), "qty 2.00");
  assert.ok(!html.includes("0.00"), "never the zero-qty fallback");
});

test("retailGrnSlipHtml: grand total row only when it differs (expenses)", () => {
  const g = grn("GRN-102", 29000);
  g.freight_expense_paisa = 5000;
  g.grand_total_paisa = 34000;
  const html = retailGrnSlipHtml({ shopName: "Asan POS", grn: g, lineInfo: INFO });
  assert.ok(html.includes("Freight:"));
  assert.ok(html.includes("GRAND TOTAL:"));
  assert.ok(html.includes("340"), "grand 34000 paisa");
});

test("retailGrnSlipsBatchHtml: one slip per GRN, page breaks between", () => {
  const html = retailGrnSlipsBatchHtml(
    ["GRN-101", "GRN-102", "GRN-103"].map((n) => ({
      shopName: "Asan POS",
      grn: grn(n, 10000),
      lineInfo: INFO,
    })),
  );
  const slips = html.split("GOODS RECEIVED NOTE").length - 1;
  assert.equal(slips, 3, "batch holds one slip per bill");
  const breaks = html.split("page-break-after:always").length - 1;
  assert.equal(breaks, 2);
  for (const n of ["GRN-101", "GRN-102", "GRN-103"]) {
    assert.ok(html.includes(n), `missing ${n}`);
  }
});

function supEntries(): SupplierSlipEntry[] {
  return [
    { kind: "purchase", amount_paisa: 29000, ref: "GRN-102", grn_id: "g2", created_at: "2026-12-02T10:00:00.000Z", balance_after_paisa: 58000 },
    { kind: "purchase", amount_paisa: 29000, ref: "GRN-101", grn_id: "g1", created_at: "2026-12-01T10:00:00.000Z", balance_after_paisa: 29000 },
    { kind: "opening", amount_paisa: 10000, ref: "TX-1", grn_id: null, created_at: "2026-11-30T10:00:00.000Z", balance_after_paisa: 10000 },
  ];
}

test("supplierLedgerBills: only purchases with a GRN id, oldest first", () => {
  const bills = supplierLedgerBills(supEntries());
  assert.deepEqual(bills.map((b) => b.grnId), ["g1", "g2"]);
  assert.equal(bills[0].ref, "GRN-101");
});

test("retailSupplierLedgerSlipHtml: every bill + totals + outstanding payable", () => {
  const html = retailSupplierLedgerSlipHtml({
    shopName: "Asan POS",
    supplierName: "Ali Traders",
    supplierPhone: "03001112223",
    entries: supEntries(),
    outstandingPaisa: 58000,
    printedAtIso: "2026-12-03T04:00:00.000Z",
  });
  assert.ok(html.includes("SUPPLIER LEDGER"));
  assert.ok(html.includes("Ali Traders"));
  assert.ok(html.includes("GRN-101"));
  assert.ok(html.includes("GRN-102"));
  assert.ok(html.includes("TOTAL PURCHASES (2):"));
  assert.ok(html.includes("580"), "purchases total 58000 paisa");
  assert.ok(html.includes("TO PAY SUPPLIER:"), "plain positive summary (Dec 22)");
});

// Source pins: the supplier screen wires all three prints.
test("SupplierLedgerApp wires per-bill, one-slip and print-all prints", () => {
  const src = readFileSync(
    new URL("../app/retail/ledgers/suppliers/SupplierLedgerApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(src.includes("printBill"), "per-bill print handler");
  assert.ok(src.includes("Print All Bills"), "one-slip button");
  assert.ok(src.includes("Print All Slips"), "batch button");
  assert.ok(src.includes("retailSupplierLedgerSlipHtml"), "one-slip builder used");
  assert.ok(src.includes("retailGrnSlipsBatchHtml"), "batch builder used");
  assert.ok(src.includes("/api/retail/grns/"), "GRN detail load for the slip");
});

test("supplier ledger store carries grn_id on purchase entries", () => {
  const src = readFileSync(
    new URL("./retail-supplier-ledger-store.ts", import.meta.url),
    "utf8",
  );
  assert.ok(src.includes("grn_id: r.id as string"), "purchase rows carry the GRN id");
  assert.ok(src.includes("grn_id: a.grn_id"), "detail entries expose it");
});

// (193) Slip shop-name consistency: the GRN slip and the
// supplier statement slip carry the same header rule as the
// sale slip (the slip's own shop-name setting prints small; the
// Business Name large) and close with the same Powered by
// asanaipos.com footer.
test("retailGrnSlipHtml: shopNameSmall prints the name small + brand footer", () => {
  const html = retailGrnSlipHtml({
    shopName: "Alkareem Cash and Carry",
    shopNameSmall: true,
    grn: grn("GRN-1", 10000),
    lineInfo: INFO,
  });
  assert.ok(html.includes('font-size:13px;font-weight:800;">Alkareem Cash and Carry'));
  assert.ok(html.includes("Powered by <span"));
  assert.ok(html.includes("asanaipos.com</span>"));
});

test("retailGrnSlipHtml: no shopNameSmall keeps the large Business Name", () => {
  const html = retailGrnSlipHtml({ shopName: "Asan POS", grn: grn("GRN-1", 10000), lineInfo: INFO });
  assert.ok(html.includes('font-size:17px;font-weight:800;">Asan POS'));
  assert.ok(html.includes("asanaipos.com</span>"));
});

test("retailSupplierLedgerSlipHtml: shopNameSmall prints the name small + brand footer", () => {
  const html = retailSupplierLedgerSlipHtml({
    shopName: "Alkareem Cash and Carry",
    shopNameSmall: true,
    supplierName: "Ali Traders",
    entries: [
      { kind: "purchase", amount_paisa: 10000, ref: "GRN-1", grn_id: "g1", created_at: "2026-12-01T10:00:00.000Z", balance_after_paisa: 10000 },
    ],
    outstandingPaisa: 10000,
    printedAtIso: "2026-12-03T04:00:00.000Z",
  });
  assert.ok(html.includes('font-size:13px;font-weight:800;">Alkareem Cash and Carry'));
  assert.ok(html.includes("asanaipos.com</span>"));
});
