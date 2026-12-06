// Per-module CSV backup (export) & import — the pure half.
//
// The owner thinks in RUPEES and in kitchen units (kg, L); the
// database thinks in paisa and base units (g, ml). Every conversion
// here is exact integer/string maths — no float ever touches money:
//   * rupees → paisa parses the decimal string digit by digit.
//   * an ingredient rate is stored as milli-paisa per base unit;
//     Rs-per-kg → milli-per-g is paisa × 1000 / 1000 — always whole.
//   * quantities travel as decimal strings (pg numeric), scaled by
//     1000 through integer arithmetic, so 0.8 kg is exactly 800 g.
//
// Import semantics (also stated on the Backup & Import page):
//   * Rows match by natural key (item SKU — or exact name when the
//     SKU cell is blank; ingredient name; recipe dish SKU; customer
//     phone; supplier name; staff email). A match updates, no match
//     creates. Rows ABSENT from the file are never deleted.
//   * A blank cell means "leave the current value as it is" on an
//     update, and "default" on a create.
//   * A row that cannot be understood is an ERROR row: it is listed
//     with its row number and reason, and it is never applied.

import { parseCsv, toCsvValue } from "./csv.ts";

export const MODULES = [
  "items",
  "ingredients",
  "recipes",
  "customers",
  "suppliers",
  "staff",
] as const;
export type ModuleName = (typeof MODULES)[number];

export function isModuleName(v: unknown): v is ModuleName {
  return typeof v === "string" && (MODULES as readonly string[]).includes(v);
}

export interface RowError {
  row: number;
  message: string;
}

export interface ParseOutcome<T> {
  drafts: T[];
  errors: RowError[];
}

// ---------------------------------------------------------------------
// Money + quantity conversions (exact)
// ---------------------------------------------------------------------

/** "74.25" → 7425 · "1,400" → 140000 · "1400.5" → 140050. Null when
 *  the text is not a clean non-negative rupee amount (≤ 2 decimals). */
export function rupeesToPaisa(raw: string): number | null {
  const t = raw.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const paisa = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return Number.isSafeInteger(paisa) ? paisa : null;
}

/** 7425 → "74.25" · 140000 → "1400.00" · 50 → "0.50". Always exact. */
export function paisaToRupees(paisa: number): string {
  const sign = paisa < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(paisa));
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}${whole}.${frac}`;
}

export type RatePer = "kg" | "g" | "L" | "ml" | "piece";

const RATE_PER_BASE_UNITS: Record<RatePer, number> = {
  kg: 1000,
  g: 1,
  L: 1000,
  ml: 1,
  piece: 1,
};

/**
 * A rate typed as rupees per `per` → milli-paisa per BASE unit.
 * milli = paisa × 1000 / baseUnits(per) — with per ∈ {kg, L} the
 * divisor is 1000 so the result is exactly the paisa figure; with
 * per ∈ {g, ml, piece} it is paisa × 1000. Always a whole number.
 */
export function rateToMilliPaisa(rupeesRaw: string, per: RatePer): number | null {
  const paisa = rupeesToPaisa(rupeesRaw);
  if (paisa === null) return null;
  return (paisa * 1000) / RATE_PER_BASE_UNITS[per];
}

/** Inverse of rateToMilliPaisa for export (exact when `per` is the
 *  family unit — kg / L / piece — which is what export always uses). */
export function milliPaisaToRate(milli: number, per: RatePer): string {
  const paisa = (milli * RATE_PER_BASE_UNITS[per]) / 1000;
  return paisaToRupees(paisa);
}

/** The display/export rate unit for an ingredient's base unit. */
export function ratePerForUnit(unit: string): RatePer {
  if (unit === "g" || unit === "kg") return "kg";
  if (unit === "ml" || unit === "l") return "L";
  return "piece";
}

const QTY_RE = /^\d+(\.\d{1,3})?$/;

const UNIT_GRAM_EQUIV: Record<string, number> = {
  g: 1,
  kg: 1000,
  ml: 1,
  l: 1000,
  pcs: 1,
};

function unitFamily(unit: string): string | null {
  if (unit === "g" || unit === "kg") return "weight";
  if (unit === "ml" || unit === "l") return "volume";
  if (unit === "pcs") return "count";
  return null;
}

/**
 * Convert a typed quantity between units of one family, exactly:
 * "0.8" kg→g = "800.000" · "800" g→kg = "0.800" · "150" g→g = "150.000".
 * Returns null when the units are strangers (kg→ml) or the result
 * would need more than 3 decimals (0.5 g in a kg ingredient).
 */
export function convertQtyString(
  qtyRaw: string,
  fromUnit: string,
  toUnit: string,
): string | null {
  const t = qtyRaw.trim();
  if (!QTY_RE.test(t)) return null;
  const famFrom = unitFamily(fromUnit);
  const famTo = unitFamily(toUnit);
  if (!famFrom || famFrom !== famTo) return null;
  const [whole, frac = ""] = t.split(".");
  const milliQty = Number(whole) * 1000 + Number((frac + "000").slice(0, 3));
  const numerator = milliQty * UNIT_GRAM_EQUIV[fromUnit];
  const divisor = UNIT_GRAM_EQUIV[toUnit];
  if (numerator % divisor !== 0) return null;
  const outMilli = numerator / divisor; // thousandths of toUnit
  const outWhole = Math.floor(outMilli / 1000);
  const outFrac = String(outMilli % 1000).padStart(3, "0");
  return `${outWhole}.${outFrac}`;
}

/** Parse a plain boolean cell: true/false/1/0/yes/no; blank → null. */
export function parseBoolCell(raw: string): boolean | null {
  const t = raw.trim().toLowerCase();
  if (t === "") return null;
  if (["true", "1", "yes", "y"].includes(t)) return true;
  if (["false", "0", "no", "n"].includes(t)) return false;
  return null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Strict YYYY-MM-DD calendar-date check. */
export function isDateCell(raw: string): boolean {
  const t = raw.trim();
  if (!DATE_RE.test(t)) return false;
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t;
}

// ---------------------------------------------------------------------
// CSV framing shared by every module
// ---------------------------------------------------------------------

export function rowsToCsv(rows: readonly (readonly (string | number | null | undefined)[])[]): string {
  return (
    rows
      .map((r) => r.map((c) => toCsvValue(c == null ? "" : String(c))).join(","))
      .join("\r\n") + "\r\n"
  );
}

interface FramedCsv {
  /** header name (lowercased) → column index */
  cols: Map<string, number>;
  /** data rows with their 1-based file row numbers (header = row 1) */
  rows: { row: number; get: (name: string) => string }[];
}

export function frameCsv(
  text: string,
  required: string[],
): { ok: true; frame: FramedCsv } | { ok: false; errors: RowError[] } {
  const parsed = parseCsv(text.replace(/^\uFEFF/, ""));
  if (parsed.length === 0) {
    return { ok: false, errors: [{ row: 1, message: "The file is empty" }] };
  }
  const header = parsed[0].map((h) => h.trim().toLowerCase());
  const cols = new Map<string, number>();
  header.forEach((h, i) => {
    if (h && !cols.has(h)) cols.set(h, i);
  });
  const missing = required.filter((r) => !cols.has(r));
  if (missing.length > 0) {
    return {
      ok: false,
      errors: [
        {
          row: 1,
          message: `Missing column(s): ${missing.join(", ")} — download a fresh export or the template to see the right headings`,
        },
      ],
    };
  }
  const rows = parsed
    .slice(1)
    .map((cells, i) => ({
      row: i + 2,
      get: (name: string) => {
        const idx = cols.get(name);
        return idx === undefined ? "" : (cells[idx] ?? "").trim();
      },
      blank: cells.every((c) => c.trim() === ""),
    }))
    // Fully blank lines are ignored (parseCsv already drops them;
    // this also covers all-empty ",,," records). Row numbers count
    // records with the header as row 1 — exact for any file without
    // blank lines, which is every exported/template file.
    .filter((r) => !r.blank)
    .map(({ row, get }) => ({ row, get }));
  return { ok: true, frame: { cols, rows } };
}

// ---------------------------------------------------------------------
// Module definitions: headers, templates, export headers
// ---------------------------------------------------------------------

export const MODULE_META: Record<
  ModuleName,
  { label: string; blurb: string; headers: string[]; example: string[] }
> = {
  items: {
    label: "Menu Items",
    blurb: "Items with their category and prices. Fill variant_name + variant_price_rs on extra rows under the same item to add sizes (Half / Full).",
    headers: ["sku", "item_name", "category", "price_rs", "variant_name", "variant_price_rs", "description", "name_ur", "is_available"],
    example: ["101", "Chicken Karahi", "Karahi", "1450", "Half", "750", "Desi ghee karahi", "", "true"],
  },
  ingredients: {
    label: "Ingredients",
    blurb: "The rate is what you pay per kg / litre / piece. Section and supplier must already exist (create them in Inventory / Suppliers first). Purchase unit + purchase unit qty say how you buy it — the qty counts in the ingredient's own unit (20000 for a 20 kg bag of a gram ingredient) — give both or neither.",
    headers: ["name", "unit", "rate_rs", "rate_per", "reorder_level", "category", "section", "supplier", "purchase_unit", "purchase_unit_qty"],
    example: ["Chicken", "g", "495", "kg", "2000", "Meat", "Pakistani", "ABC Traders", "bag", "20000"],
  },
  recipes: {
    label: "Recipes",
    blurb: "One row per recipe line. All rows for a dish together are its full recipe — importing replaces that dish's lines with the file's lines. Dishes not in the file are not touched.",
    headers: ["dish_sku", "dish_name", "variant_name", "line_type", "line_name", "qty", "unit", "cost_rs"],
    example: ["101", "Chicken Karahi", "", "ingredient", "Chicken", "150", "g", ""],
  },
  customers: {
    label: "Customers",
    blurb: "Matched by phone number — the same number never creates a second customer.",
    headers: ["name", "phone", "phone2", "email", "address", "notes", "date_of_birth"],
    example: ["Ahmed Raza", "0300 1234567", "", "ahmed@example.com", "Main Bazaar, Hasilpur", "", "1990-05-14"],
  },
  suppliers: {
    label: "Suppliers",
    blurb: "Matched by supplier name.",
    headers: ["name", "contact_name", "phone", "email", "address", "notes", "is_active"],
    example: ["ABC Traders", "Bilal", "0321 7654321", "", "Grain Market", "", "true"],
  },
  staff: {
    label: "Staff",
    blurb: "Profile columns only — never passwords or PINs. New accounts are created switched off; set their password in Staff afterwards. Your own account is never changed by an import.",
    headers: ["email", "full_name", "role", "branch", "section", "phone", "is_active", "designation", "salary_type", "monthly_salary_rs", "daily_rate_rs", "join_date"],
    example: ["cook@example.com", "Muhammad Ramzan", "kitchen", "Main Branch", "", "0300 1112223", "true", "Cook", "fixed", "30000", "", "2026-01-15"],
  },
};

// ---------------------------------------------------------------------
// Drafts — what a file row claims, before it meets the database
// ---------------------------------------------------------------------

export interface ItemDraft {
  row: number;
  sku: string;
  name: string;
  categoryName: string;
  pricePaisa: number | null;
  description: string;
  nameUr: string;
  isAvailable: boolean | null;
  variants: { name: string; pricePaisa: number }[];
}

export function parseItemsCsv(text: string): ParseOutcome<ItemDraft> {
  const framed = frameCsv(text, ["item_name", "category", "price_rs"]);
  if (!framed.ok) return { drafts: [], errors: framed.errors };
  const errors: RowError[] = [];
  const byKey = new Map<string, ItemDraft>();
  const order: ItemDraft[] = [];
  for (const r of framed.frame.rows) {
    const name = r.get("item_name");
    const sku = r.get("sku");
    const category = r.get("category");
    const variantName = r.get("variant_name");
    if (!name && !sku) {
      errors.push({ row: r.row, message: "Row has neither an item name nor a SKU" });
      continue;
    }
    if (!category) {
      errors.push({ row: r.row, message: "Category is required" });
      continue;
    }
    const key = sku ? `sku:${sku.toLowerCase()}` : `name:${name.toLowerCase()}`;
    let draft = byKey.get(key);
    if (!draft) {
      // Price may ride on any row of the item (a variant row can come
      // first in a hand-made file); a missing price is only an error
      // when a NEW item is created from it (decided against the DB).
      const priceRaw = r.get("price_rs");
      const price = priceRaw === "" ? null : rupeesToPaisa(priceRaw);
      if (priceRaw !== "" && price === null) {
        errors.push({ row: r.row, message: `Price "${priceRaw}" is not a valid rupee amount` });
        continue;
      }
      draft = {
        row: r.row,
        sku,
        name,
        categoryName: category,
        pricePaisa: price,
        description: r.get("description"),
        nameUr: r.get("name_ur"),
        isAvailable: parseBoolCell(r.get("is_available")),
        variants: [],
      };
      byKey.set(key, draft);
      order.push(draft);
    } else {
      if (draft.pricePaisa === null && r.get("price_rs") !== "") {
        const price = rupeesToPaisa(r.get("price_rs"));
        if (price !== null) draft.pricePaisa = price;
      }
      if (!draft.name && name) draft.name = name;
    }
    if (variantName) {
      const vPrice = rupeesToPaisa(r.get("variant_price_rs"));
      if (vPrice === null) {
        errors.push({ row: r.row, message: `Variant price "${r.get("variant_price_rs")}" is not a valid rupee amount` });
        continue;
      }
      const existing = draft.variants.find(
        (v) => v.name.toLowerCase() === variantName.toLowerCase(),
      );
      if (existing) existing.pricePaisa = vPrice;
      else draft.variants.push({ name: variantName, pricePaisa: vPrice });
    }
  }
  return { drafts: order, errors };
}

export interface IngredientDraft {
  row: number;
  name: string;
  unit: string;
  rateMilli: number | null;
  /** The rate_per cell as typed (lowercased), for the family check. */
  ratePer: string;
  reorderLevel: string;
  category: string;
  sectionName: string;
  supplierName: string;
  /** How the ingredient is bought (Train 41, G8): the purchase
   *  unit's name and how many of the file's `unit`s one purchase
   *  unit holds — both blank when the row does not carry them. */
  purchaseUnitLabel: string;
  purchaseUnitQty: string;
}

export function parseIngredientsCsv(text: string): ParseOutcome<IngredientDraft> {
  const framed = frameCsv(text, ["name", "unit"]);
  if (!framed.ok) return { drafts: [], errors: framed.errors };
  const errors: RowError[] = [];
  const drafts: IngredientDraft[] = [];
  for (const r of framed.frame.rows) {
    const name = r.get("name");
    const unit = r.get("unit").toLowerCase();
    if (!name) {
      errors.push({ row: r.row, message: "Ingredient name is required" });
      continue;
    }
    if (!["g", "kg", "ml", "l", "pcs"].includes(unit)) {
      errors.push({ row: r.row, message: `Unit "${r.get("unit")}" must be one of g, kg, ml, l, pcs` });
      continue;
    }
    let rateMilli: number | null = null;
    let ratePer = "";
    const rateRaw = r.get("rate_rs");
    if (rateRaw) {
      const perRaw = (r.get("rate_per") || ratePerForUnit(unit)).toLowerCase();
      const PER_MAP: Record<string, RatePer> = {
        kg: "kg",
        g: "g",
        l: "L",
        ml: "ml",
        piece: "piece",
      };
      const per = PER_MAP[perRaw];
      if (!per) {
        errors.push({ row: r.row, message: `rate_per "${r.get("rate_per")}" must be kg, g, L, ml or piece` });
        continue;
      }
      ratePer = perRaw;
      rateMilli = rateToMilliPaisa(rateRaw, per);
      if (rateMilli === null) {
        errors.push({ row: r.row, message: `Rate "${rateRaw}" is not a valid rupee amount` });
        continue;
      }
    }
    const reorder = r.get("reorder_level");
    // Reorder level is a quantity in the ingredient's OWN unit
    // (2000 for a gram ingredient means 2000 g) — stored as typed.
    if (reorder && !QTY_RE.test(reorder)) {
      errors.push({ row: r.row, message: `Reorder level "${reorder}" is not a valid quantity` });
      continue;
    }
    // Purchase unit (Train 41, G8): label + qty go together or not
    // at all — the same both-or-neither rule the create/edit forms
    // enforce (parseCustomFields). The qty counts in the row's own
    // unit, exactly as typed (a 20 kg bag of a gram ingredient is
    // written 20000 by the person filling the sheet, the same
    // convention as reorder_level).
    const purchaseUnitLabel = r.get("purchase_unit");
    const purchaseUnitQty = r.get("purchase_unit_qty");
    if ((purchaseUnitLabel === "") !== (purchaseUnitQty === "")) {
      errors.push({
        row: r.row,
        message: "Purchase unit and purchase unit qty go together — give both (e.g. bag and 20000) or neither",
      });
      continue;
    }
    if (purchaseUnitLabel.length > 40) {
      errors.push({ row: r.row, message: "Purchase unit name is too long (40 characters at most)" });
      continue;
    }
    if (purchaseUnitQty && (!QTY_RE.test(purchaseUnitQty) || Number(purchaseUnitQty) <= 0)) {
      errors.push({ row: r.row, message: `Purchase unit qty "${purchaseUnitQty}" is not a valid quantity` });
      continue;
    }
    drafts.push({
      row: r.row,
      name,
      unit,
      rateMilli,
      ratePer,
      reorderLevel: reorder,
      category: r.get("category"),
      sectionName: r.get("section"),
      supplierName: r.get("supplier"),
      purchaseUnitLabel,
      purchaseUnitQty,
    });
  }
  return { drafts, errors };
}

export interface RecipeLineDraft {
  type: "ingredient" | "other";
  name: string;
  /** Quantity exactly as typed; the server converts it into the
   *  ingredient's own base unit (with an exactness check). */
  qty: string;
  unit: string;
  costPaisa: number | null;
}

export interface RecipeDraft {
  row: number;
  dishSku: string;
  dishName: string;
  variantName: string;
  lines: RecipeLineDraft[];
}

export function parseRecipesCsv(text: string): ParseOutcome<RecipeDraft> {
  const framed = frameCsv(text, ["dish_sku", "line_type", "line_name", "qty", "unit"]);
  if (!framed.ok) return { drafts: [], errors: framed.errors };
  const errors: RowError[] = [];
  const byKey = new Map<string, RecipeDraft>();
  const order: RecipeDraft[] = [];
  for (const r of framed.frame.rows) {
    const sku = r.get("dish_sku");
    const typeRaw = r.get("line_type").toLowerCase();
    const lineName = r.get("line_name");
    if (!sku) {
      errors.push({ row: r.row, message: "Dish SKU is required" });
      continue;
    }
    if (typeRaw !== "ingredient" && typeRaw !== "other") {
      errors.push({ row: r.row, message: `line_type "${r.get("line_type")}" must be "ingredient" or "other"` });
      continue;
    }
    if (!lineName) {
      errors.push({ row: r.row, message: "Line name is required" });
      continue;
    }
    const unit = r.get("unit").toLowerCase();
    let costPaisa: number | null = null;
    if (typeRaw === "ingredient") {
      if (!["g", "kg", "ml", "l", "pcs"].includes(unit)) {
        errors.push({ row: r.row, message: `Unit "${r.get("unit")}" must be g, kg, ml, l or pcs` });
        continue;
      }
      if (!QTY_RE.test(r.get("qty"))) {
        errors.push({ row: r.row, message: `Quantity "${r.get("qty")}" is not valid` });
        continue;
      }
    } else {
      // "Other" lines (masala, coal): qty is a plain count in the
      // line's own unit; cost_rs is the per-serving cost in rupees.
      if (!QTY_RE.test(r.get("qty"))) {
        errors.push({ row: r.row, message: `Quantity "${r.get("qty")}" is not valid` });
        continue;
      }
      if (!unit) {
        errors.push({ row: r.row, message: "An 'other' line needs its unit (e.g. pcs, pack)" });
        continue;
      }
      const costRaw = r.get("cost_rs");
      if (costRaw) {
        costPaisa = rupeesToPaisa(costRaw);
        if (costPaisa === null) {
          errors.push({ row: r.row, message: `Cost "${costRaw}" is not a valid rupee amount` });
          continue;
        }
      }
    }
    const variantName = r.get("variant_name");
    const key = `${sku.toLowerCase()}::${variantName.toLowerCase()}`;
    let draft = byKey.get(key);
    if (!draft) {
      draft = {
        row: r.row,
        dishSku: sku,
        dishName: r.get("dish_name"),
        variantName,
        lines: [],
      };
      byKey.set(key, draft);
      order.push(draft);
    }
    draft.lines.push({
      type: typeRaw,
      name: lineName,
      qty: r.get("qty"),
      unit,
      costPaisa,
    });
  }
  return { drafts: order, errors };
}

export interface CustomerDraft {
  row: number;
  name: string;
  phone: string;
  phone2: string;
  email: string;
  address: string;
  notes: string;
  dob: string;
}

export function parseCustomersCsv(text: string): ParseOutcome<CustomerDraft> {
  const framed = frameCsv(text, ["name", "phone"]);
  if (!framed.ok) return { drafts: [], errors: framed.errors };
  const errors: RowError[] = [];
  const drafts: CustomerDraft[] = [];
  for (const r of framed.frame.rows) {
    const name = r.get("name");
    const phone = r.get("phone");
    if (!name) {
      errors.push({ row: r.row, message: "Customer name is required" });
      continue;
    }
    if (!phone) {
      errors.push({ row: r.row, message: "Phone is required — customers are matched by phone" });
      continue;
    }
    const dob = r.get("date_of_birth");
    if (dob && !isDateCell(dob)) {
      errors.push({ row: r.row, message: `Date of birth "${dob}" must be YYYY-MM-DD` });
      continue;
    }
    drafts.push({
      row: r.row,
      name,
      phone,
      phone2: r.get("phone2"),
      email: r.get("email"),
      address: r.get("address"),
      notes: r.get("notes"),
      dob,
    });
  }
  return { drafts, errors };
}

export interface SupplierDraft {
  row: number;
  name: string;
  contactName: string;
  phone: string;
  email: string;
  address: string;
  notes: string;
  isActive: boolean | null;
}

export function parseSuppliersCsv(text: string): ParseOutcome<SupplierDraft> {
  const framed = frameCsv(text, ["name"]);
  if (!framed.ok) return { drafts: [], errors: framed.errors };
  const errors: RowError[] = [];
  const drafts: SupplierDraft[] = [];
  for (const r of framed.frame.rows) {
    const name = r.get("name");
    if (!name) {
      errors.push({ row: r.row, message: "Supplier name is required" });
      continue;
    }
    drafts.push({
      row: r.row,
      name,
      contactName: r.get("contact_name"),
      phone: r.get("phone"),
      email: r.get("email"),
      address: r.get("address"),
      notes: r.get("notes"),
      isActive: parseBoolCell(r.get("is_active")),
    });
  }
  return { drafts, errors };
}

export interface StaffDraft {
  row: number;
  email: string;
  fullName: string;
  role: string;
  branchName: string;
  sectionName: string;
  phone: string;
  isActive: boolean | null;
  designation: string;
  salaryType: string;
  monthlySalaryPaisa: number | null;
  dailyRatePaisa: number | null;
  joinDate: string;
}

export function parseStaffCsv(text: string): ParseOutcome<StaffDraft> {
  const framed = frameCsv(text, ["email", "full_name", "role"]);
  if (!framed.ok) return { drafts: [], errors: framed.errors };
  const errors: RowError[] = [];
  const drafts: StaffDraft[] = [];
  for (const r of framed.frame.rows) {
    const email = r.get("email").toLowerCase();
    const fullName = r.get("full_name");
    const role = r.get("role").toLowerCase();
    if (!email || !email.includes("@")) {
      errors.push({ row: r.row, message: "A valid email is required — staff are matched by email" });
      continue;
    }
    if (!fullName) {
      errors.push({ row: r.row, message: "Full name is required" });
      continue;
    }
    if (!role) {
      errors.push({ row: r.row, message: "Role is required" });
      continue;
    }
    const salaryType = r.get("salary_type").toLowerCase();
    if (salaryType && salaryType !== "fixed" && salaryType !== "per_day") {
      errors.push({ row: r.row, message: `salary_type "${r.get("salary_type")}" must be "fixed" or "per_day"` });
      continue;
    }
    let monthly: number | null = null;
    let daily: number | null = null;
    if (r.get("monthly_salary_rs")) {
      monthly = rupeesToPaisa(r.get("monthly_salary_rs"));
      if (monthly === null) {
        errors.push({ row: r.row, message: `Monthly salary "${r.get("monthly_salary_rs")}" is not a valid rupee amount` });
        continue;
      }
    }
    if (r.get("daily_rate_rs")) {
      daily = rupeesToPaisa(r.get("daily_rate_rs"));
      if (daily === null) {
        errors.push({ row: r.row, message: `Daily rate "${r.get("daily_rate_rs")}" is not a valid rupee amount` });
        continue;
      }
    }
    const joinDate = r.get("join_date");
    if (joinDate && !isDateCell(joinDate)) {
      errors.push({ row: r.row, message: `Join date "${joinDate}" must be YYYY-MM-DD` });
      continue;
    }
    drafts.push({
      row: r.row,
      email,
      fullName,
      role,
      branchName: r.get("branch"),
      sectionName: r.get("section"),
      phone: r.get("phone"),
      isActive: parseBoolCell(r.get("is_active")),
      designation: r.get("designation"),
      salaryType,
      monthlySalaryPaisa: monthly,
      dailyRatePaisa: daily,
      joinDate,
    });
  }
  return { drafts, errors };
}

export function parseModuleCsv(
  module: ModuleName,
  text: string,
): ParseOutcome<unknown> {
  switch (module) {
    case "items":
      return parseItemsCsv(text);
    case "ingredients":
      return parseIngredientsCsv(text);
    case "recipes":
      return parseRecipesCsv(text);
    case "customers":
      return parseCustomersCsv(text);
    case "suppliers":
      return parseSuppliersCsv(text);
    case "staff":
      return parseStaffCsv(text);
  }
}

/** The blank template for a module: headers + the one example row. */
export function moduleTemplateCsv(module: ModuleName): string {
  const meta = MODULE_META[module];
  return "\uFEFF" + rowsToCsv([meta.headers, meta.example]);
}
