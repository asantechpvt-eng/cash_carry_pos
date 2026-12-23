// Owner Dec 23, 2026 — Purchase Add: the multi-step GRN wizard
// is gone; the whole purchase is added in ONE popup-style screen
// (supplier, items, qty, price, discount, expiry and totals all
// visible together), with checkboxes to show/hide the optional
// grid columns. No Next/Previous steps anywhere. The payload,
// endpoints and GRN math are the wizard's, unchanged — these
// tests pin the shape so a future change cannot quietly bring
// the steps back or drop a field from the one screen.
// Run: node --test lib/retail-purchase-onepopup.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const receive = read("../app/retail/stock/receive/ReceiveApp.tsx");
const purchases = read("../app/retail/purchases/PurchasesApp.tsx");

test("one popup: no steps, no Next/Previous anywhere", () => {
  for (const banned of [
    "STEPS",
    "setStep",
    "Next Step",
    "Previous Step",
    "Step 1 —",
    "Step 2 —",
    "Step 3 —",
    "Step 4 —",
    "Step 5 —",
    "five steps",
    "validateStep",
  ]) {
    assert.ok(!receive.includes(banned), `the one-popup screen must not contain "${banned}"`);
  }
  assert.ok(receive.includes('title="Add Purchase"'), "the whole purchase lives in one Add Purchase panel");
  assert.ok(
    purchases.includes("Add Purchase") && !purchases.includes("Receive wizard"),
    "the GRN list links to Add Purchase, not a wizard",
  );
});

test("one popup: supplier, picker, grid, totals and benefit are all on the same screen", () => {
  for (const needed of [
    'label="Supplier"',
    'label="Invoice No."',
    'label="Bill No."',
    'label="Due Date"',
    'label="Payment Mode"',
    'aria-label="Search products"',
    "Add to this delivery",
    "Landed-cost expenses, taxes &amp; adjustment",
    'label="Loading Expense"',
    'label="Advance Tax %"',
    'label="Adj. Amount"',
    "Supplier scheme / benefit (optional)",
    "Confirm & Receive Stock",
    "Hold",
  ]) {
    assert.ok(receive.includes(needed), `the one popup must show "${needed}" without any step change`);
  }
});

test("column checkboxes: every optional column is toggleable and hiding never clears values", () => {
  for (const label of [
    "Batch No.",
    "MFG Date",
    "Expiry Date",
    "Discount %",
    "Purchase Tax %",
    "Comments",
    "Retail Price",
    "Product Detail",
  ]) {
    assert.ok(receive.includes(`label: "${label}"`), `a checkbox must exist for the ${label} column`);
  }
  assert.ok(receive.includes('type="checkbox"'), "columns are controlled by checkboxes");
  assert.ok(receive.includes("cols.expiry"), "the Expiry column renders only when its checkbox is on");
  assert.ok(receive.includes("cols.discount"), "the Discount column renders only when its checkbox is on");
  assert.ok(
    receive.includes("COLS_STORAGE_KEY") && receive.includes("localStorage"),
    "the column choice is remembered on this PC",
  );
  // The payload reads line state directly — a hidden column's
  // value still saves (no conditional field building).
  assert.ok(
    receive.includes("expiryDate: l.expiryDate || null") &&
      receive.includes("discountPercent: l.discountPercent.trim()"),
    "hidden columns still send their values in the GRN payload",
  );
});

test("same flow as before: one create + one receive, same payload fields, same math helpers", () => {
  assert.ok(receive.includes('"/api/retail/grns"'), "creates the GRN through the same endpoint");
  assert.ok(
    receive.includes("/api/retail/grns/${created.grn.id}/receive"),
    "receives through the same endpoint (stock + supplier payable move together)",
  );
  for (const field of [
    "supplierName:",
    "invoiceAmountPaisa:",
    "loadingExpensePaisa:",
    "advanceTaxPaisa:",
    "adjAmountPaisa:",
    "productId: l.product.id",
    "purchaseTaxPercent:",
    "mfgDate:",
  ]) {
    assert.ok(receive.includes(field), `payload field "${field}" must stay`);
  }
  for (const helper of ["grnGrandTotalPaisa", "grnLineDiscountPaisa", "grnLinePurchaseTaxPaisa", "grnLineTotalPaisa"]) {
    assert.ok(receive.includes(helper), `GRN math helper ${helper} must stay — formula lock`);
  }
  assert.ok(receive.includes("validateAll"), "one merged validation runs before both save actions");
});
