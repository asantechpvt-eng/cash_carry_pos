// Shared parsing of retail product request bodies (POST create /
// PUT replace) for /api/retail/products. Pure validation — no DB —
// so lib/retail-product-payload.test.ts can cover it directly.
//
// Price fields follow the menu-item convention (lib/item-payload.ts):
// each price may arrive as rupees (`retailPrice`) or as integer paisa
// (`retailPricePaisa`), never both. Everything stored is integer
// paisa (036). All messages are professional English — they are shown
// to users verbatim by the routes.

import { asPaisa, rupeesToPaisa } from "./money.ts";

// The three field helpers below mirror lib/api.ts exactly, duplicated
// on purpose: the testable validation modules (lib/customers.ts is the
// pattern) stay free of the api module's server imports so that
// node --test can load them directly.

/** A required, non-empty trimmed string, or null. */
function reqString(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

/** An optional string (empty/null clears), or undefined when malformed. */
function optString(
  value: unknown,
  max = 2000,
): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  return s.length <= max ? s || null : undefined;
}

function optBool(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  return typeof value === "boolean" ? value : undefined;
}

/** Upper bound for a single price, in paisa (Rs 10 billion) — far
 *  above any real shelf price, far below float-precision trouble. */
export const MAX_PRICE_PAISA = 1_000_000_000_000;

export interface ProductUnitInput {
  unit_name: string;
  factor_to_base: number;
  barcode: string | null;
  retail_price_paisa: number | null; // null = inherit the product price
  wholesale_price_paisa: number | null;
}

export interface ProductInput {
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string | null;
  /** (155) Department link — NULL = General. */
  department_id: string | null;
  /** (156) Raw materials are products with is_sellable = false. */
  is_sellable: boolean;
  /** (156) Shelf life in whole days for finished goods — null means
   *  no per-product value; production completion then falls back to
   *  the tenant default (bakery_shelf_life_default_days, 7 days). */
  shelf_life_days: number | null;
  cost_paisa: number;
  retail_price_paisa: number;
  wholesale_price_paisa: number;
  base_unit: string;
  photo_url: string | null;
  is_active: boolean;
  /** Per-product low-stock alert level (base units); null = use the
   *  tenant default (tenant_settings.retail_low_stock_threshold).
   *  Undefined = not provided (PUT keeps the stored value). */
  low_stock_alert: number | null | undefined;
  units: ProductUnitInput[] | undefined; // undefined = not provided (PUT keeps)
  // ---- Candela C2 (170) ----
  /** Hierarchy FKs — NULL = ungrouped. */
  line_item_id: string | null;
  subcategory_id: string | null;
  product_group_id: string | null;
  /** Default supplier tied to the product master — NULL = none. */
  supplier_id: string | null;
  tax_code: string | null;
  /** Purchase-side tax (applied by GRN in C4, stored here). */
  purchase_tax_percent: number | null;
  /** 'retail' = tax on the retail price, 'purchase' = on the
   *  purchase price. */
  purchase_tax_basis: "retail" | "purchase" | null;
  /** Per-product sales tax: 'inherit' (default) keeps the tenant
   *  GST rate; 'percent' uses sales_tax_percent; 'value' charges
   *  sales_tax_value_paisa per bill line; 'exempt' charges none. */
  sales_tax_mode: "inherit" | "percent" | "value" | "exempt";
  sales_tax_percent: number | null;
  sales_tax_value_paisa: number | null;
  /** Inventory levels (minimum already exists as low_stock_alert). */
  optimal_stock: number | null;
  maximum_stock: number | null;
  technical_detail: string | null;
  internal_comments: string | null;
  /** When the current price took effect (YYYY-MM-DD) — a record,
   *  not a schedule; price changes still take effect at once. */
  price_effective_date: string | null;
  /** 'basic' | 'assembly' — the FLAG only; the BOM is C3. */
  product_type: "basic" | "assembly";
  /** Classification attributes (#12–#17, #19–#21). */
  age_group: string | null;
  packaging_type: string | null;
  cal_season: string | null;
  product_gender: string | null;
  quality: string | null;
  life_type: string | null;
  acquire_type: string | null;
  purchase_type: string | null;
  additional_attribute: string | null;
  /** Flags (#37–#42). */
  not_for_discount: boolean;
  allow_price_change: boolean;
  allow_below_cost_sale: boolean;
  no_barcode_print: boolean;
  floating_price: boolean;
  user_price: boolean;
  /** (Dec 2) Product Default Discount — not a product column: the
   *  routes sync it to the product's dedicated flat_off /
   *  percent_off scheme (lib/retail-schemes-store.ts). Undefined =
   *  not provided (PUT leaves the scheme alone); null = cleared
   *  (deactivate); a value = create/update the scheme. */
  default_discount:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null
    | undefined;
}

export type PriceOutcome =
  | { state: "absent" }
  | { state: "value"; paisa: number }
  | { state: "error"; error: string };

/** One price field in its rupees / paisa pair of spellings. Exported
 *  so the bulk price control (lib/retail-prices.ts) parses prices
 *  with exactly the same rules as the product payload. */
export function parsePriceField(
  body: Record<string, unknown>,
  rupeesKey: string,
  paisaKey: string,
  label: string,
): PriceOutcome {
  const hasRupees = body[rupeesKey] !== undefined && body[rupeesKey] !== null;
  const hasPaisa = body[paisaKey] !== undefined && body[paisaKey] !== null;
  if (hasRupees && hasPaisa) {
    return {
      state: "error",
      error: `Provide either ${rupeesKey} or ${paisaKey}, not both`,
    };
  }
  if (!hasRupees && !hasPaisa) return { state: "absent" };
  const paisa = hasRupees
    ? rupeesToPaisa(body[rupeesKey])
    : asPaisa(body[paisaKey]);
  if (paisa === null || paisa > MAX_PRICE_PAISA) {
    return {
      state: "error",
      error: `${label} must be a valid non-negative amount`,
    };
  }
  return { state: "value", paisa };
}

/** A unit conversion factor: a finite number > 0 with at most 4
 *  decimal places (the numeric(14,4) column), or null when invalid. */
export function parseFactorToBase(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0 || value > 1_000_000) return null;
  if (Math.abs(value * 10_000 - Math.round(value * 10_000)) > 1e-6) {
    return null;
  }
  return value;
}

function parseUnit(raw: unknown): ProductUnitInput | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "Each unit must be an object" };
  }
  const u = raw as Record<string, unknown>;
  const nameRaw = u.name !== undefined ? u.name : u.unitName;
  const unit_name = reqString(nameRaw, 60);
  if (!unit_name) return { error: "Each unit needs a name" };

  const factor_to_base = parseFactorToBase(u.factorToBase);
  if (factor_to_base === null) {
    return {
      error: `Unit "${unit_name}": factorToBase must be a number greater than 0`,
    };
  }

  const barcode = optString(u.barcode, 100);
  if (barcode === undefined) {
    return { error: `Unit "${unit_name}": barcode must be a string` };
  }

  const retail = parsePriceField(
    u,
    "retailPrice",
    "retailPricePaisa",
    `Unit "${unit_name}" retail price`,
  );
  if (retail.state === "error") return { error: retail.error };
  const wholesale = parsePriceField(
    u,
    "wholesalePrice",
    "wholesalePricePaisa",
    `Unit "${unit_name}" wholesale price`,
  );
  if (wholesale.state === "error") return { error: wholesale.error };

  return {
    unit_name,
    factor_to_base,
    barcode,
    retail_price_paisa: retail.state === "value" ? retail.paisa : null,
    wholesale_price_paisa:
      wholesale.state === "value" ? wholesale.paisa : null,
  };
}

export function parseProductBody(
  body: Record<string, unknown>,
): ProductInput | { error: string } {
  const sku = reqString(body.sku, 100);
  if (!sku) return { error: "Product SKU is required" };
  const name = reqString(body.name, 200);
  if (!name) return { error: "Product name is required" };

  const barcode = optString(body.barcode, 100);
  if (barcode === undefined) return { error: "barcode must be a string" };
  const brand = optString(body.brand, 120);
  if (brand === undefined) return { error: "brand must be a string" };
  const category = optString(body.category, 120);
  if (category === undefined) return { error: "category must be a string" };
  const photo_url = optString(body.photoUrl, 1000);
  if (photo_url === undefined) return { error: "photoUrl must be a string" };

  // (155) Department: an id (UUID) or null/empty = General. A
  // malformed id is a 400, never a silent General.
  let department_id: string | null = null;
  const rawDept = body.departmentId ?? body.department_id;
  if (rawDept !== undefined && rawDept !== null && rawDept !== "") {
    if (
      typeof rawDept !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawDept)
    ) {
      return { error: "departmentId must be a valid id" };
    }
    department_id = rawDept;
  }

  // (156) Sellable flag: raw materials pass isSellable false; the
  // counter then never lists them and a sale refuses them.
  let is_sellable = true;
  const rawSellable = body.isSellable ?? body.is_sellable;
  if (rawSellable !== undefined && rawSellable !== null) {
    if (typeof rawSellable !== "boolean") {
      return { error: "isSellable must be a boolean" };
    }
    is_sellable = rawSellable;
  }

  // (156) Shelf life: whole days, 1–365; absent/null = null (the
  // tenant default applies at production completion). Before this
  // field existed the value was silently dropped, so finished
  // products were born with no shelf life and production batches
  // never auto-expired.
  let shelf_life_days: number | null = null;
  const rawShelf = body.shelfLifeDays ?? body.shelf_life_days;
  if (rawShelf !== undefined && rawShelf !== null) {
    if (
      typeof rawShelf !== "number" ||
      !Number.isInteger(rawShelf) ||
      rawShelf < 1 ||
      rawShelf > 365
    ) {
      return {
        error: "shelfLifeDays must be a whole number of days between 1 and 365",
      };
    }
    shelf_life_days = rawShelf;
  }

  let base_unit = "piece";
  if (body.baseUnit !== undefined && body.baseUnit !== null) {
    const parsed = reqString(body.baseUnit, 30);
    if (!parsed) return { error: "baseUnit must be a non-empty string" };
    base_unit = parsed;
  }

  const is_active = optBool(body.isActive);
  if (is_active === undefined && body.isActive !== undefined) {
    return { error: "isActive must be a boolean" };
  }

  // Per-product low-stock alert (Xona clone, migration 144): an
  // integer 0–100000, or null / absent = use the tenant default.
  let low_stock_alert: number | null | undefined;
  if (body.lowStockAlert !== undefined && body.lowStockAlert !== null) {
    const n = body.lowStockAlert;
    if (
      typeof n !== "number" ||
      !Number.isInteger(n) ||
      n < 0 ||
      n > 100000
    ) {
      return {
        error: "lowStockAlert must be a whole number between 0 and 100000",
      };
    }
    low_stock_alert = n;
  } else if (body.lowStockAlert === null) {
    low_stock_alert = null;
  }

  const cost = parsePriceField(body, "costPrice", "costPaisa", "Cost price");
  if (cost.state === "error") return { error: cost.error };
  const retail = parsePriceField(
    body,
    "retailPrice",
    "retailPricePaisa",
    "Retail price",
  );
  if (retail.state === "error") return { error: retail.error };
  if (retail.state === "absent") {
    return { error: "Retail price is required" };
  }
  const wholesale = parsePriceField(
    body,
    "wholesalePrice",
    "wholesalePricePaisa",
    "Wholesale price",
  );
  if (wholesale.state === "error") return { error: wholesale.error };

  let units: ProductUnitInput[] | undefined;
  if (body.units !== undefined) {
    if (!Array.isArray(body.units)) {
      return { error: "units must be an array" };
    }
    units = [];
    const seenNames = new Set<string>();
    const seenBarcodes = new Set<string>();
    for (const raw of body.units) {
      const parsed = parseUnit(raw);
      if ("error" in parsed) return { error: parsed.error };
      const nameKey = parsed.unit_name.toLowerCase();
      if (seenNames.has(nameKey)) {
        return { error: `Duplicate unit name "${parsed.unit_name}"` };
      }
      seenNames.add(nameKey);
      if (parsed.barcode) {
        if (seenBarcodes.has(parsed.barcode)) {
          return { error: `Duplicate unit barcode "${parsed.barcode}"` };
        }
        seenBarcodes.add(parsed.barcode);
      }
      units.push(parsed);
    }
  }

  // ---- Candela C2 (170) ----
  // Hierarchy + supplier links: a UUID or null/empty = ungrouped /
  // no supplier. A malformed id is a 400, never a silent clear
  // (the department rule, applied to the four new links).
  const parseLinkId = (value: unknown, label: string): string | null | { error: string } => {
    if (value === undefined || value === null || value === "") return null;
    if (
      typeof value !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ) {
      return { error: `${label} must be a valid id` };
    }
    return value;
  };
  const line_item_id = parseLinkId(body.lineItemId ?? body.line_item_id, "lineItemId");
  if (line_item_id !== null && typeof line_item_id === "object") return line_item_id;
  const subcategory_id = parseLinkId(body.subcategoryId ?? body.subcategory_id, "subcategoryId");
  if (subcategory_id !== null && typeof subcategory_id === "object") return subcategory_id;
  const product_group_id = parseLinkId(body.productGroupId ?? body.product_group_id, "productGroupId");
  if (product_group_id !== null && typeof product_group_id === "object") return product_group_id;
  const supplier_id = parseLinkId(body.supplierId ?? body.supplier_id, "supplierId");
  if (supplier_id !== null && typeof supplier_id === "object") return supplier_id;

  const tax_code = optString(body.taxCode ?? body.tax_code, 60);
  if (tax_code === undefined) return { error: "taxCode must be a string" };

  // Purchase-side tax: a percent 0–100 (up to 3 decimals) + the
  // basis it is charged on. Stored in C2, applied by GRN in C4.
  let purchase_tax_percent: number | null = null;
  const rawPurchaseTax = body.purchaseTaxPercent ?? body.purchase_tax_percent;
  if (rawPurchaseTax !== undefined && rawPurchaseTax !== null) {
    if (
      typeof rawPurchaseTax !== "number" ||
      !Number.isFinite(rawPurchaseTax) ||
      rawPurchaseTax < 0 ||
      rawPurchaseTax > 100 ||
      Math.abs(rawPurchaseTax * 1000 - Math.round(rawPurchaseTax * 1000)) > 1e-6
    ) {
      return { error: "purchaseTaxPercent must be a number between 0 and 100 (up to 3 decimal places)" };
    }
    purchase_tax_percent = rawPurchaseTax;
  }
  let purchase_tax_basis: "retail" | "purchase" | null = null;
  const rawBasis = body.purchaseTaxBasis ?? body.purchase_tax_basis;
  if (rawBasis !== undefined && rawBasis !== null && rawBasis !== "") {
    if (rawBasis !== "retail" && rawBasis !== "purchase") {
      return { error: "purchaseTaxBasis must be 'retail' or 'purchase'" };
    }
    purchase_tax_basis = rawBasis;
  }

  // Per-product sales tax: the mode decides which value must be
  // present — a 'percent' with no percent, or a 'value' with no
  // value, is a 400 (the form enforces the same rule).
  let sales_tax_mode: "inherit" | "percent" | "value" | "exempt" = "inherit";
  const rawTaxMode = body.salesTaxMode ?? body.sales_tax_mode;
  if (rawTaxMode !== undefined && rawTaxMode !== null && rawTaxMode !== "") {
    if (
      rawTaxMode !== "inherit" &&
      rawTaxMode !== "percent" &&
      rawTaxMode !== "value" &&
      rawTaxMode !== "exempt"
    ) {
      return { error: "salesTaxMode must be 'inherit', 'percent', 'value' or 'exempt'" };
    }
    sales_tax_mode = rawTaxMode;
  }
  let sales_tax_percent: number | null = null;
  const rawSalesTax = body.salesTaxPercent ?? body.sales_tax_percent;
  if (rawSalesTax !== undefined && rawSalesTax !== null) {
    if (
      typeof rawSalesTax !== "number" ||
      !Number.isFinite(rawSalesTax) ||
      rawSalesTax < 0 ||
      rawSalesTax > 100 ||
      Math.abs(rawSalesTax * 1000 - Math.round(rawSalesTax * 1000)) > 1e-6
    ) {
      return { error: "salesTaxPercent must be a number between 0 and 100 (up to 3 decimal places)" };
    }
    sales_tax_percent = rawSalesTax;
  }
  let sales_tax_value_paisa: number | null = null;
  const rawSalesValue = body.salesTaxValuePaisa ?? body.sales_tax_value_paisa;
  if (rawSalesValue !== undefined && rawSalesValue !== null) {
    const v = asPaisa(rawSalesValue);
    if (v === null || v > MAX_PRICE_PAISA) {
      return { error: "salesTaxValuePaisa must be a valid non-negative amount" };
    }
    sales_tax_value_paisa = v;
  }
  if (sales_tax_mode === "percent" && sales_tax_percent === null) {
    return { error: "salesTaxPercent is required when salesTaxMode is 'percent'" };
  }
  if (sales_tax_mode === "value" && sales_tax_value_paisa === null) {
    return { error: "salesTaxValuePaisa is required when salesTaxMode is 'value'" };
  }

  // Inventory levels: whole units, 0–1,000,000. Optimal above
  // maximum is a mistake, not a preference — refuse it.
  const parseStockLevel = (value: unknown, label: string): number | null | { error: string } => {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 1000000) {
      return { error: `${label} must be a whole number between 0 and 1000000` };
    }
    return value;
  };
  const optimal_stock = parseStockLevel(body.optimalStock ?? body.optimal_stock, "optimalStock");
  if (optimal_stock !== null && typeof optimal_stock === "object") return optimal_stock;
  const maximum_stock = parseStockLevel(body.maximumStock ?? body.maximum_stock, "maximumStock");
  if (maximum_stock !== null && typeof maximum_stock === "object") return maximum_stock;
  if (optimal_stock !== null && maximum_stock !== null && optimal_stock > maximum_stock) {
    return { error: "optimalStock cannot be above maximumStock" };
  }

  const technical_detail = optString(body.technicalDetail ?? body.technical_detail, 2000);
  if (technical_detail === undefined) return { error: "technicalDetail must be a string" };
  const internal_comments = optString(body.internalComments ?? body.internal_comments, 2000);
  if (internal_comments === undefined) return { error: "internalComments must be a string" };

  let price_effective_date: string | null = null;
  const rawPriceDate = body.priceEffectiveDate ?? body.price_effective_date;
  if (rawPriceDate !== undefined && rawPriceDate !== null && rawPriceDate !== "") {
    if (typeof rawPriceDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(rawPriceDate)) {
      return { error: "priceEffectiveDate must be a date in YYYY-MM-DD format" };
    }
    const d = new Date(`${rawPriceDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== rawPriceDate) {
      return { error: "priceEffectiveDate must be a real calendar date" };
    }
    price_effective_date = rawPriceDate;
  }

  let product_type: "basic" | "assembly" = "basic";
  const rawType = body.productType ?? body.product_type;
  if (rawType !== undefined && rawType !== null && rawType !== "") {
    if (rawType !== "basic" && rawType !== "assembly") {
      return { error: "productType must be 'basic' or 'assembly'" };
    }
    product_type = rawType;
  }

  // Classification attributes — plain text, all optional.
  const attr = (key: string, snake: string, max: number): string | null | { error: string } => {
    const v = optString(body[key] ?? body[snake], max);
    if (v === undefined) return { error: `${key} must be a string` };
    return v;
  };
  const age_group = attr("ageGroup", "age_group", 120);
  if (age_group !== null && typeof age_group === "object") return age_group;
  const packaging_type = attr("packagingType", "packaging_type", 120);
  if (packaging_type !== null && typeof packaging_type === "object") return packaging_type;
  const cal_season = attr("calSeason", "cal_season", 120);
  if (cal_season !== null && typeof cal_season === "object") return cal_season;
  const product_gender = attr("productGender", "product_gender", 120);
  if (product_gender !== null && typeof product_gender === "object") return product_gender;
  const quality = attr("quality", "quality", 120);
  if (quality !== null && typeof quality === "object") return quality;
  const life_type = attr("lifeType", "life_type", 120);
  if (life_type !== null && typeof life_type === "object") return life_type;
  const acquire_type = attr("acquireType", "acquire_type", 120);
  if (acquire_type !== null && typeof acquire_type === "object") return acquire_type;
  const purchase_type = attr("purchaseType", "purchase_type", 120);
  if (purchase_type !== null && typeof purchase_type === "object") return purchase_type;
  const additional_attribute = attr("additionalAttribute", "additional_attribute", 500);
  if (additional_attribute !== null && typeof additional_attribute === "object") return additional_attribute;

  // Flags — absent keeps the safe default (today's behaviour).
  const parseFlag = (value: unknown, label: string, def: boolean): boolean | { error: string } => {
    if (value === undefined || value === null) return def;
    if (typeof value !== "boolean") return { error: `${label} must be a boolean` };
    return value;
  };
  const not_for_discount = parseFlag(body.notForDiscount ?? body.not_for_discount, "notForDiscount", false);
  if (typeof not_for_discount === "object") return not_for_discount;
  const allow_price_change = parseFlag(body.allowPriceChange ?? body.allow_price_change, "allowPriceChange", true);
  if (typeof allow_price_change === "object") return allow_price_change;
  const allow_below_cost_sale = parseFlag(body.allowBelowCostSale ?? body.allow_below_cost_sale, "allowBelowCostSale", true);
  if (typeof allow_below_cost_sale === "object") return allow_below_cost_sale;
  const no_barcode_print = parseFlag(body.noBarcodePrint ?? body.no_barcode_print, "noBarcodePrint", false);
  if (typeof no_barcode_print === "object") return no_barcode_print;
  const floating_price = parseFlag(body.floatingPrice ?? body.floating_price, "floatingPrice", false);
  if (typeof floating_price === "object") return floating_price;
  const user_price = parseFlag(body.userPrice ?? body.user_price, "userPrice", true);
  if (typeof user_price === "object") return user_price;

  // (Dec 2) Default Discount: { type: 'flat_off', amountPaisa } |
  // { type: 'percent_off', percent } | null (clear). Absent =
  // undefined (the scheme is left alone). A zero value clears, the
  // same as null — the form sends null for blank/0, and a direct
  // API caller gets the same honest meaning.
  let default_discount: ProductInput["default_discount"];
  // NB: not `??` — an explicit null (clear) must not fall through
  // to the snake_case spelling and read as absent.
  const rawDiscount =
    body.defaultDiscount !== undefined ? body.defaultDiscount : body.default_discount;
  if (rawDiscount !== undefined) {
    if (rawDiscount === null) {
      default_discount = null;
    } else if (typeof rawDiscount !== "object" || Array.isArray(rawDiscount)) {
      return { error: "defaultDiscount must be an object or null" };
    } else {
      const dd = rawDiscount as Record<string, unknown>;
      if (dd.type === "flat_off") {
        const amt = asPaisa(dd.amountPaisa ?? dd.amount_paisa);
        if (amt === null || amt > MAX_PRICE_PAISA) {
          return { error: "Default discount amount must be a valid non-negative amount" };
        }
        default_discount = amt === 0 ? null : { type: "flat_off", amount_paisa: amt };
      } else if (dd.type === "percent_off") {
        const pct = dd.percent;
        if (
          typeof pct !== "number" ||
          !Number.isFinite(pct) ||
          pct < 0 ||
          pct > 100 ||
          Math.abs(pct * 1000 - Math.round(pct * 1000)) > 1e-6
        ) {
          return { error: "Default discount percent must be a number between 0 and 100 (up to 3 decimal places)" };
        }
        default_discount = pct === 0 ? null : { type: "percent_off", percent: pct };
      } else {
        return { error: "defaultDiscount type must be 'flat_off' or 'percent_off'" };
      }
    }
  }

  return {
    sku,
    barcode,
    name,
    brand,
    category,
    department_id,
    is_sellable,
    shelf_life_days,
    cost_paisa: cost.state === "value" ? cost.paisa : 0,
    retail_price_paisa: retail.paisa,
    // Wholesale defaults to the retail price when not given — a shop
    // that sells at one price should not have to type it twice.
    wholesale_price_paisa:
      wholesale.state === "value" ? wholesale.paisa : retail.paisa,
    base_unit,
    photo_url,
    is_active: is_active ?? true,
    low_stock_alert,
    units,
    line_item_id,
    subcategory_id,
    product_group_id,
    supplier_id,
    tax_code,
    purchase_tax_percent,
    purchase_tax_basis,
    sales_tax_mode,
    sales_tax_percent,
    sales_tax_value_paisa,
    optimal_stock,
    maximum_stock,
    technical_detail,
    internal_comments,
    price_effective_date,
    product_type,
    age_group,
    packaging_type,
    cal_season,
    product_gender,
    quality,
    life_type,
    acquire_type,
    purchase_type,
    additional_attribute,
    not_for_discount,
    allow_price_change,
    allow_below_cost_sale,
    no_barcode_print,
    floating_price,
    user_price,
    default_discount,
  };
}
