// Unit tests for the retail catalog helpers (lib/retail-catalog.ts).
// Run: node --test lib/retail-catalog.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildProductPayload,
  emptyProductDraft,
  generateBarcode12,
  importableRows,
  parseRetailImportCsv,
  productToDraft,
  stockFromBatches,
  validateProductDraft,
  weightedAverageCostPaisa,
  type RetailProductRow,
} from "./retail-catalog.ts";

test("payload uses the API's camelCase spellings and rupee prices", () => {
  const payload = buildProductPayload({
    ...emptyProductDraft,
    sku: " PEP-500 ",
    name: "Pepsi 500ml",
    retailPrice: "80",
    wholesalePrice: "72.50",
    costPrice: "60",
    baseUnit: "piece",
    units: [
      { unitName: "Carton", factorToBase: "12", barcode: "111", retailPrice: "900", wholesalePrice: "" },
      { unitName: " ", factorToBase: "1", barcode: "", retailPrice: "", wholesalePrice: "" },
    ],
  });
  assert.equal(payload.sku, "PEP-500");
  assert.equal(payload.retailPrice, "80");
  assert.equal(payload.wholesalePrice, "72.50");
  assert.equal(payload.costPrice, "60");
  assert.equal(payload.photoUrl, null);
  assert.equal(payload.units.length, 1);
  assert.deepEqual(payload.units[0], {
    name: "Carton",
    factorToBase: 12,
    barcode: "111",
    retailPrice: "900",
  });
});

test("blank wholesale and cost are omitted (API defaults apply)", () => {
  const payload = buildProductPayload({
    ...emptyProductDraft,
    sku: "A-1",
    name: "Soap",
    retailPrice: "120",
  });
  assert.equal("wholesalePrice" in payload, false);
  assert.equal("costPrice" in payload, false);
});

test("validation requires sku, name and a valid retail price", () => {
  const errs = validateProductDraft(emptyProductDraft);
  assert.ok(errs.sku);
  assert.ok(errs.name);
  assert.ok(errs.retailPrice);
  assert.deepEqual(
    validateProductDraft({ ...emptyProductDraft, sku: "A", name: "B", retailPrice: "10.50" }),
    {},
  );
});

test("validation flags duplicate unit names and bad factors", () => {
  const errs = validateProductDraft({
    ...emptyProductDraft,
    sku: "A",
    name: "B",
    retailPrice: "10",
    units: [
      { unitName: "Pack", factorToBase: "6", barcode: "", retailPrice: "", wholesalePrice: "" },
      { unitName: "pack", factorToBase: "0", barcode: "", retailPrice: "", wholesalePrice: "" },
    ],
  });
  assert.ok(errs.units);
});

test("productToDraft round-trips paisa to rupee inputs", () => {
  const row: RetailProductRow = {
    id: "p1",
    sku: "PEP-500",
    barcode: null,
    name: "Pepsi 500ml",
    brand: "Pepsi",
    category: "Drinks",
    cost_paisa: 6000,
    retail_price_paisa: 8000,
    wholesale_price_paisa: 7250,
    base_unit: "piece",
    photo_url: null,
    is_active: true,
    units: [
      {
        id: "u1",
        product_id: "p1",
        unit_name: "Carton",
        factor_to_base: "12",
        barcode: null,
        retail_price_paisa: null,
        wholesale_price_paisa: 84000,
      },
    ],
  };
  const draft = productToDraft(row);
  assert.equal(draft.retailPrice, "80.00");
  // (Dec 2, one-price wholesale) No Wholesale Price field/pre-fill
  // in the form — one price per product/unit; the stored column
  // is not carried into the draft.
  assert.equal(draft.wholesalePrice, "");
  assert.equal(draft.units[0].factorToBase, "12");
  assert.equal(draft.units[0].retailPrice, "");
  assert.equal(draft.units[0].wholesalePrice, "");
});

test("Default Discount: productToDraft pre-fills from the row's scheme value", () => {
  const base: RetailProductRow = {
    id: "p1",
    sku: "PEP-500",
    barcode: null,
    name: "Pepsi 500ml",
    brand: null,
    category: null,
    cost_paisa: 6000,
    retail_price_paisa: 7000,
    wholesale_price_paisa: 7000,
    base_unit: "piece",
    photo_url: null,
    is_active: true,
    units: [],
  };
  const flat = productToDraft({ ...base, default_discount: { type: "flat_off", amount_paisa: 500 } });
  assert.equal(flat.defaultDiscountType, "flat");
  assert.equal(flat.defaultDiscountValue, "5.00");
  const pct = productToDraft({ ...base, default_discount: { type: "percent_off", percent: 12.5 } });
  assert.equal(pct.defaultDiscountType, "percent");
  assert.equal(pct.defaultDiscountValue, "12.5");
  const none = productToDraft({ ...base, default_discount: null });
  assert.equal(none.defaultDiscountValue, "");
});

test("Default Discount: payload carries scheme units, blank/zero clears", () => {
  const draft = { ...emptyProductDraft, sku: "A", name: "B", retailPrice: "70" };
  assert.deepEqual(
    buildProductPayload({ ...draft, defaultDiscountType: "flat", defaultDiscountValue: "5" }).defaultDiscount,
    { type: "flat_off", amountPaisa: 500 },
  );
  assert.deepEqual(
    buildProductPayload({ ...draft, defaultDiscountType: "percent", defaultDiscountValue: "10" }).defaultDiscount,
    { type: "percent_off", percent: 10 },
  );
  assert.equal(buildProductPayload({ ...draft, defaultDiscountValue: "" }).defaultDiscount, null);
  assert.equal(buildProductPayload({ ...draft, defaultDiscountValue: "0" }).defaultDiscount, null);
  assert.equal(
    buildProductPayload({ ...draft, defaultDiscountType: "percent", defaultDiscountValue: "0" }).defaultDiscount,
    null,
  );
});

test("Default Discount: validation mirrors the API", () => {
  const draft = { ...emptyProductDraft, sku: "A", name: "B", retailPrice: "70" };
  assert.equal(
    validateProductDraft({ ...draft, defaultDiscountType: "flat", defaultDiscountValue: "5.50" }).defaultDiscountValue,
    undefined,
  );
  assert.match(
    validateProductDraft({ ...draft, defaultDiscountType: "flat", defaultDiscountValue: "abc" }).defaultDiscountValue ?? "",
    /valid amount/,
  );
  assert.match(
    validateProductDraft({ ...draft, defaultDiscountType: "percent", defaultDiscountValue: "101" }).defaultDiscountValue ?? "",
    /between 0 and 100/,
  );
  assert.equal(
    validateProductDraft({ ...draft, defaultDiscountType: "percent", defaultDiscountValue: "" }).defaultDiscountValue,
    undefined,
  );
});

test("stockFromBatches sums qty_on_hand and is null without batches", () => {
  assert.equal(stockFromBatches(undefined), null);
  assert.equal(stockFromBatches(null), null);
  assert.equal(stockFromBatches([]), 0);
  assert.equal(
    stockFromBatches([
      { id: "b1", product_id: "p", batch_no: null, expiry_date: null, qty_on_hand: "10.5", cost_paisa: 0 },
      { id: "b2", product_id: "p", batch_no: null, expiry_date: null, qty_on_hand: "2", cost_paisa: 0 },
    ]),
    12.5,
  );
});

const HEADER =
  "sku,barcode,name,brand,category,cost_price,retail_price,wholesale_price,base_unit,unit_name,unit_factor,unit_barcode,unit_retail_price";

test("import preview parses rows and builds a pack unit", () => {
  const preview = parseRetailImportCsv(
    `${HEADER}\nPEP-500,896110,Pepsi 500ml,Pepsi,Drinks,60,80,72,piece,Carton,12,896120,900`,
    [],
  );
  assert.equal(preview.fatal, null);
  assert.equal(preview.rows.length, 1);
  assert.deepEqual(preview.rows[0].errors, []);
  assert.equal(preview.rows[0].draft.units[0].unitName, "Carton");
  assert.equal(importableRows(preview).length, 1);
});

test("import preview reports per-row errors in English", () => {
  const preview = parseRetailImportCsv(`${HEADER}\n,Missing SKU,,,,,abc`, []);
  assert.equal(preview.rows.length, 1);
  assert.ok(preview.rows[0].errors.length >= 2);
  assert.equal(importableRows(preview).length, 0);
});

test("import preview flags duplicates against the catalog and within the file", () => {
  const csv = [
    HEADER,
    "PEP-500,,Pepsi,Pepsi,Drinks,60,80,,piece",
    "NEW-1,896110,New Thing,,,,100,,piece",
    "NEW-1,,Copy,,,,100,,piece",
    "NEW-2,896110,Barcode Copy,,,,100,,piece",
  ].join("\n");
  const preview = parseRetailImportCsv(csv, [{ sku: "PEP-500", barcode: null }]);
  assert.match(preview.rows[0].duplicate ?? "", /already exists in the catalog/);
  assert.equal(preview.rows[1].duplicate, null);
  assert.match(preview.rows[2].duplicate ?? "", /repeats an earlier row/);
  assert.match(preview.rows[3].duplicate ?? "", /repeats an earlier row/);
  assert.deepEqual(importableRows(preview).map((r) => r.line), [3]);
});

test("import preview rejects a file without the required header", () => {
  const preview = parseRetailImportCsv("foo,bar\n1,2", []);
  assert.ok(preview.fatal);
  assert.equal(preview.rows.length, 0);
});

test("generateBarcode12 mints a 12-digit code with a non-zero first digit", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 100; i++) {
    const code = generateBarcode12();
    assert.match(code, /^[1-9][0-9]{11}$/);
    seen.add(code);
  }
  // 100 mints from a 9×10^11 space must not collide in practice.
  assert.equal(seen.size, 100);
});

test("low stock alert: blank means the shop default, a number pins the product", () => {
  const blank = buildProductPayload({
    ...emptyProductDraft,
    sku: "A-1",
    name: "Soap",
    retailPrice: "120",
  });
  assert.equal(blank.lowStockAlert, null);
  const pinned = buildProductPayload({
    ...emptyProductDraft,
    sku: "A-2",
    name: "Tea",
    retailPrice: "100",
    lowStockAlert: "3",
  });
  assert.equal(pinned.lowStockAlert, 3);
  const draft = productToDraft({
    id: "00000000-0000-0000-0000-000000000001",
    sku: "A-2",
    barcode: null,
    name: "Tea",
    brand: null,
    category: null,
    cost_paisa: 8000,
    retail_price_paisa: 10000,
    wholesale_price_paisa: 9000,
    base_unit: "piece",
    photo_url: null,
    is_active: true,
    low_stock_alert: 3,
    units: [],
  });
  assert.equal(draft.lowStockAlert, "3");
  const cleared = productToDraft({
    id: "00000000-0000-0000-0000-000000000002",
    sku: "A-3",
    barcode: null,
    name: "Rice",
    brand: null,
    category: null,
    cost_paisa: 0,
    retail_price_paisa: 10000,
    wholesale_price_paisa: 10000,
    base_unit: "kg",
    photo_url: null,
    is_active: true,
    low_stock_alert: null,
    units: [],
  });
  assert.equal(cleared.lowStockAlert, "");
});

test("low stock alert validation rejects non-whole or out-of-range values", () => {
  const base = { ...emptyProductDraft, sku: "A-1", name: "Soap", retailPrice: "120" };
  assert.equal(validateProductDraft({ ...base, lowStockAlert: "" }).lowStockAlert, undefined);
  assert.equal(validateProductDraft({ ...base, lowStockAlert: "0" }).lowStockAlert, undefined);
  assert.equal(validateProductDraft({ ...base, lowStockAlert: "5" }).lowStockAlert, undefined);
  assert.match(validateProductDraft({ ...base, lowStockAlert: "-1" }).lowStockAlert ?? "", /whole number/);
  assert.match(validateProductDraft({ ...base, lowStockAlert: "1.5" }).lowStockAlert ?? "", /whole number/);
  assert.match(validateProductDraft({ ...base, lowStockAlert: "100001" }).lowStockAlert ?? "", /whole number/);
  assert.match(validateProductDraft({ ...base, lowStockAlert: "abc" }).lowStockAlert ?? "", /whole number/);
});

// Shelf life (167, Phase 1) — the form field the API already
// accepted: blank = no auto-expiry, 1–365 days pins the product.
test("shelf life rides the payload and validates 1–365 days", () => {
  const blank = buildProductPayload({ ...emptyProductDraft, sku: "A", name: "B", retailPrice: "10" });
  assert.equal(blank.shelfLifeDays, null);
  const pinned = buildProductPayload({ ...emptyProductDraft, sku: "A", name: "B", retailPrice: "10", shelfLifeDays: "7" });
  assert.equal(pinned.shelfLifeDays, 7);
  const base = { ...emptyProductDraft, sku: "A", name: "B", retailPrice: "10" };
  assert.equal(validateProductDraft({ ...base, shelfLifeDays: "" }).shelfLifeDays, undefined);
  assert.equal(validateProductDraft({ ...base, shelfLifeDays: "1" }).shelfLifeDays, undefined);
  assert.equal(validateProductDraft({ ...base, shelfLifeDays: "365" }).shelfLifeDays, undefined);
  assert.match(validateProductDraft({ ...base, shelfLifeDays: "0" }).shelfLifeDays ?? "", /whole number/);
  assert.match(validateProductDraft({ ...base, shelfLifeDays: "366" }).shelfLifeDays ?? "", /whole number/);
  assert.match(validateProductDraft({ ...base, shelfLifeDays: "1.5" }).shelfLifeDays ?? "", /whole number/);
  assert.match(validateProductDraft({ ...base, shelfLifeDays: "abc" }).shelfLifeDays ?? "", /whole number/);
});

test("productToDraft carries the shelf life from the row", () => {
  const row = {
    id: "p1", sku: "A", barcode: null, name: "Milk Bread", brand: null,
    category: null, department_id: null, is_sellable: true, cost_paisa: 100,
    retail_price_paisa: 150, wholesale_price_paisa: 140, base_unit: "piece",
    photo_url: null, is_active: true, low_stock_alert: null,
    shelf_life_days: 3, units: [],
  } satisfies RetailProductRow;
  assert.equal(productToDraft(row).shelfLifeDays, "3");
  assert.equal(productToDraft({ ...row, shelf_life_days: null }).shelfLifeDays, "");
});

// Candela C2 (170): the new draft fields round-trip, validate and
// build the API payload.
test("C2 draft: new fields round-trip through productToDraft and the payload", () => {
  const row = {
    id: "p1",
    sku: "TEA-001",
    barcode: null,
    name: "Tea",
    brand: null,
    category: "Drinks",
    cost_paisa: 10000,
    retail_price_paisa: 14500,
    wholesale_price_paisa: 13000,
    base_unit: "piece",
    photo_url: null,
    is_active: true,
    line_item_id: "11111111-2222-3333-4444-555555555555",
    subcategory_id: null,
    product_group_id: null,
    supplier_id: "22222222-3333-4444-5555-666666666666",
    supplier_name: "Al Kareem Traders",
    tax_code: "GST-STD",
    purchase_tax_percent: "2.500",
    purchase_tax_basis: "purchase",
    sales_tax_mode: "percent",
    sales_tax_percent: "5",
    sales_tax_value_paisa: null,
    optimal_stock: 20,
    maximum_stock: 50,
    technical_detail: "900g box",
    internal_comments: "Front shelf only",
    price_effective_date: "2026-11-01T00:00:00.000Z",
    product_type: "assembly",
    age_group: "Adult",
    packaging_type: "Box",
    cal_season: "Winter",
    product_gender: "Unisex",
    quality: "Premium",
    life_type: "Long life",
    acquire_type: "Purchase",
    purchase_type: "Local",
    additional_attribute: "Halal",
    not_for_discount: true,
    allow_price_change: false,
    allow_below_cost_sale: false,
    no_barcode_print: true,
    floating_price: false,
    user_price: false,
    average_cost_paisa: 11500,
    units: [],
  } satisfies RetailProductRow;
  const draft = productToDraft(row);
  assert.equal(draft.lineItemId, "11111111-2222-3333-4444-555555555555");
  assert.equal(draft.supplierId, "22222222-3333-4444-5555-666666666666");
  assert.equal(draft.purchaseTaxPercent, "2.5");
  assert.equal(draft.purchaseTaxBasis, "purchase");
  assert.equal(draft.salesTaxMode, "percent");
  assert.equal(draft.salesTaxPercent, "5");
  assert.equal(draft.optimalStock, "20");
  assert.equal(draft.maximumStock, "50");
  assert.equal(draft.priceEffectiveDate, "2026-11-01");
  assert.equal(draft.productType, "assembly");
  assert.equal(draft.notForDiscount, true);
  assert.equal(draft.allowPriceChange, false);
  assert.equal(draft.userPrice, false);
  const payload = buildProductPayload(draft);
  assert.equal(payload.lineItemId, "11111111-2222-3333-4444-555555555555");
  assert.equal(payload.purchaseTaxPercent, 2.5);
  assert.equal(payload.salesTaxMode, "percent");
  assert.equal(payload.salesTaxPercent, 5);
  assert.equal(payload.optimalStock, 20);
  assert.equal(payload.notForDiscount, true);
});

test("C2 draft: empty draft sends nulls and safe flag defaults", () => {
  const payload = buildProductPayload({ ...emptyProductDraft, sku: "A", name: "B", retailPrice: "10" });
  assert.equal(payload.lineItemId, null);
  assert.equal(payload.supplierId, null);
  assert.equal(payload.salesTaxMode, "inherit");
  assert.equal(payload.salesTaxPercent, null);
  assert.equal(payload.salesTaxValuePaisa, null);
  assert.equal(payload.productType, "basic");
  assert.equal(payload.notForDiscount, false);
  assert.equal(payload.allowPriceChange, true);
  assert.equal(payload.allowBelowCostSale, true);
  assert.equal(payload.userPrice, true);
});

test("C2 validation: sales-tax mode needs its value; optimal cannot exceed maximum; bad price date", () => {
  const base = { ...emptyProductDraft, sku: "A", name: "B", retailPrice: "10" };
  assert.match(
    validateProductDraft({ ...base, salesTaxMode: "percent" }).salesTaxPercent ?? "",
    /needs a rate/,
  );
  assert.match(
    validateProductDraft({ ...base, salesTaxMode: "value" }).salesTaxValue ?? "",
    /needs an amount/,
  );
  assert.equal(
    validateProductDraft({ ...base, salesTaxMode: "percent", salesTaxPercent: "5" }).salesTaxPercent,
    undefined,
  );
  assert.match(
    validateProductDraft({ ...base, optimalStock: "60", maximumStock: "50" }).optimalStock ?? "",
    /cannot be above maximum/,
  );
  assert.match(
    validateProductDraft({ ...base, priceEffectiveDate: "2026-02-30" }).priceEffectiveDate ?? "",
    /real date/,
  );
  assert.equal(
    validateProductDraft({ ...base, priceEffectiveDate: "2026-11-01" }).priceEffectiveDate,
    undefined,
  );
});

test("weightedAverageCostPaisa: qty-weighted, null with no stock", () => {
  assert.equal(
    weightedAverageCostPaisa([
      { id: "b1", product_id: "p1", batch_no: "B1", expiry_date: null, qty_on_hand: "10", cost_paisa: 10000 },
      { id: "b2", product_id: "p1", batch_no: "B2", expiry_date: null, qty_on_hand: "30", cost_paisa: 12000 },
    ]),
    11500,
  );
  assert.equal(weightedAverageCostPaisa([]), null);
  assert.equal(weightedAverageCostPaisa(undefined), null);
});

// --- Creation Date (181, Candela combined) ---------------------------
// Candela's Product Definition shows Creation Date. The products API
// (fetchProductDetail) has always selected created_at — the type and
// the screens now surface it: a column on the All Products List and
// a row on the Product Definition detail panel.
import { readFileSync } from "node:fs";

test("Creation Date: the row type carries created_at and both screens show it", () => {
  const catalog = readFileSync(new URL("./retail-catalog.ts", import.meta.url), "utf8");
  assert.ok(
    catalog.includes("created_at?: string | null;"),
    "RetailProductRow must carry created_at (the API already returns it)",
  );
  const screen = readFileSync(
    new URL("../app/retail/products/ProductsCatalog.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    screen.includes("<th className={thCls}>Creation Date</th>"),
    "the All Products List must have a Creation Date column",
  );
  assert.ok(
    screen.includes('label="Creation Date"'),
    "the Product Definition detail must show a Creation Date row",
  );
  assert.ok(
    screen.includes("p.created_at ? p.created_at.slice(0, 10) : "),
    "the list must render the date (YYYY-MM-DD) or a dash when absent",
  );
});
