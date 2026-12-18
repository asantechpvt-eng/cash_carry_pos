import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXPIRING_SOON_DAYS,
  LOW_STOCK_THRESHOLD,
  NO_BATCH,
  barcodeBars,
  batchKeyOf,
  computeStockKpis,
  daysUntil,
  defaultExpiryDate,
  effectiveLowStockThreshold,
  filterStockRows,
  grnLineTotalPaisa,
  grnTotalPaisa,
  isExpiringSoon,
  isLowStock,
  parseGrnBody,
  parseQty,
  planBatchMerges,
  stockStatus,
  weightedAverageCostPaisa,
  type StockKpiRow,
} from "./retail-stock.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

test("parseGrnBody accepts rupees cost and normalises fields", () => {
  const parsed = parseGrnBody({
    supplierName: "  Metro  ",
    items: [{ productId: P1, qty: 12, cost: "250.50", batchNo: "B1", expiryDate: "2030-01-31" }],
  }, "2026-12-12");
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.supplier_name, "Metro");
  assert.equal(parsed.supplier_id, null);
  // (172, Candela C4) Items now also carry the optional discount /
  // purchase-tax % and comment — null when not given.
  // (234, owner Dec 12 MFG) A blank MFG defaults to the GRN date.
  assert.deepEqual(parsed.items, [
    {
      product_id: P1,
      qty: 12,
      cost_paisa: 25050,
      batch_no: "B1",
      expiry_date: "2030-01-31",
      mfg_date: "2026-12-12",
      discount_percent: null,
      purchase_tax_percent: null,
      comment: null,
    },
  ]);
  // (172) Header depth defaults to "not recorded" on the old shape.
  assert.equal(parsed.invoice_no, null);
  assert.equal(parsed.payment_mode, null);
  assert.equal(parsed.loading_expense_paisa, 0);
  assert.equal(parsed.adj_amount_paisa, 0);
});

test("parseGrnBody: expiry is optional; a given date must be today or later", () => {
  const today = "2026-11-09";
  // Missing / blank expiry is fine now (owner Dec 7, 2026) — the
  // line saves with no expiry date.
  const missing = parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1 }] }, today);
  assert.ok(!("error" in missing));
  if (!("error" in missing)) assert.equal(missing.items[0].expiry_date, null);
  // (234, owner Dec 12 MFG) A blank MFG defaults to the GRN date.
  if (!("error" in missing)) assert.equal(missing.items[0].mfg_date, today);
  const blank = parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "" }] }, today);
  assert.ok(!("error" in blank));
  if (!("error" in blank)) assert.equal(blank.items[0].expiry_date, null);
  if (!("error" in blank)) assert.equal(blank.items[0].mfg_date, today);
  // Past expiry.
  const past = parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "2026-11-08" }] }, today);
  assert.ok("error" in past);
  if ("error" in past) assert.match(past.error, /today or later/);
  // Today is fine; tomorrow is fine; malformed is not.
  assert.ok(!("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "2026-11-09" }] }, today)));
  assert.ok(!("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "2026-11-10" }] }, today)));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "09-11-2026" }] }, today));
});

test("parseGrnBody: MFG defaults to the GRN date; a given date must be today or earlier and on or before expiry", () => {
  const today = "2026-11-09";
  // A given MFG in the past is kept as-is.
  const given = parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, mfgDate: "2026-11-01", expiryDate: "2027-11-09" }] }, today);
  assert.ok(!("error" in given));
  if (!("error" in given)) assert.equal(given.items[0].mfg_date, "2026-11-01");
  // Today is fine; a future MFG is refused; a malformed one is refused.
  assert.ok(!("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, mfgDate: "2026-11-09" }] }, today)));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, mfgDate: "2026-11-10" }] }, today));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, mfgDate: "2026-02-31" }] }, today));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, mfgDate: "last week" }] }, today));
  // An MFG after the expiry is refused too (here the past expiry
  // fires first — the MFG rule is the backstop when the expiry
  // rule is ever relaxed; mfg <= today and expiry >= today already
  // force mfg <= expiry on every valid line).
  const afterExpiry = parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, mfgDate: "2026-11-09", expiryDate: "2026-11-08" }] }, today);
  assert.ok("error" in afterExpiry);
});

test("parseGrnBody rejects missing supplier, empty items, bad qty, both cost spellings, bad expiry", () => {
  assert.ok("error" in parseGrnBody({ items: [{ productId: P1, qty: 1 }] }));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [] }));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 0 }] }));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1.0001 }] }));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, cost: 10, costPaisa: 1000 }] }));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "2026-02-31" }] }));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: "nope", qty: 1 }] }));
});

test("parseQty accepts the typed string qty from the Direct Purchase popup (owner Dec 13 qty-0 bug)", () => {
  // The popup keeps qty as the typed string; rejecting it made
  // QTY 100 x COST Rs 492 total Rs 0 with "must be above 0".
  assert.equal(parseQty("100"), 100);
  assert.equal(parseQty("1"), 1);
  assert.equal(parseQty("2.5"), 2.5);
  assert.equal(parseQty(" 10.125 "), 10.125);
  assert.equal(parseQty(".5"), 0.5);
  assert.equal(parseQty(100), 100);
  assert.equal(parseQty("0"), null);
  assert.equal(parseQty(""), null);
  assert.equal(parseQty("-5"), null);
  assert.equal(parseQty("1.0001"), null);
  assert.equal(parseQty("10a"), null);
  assert.equal(parseQty("1,000"), null);
  assert.equal(parseQty(null), null);
  assert.equal(parseQty(undefined), null);
});

test("GRN totals round qty x cost to integer paisa", () => {
  assert.equal(grnLineTotalPaisa({ qty: 2.5, cost_paisa: 333 }), 833); // 832.5 -> 833
  assert.equal(grnTotalPaisa([{ qty: 2, cost_paisa: 100 }, { qty: 1, cost_paisa: 50 }]), 250);
});

test("batchKeyOf defaults a missing batch to NO-BATCH and trims", () => {
  assert.equal(batchKeyOf({ product_id: P1, batch_no: null, expiry_date: null, mfg_date: null }).batch_no, NO_BATCH);
  assert.equal(batchKeyOf({ product_id: P1, batch_no: "  B9 ", expiry_date: null, mfg_date: "2026-01-01" }).batch_no, "B9");
  assert.equal(batchKeyOf({ product_id: P1, batch_no: "B9", expiry_date: null, mfg_date: "2026-01-01" }).mfg_date, "2026-01-01");
});

test("planBatchMerges merges same product+batch+expiry+MFG and sums qty, weighted-average cost (DoE money A)", () => {
  const plans = planBatchMerges([
    { product_id: P1, qty: 5, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-01-01", mfg_date: "2026-01-01" },
    { product_id: P1, qty: 7, cost_paisa: 120, batch_no: "B1", expiry_date: "2027-01-01", mfg_date: "2026-01-01" },
    { product_id: P1, qty: 3, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-06-01", mfg_date: "2026-01-01" },
    { product_id: P1, qty: 2, cost_paisa: 100, batch_no: "B2", expiry_date: "2027-01-01", mfg_date: "2026-01-01" },
    { product_id: P2, qty: 4, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-01-01", mfg_date: "2026-01-01" },
    { product_id: P2, qty: 1.5, cost_paisa: 100, batch_no: null, expiry_date: null, mfg_date: null },
    { product_id: P2, qty: 2.25, cost_paisa: 100, batch_no: "", expiry_date: null, mfg_date: null },
    // Same product + batch + expiry but a different MFG stays a
    // separate pile (owner Dec 12, 2026 — each sticker shows its
    // own MFG).
    { product_id: P1, qty: 2, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-01-01", mfg_date: "2026-06-01" },
  ]);
  assert.equal(plans.length, 6);
  const merged = plans.find((p) => p.product_id === P1 && p.batch_no === "B1" && p.expiry_date === "2027-01-01" && p.mfg_date === "2026-01-01");
  assert.equal(merged?.qty, 12);
  // (5×100 + 7×120) / 12 = 111.67 → 112 — NOT the latest cost 120.
  assert.equal(merged?.cost_paisa, 112);
  const otherMfg = plans.find((p) => p.product_id === P1 && p.batch_no === "B1" && p.expiry_date === "2027-01-01" && p.mfg_date === "2026-06-01");
  assert.equal(otherMfg?.qty, 2);
  const noBatch = plans.find((p) => p.product_id === P2 && p.batch_no === NO_BATCH);
  assert.equal(noBatch?.qty, 3.75);
});

test("weightedAverageCostPaisa: 10 @ Rs 100 + 10 @ Rs 120 → Rs 110, not Rs 120 (DoE money A)", () => {
  // The task's example, in paisa.
  assert.equal(weightedAverageCostPaisa(10, 10000, 10, 12000), 11000);
  // A cheaper receive does not drag the dearer pile down to itself.
  assert.equal(weightedAverageCostPaisa(10, 12000, 10, 10000), 11000);
  // Unequal piles weight by quantity: 30 @ 100 + 10 @ 200 → 125.
  assert.equal(weightedAverageCostPaisa(30, 10000, 10, 20000), 12500);
  // Rounding: (1×100 + 2×101) / 3 = 100.67 → 101.
  assert.equal(weightedAverageCostPaisa(1, 100, 2, 101), 101);
  // An empty pile takes the incoming cost as-is; a zero-qty receive
  // leaves the pile's cost untouched.
  assert.equal(weightedAverageCostPaisa(0, 9999, 5, 12000), 12000);
  assert.equal(weightedAverageCostPaisa(5, 12000, 0, 10000), 12000);
  // Fractional quantities weight the same way.
  assert.equal(weightedAverageCostPaisa(2.5, 10000, 2.5, 12000), 11000);
});

test("planBatchMerges weighted-averages three lines with one rounding, not a rounded chain", () => {
  const plans = planBatchMerges([
    { product_id: P1, qty: 1, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-01-01", mfg_date: "2026-01-01" },
    { product_id: P1, qty: 1, cost_paisa: 101, batch_no: "B1", expiry_date: "2027-01-01", mfg_date: "2026-01-01" },
    { product_id: P1, qty: 1, cost_paisa: 102, batch_no: "B1", expiry_date: "2027-01-01", mfg_date: "2026-01-01" },
  ]);
  assert.equal(plans.length, 1);
  assert.equal(plans[0].qty, 3);
  // (100 + 101 + 102) / 3 = 101 exactly.
  assert.equal(plans[0].cost_paisa, 101);
});

test("low stock threshold is the documented constant of 5 base units", () => {
  assert.equal(LOW_STOCK_THRESHOLD, 5);
  assert.equal(isLowStock(5), true);
  assert.equal(isLowStock(5.001), false);
  assert.equal(isLowStock(0), true);
});

test("expiry classification: expired is alert, expiring soon or low is attention, else ok", () => {
  const today = "2026-10-18";
  assert.equal(EXPIRING_SOON_DAYS, 30);
  assert.equal(daysUntil("2026-11-17", today), 30);
  assert.equal(isExpiringSoon("2026-11-17", today), true);
  assert.equal(isExpiringSoon("2026-11-18", today), false);
  assert.equal(isExpiringSoon("2026-10-17", today), false); // past, not "soon"
  assert.equal(stockStatus({ total_qty: 100, nearest_expiry: "2027-10-18", has_expired: true }, today), "alert");
  assert.equal(stockStatus({ total_qty: 100, nearest_expiry: "2026-11-01", has_expired: false }, today), "attention");
  assert.equal(stockStatus({ total_qty: 3, nearest_expiry: null, has_expired: false }, today), "attention");
  assert.equal(stockStatus({ total_qty: 100, nearest_expiry: "2027-10-18", has_expired: false }, today), "ok");
});

test("barcodeBars is deterministic, digit-derived and 1-4 units wide", () => {
  assert.deepEqual(barcodeBars("123"), [2, 3, 4]);
  assert.deepEqual(barcodeBars(""), [1]);
  assert.deepEqual(barcodeBars("89"), barcodeBars("89"));
  assert.ok(barcodeBars("0123456789").every((w) => w >= 1 && w <= 4));
});

test("defaultExpiryDate is one year ahead of the given day (Xona default)", () => {
  assert.equal(defaultExpiryDate("2026-11-09"), "2027-11-09");
  assert.equal(defaultExpiryDate("2026-01-31"), "2027-01-31");
});

test("stockStatus honours a tenant low-stock threshold", () => {
  const today = "2026-11-09";
  // 8 units: fine at the default 5, low at a tenant level of 10.
  assert.equal(stockStatus({ total_qty: 8, nearest_expiry: null, has_expired: false }, today), "ok");
  assert.equal(stockStatus({ total_qty: 8, nearest_expiry: null, has_expired: false }, today, 10), "attention");
  assert.equal(stockStatus({ total_qty: 10, nearest_expiry: null, has_expired: false }, today, 10), "attention");
  assert.equal(stockStatus({ total_qty: 11, nearest_expiry: null, has_expired: false }, today, 10), "ok");
  assert.equal(isLowStock(8, 10), true);
  assert.equal(isLowStock(8, 5), false);
});

// One row per filter outcome, at the default threshold of 5.
const FILTER_ROWS = [
  { id: "well-stocked", total_qty: 100, has_expired: false },
  { id: "low", total_qty: 5, has_expired: false },
  { id: "out", total_qty: 0, has_expired: false },
  { id: "expired-plenty", total_qty: 50, has_expired: true },
  { id: "expired-low", total_qty: 2, has_expired: true },
  { id: "expired-out", total_qty: 0, has_expired: true },
];
const filterIds = (rows: typeof FILTER_ROWS) => rows.map((r) => r.id).sort();

test("stock filters: In Stock / Low / Out / Expired match their definitions", () => {
  assert.deepEqual(filterIds(filterStockRows(FILTER_ROWS, "all")), filterIds(FILTER_ROWS));
  // In stock = above threshold.
  assert.deepEqual(filterIds(filterStockRows(FILTER_ROWS, "in_stock")), ["expired-plenty", "well-stocked"]);
  // Low = above 0 and at/below threshold — expired-low is low too.
  assert.deepEqual(filterIds(filterStockRows(FILTER_ROWS, "low")), ["expired-low", "low"]);
  // Out = qty 0, whether or not an expired batch is on hand.
  assert.deepEqual(filterIds(filterStockRows(FILTER_ROWS, "out")), ["expired-out", "out"]);
  // Expired = any expired batch on hand, whatever the quantity.
  assert.deepEqual(filterIds(filterStockRows(FILTER_ROWS, "expired")), ["expired-low", "expired-out", "expired-plenty"]);
  // Low and Out are disjoint; every row is in exactly one of
  // in_stock / low / out.
  const low = new Set(filterIds(filterStockRows(FILTER_ROWS, "low")));
  const out = new Set(filterIds(filterStockRows(FILTER_ROWS, "out")));
  assert.equal([...low].some((id) => out.has(id)), false);
  const covered = new Set([
    ...filterIds(filterStockRows(FILTER_ROWS, "in_stock")),
    ...filterIds(filterStockRows(FILTER_ROWS, "low")),
    ...filterIds(filterStockRows(FILTER_ROWS, "out")),
  ]);
  assert.deepEqual([...covered].sort(), filterIds(FILTER_ROWS));
});

test("stock filters follow a tenant threshold, not just the default 5", () => {
  // At a threshold of 10 the 5-unit row is still low, but so is an
  // 8-unit row; at a threshold of 2 neither is low.
  const rows = [
    { total_qty: 5, has_expired: false },
    { total_qty: 8, has_expired: false },
    { total_qty: 20, has_expired: false },
  ];
  assert.equal(filterStockRows(rows, "low", 10).length, 2);
  assert.equal(filterStockRows(rows, "low", 2).length, 0);
  assert.equal(filterStockRows(rows, "in_stock", 10).length, 1);
});

test("computeStockKpis reconciles: counts are row counts, money is row sums", () => {
  const rows: StockKpiRow[] = [
    // 10 units: cost 100, retail 150 → cost value 1000, retail 1500.
    { total_qty: 10, low_stock: false, has_expired: false, expired_batch_count: 0, stock_value_paisa: 1000, stock_retail_value_paisa: 1500 },
    // 3 units, low: cost 200, retail 250 → 600 / 750.
    { total_qty: 3, low_stock: true, has_expired: false, expired_batch_count: 0, stock_value_paisa: 600, stock_retail_value_paisa: 750 },
    // 0 units, out: no value.
    { total_qty: 0, low_stock: true, has_expired: false, expired_batch_count: 0, stock_value_paisa: 0, stock_retail_value_paisa: 0 },
    // 4 units with 2 expired batches: cost 50, retail 80 → 200 / 320.
    { total_qty: 4, low_stock: true, has_expired: true, expired_batch_count: 2, stock_value_paisa: 200, stock_retail_value_paisa: 320 },
  ];
  assert.deepEqual(computeStockKpis(rows, 123456), {
    total_products: 4,
    low_stock_count: 3,
    out_of_stock_count: 1,
    expired_count: 1,
    expired_batch_count: 2,
    purchase_price_paisa: 1800,
    stock_retail_value_paisa: 2570,
    total_sales_profit_paisa: 123456,
  });
  // Empty catalog: every card is 0, profit passes through untouched.
  assert.deepEqual(computeStockKpis([], 0), {
    total_products: 0,
    low_stock_count: 0,
    out_of_stock_count: 0,
    expired_count: 0,
    expired_batch_count: 0,
    purchase_price_paisa: 0,
    stock_retail_value_paisa: 0,
    total_sales_profit_paisa: 0,
  });
});

test("effectiveLowStockThreshold: per-product level wins, null follows the tenant default", () => {
  assert.equal(effectiveLowStockThreshold(null), 5);
  assert.equal(effectiveLowStockThreshold(undefined), 5);
  assert.equal(effectiveLowStockThreshold(null, 10), 10);
  assert.equal(effectiveLowStockThreshold(3), 3);
  assert.equal(effectiveLowStockThreshold(3, 10), 3);
  // A stored 0 is a real level (alert at zero on hand), not "unset".
  assert.equal(effectiveLowStockThreshold(0), 0);
  assert.equal(effectiveLowStockThreshold(0, 10), 0);
});

// (Dec 7, owner order) Movement screen — sale returns are a real
// movement kind, and the Return tab covers exactly the return
// kinds (sale returns, voided sales, purchase returns).
test("movement kinds: sale_return exists and the Return tab covers only return kinds", async () => {
  const { MOVEMENT_KIND_LABELS, RETURN_MOVEMENT_KINDS } = await import("./retail-stock.ts");
  assert.equal(MOVEMENT_KIND_LABELS.sale_return, "Sale return — stock returned");
  assert.deepEqual([...RETURN_MOVEMENT_KINDS].sort(), [
    "purchase_return",
    "sale_return",
    "sale_void",
  ]);
  for (const kind of RETURN_MOVEMENT_KINDS) {
    assert.ok(MOVEMENT_KIND_LABELS[kind], `label missing for ${kind}`);
  }
  assert.ok(!RETURN_MOVEMENT_KINDS.includes("sale" as never));
  assert.ok(!RETURN_MOVEMENT_KINDS.includes("grn" as never));
});

// (Dec 8, owner order) Movement screen tabs — Sale, Purchase and
// Purchase Return each cover exactly their own kinds: Sale is only
// the order-punch sale kind (negative-qty return lines are not
// sales), Purchase is only GRN receipts, Purchase Return is only
// goods sent back to the supplier.
test("movement tabs: Sale / Purchase / Purchase Return cover exactly their own kinds", async () => {
  const {
    MOVEMENT_KIND_LABELS,
    PURCHASE_MOVEMENT_KINDS,
    PURCHASE_RETURN_MOVEMENT_KINDS,
    RETURN_MOVEMENT_KINDS,
    SALE_MOVEMENT_KINDS,
  } = await import("./retail-stock.ts");
  assert.deepEqual([...SALE_MOVEMENT_KINDS].sort(), ["sale"]);
  assert.deepEqual([...PURCHASE_MOVEMENT_KINDS].sort(), ["grn"]);
  assert.deepEqual([...PURCHASE_RETURN_MOVEMENT_KINDS].sort(), [
    "purchase_return",
  ]);
  for (const kind of [
    ...SALE_MOVEMENT_KINDS,
    ...PURCHASE_MOVEMENT_KINDS,
    ...PURCHASE_RETURN_MOVEMENT_KINDS,
  ]) {
    assert.ok(MOVEMENT_KIND_LABELS[kind], `label missing for ${kind}`);
  }
  // The three new tabs never overlap each other, and Sale never
  // claims a return kind.
  assert.ok(!SALE_MOVEMENT_KINDS.includes("sale_return" as never));
  assert.ok(!SALE_MOVEMENT_KINDS.includes("sale_void" as never));
  assert.ok(!SALE_MOVEMENT_KINDS.includes("purchase_return" as never));
  assert.ok(!PURCHASE_MOVEMENT_KINDS.includes("purchase_return" as never));
  // Purchase Return is a subset of the Return tab (it stays there
  // too, as the owner ordered).
  assert.ok(
    PURCHASE_RETURN_MOVEMENT_KINDS.every((k) =>
      (RETURN_MOVEMENT_KINDS as string[]).includes(k),
    ),
  );
});

// (Dec 8, owner order) Movement screen tabs — EVERY movement kind
// gets a tab: Sale Return, Voided Sales, Adjustments, Transfer In,
// Transfer Out and Production (karkhana use + produced).
test("movement tabs: every kind has a tab, and no kind is hidden", async () => {
  const {
    ADJUSTMENT_MOVEMENT_KINDS,
    AUDIT_MOVEMENT_KINDS,
    MOVEMENT_KIND_LABELS,
    PRODUCTION_MOVEMENT_KINDS,
    PRODUCTION_USE_MOVEMENT_KINDS,
    PURCHASE_MOVEMENT_KINDS,
    PURCHASE_RETURN_MOVEMENT_KINDS,
    RETURN_MOVEMENT_KINDS,
    SALE_MOVEMENT_KINDS,
    SALE_RETURN_MOVEMENT_KINDS,
    TRANSFER_IN_MOVEMENT_KINDS,
    TRANSFER_OUT_MOVEMENT_KINDS,
    VOIDED_SALE_MOVEMENT_KINDS,
  } = await import("./retail-stock.ts");
  assert.deepEqual([...SALE_RETURN_MOVEMENT_KINDS].sort(), ["sale_return"]);
  assert.deepEqual([...VOIDED_SALE_MOVEMENT_KINDS].sort(), ["sale_void"]);
  assert.deepEqual([...ADJUSTMENT_MOVEMENT_KINDS].sort(), ["adjustment"]);
  // Audit-count variance is its own tab (owner Dec 8) — plain
  // adjustments exclude audit reasons, so neither hides the other.
  assert.deepEqual([...AUDIT_MOVEMENT_KINDS].sort(), ["audit"]);
  assert.deepEqual([...TRANSFER_IN_MOVEMENT_KINDS].sort(), ["transfer_in"]);
  assert.deepEqual([...TRANSFER_OUT_MOVEMENT_KINDS].sort(), ["transfer_out"]);
  // Production Use and Production are SEPARATE tabs (owner Dec 8):
  // karkhana consumption is not the same as finished production.
  assert.deepEqual([...PRODUCTION_USE_MOVEMENT_KINDS].sort(), [
    "production_use",
  ]);
  assert.deepEqual([...PRODUCTION_MOVEMENT_KINDS].sort(), ["production"]);
  // Every single-kind tab covers exactly one kind, so tabs never
  // overlap each other.
  for (const group of [
    SALE_MOVEMENT_KINDS,
    PURCHASE_MOVEMENT_KINDS,
    PURCHASE_RETURN_MOVEMENT_KINDS,
    SALE_RETURN_MOVEMENT_KINDS,
    VOIDED_SALE_MOVEMENT_KINDS,
    ADJUSTMENT_MOVEMENT_KINDS,
    AUDIT_MOVEMENT_KINDS,
    TRANSFER_IN_MOVEMENT_KINDS,
    TRANSFER_OUT_MOVEMENT_KINDS,
    PRODUCTION_USE_MOVEMENT_KINDS,
    PRODUCTION_MOVEMENT_KINDS,
  ]) {
    assert.equal(group.length, 1);
    assert.ok(MOVEMENT_KIND_LABELS[group[0]], `label missing for ${group[0]}`);
  }
  // Completeness: every kind the API can return has a tab — no
  // kind is hidden behind "All" only.
  const tabbed = new Set<string>([
    ...SALE_MOVEMENT_KINDS,
    ...PURCHASE_MOVEMENT_KINDS,
    ...PURCHASE_RETURN_MOVEMENT_KINDS,
    ...SALE_RETURN_MOVEMENT_KINDS,
    ...VOIDED_SALE_MOVEMENT_KINDS,
    ...ADJUSTMENT_MOVEMENT_KINDS,
    ...AUDIT_MOVEMENT_KINDS,
    ...TRANSFER_IN_MOVEMENT_KINDS,
    ...TRANSFER_OUT_MOVEMENT_KINDS,
    ...PRODUCTION_USE_MOVEMENT_KINDS,
    ...PRODUCTION_MOVEMENT_KINDS,
  ]);
  for (const kind of Object.keys(MOVEMENT_KIND_LABELS)) {
    assert.ok(tabbed.has(kind), `no tab covers kind ${kind}`);
  }
  // The Return tab still covers exactly the return kinds.
  assert.deepEqual([...RETURN_MOVEMENT_KINDS].sort(), [
    "purchase_return",
    "sale_return",
    "sale_void",
  ]);
});

// (Dec 9, owner orders — header back is icon-only; Movement is an
// INNER page under Stock, so its arrow returns to Stock, no label.)
test("movement screen: icon-only inner back to Stock, no labelled link", async () => {
  const { readFileSync } = await import("node:fs");
  const movementApp = readFileSync(
    new URL(
      "../app/retail/stock/movement/MovementApp.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(
    movementApp.includes(
      'back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}',
    ),
    "Movement inner back must return to Stock icon-only",
  );
  assert.ok(
    !movementApp.includes("← Stock") &&
      !movementApp.includes(">Stock</span>"),
    "the labelled Stock back link must be gone from Movement",
  );
});

// (Dec 8, owner orders — "complete history" + "date optional" +
// "manage from history" + "popups with all necessary fields")
// Item History: blank date bounds mean all time; totals follow
// the range; current stock is never part of the totals.
test("item history: date range is optional — blank bounds mean all time", async () => {
  const { movementInRange, computeHistoryTotals } = await import(
    "./retail-stock.ts"
  );
  const rows = [
    { kind: "grn", at: "2026-11-01T10:00:00Z", qtyDelta: 10, batchNo: "B1" },
    { kind: "sale", at: "2026-12-01T10:00:00Z", qtyDelta: -4, batchNo: null },
    { kind: "sale_return", at: "2026-12-05T10:00:00Z", qtyDelta: 1, batchNo: "B1" },
    { kind: "adjustment", at: "2026-12-07T10:00:00Z", qtyDelta: -2, batchNo: "B1" },
  ];
  // Blank + blank: everything is in range.
  assert.equal(movementInRange(rows[0], "", ""), true);
  assert.equal(movementInRange(rows[3], "", ""), true);
  // One-sided bounds.
  assert.equal(movementInRange(rows[0], "2026-12-01", ""), false);
  assert.equal(movementInRange(rows[1], "2026-12-01", ""), true);
  assert.equal(movementInRange(rows[3], "", "2026-12-02"), false);
  assert.equal(movementInRange(rows[1], "", "2026-12-02"), true);
  // Bounds are inclusive on the day.
  assert.equal(movementInRange(rows[1], "2026-12-01", "2026-12-01"), true);

  // PKT day, not UTC day: a 01:00 PKT sale is 20:00 UTC the day
  // before — it still belongs to its PKT day, so it shows in
  // that day's Today view and never leaks into the day before.
  const { pktDay } = await import("./retail-stock.ts");
  assert.equal(pktDay("2026-12-08T01:00:00Z"), "2026-12-08");
  assert.equal(pktDay("2026-12-07T20:00:00Z"), "2026-12-08");
  assert.equal(pktDay("2026-12-07T18:00:00Z"), "2026-12-07");
  assert.equal(
    movementInRange({ kind: "sale", at: "2026-12-07T20:30:00Z", qtyDelta: -1, batchNo: null }, "2026-12-08", "2026-12-08"),
    true,
  );
  assert.equal(
    movementInRange({ kind: "sale", at: "2026-12-07T18:30:00Z", qtyDelta: -1, batchNo: null }, "2026-12-08", "2026-12-08"),
    false,
  );

  const all = computeHistoryTotals(rows, "", "");
  assert.deepEqual(
    { inQty: all.inQty, outQty: all.outQty, netQty: all.netQty, count: all.count },
    { inQty: 11, outQty: 6, netQty: 5, count: 4 },
  );
  assert.equal(all.byKind.sale?.outQty, 4);
  assert.equal(all.byKind.grn?.inQty, 10);
  assert.equal(all.byKind.adjustment?.outQty, 2);
  // A December-only range drops the November receipt.
  const dec = computeHistoryTotals(rows, "2026-12-01", "2026-12-31");
  assert.deepEqual(
    { inQty: dec.inQty, outQty: dec.outQty, netQty: dec.netQty, count: dec.count },
    { inQty: 1, outQty: 6, netQty: -5, count: 3 },
  );
  assert.equal(dec.byKind.grn, undefined);
});

test("item history: vendor totals group receipts by vendor, largest first", async () => {
  const { groupReceiptsByVendor } = await import("./retail-stock.ts");
  const receipts = [
    { grn_id: "g1", grn_item_id: "i1", grn_no: "GRN-1", supplier_id: "s1", supplier_name: "Metro", at: "2026-11-01T10:00:00Z", qty: 10, cost_paisa: 14500, batch_no: "B1", expiry_date: null },
    { grn_id: "g2", grn_item_id: "i2", grn_no: "GRN-2", supplier_id: "s1", supplier_name: "Metro", at: "2026-12-01T10:00:00Z", qty: 5, cost_paisa: 15000, batch_no: "B2", expiry_date: null },
    { grn_id: "g3", grn_item_id: "i3", grn_no: "GRN-3", supplier_id: "s2", supplier_name: "Bilal Traders", at: "2026-12-03T10:00:00Z", qty: 20, cost_paisa: 14000, batch_no: "B3", expiry_date: null },
  ];
  const vendors = groupReceiptsByVendor(receipts);
  assert.equal(vendors.length, 2);
  // Bilal first: Rs 2,800 > Metro Rs 2,200.
  assert.equal(vendors[0].supplierName, "Bilal Traders");
  assert.equal(vendors[0].qty, 20);
  assert.equal(vendors[0].amountPaisa, 280000);
  assert.equal(vendors[0].count, 1);
  assert.equal(vendors[1].supplierName, "Metro");
  assert.equal(vendors[1].qty, 15);
  assert.equal(vendors[1].amountPaisa, 220000);
  assert.equal(vendors[1].count, 2);
  assert.equal(vendors[1].firstAt, "2026-11-01T10:00:00Z");
  assert.equal(vendors[1].lastAt, "2026-12-01T10:00:00Z");
});

test("item history: receipt lookup by batch number, latest wins; returned qty per batch", async () => {
  const { findReceiptForBatch, returnedQtyByBatch } = await import(
    "./retail-stock.ts"
  );
  const receipts = [
    { grn_id: "g1", grn_item_id: "i1", grn_no: "GRN-1", supplier_id: "s1", supplier_name: "Metro", at: "2026-11-01T10:00:00Z", qty: 10, cost_paisa: 14500, batch_no: "B1", expiry_date: null },
    { grn_id: "g2", grn_item_id: "i2", grn_no: "GRN-2", supplier_id: "s1", supplier_name: "Metro", at: "2026-12-01T10:00:00Z", qty: 5, cost_paisa: 15000, batch_no: "B1", expiry_date: null },
  ];
  assert.equal(findReceiptForBatch("B1", receipts)?.grn_no, "GRN-2");
  assert.equal(findReceiptForBatch("B9", receipts), null);
  assert.equal(findReceiptForBatch(null, receipts), null);
  const movements = [
    { kind: "purchase_return", at: "2026-12-02T10:00:00Z", qtyDelta: -2, batchNo: "B1" },
    { kind: "purchase_return", at: "2026-12-04T10:00:00Z", qtyDelta: -1, batchNo: "B1" },
    { kind: "purchase_return", at: "2026-12-04T10:00:00Z", qtyDelta: -4, batchNo: "B2" },
    { kind: "sale", at: "2026-12-04T10:00:00Z", qtyDelta: -5, batchNo: "B1" },
  ];
  const returned = returnedQtyByBatch(movements);
  assert.equal(returned.get("B1"), 3);
  assert.equal(returned.get("B2"), 4);
  assert.equal(returned.has("B3"), false);
});

// The history view itself: summary + batches + vendor receipts +
// the four manage actions, all on the Movement screen when a
// product is picked; dates blank by default (optional).
test("item history: card renders on the Movement screen with summary, batches, vendors and actions", async () => {
  const { readFileSync } = await import("node:fs");
  const base = "../app/retail/stock/movement/";
  const app = readFileSync(new URL(`${base}MovementApp.tsx`, import.meta.url), "utf8");
  const card = readFileSync(new URL(`${base}ItemHistoryCard.tsx`, import.meta.url), "utf8");
  // Wired in: the card renders under the filter bar when data exists.
  assert.ok(app.includes("ItemHistoryCard"), "MovementApp must render the ItemHistoryCard");
  assert.ok(app.includes("batches={data.batches"), "the card gets the batches from the API");
  assert.ok(app.includes("receipts={data.receipts"), "the card gets the receipts from the API");
  // Dates are optional: both bounds start blank (all time).
  assert.ok(
    app.includes('useState({ from: karachiToday(), to: karachiToday() })'),
    "the date range must default to Today (PKT) — today's punching first",
  );
  assert.ok(
    app.includes('setRange({ from: "", to: "" })'),
    "clearing the range must show the full history (blank = all time)",
  );
  // Manage buttons are owner/supervisor only, via /api/me role.
  assert.ok(app.includes('fetch("/api/me")'), "the role must come from /api/me");
  assert.ok(
    app.includes('role === "owner" || role === "supervisor"'),
    "manage buttons must be owner/supervisor only",
  );
  // The card itself: summary, batches, vendors, actions.
  for (const needle of [
    "Current stock",
    "Stock value",
    "Moved in",
    "Moved out",
    "Net moved",
    "Batches on hand",
    "Received from suppliers",
    "Adjust stock",
    "Return to supplier",
    "Add purchase",
    "Markdown",
  ]) {
    assert.ok(card.includes(needle), `ItemHistoryCard must show ${needle}`);
  }
  assert.ok(card.includes("HistoryAdjustPopup"), "Adjust opens the adjust popup");
  assert.ok(card.includes("HistoryReturnPopup"), "Return opens the return popup");
  assert.ok(card.includes("HistoryMarkdownPopup"), "Markdown opens the markdown popup");
  assert.ok(card.includes("DirectPurchasePopup"), "Add purchase reuses the direct purchase popup");
  assert.ok(card.includes("BatchEditPopup"), "per-batch Edit reuses the batch edit popup");
});

// Every manage popup opens in place (no page change) with all
// the fields its action needs, a visible close, and Esc close.
test("item history: popups carry every field their action needs", async () => {
  const { readFileSync } = await import("node:fs");
  const base = "../app/retail/stock/movement/";
  const adjust = readFileSync(new URL(`${base}HistoryAdjustPopup.tsx`, import.meta.url), "utf8");
  const ret = readFileSync(new URL(`${base}HistoryReturnPopup.tsx`, import.meta.url), "utf8");
  const markdown = readFileSync(new URL(`${base}HistoryMarkdownPopup.tsx`, import.meta.url), "utf8");
  for (const [name, src] of [["adjust", adjust], ["return", ret], ["markdown", markdown]] as const) {
    assert.ok(src.includes("useEscapeClose(true, onClose)"), `${name} popup must close on Esc`);
    assert.ok(src.includes("DialogCloseButton"), `${name} popup must have a visible × close`);
    assert.ok(src.includes('aria-label="Batch"'), `${name} popup must let the user pick a batch`);
  }
  // Adjust: signed qty + reason + note, posted to the ledger.
  assert.ok(adjust.includes('aria-label="Quantity change"'), "adjust popup needs a signed qty field");
  assert.ok(adjust.includes("Quantity change must be a non-zero number"), "adjust popup must refuse a zero change");
  assert.ok(adjust.includes("below 0"), "adjust popup must refuse taking a batch below 0");
  assert.ok(adjust.includes('aria-label="Reason for adjustment"'), "adjust popup needs a reason");
  assert.ok(adjust.includes("/api/retail/stock/adjustments"), "adjust popup posts to the adjustment ledger");
  // Return: qty capped at on-hand / still-returnable, reason
  // required, GRN-linked, created AND sent.
  assert.ok(ret.includes('aria-label="Return quantity"'), "return popup needs a qty field");
  assert.ok(ret.includes("Only ${maxQty}"), "return popup must cap qty at what can go back");
  assert.ok(ret.includes('aria-label="Reason for return"'), "return popup needs a reason");
  assert.ok(ret.includes("reason: reason.trim()"), "return popup must send the reason (migration 198)");
  assert.ok(ret.includes("grnItemId"), "return popup must link the GRN line when the batch came from one");
  assert.ok(ret.includes("/api/retail/purchase-returns"), "return popup posts to purchase returns");
  assert.ok(ret.includes("/send"), "return popup sends the return at once so stock drops now");
  // Markdown: whole percent 0–100.
  assert.ok(markdown.includes('aria-label="Markdown percent"'), "markdown popup needs a percent field");
  assert.ok(markdown.includes("between 0 and 100"), "markdown popup must refuse out-of-range percents");
  assert.ok(markdown.includes("/api/retail/stock/markdown"), "markdown popup posts to the markdown endpoint");
});

// The movement API carries the history payload: batches on hand
// and GRN receipts with vendor + date + qty + cost.
test("item history: movement API returns batches and vendor receipts", async () => {
  const { readFileSync } = await import("node:fs");
  const route = readFileSync(
    new URL("../app/api/retail/stock/movement/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(route.includes("FROM stock_batches"), "the API must return the batches on hand");
  assert.ok(route.includes("FROM retail_grn_items"), "the API must return the GRN receipt lines");
  assert.ok(route.includes("supplier_name"), "receipts must carry the vendor name");
  assert.ok(route.includes("cost_paisa"), "receipts must carry the cost");
  assert.ok(route.includes("batches: batches.rows.map"), "the API must return a batches array");
  assert.ok(route.includes("receipts: receipts.rows.map"), "the API must return a receipts array");
});

// (Dec 8, owner orders — "aaj ki current punching nazar aani
// chahye" + "Return etc. ki") The Movement screen defaults to
// TODAY (PKT): today's punching of EVERY kind — sales, returns,
// receipts, adjustments — with today's counts on every tab, and
// the Today quick range one tap away. Tab counts follow the
// range, so the count and the rows on screen always agree.
// Branch scoping (Dec 8, owner HARD rule — no branch's data ever
// mixes): the history batches and receipts in the movement API
// must be scoped to the same branch as the movements and the
// stock figure — batches reuse the branch batch clause, receipts
// use the GRN leg's branch rule (NULL branch = Main Branch).
test("item history: batches + receipts are branch-scoped like the movements", async () => {
  const { readFileSync } = await import("node:fs");
  const route = readFileSync(
    new URL("../app/api/retail/stock/movement/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(
    route.includes("WHERE product_id = $1 AND qty_on_hand > 0${clause ? clause.sql : \"\"}"),
    "the history batches query must apply the branch batch clause",
  );
  assert.ok(
    route.includes("($2::uuid IS NULL OR g.branch_id = $2 OR (g.branch_id IS NULL AND $2 = $3))"),
    "the history receipts query must filter GRNs by branch (NULL = Main Branch)",
  );
  assert.ok(
    route.includes("[productId, branchId, mainBranchId]"),
    "receipts must bind the requested branch + Main Branch ids",
  );
  assert.ok(
    route.includes("branch_filter: branchId ?? \"all\""),
    "the response must still report the branch filter",
  );
});

test("today view: default is Today (PKT), tab counts follow the date range", async () => {
  const { countByKindGroups } = await import("./retail-stock.ts");
  const groups = {
    all: null,
    sale: ["sale"],
    purchase: ["grn"],
    returns: ["sale_return", "sale_void", "purchase_return"],
  } as const;
  const rows = [
    { kind: "grn", at: "2026-12-07T10:00:00Z", qtyDelta: 10, batchNo: "B1" },
    { kind: "sale", at: "2026-12-08T10:00:00Z", qtyDelta: -4, batchNo: null },
    { kind: "sale_return", at: "2026-12-08T11:00:00Z", qtyDelta: 1, batchNo: "B1" },
    { kind: "sale", at: "2026-12-08T12:00:00Z", qtyDelta: -2, batchNo: null },
    { kind: "purchase_return", at: "2026-12-06T10:00:00Z", qtyDelta: -1, batchNo: "B1" },
  ];
  // Today only: the old receipt and the old purchase return drop out.
  const today = countByKindGroups(rows, "2026-12-08", "2026-12-08", groups);
  assert.deepEqual(today, { all: 3, sale: 2, purchase: 0, returns: 1 });
  // All time: everything counts, returns tab covers all 3 kinds.
  const allTime = countByKindGroups(rows, "", "", groups);
  assert.deepEqual(allTime, { all: 5, sale: 2, purchase: 1, returns: 2 });
  // A movement counts on its own tab AND the combined returns tab.
  assert.equal(today.returns, 1);
  assert.equal(allTime.returns, 2);
});

test("today view: Today quick range exists and the screen defaults to it", async () => {
  const { readFileSync } = await import("node:fs");
  const bar = readFileSync(
    new URL("../app/retail/components/PremiumFilterBar.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    bar.includes('{ key: "today", label: "Today" }'),
    "the date filter must offer a Today quick range",
  );
  assert.ok(bar.includes('{ key: "yesterday", label: "Yesterday" }'), "Yesterday quick range");
  assert.ok(bar.includes('{ key: "last7", label: "Last 7 days" }'), "Last 7 days quick range");
  const app = readFileSync(
    new URL("../app/retail/stock/movement/MovementApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    app.includes('useState({ from: karachiToday(), to: karachiToday() })'),
    "the Movement screen must open on Today",
  );
  assert.ok(
    app.includes("countByKindGroups("),
    "tab counts must come from the range-aware counter",
  );
  assert.ok(
    app.includes("of ${tabCounts.all} movements"),
    "the result text must count the range total, not all time",
  );
});

// Stock rows link into the history: one click from a stock row
// opens the item's complete history on the Movement screen.
test("item history: Stock rows link to the item history", async () => {
  const { readFileSync } = await import("node:fs");
  const stock = readFileSync(
    new URL("../app/retail/stock/StockApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    stock.includes("/retail/stock/movement?product_id=${r.product_id}"),
    "each stock row must link its History to the movement screen",
  );
  assert.ok(stock.includes("History"), "the stock row link must be labeled History");
});
