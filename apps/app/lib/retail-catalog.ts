// Retail catalog — client-side types and pure helpers for the
// /retail/products screens (Retail POS C1, catalog UI step).
// Client-safe (no server imports): the catalog screen, the import
// preview and the node tests all share this one module.
//
// API contract (036, read from the API worktree — this branch does
// not contain the routes; fetch calls are runtime strings):
//   GET    /api/retail/products      -> { products: ProductRow[] }
//          each product row carries its units (detail shape).
//   POST   /api/retail/products      -> 201 { product }
//   GET    /api/retail/products/[id] -> { product, batches }
//   PUT    /api/retail/products/[id] -> { product }
//   DELETE /api/retail/products/[id] -> { ok: true } (deactivate)
// Product/unit/batch ROWS come back in the database's snake_case
// columns (prices as integer paisa numbers). Request BODIES are the
// camelCase spellings lib/retail-product-payload.ts parses: prices
// may be rupees strings (`retailPrice`) or paisa integers, units are
// `{ name, factorToBase, barcode, retailPrice, wholesalePrice }`.
// Every write in the UI goes through buildProductPayload below, so
// the spelling lives in exactly one place.

import { parseCsv } from "./csv.ts";
import { rupeesToPaisa } from "./money.ts";

export interface RetailUnitRow {
  id: string;
  product_id: string;
  unit_name: string;
  /** numeric(14,4) — pg serves it as a string. */
  factor_to_base: string;
  barcode: string | null;
  retail_price_paisa: number | null;
  wholesale_price_paisa: number | null;
}

export interface RetailProductRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string | null;
  /** (155) Department link — null = General. */
  department_id: string | null;
  /** (156) Raw materials carry is_sellable = false. */
  is_sellable: boolean;
  cost_paisa: number;
  retail_price_paisa: number;
  wholesale_price_paisa: number;
  base_unit: string;
  photo_url: string | null;
  is_active: boolean;
  /** Per-product low-stock alert (migration 144); null/absent = the
   *  tenant default. Optional so older constructed rows still type. */
  low_stock_alert?: number | null;
  /** Shelf life in days (migration 156); null/absent = no
   *  auto-expiry for this product — finished goods produced in the
   *  karkhana expire after this many days, and GRN batches use it
   *  as the default expiry hint. Optional like low_stock_alert. */
  shelf_life_days?: number | null;
  // ---- Candela C2 (170) — all optional, same as low_stock_alert,
  // so older constructed rows still type; the API always returns
  // them. Numeric percents arrive as pg numeric strings.
  line_item_id?: string | null;
  subcategory_id?: string | null;
  product_group_id?: string | null;
  supplier_id?: string | null;
  supplier_name?: string | null;
  tax_code?: string | null;
  purchase_tax_percent?: number | string | null;
  purchase_tax_basis?: "retail" | "purchase" | null;
  sales_tax_mode?: string | null;
  sales_tax_percent?: number | string | null;
  sales_tax_value_paisa?: number | null;
  optimal_stock?: number | null;
  maximum_stock?: number | null;
  technical_detail?: string | null;
  internal_comments?: string | null;
  price_effective_date?: string | null;
  product_type?: string | null;
  age_group?: string | null;
  packaging_type?: string | null;
  cal_season?: string | null;
  product_gender?: string | null;
  quality?: string | null;
  life_type?: string | null;
  acquire_type?: string | null;
  purchase_type?: string | null;
  additional_attribute?: string | null;
  not_for_discount?: boolean;
  allow_price_change?: boolean;
  allow_below_cost_sale?: boolean;
  no_barcode_print?: boolean;
  floating_price?: boolean;
  user_price?: boolean;
  /** Qty-weighted batch cost (170, #28) — null when no stock. */
  average_cost_paisa?: number | null;
  /** (181, Candela combined) Creation Date — the products API
   *  (fetchProductDetail) has always selected created_at; the list
   *  and detail screens now show it, per Candela's Product
   *  Definition. Optional so older constructed rows still type. */
  created_at?: string | null;
  units: RetailUnitRow[];
  /** (171, Candela C3) Alternate barcodes of this product. */
  alt_barcodes?: { id: string; barcode: string; label: string | null }[];
  /** (Dec 2) The product's standing Default Discount — the API
   *  resolves it from the product's discount scheme (the dedicated
   *  one, or a Promotion-page flat/percent scheme for the
   *  product). Null/absent = none (or its scheme is inactive). */
  default_discount?:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  /** Optional — only present if a future list payload adds it. The
   *  catalog screen derives stock from this field when present and
   *  shows NO stock badge at all when it is absent (never invents a
   *  figure); the detail endpoint's batches are the other source. */
  batches?: RetailBatchRow[];
}

export interface RetailBatchRow {
  id: string;
  product_id: string;
  batch_no: string | null;
  expiry_date: string | null;
  /** numeric — pg serves it as a string. */
  qty_on_hand: string;
  cost_paisa: number;
}

/** Total stock on hand from a batches list (detail endpoint), or
 *  null when there is no batches data to derive it from. */
export function stockFromBatches(
  batches: RetailBatchRow[] | undefined | null,
): number | null {
  if (!batches) return null;
  let total = 0;
  for (const b of batches) {
    const q = Number(b.qty_on_hand);
    if (Number.isFinite(q)) total += q;
  }
  return total;
}

/** (170, Candela C2 #28) Average cost — the qty-weighted batch
 *  cost, rounded to the nearest paisa. NULL when there is no stock
 *  on hand. Same rule as the detail query's SQL aggregate; the
 *  detail panel uses the row's average_cost_paisa when present and
 *  this helper when only batches are at hand. */
export function weightedAverageCostPaisa(
  batches: RetailBatchRow[] | undefined | null,
): number | null {
  if (!batches) return null;
  let qtyTotal = 0;
  let costTotal = 0;
  for (const b of batches) {
    const q = Number(b.qty_on_hand);
    if (!Number.isFinite(q) || q <= 0) continue;
    if (!Number.isFinite(b.cost_paisa)) continue;
    qtyTotal += q;
    costTotal += q * b.cost_paisa;
  }
  if (qtyTotal <= 0) return null;
  return Math.round(costTotal / qtyTotal);
}

// ---------------------------------------------------------------------------
// Product draft — the form's working state. Money fields are rupee
// strings, exactly like the restaurant menu item form.
// ---------------------------------------------------------------------------

export interface RetailUnitDraft {
  unitName: string;
  factorToBase: string;
  barcode: string;
  retailPrice: string; // rupees; blank = inherit the product price
  wholesalePrice: string; // rupees; blank = inherit the product price
}

export interface RetailProductDraft {
  sku: string;
  barcode: string;
  name: string;
  brand: string;
  category: string;
  /** (155) Department id — "" = General. */
  departmentId: string;
  /** (156) False = raw material (never on the counter). */
  isSellable: boolean;
  costPrice: string; // rupees; blank = 0
  retailPrice: string; // rupees; required
  wholesalePrice: string; // rupees; blank = same as retail
  baseUnit: string;
  /** Per-product low-stock alert, in base units; blank = use the
   *  shop default (tenant setting, Xona default 5). */
  lowStockAlert: string;
  /** Shelf life in days; blank = no auto-expiry for this product.
   *  (167, Phase 1 — the API already accepted it; the form did
   *  not show it.) */
  shelfLifeDays: string;
  photoUrl: string;
  isActive: boolean;
  units: RetailUnitDraft[];
  // ---- Candela C2 (170) ----
  /** Hierarchy ids — "" = ungrouped. */
  lineItemId: string;
  subcategoryId: string;
  productGroupId: string;
  /** Default supplier id — "" = none. */
  supplierId: string;
  taxCode: string;
  /** Purchase-side tax percent, as typed (blank = none). */
  purchaseTaxPercent: string;
  /** 'retail' | 'purchase' | "" (blank = unset). */
  purchaseTaxBasis: string;
  /** 'inherit' | 'percent' | 'value' | 'exempt'. */
  salesTaxMode: string;
  /** Per-product sales-tax percent, as typed. */
  salesTaxPercent: string;
  /** Fixed sales-tax value in rupees, as typed. */
  salesTaxValue: string;
  optimalStock: string;
  maximumStock: string;
  technicalDetail: string;
  internalComments: string;
  /** YYYY-MM-DD, blank = unset. */
  priceEffectiveDate: string;
  /** 'basic' | 'assembly' (flag only — the BOM is C3). */
  productType: string;
  ageGroup: string;
  packagingType: string;
  calSeason: string;
  productGender: string;
  quality: string;
  lifeType: string;
  acquireType: string;
  purchaseType: string;
  additionalAttribute: string;
  notForDiscount: boolean;
  allowPriceChange: boolean;
  allowBelowCostSale: boolean;
  noBarcodePrint: boolean;
  floatingPrice: boolean;
  userPrice: boolean;
  /** (Dec 2) Default Discount — the standing discount on this
   *  product, backed by its dedicated scheme (the API syncs it on
   *  save). Type + value as typed: 'flat' = rupees off, 'percent'
   *  = percent off; blank value = no default discount. */
  defaultDiscountType: "flat" | "percent";
  defaultDiscountValue: string;
}

/** Generate a 12-digit barcode (Xona's "Generate New Barcode"):
 *  first digit 1–9 (never a leading zero, so the code survives
 *  numeric round-trips), the rest uniform 0–9. Uniqueness is still
 *  enforced server-side (409 on clash) — this only mints the value. */
export function generateBarcode12(): string {
  let out = String(1 + Math.floor(Math.random() * 9));
  for (let i = 1; i < 12; i++) out += String(Math.floor(Math.random() * 10));
  return out;
}

export const emptyUnitDraft: RetailUnitDraft = {
  unitName: "",
  factorToBase: "1",
  barcode: "",
  retailPrice: "",
  wholesalePrice: "",
};

export const emptyProductDraft: RetailProductDraft = {
  sku: "",
  barcode: "",
  name: "",
  brand: "",
  category: "",
  departmentId: "",
  isSellable: true,
  costPrice: "",
  retailPrice: "",
  wholesalePrice: "",
  baseUnit: "piece",
  lowStockAlert: "",
  shelfLifeDays: "",
  photoUrl: "",
  isActive: true,
  units: [],
  lineItemId: "",
  subcategoryId: "",
  productGroupId: "",
  supplierId: "",
  taxCode: "",
  purchaseTaxPercent: "",
  purchaseTaxBasis: "",
  salesTaxMode: "inherit",
  salesTaxPercent: "",
  salesTaxValue: "",
  optimalStock: "",
  maximumStock: "",
  technicalDetail: "",
  internalComments: "",
  priceEffectiveDate: "",
  productType: "basic",
  ageGroup: "",
  packagingType: "",
  calSeason: "",
  productGender: "",
  quality: "",
  lifeType: "",
  acquireType: "",
  purchaseType: "",
  additionalAttribute: "",
  notForDiscount: false,
  allowPriceChange: true,
  allowBelowCostSale: true,
  noBarcodePrint: false,
  floatingPrice: false,
  userPrice: true,
  defaultDiscountType: "flat",
  defaultDiscountValue: "",
};

export function productToDraft(p: RetailProductRow): RetailProductDraft {
  const rupees = (paisa: number | null) =>
    paisa === null ? "" : (paisa / 100).toFixed(2);
  // pg numeric(6,3) arrives as a string; a date arrives as an ISO
  // string — normalise both to the form's plain spellings.
  const pct = (v: number | string | null | undefined) =>
    v === null || v === undefined ? "" : String(Number(v));
  const dateOnly = (v: string | null | undefined) =>
    v ? v.slice(0, 10) : "";
  return {
    sku: p.sku,
    barcode: p.barcode ?? "",
    name: p.name,
    brand: p.brand ?? "",
    category: p.category ?? "",
    departmentId: p.department_id ?? "",
    isSellable: p.is_sellable !== false,
    costPrice: rupees(p.cost_paisa),
    retailPrice: rupees(p.retail_price_paisa),
    // (Dec 2, one-price wholesale) The form has no Wholesale Price
    // field anymore — one price per product; the edit pre-fill
    // goes with it. The draft field stays for the CSV import
    // column only; a form save omits it and the API defaults the
    // stored wholesale column to the retail price.
    wholesalePrice: "",
    baseUnit: p.base_unit,
    lowStockAlert:
      p.low_stock_alert === null || p.low_stock_alert === undefined
        ? ""
        : String(p.low_stock_alert),
    shelfLifeDays:
      p.shelf_life_days === null || p.shelf_life_days === undefined
        ? ""
        : String(p.shelf_life_days),
    photoUrl: p.photo_url ?? "",
    isActive: p.is_active,
    units: (p.units ?? []).map((u) => ({
      unitName: u.unit_name,
      factorToBase: String(u.factor_to_base),
      barcode: u.barcode ?? "",
      retailPrice: rupees(u.retail_price_paisa),
      // (Dec 2, one-price wholesale) No unit Wholesale Price
      // input/pre-fill either — one price per pack size.
      wholesalePrice: "",
    })),
    lineItemId: p.line_item_id ?? "",
    subcategoryId: p.subcategory_id ?? "",
    productGroupId: p.product_group_id ?? "",
    supplierId: p.supplier_id ?? "",
    taxCode: p.tax_code ?? "",
    purchaseTaxPercent: pct(p.purchase_tax_percent),
    purchaseTaxBasis: p.purchase_tax_basis ?? "",
    salesTaxMode: p.sales_tax_mode ?? "inherit",
    salesTaxPercent: pct(p.sales_tax_percent),
    salesTaxValue: rupees(
      p.sales_tax_value_paisa === null || p.sales_tax_value_paisa === undefined
        ? null
        : p.sales_tax_value_paisa,
    ),
    optimalStock:
      p.optimal_stock === null || p.optimal_stock === undefined
        ? ""
        : String(p.optimal_stock),
    maximumStock:
      p.maximum_stock === null || p.maximum_stock === undefined
        ? ""
        : String(p.maximum_stock),
    technicalDetail: p.technical_detail ?? "",
    internalComments: p.internal_comments ?? "",
    priceEffectiveDate: dateOnly(p.price_effective_date),
    productType: p.product_type ?? "basic",
    ageGroup: p.age_group ?? "",
    packagingType: p.packaging_type ?? "",
    calSeason: p.cal_season ?? "",
    productGender: p.product_gender ?? "",
    quality: p.quality ?? "",
    lifeType: p.life_type ?? "",
    acquireType: p.acquire_type ?? "",
    purchaseType: p.purchase_type ?? "",
    additionalAttribute: p.additional_attribute ?? "",
    notForDiscount: p.not_for_discount === true,
    allowPriceChange: p.allow_price_change !== false,
    allowBelowCostSale: p.allow_below_cost_sale !== false,
    noBarcodePrint: p.no_barcode_print === true,
    floatingPrice: p.floating_price === true,
    userPrice: p.user_price !== false,
    // (Dec 2) Default Discount pre-fill: flat paisa → rupees as
    // typed; percent → the plain number. Absent/null = blank.
    defaultDiscountType:
      p.default_discount?.type === "percent_off" ? "percent" : "flat",
    defaultDiscountValue:
      p.default_discount?.type === "flat_off"
        ? rupees(p.default_discount.amount_paisa)
        : p.default_discount?.type === "percent_off"
          ? String(p.default_discount.percent)
          : "",
  };
}

export type DraftErrors = Partial<
  Record<
    | "sku"
    | "name"
    | "retailPrice"
    | "costPrice"
    | "baseUnit"
    | "lowStockAlert"
    | "shelfLifeDays"
    | "units"
    | "purchaseTaxPercent"
    | "salesTaxPercent"
    | "salesTaxValue"
    | "optimalStock"
    | "maximumStock"
    | "priceEffectiveDate"
    | "defaultDiscountValue",
    string
  >
>;

/** A percent field (0–100, up to 3 decimals) or null when blank /
 *  invalid — the caller decides the message. */
function parsePercentField(value: string): number | null {
  const t = value.trim();
  if (t === "") return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  if (Math.abs(n * 1000 - Math.round(n * 1000)) > 1e-6) return null;
  return n;
}

/** Validate a draft the same way the API will (messages mirror the
 *  API's professional-English errors). Blank unit rows are ignored —
 *  the payload builder drops them too. */
export function validateProductDraft(d: RetailProductDraft): DraftErrors {
  const errs: DraftErrors = {};
  if (!d.sku.trim()) errs.sku = "Product SKU is required.";
  if (!d.name.trim()) errs.name = "Product name is required.";
  if (d.retailPrice.trim() === "" || rupeesToPaisa(d.retailPrice.trim()) === null) {
    errs.retailPrice = "Enter a valid retail price — e.g. 250 or 250.50.";
  }
  if (d.costPrice.trim() !== "" && rupeesToPaisa(d.costPrice.trim()) === null) {
    errs.costPrice = "Enter a valid cost price, or leave it blank.";
  }
  // (Dec 2, one-price wholesale) No wholesale-price validation:
  // the form carries one price (retail); the draft's wholesale
  // field is only fed by the CSV import column.
  // (Dec 2) Default Discount: blank = none. A typed value must be
  // a real discount — flat rupees above 0, or a percent 0–100
  // (0 also means none, like blank). Mirrors the API's parse.
  if (d.defaultDiscountValue.trim() !== "") {
    if (d.defaultDiscountType === "percent") {
      const pct = parsePercentField(d.defaultDiscountValue);
      if (pct === null) {
        errs.defaultDiscountValue =
          "Default discount must be a percent between 0 and 100 (up to 3 decimals), or blank for none.";
      }
    } else if (rupeesToPaisa(d.defaultDiscountValue.trim()) === null) {
      errs.defaultDiscountValue =
        "Default discount must be a valid amount in rupees, or blank for none.";
    }
  }
  if (!d.baseUnit.trim()) errs.baseUnit = "Base unit is required — e.g. piece.";
  if (d.lowStockAlert.trim() !== "") {
    const n = Number(d.lowStockAlert.trim());
    if (!Number.isInteger(n) || n < 0 || n > 100000) {
      errs.lowStockAlert =
        "Low stock alert must be a whole number between 0 and 100000, or blank for the shop default.";
    }
  }
  if (d.shelfLifeDays.trim() !== "") {
    const n = Number(d.shelfLifeDays.trim());
    if (!Number.isInteger(n) || n < 1 || n > 365) {
      errs.shelfLifeDays =
        "Shelf life must be a whole number of days between 1 and 365, or blank for no auto-expiry.";
    }
  }
  // ---- Candela C2 (170) ----
  if (d.purchaseTaxPercent.trim() !== "" && parsePercentField(d.purchaseTaxPercent) === null) {
    errs.purchaseTaxPercent =
      "Purchase tax must be a percent between 0 and 100 (up to 3 decimals), or blank for none.";
  }
  if (d.salesTaxMode === "percent") {
    if (d.salesTaxPercent.trim() === "" || parsePercentField(d.salesTaxPercent) === null) {
      errs.salesTaxPercent =
        "Choose a sales-tax percent between 0 and 100 — the % mode needs a rate.";
    }
  } else if (d.salesTaxPercent.trim() !== "" && parsePercentField(d.salesTaxPercent) === null) {
    errs.salesTaxPercent =
      "Sales tax must be a percent between 0 and 100 (up to 3 decimals), or blank.";
  }
  if (d.salesTaxMode === "value") {
    if (d.salesTaxValue.trim() === "" || rupeesToPaisa(d.salesTaxValue.trim()) === null) {
      errs.salesTaxValue =
        "Enter the fixed sales-tax amount in rupees — the value mode needs an amount.";
    }
  } else if (d.salesTaxValue.trim() !== "" && rupeesToPaisa(d.salesTaxValue.trim()) === null) {
    errs.salesTaxValue = "Enter a valid fixed sales-tax amount, or leave it blank.";
  }
  const parseStockLevel = (value: string): number | null => {
    if (value.trim() === "") return null;
    const n = Number(value.trim());
    return Number.isInteger(n) && n >= 0 && n <= 1000000 ? n : null;
  };
  const optimal = parseStockLevel(d.optimalStock);
  const maximum = parseStockLevel(d.maximumStock);
  if (d.optimalStock.trim() !== "" && optimal === null) {
    errs.optimalStock = "Optimal stock must be a whole number between 0 and 1000000, or blank.";
  }
  if (d.maximumStock.trim() !== "" && maximum === null) {
    errs.maximumStock = "Maximum stock must be a whole number between 0 and 1000000, or blank.";
  }
  if (optimal !== null && maximum !== null && optimal > maximum) {
    errs.optimalStock = "Optimal stock cannot be above maximum stock.";
  }
  if (d.priceEffectiveDate.trim() !== "") {
    const v = d.priceEffectiveDate.trim();
    const m = /^\d{4}-\d{2}-\d{2}$/.test(v);
    const dt = m ? new Date(`${v}T00:00:00Z`) : null;
    if (!m || !dt || Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== v) {
      errs.priceEffectiveDate = "Price date must be a real date in YYYY-MM-DD format, or blank.";
    }
  }
  const named = d.units.filter((u) => u.unitName.trim());
  const seen = new Set<string>();
  for (const u of named) {
    const key = u.unitName.trim().toLowerCase();
    if (seen.has(key)) {
      errs.units = `Duplicate unit name "${u.unitName.trim()}".`;
      break;
    }
    seen.add(key);
    const factor = Number(u.factorToBase);
    if (!Number.isFinite(factor) || factor <= 0) {
      errs.units = `Unit "${u.unitName.trim()}": factor must be a number greater than 0.`;
      break;
    }
    if (
      u.retailPrice.trim() !== "" &&
      rupeesToPaisa(u.retailPrice.trim()) === null
    ) {
      errs.units = `Unit "${u.unitName.trim()}": check its prices.`;
      break;
    }
  }
  return errs;
}

/**
 * Build the POST/PUT body in the API's camelCase spellings. Prices
 * ride as rupee strings (the payload parser accepts them and
 * converts to integer paisa). Wholesale omitted when blank — the
 * API then defaults it to the retail price. Blank unit rows drop
 * out; a unit's blank price is omitted (null = inherit on the API).
 */
export function buildProductPayload(d: RetailProductDraft) {
  return {
    sku: d.sku.trim(),
    barcode: d.barcode.trim() || null,
    name: d.name.trim(),
    brand: d.brand.trim() || null,
    category: d.category.trim() || null,
    ...(d.departmentId.trim() !== ""
      ? { departmentId: d.departmentId.trim() }
      : { departmentId: null }),
    isSellable: d.isSellable,
    ...(d.costPrice.trim() !== "" ? { costPrice: d.costPrice.trim() } : {}),
    retailPrice: d.retailPrice.trim(),
    ...(d.wholesalePrice.trim() !== ""
      ? { wholesalePrice: d.wholesalePrice.trim() }
      : {}),
    baseUnit: d.baseUnit.trim() || "piece",
    // Explicit null when blank: the API clears back to the tenant
    // default; a number pins this product's own alert level.
    lowStockAlert:
      d.lowStockAlert.trim() === "" ? null : Number(d.lowStockAlert.trim()),
    // Shelf life: explicit null when blank clears any auto-expiry;
    // a number (1–365, validated above) pins this product's life.
    shelfLifeDays:
      d.shelfLifeDays.trim() === "" ? null : Number(d.shelfLifeDays.trim()),
    photoUrl: d.photoUrl.trim() || null,
    isActive: d.isActive,
    // ---- Candela C2 (170) ----
    lineItemId: d.lineItemId.trim() || null,
    subcategoryId: d.subcategoryId.trim() || null,
    productGroupId: d.productGroupId.trim() || null,
    supplierId: d.supplierId.trim() || null,
    taxCode: d.taxCode.trim() || null,
    purchaseTaxPercent:
      d.purchaseTaxPercent.trim() === "" ? null : parsePercentField(d.purchaseTaxPercent),
    purchaseTaxBasis: d.purchaseTaxBasis.trim() || null,
    salesTaxMode: d.salesTaxMode.trim() || "inherit",
    salesTaxPercent:
      d.salesTaxPercent.trim() === "" ? null : parsePercentField(d.salesTaxPercent),
    // Fixed tax value rides as integer paisa (the API's asPaisa
    // only accepts integers); blank = null.
    salesTaxValuePaisa:
      d.salesTaxValue.trim() === "" ? null : rupeesToPaisa(d.salesTaxValue.trim()),
    optimalStock: d.optimalStock.trim() === "" ? null : Number(d.optimalStock.trim()),
    maximumStock: d.maximumStock.trim() === "" ? null : Number(d.maximumStock.trim()),
    technicalDetail: d.technicalDetail.trim() || null,
    internalComments: d.internalComments.trim() || null,
    priceEffectiveDate: d.priceEffectiveDate.trim() || null,
    productType: d.productType.trim() || "basic",
    ageGroup: d.ageGroup.trim() || null,
    packagingType: d.packagingType.trim() || null,
    calSeason: d.calSeason.trim() || null,
    productGender: d.productGender.trim() || null,
    quality: d.quality.trim() || null,
    lifeType: d.lifeType.trim() || null,
    acquireType: d.acquireType.trim() || null,
    purchaseType: d.purchaseType.trim() || null,
    additionalAttribute: d.additionalAttribute.trim() || null,
    notForDiscount: d.notForDiscount,
    allowPriceChange: d.allowPriceChange,
    allowBelowCostSale: d.allowBelowCostSale,
    noBarcodePrint: d.noBarcodePrint,
    floatingPrice: d.floatingPrice,
    userPrice: d.userPrice,
    // (Dec 2) Default Discount rides as scheme units: flat paisa
    // or a percent. Blank / 0 = explicit null (the API
    // deactivates the product's discount scheme); the form always
    // sends the field, so a save always states the discount.
    defaultDiscount: (() => {
      const v = d.defaultDiscountValue.trim();
      if (v === "") return null;
      if (d.defaultDiscountType === "percent") {
        const pct = parsePercentField(v);
        return pct === null || pct === 0
          ? null
          : { type: "percent_off" as const, percent: pct };
      }
      const paisa = rupeesToPaisa(v);
      return paisa === null || paisa === 0
        ? null
        : { type: "flat_off" as const, amountPaisa: paisa };
    })(),
    units: d.units
      .filter((u) => u.unitName.trim())
      .map((u) => ({
        name: u.unitName.trim(),
        factorToBase: Number(u.factorToBase),
        barcode: u.barcode.trim() || null,
        ...(u.retailPrice.trim() !== ""
          ? { retailPrice: u.retailPrice.trim() }
          : {}),
        ...(u.wholesalePrice.trim() !== ""
          ? { wholesalePrice: u.wholesalePrice.trim() }
          : {}),
      })),
  };
}

// ---------------------------------------------------------------------------
// Bulk import — CSV parsing + preview report. PURELY client-side:
// parsing writes nothing; the import screen's commit button is the
// only place a POST happens (one per valid row).
//
// Columns (header row required, names case-insensitive):
//   sku*, name*, retail_price*  — required
//   barcode, brand, category, cost_price, wholesale_price,
//   base_unit, photo_url, is_active,
//   unit_name, unit_factor, unit_barcode, unit_retail_price,
//   unit_wholesale_price        — optional (one pack unit per row)
// Prices are in rupees. Duplicates are flagged by SKU and barcode —
// against the existing catalog AND within the file itself — and are
// never committed (the API would 409 them anyway).
// ---------------------------------------------------------------------------

export interface ImportRowPreview {
  line: number; // 1-based line in the file (header is line 1)
  draft: RetailProductDraft;
  errors: string[];
  /** Why this row is a duplicate, or null. Duplicates are reported
   *  separately from errors: the data is well-formed, it just
   *  already exists. */
  duplicate: string | null;
}

export interface ImportPreview {
  rows: ImportRowPreview[];
  /** File-level problem (e.g. missing header) — no rows parsed. */
  fatal: string | null;
}

const HEADER_ALIASES: Record<string, string> = {
  sku: "sku",
  barcode: "barcode",
  name: "name",
  product_name: "name",
  brand: "brand",
  category: "category",
  cost: "costPrice",
  cost_price: "costPrice",
  retail: "retailPrice",
  retail_price: "retailPrice",
  wholesale: "wholesalePrice",
  wholesale_price: "wholesalePrice",
  base_unit: "baseUnit",
  unit: "baseUnit",
  photo: "photoUrl",
  photo_url: "photoUrl",
  image_url: "photoUrl",
  is_active: "isActive",
  active: "isActive",
  unit_name: "unitName",
  pack_unit: "unitName",
  unit_factor: "unitFactor",
  factor: "unitFactor",
  factor_to_base: "unitFactor",
  unit_barcode: "unitBarcode",
  unit_retail_price: "unitRetailPrice",
  unit_wholesale_price: "unitWholesalePrice",
};

export function parseRetailImportCsv(
  text: string,
  existing: { sku: string; barcode: string | null }[],
): ImportPreview {
  const grid = parseCsv(text);
  if (grid.length === 0) return { rows: [], fatal: "The file is empty." };
  const header = grid[0].map((h) => HEADER_ALIASES[h.trim().toLowerCase()] ?? "");
  if (!header.includes("sku") || !header.includes("name") || !header.includes("retailPrice")) {
    return {
      rows: [],
      fatal:
        "The header row must include at least: sku, name, retail_price. " +
        "Optional columns: barcode, brand, category, cost_price, wholesale_price, " +
        "base_unit, photo_url, is_active, unit_name, unit_factor, unit_barcode, " +
        "unit_retail_price, unit_wholesale_price.",
    };
  }
  const existingSkus = new Map(existing.map((p) => [p.sku.toLowerCase(), p.sku]));
  const existingBarcodes = new Map(
    existing.filter((p) => p.barcode).map((p) => [p.barcode as string, p.sku]),
  );
  const fileSkus = new Set<string>();
  const fileBarcodes = new Set<string>();

  const rows: ImportRowPreview[] = [];
  for (let i = 1; i < grid.length; i++) {
    const cells: Record<string, string> = {};
    header.forEach((key, j) => {
      if (key) cells[key] = (grid[i][j] ?? "").trim();
    });
    const hasUnit = Boolean(cells.unitName);
    const draft: RetailProductDraft = {
      ...emptyProductDraft,
      sku: cells.sku ?? "",
      barcode: cells.barcode ?? "",
      name: cells.name ?? "",
      brand: cells.brand ?? "",
      category: cells.category ?? "",
      costPrice: cells.costPrice ?? "",
      retailPrice: cells.retailPrice ?? "",
      wholesalePrice: cells.wholesalePrice ?? "",
      baseUnit: cells.baseUnit || "piece",
      photoUrl: cells.photoUrl ?? "",
      isActive: !/^(false|no|0)$/i.test(cells.isActive ?? ""),
      units: hasUnit
        ? [
            {
              unitName: cells.unitName,
              factorToBase: cells.unitFactor || "1",
              barcode: cells.unitBarcode ?? "",
              retailPrice: cells.unitRetailPrice ?? "",
              wholesalePrice: cells.unitWholesalePrice ?? "",
            },
          ]
        : [],
    };
    const errors = Object.values(validateProductDraft(draft));
    let duplicate: string | null = null;
    const skuKey = draft.sku.trim().toLowerCase();
    if (skuKey) {
      if (existingSkus.has(skuKey)) {
        duplicate = `SKU already exists in the catalog (${existingSkus.get(skuKey)})`;
      } else if (fileSkus.has(skuKey)) {
        duplicate = "SKU repeats an earlier row in this file";
      }
      fileSkus.add(skuKey);
    }
    const barcode = draft.barcode.trim();
    if (!duplicate && barcode) {
      if (existingBarcodes.has(barcode)) {
        duplicate = `Barcode already exists in the catalog (SKU ${existingBarcodes.get(barcode)})`;
      } else if (fileBarcodes.has(barcode)) {
        duplicate = "Barcode repeats an earlier row in this file";
      }
      fileBarcodes.add(barcode);
    }
    rows.push({ line: i + 1, draft, errors, duplicate });
  }
  return { rows, fatal: null };
}

/** Rows the commit button may write: well-formed and not duplicates. */
export function importableRows(preview: ImportPreview): ImportRowPreview[] {
  return preview.rows.filter((r) => r.errors.length === 0 && !r.duplicate);
}
