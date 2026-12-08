// Unit tests for the retail product payload validation
// (lib/retail-product-payload.ts, 036) and for the gate the catalog
// routes rely on: requireFeature("retail_catalog") resolves through
// lib/features.ts, whose single-key check is gateFeatureKey with the
// tenant's business type applied FIRST (035).
// Run: node --test lib/retail-product-payload.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PRICE_PAISA,
  parseFactorToBase,
  parseProductBody,
} from "./retail-product-payload.ts";
import { gateFeatureKey } from "./business-type.ts";

const BASE = { sku: "TEA-001", name: "Tea 900g", retailPrice: "1450" };

function ok(body: Record<string, unknown>) {
  const parsed = parseProductBody(body);
  assert.ok(!("error" in parsed), JSON.stringify(parsed));
  return parsed;
}
function err(body: Record<string, unknown>): string {
  const parsed = parseProductBody(body);
  assert.ok("error" in parsed, "expected a validation error");
  return parsed.error;
}

test("a minimal product parses with defaults", () => {
  const p = ok({ ...BASE });
  assert.equal(p.sku, "TEA-001");
  assert.equal(p.retail_price_paisa, 145000);
  // Wholesale defaults to retail; cost defaults to 0.
  assert.equal(p.wholesale_price_paisa, 145000);
  assert.equal(p.cost_paisa, 0);
  assert.equal(p.base_unit, "piece");
  assert.equal(p.is_active, true);
  assert.equal(p.barcode, null);
  assert.equal(p.units, undefined);
});

test("SKU and name are required", () => {
  assert.match(err({ name: "Tea", retailPrice: 100 }), /SKU is required/);
  assert.match(err({ sku: "  ", name: "Tea", retailPrice: 100 }), /SKU/);
  assert.match(err({ sku: "T-1", retailPrice: 100 }), /name is required/i);
});

test("retail price is required and must be a valid non-negative amount", () => {
  assert.match(err({ sku: "T-1", name: "Tea" }), /Retail price is required/);
  assert.match(
    err({ sku: "T-1", name: "Tea", retailPrice: -5 }),
    /Retail price/,
  );
  assert.match(
    err({ sku: "T-1", name: "Tea", retailPricePaisa: 10.5 }),
    /Retail price/,
  );
  assert.match(
    err({ sku: "T-1", name: "Tea", retailPricePaisa: MAX_PRICE_PAISA + 1 }),
    /Retail price/,
  );
  // Zero is a valid price (a free item is the shop's own decision).
  assert.equal(ok({ sku: "T-1", name: "Tea", retailPricePaisa: 0 }).retail_price_paisa, 0);
});

test("a price may be given in rupees or paisa, never both", () => {
  assert.match(
    err({ ...BASE, retailPrice: 10, retailPricePaisa: 1000 }),
    /not both/,
  );
  const p = ok({ sku: "T-1", name: "Tea", retailPricePaisa: 25050 });
  assert.equal(p.retail_price_paisa, 25050);
});

test("cost and wholesale accept their own rupees/paisa spellings", () => {
  const p = ok({
    ...BASE,
    costPrice: "1200.50",
    wholesalePricePaisa: 130000,
  });
  assert.equal(p.cost_paisa, 120050);
  assert.equal(p.wholesale_price_paisa, 130000);
});

test("units parse with factors, barcodes and price overrides", () => {
  const p = ok({
    ...BASE,
    units: [
      { name: "Piece", factorToBase: 1 },
      {
        name: "Carton",
        factorToBase: 12,
        barcode: "8901234",
        retailPricePaisa: 1_700_000,
      },
    ],
  });
  assert.equal(p.units?.length, 2);
  assert.equal(p.units?.[1].factor_to_base, 12);
  assert.equal(p.units?.[1].barcode, "8901234");
  assert.equal(p.units?.[1].retail_price_paisa, 1_700_000);
  // No override given for the piece unit: inherit (null).
  assert.equal(p.units?.[0].retail_price_paisa, null);
});

test("unit factors must be greater than 0", () => {
  assert.equal(parseFactorToBase(12), 12);
  assert.equal(parseFactorToBase(0.5), 0.5);
  assert.equal(parseFactorToBase(0), null);
  assert.equal(parseFactorToBase(-3), null);
  assert.equal(parseFactorToBase("12"), null);
  assert.equal(parseFactorToBase(1.23456), null); // beyond numeric(14,4)
  assert.match(
    err({ ...BASE, units: [{ name: "Carton", factorToBase: 0 }] }),
    /factorToBase/,
  );
});

test("duplicate unit names or barcodes in one payload are rejected", () => {
  assert.match(
    err({
      ...BASE,
      units: [
        { name: "Pack", factorToBase: 6 },
        { name: "pack", factorToBase: 6 },
      ],
    }),
    /Duplicate unit name/,
  );
  assert.match(
    err({
      ...BASE,
      units: [
        { name: "Pack", factorToBase: 6, barcode: "111" },
        { name: "Carton", factorToBase: 12, barcode: "111" },
      ],
    }),
    /Duplicate unit barcode/,
  );
});

test("malformed optional fields are errors, not silent defaults", () => {
  assert.match(err({ ...BASE, brand: 42 }), /brand must be a string/);
  assert.match(err({ ...BASE, isActive: "yes" }), /isActive must be a boolean/);
  assert.match(err({ ...BASE, units: "carton" }), /units must be an array/);
});

test("the catalog gate: business type decides before feature rows", () => {
  // Exactly the check requireFeature("retail_catalog") performs.
  // A restaurant is denied even when its stored row says ON...
  assert.equal(gateFeatureKey("retail_catalog", true, "restaurant"), false);
  // ...a retail tenant is allowed when its row is on or absent (the
  // features layer passes stored=true for an absent row)...
  assert.equal(gateFeatureKey("retail_catalog", true, "retail"), true);
  // ...and denied when the platform has switched the module off.
  assert.equal(gateFeatureKey("retail_catalog", false, "retail"), false);
});

// ---- Phase B/D1 (155/156): department_id + is_sellable -----------

test("a product parses with no department (General) and sellable by default", () => {
  const p = ok({ ...BASE });
  assert.equal(p.department_id, null);
  assert.equal(p.is_sellable, true);
});

test("a product parses with a department id and sellable false (raw material)", () => {
  const deptId = "11111111-1111-1111-1111-111111111111";
  const p = ok({ ...BASE, departmentId: deptId, isSellable: false });
  assert.equal(p.department_id, deptId);
  assert.equal(p.is_sellable, false);
  // snake_case keys from a raw body work too.
  const p2 = ok({ ...BASE, department_id: deptId, is_sellable: false });
  assert.equal(p2.department_id, deptId);
  assert.equal(p2.is_sellable, false);
});

test("an empty departmentId means General, not an error", () => {
  const p = ok({ ...BASE, departmentId: "" });
  assert.equal(p.department_id, null);
  const p2 = ok({ ...BASE, departmentId: null });
  assert.equal(p2.department_id, null);
});

test("a malformed departmentId or isSellable is an error, not a silent default", () => {
  assert.match(err({ ...BASE, departmentId: "not-a-uuid" }), /departmentId must be a valid id/);
  assert.match(err({ ...BASE, departmentId: 42 }), /departmentId must be a valid id/);
  assert.match(err({ ...BASE, isSellable: "yes" }), /isSellable must be a boolean/);
  assert.match(err({ ...BASE, isSellable: 1 }), /isSellable must be a boolean/);
});

// D6: shelfLifeDays was silently dropped before the payload fix, so
// finished products were born with no shelf life and production
// batches never auto-expired.
test("shelfLifeDays parses (whole days 1-365), absent means null (tenant default)", () => {
  assert.equal(ok({ ...BASE }).shelf_life_days, null);
  assert.equal(ok({ ...BASE, shelfLifeDays: 3 }).shelf_life_days, 3);
  assert.equal(ok({ ...BASE, shelf_life_days: 365 }).shelf_life_days, 365);
  assert.equal(ok({ ...BASE, shelfLifeDays: null }).shelf_life_days, null);
  assert.match(err({ ...BASE, shelfLifeDays: 0 }), /shelfLifeDays must be a whole number/);
  assert.match(err({ ...BASE, shelfLifeDays: 366 }), /shelfLifeDays must be a whole number/);
  assert.match(err({ ...BASE, shelfLifeDays: 1.5 }), /shelfLifeDays must be a whole number/);
  assert.match(err({ ...BASE, shelfLifeDays: "3" }), /shelfLifeDays must be a whole number/);
});

test("the departments gate: ON for department_store, bakery and retail, OFF for restaurant and desi (D2 correction, spec §7 Q8; retail added Dec 7, 2026, owner: department-wise reports)", () => {
  // Exactly the check requireFeature("departments") performs.
  // A department store is allowed when its row is on or absent...
  assert.equal(gateFeatureKey("departments", true, "department_store"), true);
  // ...and so is a bakery (D2 corrects the D1 gate row: the
  // owner's locked decision is that a bakery also uses
  // departments — Bread / Cakes / Rusk / Biscuits)...
  assert.equal(gateFeatureKey("departments", true, "bakery"), true);
  // ...and so is plain retail (Dec 7, 2026: a single-shop cash &
  // carry also uses departments — its reports group by department,
  // Nimbus parity; Dec 8, 2026 extends the same pass-through to
  // the chain key for retail)...
  assert.equal(gateFeatureKey("departments", true, "retail"), true);
  // ...and every other family is denied.
  assert.equal(gateFeatureKey("departments", true, "restaurant"), false);
  assert.equal(gateFeatureKey("departments", true, "desi_restaurant"), false);
  // ...and a department store is denied when the platform has
  // switched the module off.
  assert.equal(gateFeatureKey("departments", false, "department_store"), false);
  // multi_branch follows the same single-family rule — and stays
  // OFF for the single-shop bakery. (Dec 8, 2026 supersedes the
  // retail half: the branch order lets multi_branch through for
  // retail — Cash & Carry runs Branch 1 / Branch 2.)
  assert.equal(gateFeatureKey("multi_branch", true, "department_store"), true);
  assert.equal(gateFeatureKey("multi_branch", true, "bakery"), false);
  assert.equal(gateFeatureKey("multi_branch", true, "retail"), true);
});

test("lowStockAlert parses a number, null clears, absent keeps", () => {
  assert.equal(ok({ ...BASE, lowStockAlert: 3 }).low_stock_alert, 3);
  assert.equal(ok({ ...BASE, lowStockAlert: 0 }).low_stock_alert, 0);
  assert.equal(ok({ ...BASE, lowStockAlert: null }).low_stock_alert, null);
  assert.equal(ok({ ...BASE }).low_stock_alert, undefined);
  assert.match(err({ ...BASE, lowStockAlert: -1 }), /whole number/);
  assert.match(err({ ...BASE, lowStockAlert: 1.5 }), /whole number/);
  assert.match(err({ ...BASE, lowStockAlert: 100001 }), /whole number/);
  assert.match(err({ ...BASE, lowStockAlert: "5" }), /whole number/);});

// Candela C2 (170): the new product-master fields parse with safe
// defaults, and malformed values are 400s, never silent clears.
test("C2 defaults: flags keep today's behaviour when absent", () => {
  const p = ok({ ...BASE });
  assert.equal(p.not_for_discount, false);
  assert.equal(p.allow_price_change, true);
  assert.equal(p.allow_below_cost_sale, true);
  assert.equal(p.no_barcode_print, false);
  assert.equal(p.floating_price, false);
  assert.equal(p.user_price, true);
  assert.equal(p.sales_tax_mode, "inherit");
  assert.equal(p.product_type, "basic");
  assert.equal(p.line_item_id, null);
  assert.equal(p.supplier_id, null);
  assert.equal(p.optimal_stock, null);
  assert.equal(p.maximum_stock, null);
  assert.equal(p.price_effective_date, null);
});

test("C2 fields: hierarchy links, supplier, tax, stock, notes, flags all parse", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const p = ok({
    ...BASE,
    lineItemId: id,
    subcategoryId: id,
    productGroupId: id,
    supplierId: id,
    taxCode: "GST-STD",
    purchaseTaxPercent: 2.5,
    purchaseTaxBasis: "purchase",
    salesTaxMode: "percent",
    salesTaxPercent: 5,
    optimalStock: 20,
    maximumStock: 50,
    technicalDetail: "Packed in 900g boxes",
    internalComments: "Do not put on the front shelf",
    priceEffectiveDate: "2026-11-01",
    productType: "assembly",
    ageGroup: "Adult",
    packagingType: "Box",
    calSeason: "Winter",
    productGender: "Unisex",
    quality: "Premium",
    lifeType: "Long life",
    acquireType: "Purchase",
    purchaseType: "Local",
    additionalAttribute: "Halal certified",
    notForDiscount: true,
    allowPriceChange: false,
    allowBelowCostSale: false,
    noBarcodePrint: true,
    floatingPrice: true,
    userPrice: false,
  });
  assert.equal(p.line_item_id, id);
  assert.equal(p.supplier_id, id);
  assert.equal(p.tax_code, "GST-STD");
  assert.equal(p.purchase_tax_percent, 2.5);
  assert.equal(p.purchase_tax_basis, "purchase");
  assert.equal(p.sales_tax_mode, "percent");
  assert.equal(p.sales_tax_percent, 5);
  assert.equal(p.optimal_stock, 20);
  assert.equal(p.maximum_stock, 50);
  assert.equal(p.price_effective_date, "2026-11-01");
  assert.equal(p.product_type, "assembly");
  assert.equal(p.not_for_discount, true);
  assert.equal(p.allow_price_change, false);
  assert.equal(p.floating_price, true);
  assert.equal(p.user_price, false);
});

test("C2 validation: malformed ids, tax modes, dates and stock levels are errors", () => {
  assert.match(err({ ...BASE, lineItemId: "not-a-uuid" }), /valid id/);
  assert.match(err({ ...BASE, supplierId: 42 }), /valid id/);
  assert.match(err({ ...BASE, purchaseTaxBasis: "wholesale" }), /retail.*purchase/);
  assert.match(err({ ...BASE, purchaseTaxPercent: 101 }), /between 0 and 100/);
  assert.match(err({ ...BASE, salesTaxMode: "zero" }), /inherit.*percent.*value.*exempt/);
  assert.match(err({ ...BASE, salesTaxMode: "percent" }), /salesTaxPercent is required/);
  assert.match(err({ ...BASE, salesTaxMode: "value" }), /salesTaxValuePaisa is required/);
  assert.match(err({ ...BASE, salesTaxMode: "value", salesTaxValuePaisa: -1 }), /valid non-negative amount/);
  assert.match(err({ ...BASE, priceEffectiveDate: "2026-13-01" }), /real calendar date/);
  assert.match(err({ ...BASE, priceEffectiveDate: "01/11/2026" }), /YYYY-MM-DD/);
  assert.match(err({ ...BASE, optimalStock: 60, maximumStock: 50 }), /cannot be above maximumStock/);
  assert.match(err({ ...BASE, optimalStock: -1 }), /whole number/);
  assert.match(err({ ...BASE, productType: "bundle" }), /basic.*assembly/);
  assert.match(err({ ...BASE, notForDiscount: "yes" }), /must be a boolean/);
});

test("defaultDiscount: absent = undefined (scheme untouched), null/zero = clear", () => {
  assert.equal(ok({ ...BASE }).default_discount, undefined);
  assert.equal(ok({ ...BASE, defaultDiscount: null }).default_discount, null);
  assert.equal(
    ok({ ...BASE, defaultDiscount: { type: "flat_off", amountPaisa: 0 } }).default_discount,
    null,
  );
  assert.equal(
    ok({ ...BASE, defaultDiscount: { type: "percent_off", percent: 0 } }).default_discount,
    null,
  );
});

test("defaultDiscount: flat and percent values parse", () => {
  assert.deepEqual(
    ok({ ...BASE, defaultDiscount: { type: "flat_off", amountPaisa: 500 } }).default_discount,
    { type: "flat_off", amount_paisa: 500 },
  );
  assert.deepEqual(
    ok({ ...BASE, defaultDiscount: { type: "percent_off", percent: 12.5 } }).default_discount,
    { type: "percent_off", percent: 12.5 },
  );
});

test("defaultDiscount: malformed values are refused", () => {
  assert.match(err({ ...BASE, defaultDiscount: "5" }), /object or null/);
  assert.match(
    err({ ...BASE, defaultDiscount: { type: "buy_x_get_y", amountPaisa: 5 } }),
    /flat_off.*percent_off/,
  );
  assert.match(
    err({ ...BASE, defaultDiscount: { type: "flat_off", amountPaisa: -5 } }),
    /valid non-negative amount/,
  );
  assert.match(
    err({ ...BASE, defaultDiscount: { type: "flat_off", amountPaisa: 5.5 } }),
    /valid non-negative amount/,
  );
  assert.match(
    err({ ...BASE, defaultDiscount: { type: "percent_off", percent: 101 } }),
    /between 0 and 100/,
  );
  assert.match(
    err({ ...BASE, defaultDiscount: { type: "percent_off", percent: 1.2345 } }),
    /between 0 and 100/,
  );
});
