// Candela C4 (172) — tests for the pure GRN-depth helpers: landed-cost
// allocation, purchase tax, discount, grand total, effective batch cost,
// margins, and the new parseGrnBody fields. Run with:
//   npm test -- lib/retail-candela-c4.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import {
  allocateLandedCost,
  formatConversion,
  formatConversions,
  formatPacks,
  grnEffectiveUnitCostPaisa,
  grnGrandTotalPaisa,
  grnLineDiscountPaisa,
  grnLinePurchaseTaxPaisa,
  grnMarginPaisa,
  grnMarginPercent,
  parseGrnBody,
  parseGrnDraftPatchBody,
  sortByGrnSequence,
} from "./retail-stock.ts";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

function baseBody(overrides: Record<string, unknown> = {}) {
  return {
    supplierName: "Metro Cash & Carry",
    items: [
      {
        productId: UUID_A,
        qty: 10,
        costPaisa: 10000,
        batchNo: "B-1",
        expiryDate: "2027-11-21",
      },
    ],
    ...overrides,
  };
}

test("allocateLandedCost splits pro-rata by gross and sums exactly", () => {
  const shares = allocateLandedCost(
    [
      { gross_paisa: 100000, qty: 10 },
      { gross_paisa: 50000, qty: 5 },
      { gross_paisa: 50000, qty: 2 },
    ],
    1000,
  );
  assert.deepEqual(shares, [500, 250, 250]);
  assert.equal(shares.reduce((s, v) => s + v, 0), 1000);
});

test("allocateLandedCost puts the rounding remainder on the last line", () => {
  const shares = allocateLandedCost(
    [
      { gross_paisa: 100, qty: 1 },
      { gross_paisa: 100, qty: 1 },
      { gross_paisa: 100, qty: 1 },
    ],
    100,
  );
  // 33.33 each rounds to 33, 33, 33 = 99 — the last line takes +1.
  assert.deepEqual(shares, [33, 33, 34]);
  assert.equal(shares.reduce((s, v) => s + v, 0), 100);
});

test("allocateLandedCost falls back to quantity when the goods total is 0", () => {
  const shares = allocateLandedCost(
    [
      { gross_paisa: 0, qty: 10 },
      { gross_paisa: 0, qty: 30 },
    ],
    800,
  );
  assert.deepEqual(shares, [200, 600]);
});

test("allocateLandedCost returns zeros for a zero total", () => {
  assert.deepEqual(
    allocateLandedCost(
      [
        { gross_paisa: 1000, qty: 1 },
        { gross_paisa: 2000, qty: 1 },
      ],
      0,
    ),
    [0, 0],
  );
  assert.deepEqual(allocateLandedCost([], 500), []);
});

test("grnLineDiscountPaisa rounds the % of the gross total", () => {
  assert.equal(grnLineDiscountPaisa(100000, 10), 10000);
  assert.equal(grnLineDiscountPaisa(999, 10), 100);
  assert.equal(grnLineDiscountPaisa(100000, null), 0);
  assert.equal(grnLineDiscountPaisa(100000, 0), 0);
});

test("grnLinePurchaseTaxPaisa taxes the retail value on a retail basis", () => {
  assert.equal(
    grnLinePurchaseTaxPaisa({
      qty: 10,
      cost_paisa: 10000,
      retail_price_paisa: 15000,
      purchase_tax_percent: 18,
      purchase_tax_basis: "retail",
    }),
    27000,
  );
});

test("grnLinePurchaseTaxPaisa taxes the purchase value on a purchase basis", () => {
  assert.equal(
    grnLinePurchaseTaxPaisa({
      qty: 10,
      cost_paisa: 10000,
      retail_price_paisa: 15000,
      purchase_tax_percent: 18,
      purchase_tax_basis: "purchase",
    }),
    18000,
  );
  assert.equal(
    grnLinePurchaseTaxPaisa({
      qty: 10,
      cost_paisa: 10000,
      retail_price_paisa: 15000,
      purchase_tax_percent: null,
      purchase_tax_basis: "purchase",
    }),
    0,
  );
  assert.equal(
    grnLinePurchaseTaxPaisa({
      qty: 10,
      cost_paisa: 10000,
      retail_price_paisa: 15000,
      purchase_tax_percent: 18,
      purchase_tax_basis: null,
    }),
    18000,
  );
});

test("grnGrandTotalPaisa adds every component and honours a negative adj", () => {
  assert.equal(
    grnGrandTotalPaisa({
      goods_paisa: 100000,
      discount_paisa: 5000,
      landed_paisa: 2000,
      purchase_tax_paisa: 3000,
      advance_tax_paisa: 1000,
      adj_paisa: -250,
    }),
    100750,
  );
  assert.equal(
    grnGrandTotalPaisa({
      goods_paisa: 0,
      discount_paisa: 0,
      landed_paisa: 0,
      purchase_tax_paisa: 0,
      advance_tax_paisa: 0,
      adj_paisa: 0,
    }),
    0,
  );
});

test("grnEffectiveUnitCostPaisa lands discount and landed cost in the batch cost", () => {
  // 10 × Rs 100 = Rs 1000 gross, − Rs 50 discount, + Rs 30 landed
  // → Rs 980 net / 10 = Rs 98 per unit.
  assert.equal(
    grnEffectiveUnitCostPaisa({ qty: 10, cost_paisa: 10000, discount_paisa: 5000, landed_paisa: 3000 }),
    9800,
  );
  // No discount or landed cost: the gross cost is the batch cost.
  assert.equal(
    grnEffectiveUnitCostPaisa({ qty: 4, cost_paisa: 2500, discount_paisa: 0, landed_paisa: 0 }),
    2500,
  );
  // Rounding: Rs 1001 / 3 units → Rs 333.67 → 33367 paisa.
  assert.equal(
    grnEffectiveUnitCostPaisa({ qty: 3, cost_paisa: 33367, discount_paisa: 0, landed_paisa: 0 }),
    33367,
  );
  assert.equal(
    grnEffectiveUnitCostPaisa({ qty: 0, cost_paisa: 1000, discount_paisa: 0, landed_paisa: 0 }),
    0,
  );
  // A discount bigger than the gross never makes a negative cost.
  assert.equal(
    grnEffectiveUnitCostPaisa({ qty: 1, cost_paisa: 1000, discount_paisa: 5000, landed_paisa: 0 }),
    0,
  );
});

test("grnMarginPaisa and grnMarginPercent measure against the retail price", () => {
  assert.equal(grnMarginPaisa(15000, 9800), 5200);
  assert.equal(grnMarginPercent(15000, 9800), 34.7);
  assert.equal(grnMarginPercent(10000, 10000), 0);
  assert.equal(grnMarginPercent(10000, 12000), -20);
  assert.equal(grnMarginPercent(0, 5000), null);
});

test("parseGrnBody accepts the new C4 header and line fields", () => {
  const parsed = parseGrnBody(
    baseBody({
      invoiceNo: "INV-2026-118",
      invoiceAmountPaisa: 250000,
      billNo: "B-77",
      billDate: "2026-11-20",
      dueDate: "2026-12-20",
      paymentMode: "credit",
      comments: "Paid half on delivery",
      loadingExpensePaisa: 5000,
      freightExpensePaisa: 3000,
      otherExpensePaisa: 0,
      advanceTaxPercent: 2,
      advanceTaxPaisa: 2000,
      adjAmountPaisa: -250,
      items: [
        {
          productId: UUID_A,
          qty: 10,
          costPaisa: 10000,
          batchNo: "B-1",
          expiryDate: "2027-11-21",
          discountPercent: 5,
          purchaseTaxPercent: 18,
          comment: "Fresh stock",
        },
        {
          productId: UUID_B,
          qty: 2,
          costPaisa: 50000,
          batchNo: "B-2",
          expiryDate: "2027-11-21",
        },
      ],
    }),
    "2026-11-21",
  );
  assert.ok(!("error" in parsed), `expected no error, got ${JSON.stringify(parsed)}`);
  if ("error" in parsed) return;
  assert.equal(parsed.invoice_no, "INV-2026-118");
  assert.equal(parsed.invoice_amount_paisa, 250000);
  assert.equal(parsed.bill_no, "B-77");
  assert.equal(parsed.bill_date, "2026-11-20");
  assert.equal(parsed.due_date, "2026-12-20");
  assert.equal(parsed.payment_mode, "credit");
  assert.equal(parsed.comments, "Paid half on delivery");
  assert.equal(parsed.loading_expense_paisa, 5000);
  assert.equal(parsed.freight_expense_paisa, 3000);
  assert.equal(parsed.advance_tax_percent, 2);
  assert.equal(parsed.advance_tax_paisa, 2000);
  assert.equal(parsed.adj_amount_paisa, -250);
  assert.equal(parsed.items[0].discount_percent, 5);
  assert.equal(parsed.items[0].purchase_tax_percent, 18);
  assert.equal(parsed.items[0].comment, "Fresh stock");
  assert.equal(parsed.items[1].discount_percent, null);
});

test("parseGrnBody refuses a bad payment mode and a bad percent", () => {
  const badMode = parseGrnBody(baseBody({ paymentMode: "jazzcash" }), "2026-11-21");
  assert.ok("error" in badMode);
  if ("error" in badMode) assert.match(badMode.error, /paymentMode/);
  const badPct = parseGrnBody(
    baseBody({
      items: [
        {
          productId: UUID_A,
          qty: 1,
          costPaisa: 1000,
          batchNo: "B-1",
          expiryDate: "2027-11-21",
          discountPercent: 101,
        },
      ],
    }),
    "2026-11-21",
  );
  assert.ok("error" in badPct);
  if ("error" in badPct) assert.match(badPct.error, /discountPercent/);
});

test("parseGrnBody refuses bad dates and an over-long invoice number", () => {
  const badDate = parseGrnBody(baseBody({ dueDate: "2026-02-31" }), "2026-11-21");
  assert.ok("error" in badDate);
  const badInvoice = parseGrnBody(baseBody({ invoiceNo: "X".repeat(61) }), "2026-11-21");
  assert.ok("error" in badInvoice);
  // A negative invoice amount is refused; a negative adj is allowed.
  const badAmount = parseGrnBody(baseBody({ invoiceAmountPaisa: -100 }), "2026-11-21");
  assert.ok("error" in badAmount);
  const negAdj = parseGrnBody(baseBody({ adjAmountPaisa: -500 }), "2026-11-21");
  assert.ok(!("error" in negAdj));
});

test("parseGrnBody keeps the old minimal shape working", () => {
  const parsed = parseGrnBody(baseBody(), "2026-11-21");
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.invoice_no, null);
  assert.equal(parsed.payment_mode, null);
  assert.equal(parsed.loading_expense_paisa, 0);
  assert.equal(parsed.adj_amount_paisa, 0);
  assert.equal(parsed.items[0].discount_percent, null);
});

test("parseGrnDraftPatchBody parses a header patch and clears on null", () => {
  const parsed = parseGrnDraftPatchBody({
    invoiceNo: "INV-9",
    dueDate: "2026-12-01",
    paymentMode: "cash",
    comments: null,
    loadingExpensePaisa: 1500,
    adjAmountPaisa: -100,
  });
  assert.ok(!("error" in parsed), `expected no error, got ${JSON.stringify(parsed)}`);
  if ("error" in parsed) return;
  assert.equal(parsed.patch.invoice_no, "INV-9");
  assert.equal(parsed.patch.due_date, "2026-12-01");
  assert.equal(parsed.patch.payment_mode, "cash");
  assert.equal(parsed.patch.comments, null);
  assert.equal(parsed.patch.loading_expense_paisa, 1500);
  assert.equal(parsed.patch.adj_amount_paisa, -100);
  assert.equal(parsed.patch.invoice_amount_paisa, undefined);
});

test("parseGrnDraftPatchBody accepts snake_case keys and comment-only line edits", () => {
  const parsed = parseGrnDraftPatchBody({
    invoice_no: "INV-10",
    items: [{ id: UUID_A, comment: "Check expiry" }],
  });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.patch.invoice_no, "INV-10");
  assert.deepEqual(parsed.patch.items, [{ id: UUID_A, comment: "Check expiry" }]);
});

test("parseGrnDraftPatchBody refuses an empty body and bad values", () => {
  assert.ok("error" in parseGrnDraftPatchBody({}));
  const badMode = parseGrnDraftPatchBody({ paymentMode: "card" });
  assert.ok("error" in badMode);
  const badItems = parseGrnDraftPatchBody({ items: [{ id: "not-a-uuid", comment: "x" }] });
  assert.ok("error" in badItems);
});

test("DOE #25/#40 pack text: Carton × 12, several packs joined, base unit skipped, none is a dash", () => {
  assert.equal(formatPacks([{ unit_name: "Carton", factor_to_base: 12 }]), "Carton × 12");
  // (DoE combined) A NUMERIC factor arriving as its raw pg string
  // ("12.0000") and a lowercase unit name both render clean —
  // never "carton × 12.0000".
  assert.equal(
    formatPacks([{ unit_name: "carton", factor_to_base: "12.0000" as unknown as number }]),
    "Carton × 12",
  );
  assert.equal(formatPacks([{ unit_name: "carton", factor_to_base: 12 }]), "Carton × 12");
  // A fractional factor keeps its fraction.
  assert.equal(formatPacks([{ unit_name: "Pack", factor_to_base: 2.5 }]), "Pack × 2.5");
  assert.equal(
    formatPacks([
      { unit_name: "Carton", factor_to_base: 12 },
      { unit_name: "Pallet", factor_to_base: 120 },
    ]),
    "Carton × 12, Pallet × 120",
  );
  // A factor-1 "pack" is the base unit itself, not a pack.
  assert.equal(formatPacks([{ unit_name: "pcs", factor_to_base: 1 }]), "—");
  assert.equal(formatPacks([]), "—");
  assert.equal(
    formatPacks([
      { unit_name: "pcs", factor_to_base: 1 },
      { unit_name: "Carton", factor_to_base: 12 },
    ]),
    "Carton × 12",
  );
});

test("DOE #25 conversion detail: 1 Carton = 12 pcs; base unit has no conversion", () => {
  assert.equal(formatConversion({ unit_name: "Carton", factor_to_base: 12 }, "pcs"), "1 Carton = 12 pcs");
  assert.equal(formatConversion({ unit_name: "pcs", factor_to_base: 1 }, "pcs"), null);
  // (DoE combined) The conversion spells the pack the same way
  // formatPacks does — lowercase name, raw NUMERIC string factor.
  assert.equal(
    formatConversion({ unit_name: "carton", factor_to_base: "12.0000" as unknown as number }, "pcs"),
    "1 Carton = 12 pcs",
  );
  assert.equal(formatConversion({ unit_name: "Dozen", factor_to_base: 12 }, "pcs"), "1 Dozen = 12 pcs");
  assert.deepEqual(
    formatConversions(
      [
        { unit_name: "pcs", factor_to_base: 1 },
        { unit_name: "Carton", factor_to_base: 12 },
      ],
      "pcs",
    ),
    ["1 Carton = 12 pcs"],
  );
  assert.deepEqual(formatConversions([], "pcs"), []);
});

test("DOE #28 print in sequence: GRN line order wins; products not on the GRN follow in input order", () => {
  const products = [{ id: "p1" }, { id: "p2" }, { id: "p3" }, { id: "p4" }];
  assert.deepEqual(
    sortByGrnSequence(products, ["p3", "p1"]).map((p) => p.id),
    ["p3", "p1", "p2", "p4"],
  );
  // Already in sequence: unchanged. Empty sequence: input order.
  assert.deepEqual(
    sortByGrnSequence(products, ["p1", "p2", "p3", "p4"]).map((p) => p.id),
    ["p1", "p2", "p3", "p4"],
  );
  assert.deepEqual(
    sortByGrnSequence(products, []).map((p) => p.id),
    ["p1", "p2", "p3", "p4"],
  );
  // A GRN id with no matching product is ignored, never added.
  assert.deepEqual(
    sortByGrnSequence(products, ["p9", "p2"]).map((p) => p.id),
    ["p2", "p1", "p3", "p4"],
  );
});
