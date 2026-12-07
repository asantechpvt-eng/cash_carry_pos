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
  });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.supplier_name, "Metro");
  assert.equal(parsed.supplier_id, null);
  // (172, Candela C4) Items now also carry the optional discount /
  // purchase-tax % and comment — null when not given.
  assert.deepEqual(parsed.items, [
    {
      product_id: P1,
      qty: 12,
      cost_paisa: 25050,
      batch_no: "B1",
      expiry_date: "2030-01-31",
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
  const blank = parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "" }] }, today);
  assert.ok(!("error" in blank));
  if (!("error" in blank)) assert.equal(blank.items[0].expiry_date, null);
  // Past expiry.
  const past = parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "2026-11-08" }] }, today);
  assert.ok("error" in past);
  if ("error" in past) assert.match(past.error, /today or later/);
  // Today is fine; tomorrow is fine; malformed is not.
  assert.ok(!("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "2026-11-09" }] }, today)));
  assert.ok(!("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "2026-11-10" }] }, today)));
  assert.ok("error" in parseGrnBody({ supplierName: "X", items: [{ productId: P1, qty: 1, expiryDate: "09-11-2026" }] }, today));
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

test("GRN totals round qty x cost to integer paisa", () => {
  assert.equal(grnLineTotalPaisa({ qty: 2.5, cost_paisa: 333 }), 833); // 832.5 -> 833
  assert.equal(grnTotalPaisa([{ qty: 2, cost_paisa: 100 }, { qty: 1, cost_paisa: 50 }]), 250);
});

test("batchKeyOf defaults a missing batch to NO-BATCH and trims", () => {
  assert.equal(batchKeyOf({ product_id: P1, batch_no: null, expiry_date: null }).batch_no, NO_BATCH);
  assert.equal(batchKeyOf({ product_id: P1, batch_no: "  B9 ", expiry_date: null }).batch_no, "B9");
});

test("planBatchMerges merges same product+batch+expiry and sums qty, weighted-average cost (DoE money A)", () => {
  const plans = planBatchMerges([
    { product_id: P1, qty: 5, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-01-01" },
    { product_id: P1, qty: 7, cost_paisa: 120, batch_no: "B1", expiry_date: "2027-01-01" },
    { product_id: P1, qty: 3, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-06-01" },
    { product_id: P1, qty: 2, cost_paisa: 100, batch_no: "B2", expiry_date: "2027-01-01" },
    { product_id: P2, qty: 4, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-01-01" },
    { product_id: P2, qty: 1.5, cost_paisa: 100, batch_no: null, expiry_date: null },
    { product_id: P2, qty: 2.25, cost_paisa: 100, batch_no: "", expiry_date: null },
  ]);
  assert.equal(plans.length, 5);
  const merged = plans.find((p) => p.product_id === P1 && p.batch_no === "B1" && p.expiry_date === "2027-01-01");
  assert.equal(merged?.qty, 12);
  // (5×100 + 7×120) / 12 = 111.67 → 112 — NOT the latest cost 120.
  assert.equal(merged?.cost_paisa, 112);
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
    { product_id: P1, qty: 1, cost_paisa: 100, batch_no: "B1", expiry_date: "2027-01-01" },
    { product_id: P1, qty: 1, cost_paisa: 101, batch_no: "B1", expiry_date: "2027-01-01" },
    { product_id: P1, qty: 1, cost_paisa: 102, batch_no: "B1", expiry_date: "2027-01-01" },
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

// (Dec 8, owner order — Movement History screenshot: "idr stock m
// back jny ka option e ni h") The PageHeader back arrow on the
// banner is a bare "←" with no text, so the owner could not see
// any way back to Stock. The Movement screen carries its own
// clear labeled "← Stock" link instead.
test("movement screen: clear labeled back link to Stock, no bare PageHeader arrow", async () => {
  const { readFileSync } = await import("node:fs");
  const movementApp = readFileSync(
    new URL(
      "../app/retail/stock/movement/MovementApp.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(
    movementApp.includes('href="/retail/stock"') &&
      movementApp.includes("← Stock"),
    "the Movement screen must carry a labeled ← Stock link to /retail/stock",
  );
  assert.ok(
    !movementApp.includes('back={{ href: "/retail/stock"'),
    "the bare PageHeader back arrow must be gone from the Movement screen",
  );
});
