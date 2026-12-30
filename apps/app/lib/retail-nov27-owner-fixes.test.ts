// Nov 27, 2026 — owner orders (live cashcarry screenshots):
// (1) Margin + Margin % columns removed from operational screens
//     (counter grid, GRN detail, GRN wizard) — kept in Reports.
// (2) Classic entry row: Barcode → Name/Code → Qty → Price
//     (editable custom price) — pinned in the entry tests.
// (3) Cash rail button + F6 complete DIRECTLY (no popup); short
//     tender and non-cash tenders keep the modal.
// (4) "Walking Customer" is an editable per-bill name (migration
//     182 walk_in_name) — never a customer record.
// (5) "Date/Time" display removed from the counter header.
// (6) "Weighing scale (serial)" row + Connect scale removed from
//     both counter views; Settings scale config untouched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const grnDetail = read("../app/retail/stock/grn-detail/GrnDetailApp.tsx");
const receive = read("../app/retail/stock/receive/ReceiveApp.tsx");
const reports = read("../app/retail/reports/ReportsApp.tsx");
const settings = read("../app/retail/settings/RetailSettingsApp.tsx");
const saleLib = read("./retail-sale.ts");
const saleStore = read("./retail-sale-store.ts");
const migration182 = read(
  "../../../infra/db/init/182_retail_walk_in_name.sql",
);

// --- (1) Margin columns: gone from operations, kept in Reports ---
test("margin columns removed from the counter grid, GRN detail and GRN wizard", () => {
  assert.ok(
    !classic.includes('"Margin"') && !classic.includes('"Margin %"'),
    "the Classic bill grid must not render Margin / Margin % headers",
  );
  assert.ok(
    !grnDetail.includes('>Margin<') && !grnDetail.includes("Margin %"),
    "the GRN detail lines table must not render Margin / Margin % columns",
  );
  assert.ok(
    !receive.includes("Margin Rs") && !receive.includes(">Margin<"),
    "the GRN wizard must not show a Margin column or line margin",
  );
  assert.ok(
    reports.includes("Margin") || reports.includes("margin"),
    "Reports keep margin (A-02 / G — margin is the report's substance)",
  );
});

// --- (2) Custom price: rate-scoped merge --------------------------
test("custom price merges only into a line already at that rate", () => {
  assert.ok(
    counterApp.includes("l.priceOverridePaisa === overridePaisa"),
    "a custom-rate add must merge only into a line already at the same rate",
  );
  assert.ok(
    counterApp.includes("qty: roundQty(existing.qty + qty)"),
    "the rate-scoped merge grows qty with the bill's rounding rule",
  );
  assert.ok(
    counterApp.includes(
      "product.allow_price_change === false && product.floating_price !== true",
    ),
    "Allow price change OFF ignores the custom price at the funnel (T1: floating-price products keep their required entered price)",
  );
});

// --- (3) Cash direct-complete -------------------------------------
test("rail Pay + F6 complete cash directly; modal only for short/non-cash", () => {
  assert.ok(
    counterApp.includes("onCashPay={payNow}"),
    "the Classic rail Pay button must call payNow, not openCheckout",
  );
  assert.ok(
    counterApp.includes("openCheckoutRef.current = payNow;"),
    "F6 (open-checkout action) must route through payNow",
  );
  assert.ok(
    counterApp.includes('classicModeRef.current && checkoutMethod === "cash"'),
    "direct-complete is Classic + Cash only (Cards keep the modal — no tender chips there)",
  );
  assert.ok(
    counterApp.includes("receivedPaisa: tendered") &&
      counterApp.includes("saleDate: todayInKarachi()"),
    "the direct complete passes the rail tendered amount and today's sale date",
  );
  // (189, Candela completion T6) The direct-complete gate and
  // the modal's Cash pre-fill run against the NET payable —
  // a mixed bill's tender covers sale − returns, so comparing
  // with the sale total would always fall back to the modal
  // (found by the T6 staging drive: End opened the modal and
  // no POST fired).
  assert.ok(
    counterApp.includes("const tendered = receivedPaisa ?? netPayable;") &&
      counterApp.includes("if (tendered >= netPayable) {"),
    "the Classic cash direct-complete gate must compare the tender with the net payable",
  );
  assert.ok(
    !counterApp.includes("String(total / 100)"),
    "the checkout modal's Cash pre-fill must seed from the net payable, never the sale total",
  );
  assert.ok(
    counterApp.includes("const reportError = (message: string) => {"),
    "direct-completion errors must surface outside the closed modal",
  );
  assert.ok(
    classic.includes('"Complete the cash sale now (End) — no popup"'),
    "the Pay button title must say cash completes without a popup",
  );
});

// --- (4) Editable walk-in name ------------------------------------
test("walk-in name: migration 182 + parse + store + editable fields", () => {
  assert.ok(
    migration182.includes("ADD COLUMN IF NOT EXISTS walk_in_name text"),
    "migration 182 adds retail_sales.walk_in_name",
  );
  assert.ok(
    saleLib.includes("walkInName?: string | null;") &&
      saleLib.includes('return { error: "walkInName must be a string" };'),
    "the sale body parses walkInName (trimmed, capped, null when empty)",
  );
  assert.ok(
    saleStore.includes(
      "payment_bank_id, split_legs, walk_in_name, customer_discount_paisa,\n        return_total_paisa, return_offset_paisa,\n        coupon_id, coupon_discount_paisa, created_at)",
    ),
    "the sale INSERT stores walk_in_name (185 appended customer_discount_paisa after it; 189 appended the mixed-bill return totals; 190 appended the coupon columns; Dec 30 appended created_at for the trusted sync replay's original timestamp)",
  );
  assert.ok(
    saleStore.includes("input.customerId ? null : (input.walkInName ?? null)"),
    "the label is dropped when a customer is attached",
  );
  assert.ok(
    saleStore.includes("COALESCE(c.name, s.walk_in_name) AS customer_name"),
    "recent bills / sales lists show the typed name instead of Walk-in",
  );
  assert.ok(
    classic.includes('placeholder="Walking Customer"') &&
      classic.includes("onWalkInNameChange(e.target.value)"),
    "Classic shows an editable walk-in name field (placeholder Walking Customer)",
  );
  assert.ok(
    counterApp.includes('placeholder="Walking Customer"') &&
      counterApp.includes("setWalkInName(e.target.value)"),
    "Cards shows the same editable walk-in name field",
  );
  assert.ok(
    counterApp.includes("...(!selectedCustomer && walkInName.trim()"),
    "the name is sent only for a no-customer bill",
  );
});

// --- (5) Date/Time display removed --------------------------------
test("counter header has no Date/Time display", () => {
  assert.ok(
    !classic.includes("Date/Time") && !classic.includes("formatClock"),
    "the Date/Time readout (and its clock) must be gone from Classic",
  );
  assert.ok(
    !counterApp.includes("Date/Time"),
    "Cards never showed a Date/Time display either",
  );
});

// --- (6) Scale row removed from counters, Settings untouched ------
test("weighing-scale row gone from both counter views; Settings kept", () => {
  assert.ok(
    !classic.includes("Weighing scale (serial)") &&
      !classic.includes("Connect scale"),
    "Classic must not render the scale row or Connect scale button",
  );
  assert.ok(
    !counterApp.includes("Weighing scale (serial)") &&
      !counterApp.includes("Connect scale"),
    "Cards must not render the scale row or Connect scale button",
  );
  assert.ok(
    settings.includes("retail-scale-serial"),
    "the Settings page scale configuration stays untouched",
  );
});
