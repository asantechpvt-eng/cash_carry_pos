// Per-module CSV export + import — the database half.
//
// buildModulePlan resolves every file row against the tenant's live
// data and returns a preview (creates / updates / skipped / errors)
// plus a `run()` that applies exactly the valid rows. The preview
// route calls buildModulePlan and throws run() away; the apply route
// calls buildModulePlan INSIDE its transaction and then run() — so
// what was previewed is what lands, and the whole import is one
// transaction (any database error rolls every row back).
//
// Every query runs on the caller's tenant-scoped client (RLS), so a
// row belonging to another restaurant can never be matched, read or
// written from here.

import type { PoolClient } from "pg";
import {
  convertQtyString,
  milliPaisaToRate,
  paisaToRupees,
  parseModuleCsv,
  ratePerForUnit,
  rowsToCsv,
  type IngredientDraft,
  type ModuleName,
  type RecipeDraft,
  type RowError,
} from "./module-csv";
import { normalizePhone } from "./customers";
import { isStaffRole } from "./staff-roles";

type Row = Record<string, unknown>;

async function rows(
  client: PoolClient,
  sql: string,
  params: unknown[] = [],
): Promise<Row[]> {
  const res = await client.query(sql, params as never[]);
  return res.rows as Row[];
}

const s = (v: unknown): string => (v == null ? "" : String(v));
const n = (v: unknown): number => (v == null ? 0 : Number(v));

/** pg returns DATE columns as Date (or string) depending on driver
 *  config — normalise to YYYY-MM-DD either way. */
function dateCell(v: unknown): string {
  if (v == null || v === "") return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/** A trimmed numeric column, as typed (pg numeric → string already). */
function numCell(v: unknown): string {
  if (v == null) return "";
  const t = String(v);
  return t.includes(".") ? t.replace(/\.?0+$/, "") : t;
}

export interface ModuleImportResult {
  module: ModuleName;
  creates: number;
  updates: number;
  skipped: number;
  errors: RowError[];
  details: string[];
}

interface Plan {
  result: ModuleImportResult;
  run: () => Promise<void>;
}

function baseResult(module: ModuleName): ModuleImportResult {
  return { module, creates: 0, updates: 0, skipped: 0, errors: [], details: [] };
}

/** Rows whose file values already match the database are reported as
 *  skipped ("already up to date"), never as updates — a preview must
 *  show exactly what WOULD change. */
function noteUnchanged(result: ModuleImportResult, count: number) {
  if (count > 0) {
    result.details.push(
      `${count} row(s) already matched the file exactly — no change needed`,
    );
  }
}

// =====================================================================
// EXPORTS — tenant rows → CSV text (BOM added by the route)
// =====================================================================

export async function exportModuleCsv(
  client: PoolClient,
  module: ModuleName,
): Promise<string> {
  switch (module) {
    case "items": {
      const items = await rows(
        client,
        `SELECT i.id, i.sku, i.name, c.name AS category, i.price_paisa,
                i.description, i.name_ur, i.is_available
           FROM menu_items i
           LEFT JOIN menu_categories c ON c.id = i.category_id
          ORDER BY i.sort_order, i.name`,
      );
      const variants = await rows(
        client,
        `SELECT item_id, name, price_paisa, price_delta_paisa
           FROM item_variants ORDER BY sort_order, name`,
      );
      const byItem = new Map<string, Row[]>();
      for (const v of variants) {
        const list = byItem.get(s(v.item_id)) ?? [];
        list.push(v);
        byItem.set(s(v.item_id), list);
      }
      const out: (string | number)[][] = [
        ["sku", "item_name", "category", "price_rs", "variant_name", "variant_price_rs", "description", "name_ur", "is_available"],
      ];
      for (const it of items) {
        const price = n(it.price_paisa);
        out.push([
          s(it.sku),
          s(it.name),
          s(it.category),
          paisaToRupees(price),
          "",
          "",
          s(it.description),
          s(it.name_ur),
          it.is_available === false ? "false" : "true",
        ]);
        for (const v of byItem.get(s(it.id)) ?? []) {
          const vPrice =
            v.price_paisa == null ? price + n(v.price_delta_paisa) : n(v.price_paisa);
          out.push([
            s(it.sku),
            s(it.name),
            s(it.category),
            paisaToRupees(price),
            s(v.name),
            paisaToRupees(vPrice),
            "",
            "",
            "",
          ]);
        }
      }
      return rowsToCsv(out);
    }
    case "ingredients": {
      const list = await rows(
        client,
        `SELECT g.name, g.unit, g.cost_rate_milli_paisa, g.reorder_level,
                g.category, sec.name AS section, sup.name AS supplier,
                g.purchase_unit_label, g.purchase_unit_qty
           FROM ingredients g
           LEFT JOIN inventory_sections sec ON sec.id = g.section_id
           LEFT JOIN suppliers sup ON sup.id = g.supplier_id
          ORDER BY g.sort_order, g.name`,
      );
      const out: (string | number)[][] = [
        ["name", "unit", "rate_rs", "rate_per", "reorder_level", "category", "section", "supplier", "purchase_unit", "purchase_unit_qty"],
      ];
      for (const g of list) {
        const per = ratePerForUnit(s(g.unit));
        out.push([
          s(g.name),
          s(g.unit),
          milliPaisaToRate(n(g.cost_rate_milli_paisa), per),
          per,
          numCell(g.reorder_level),
          s(g.category),
          s(g.section),
          s(g.supplier),
          s(g.purchase_unit_label),
          numCell(g.purchase_unit_qty),
        ]);
      }
      return rowsToCsv(out);
    }
    case "recipes": {
      const recipes = await rows(
        client,
        `SELECT r.id, i.sku AS dish_sku, i.name AS dish_name, v.name AS variant_name
           FROM recipes r
           JOIN menu_items i ON i.id = r.menu_item_id
           LEFT JOIN item_variants v ON v.id = r.variant_id
          ORDER BY i.name, v.name NULLS FIRST`,
      );
      const lines = await rows(
        client,
        `SELECT rl.recipe_id, rl.kind, ing.name AS ing_name, ing.unit AS ing_unit,
                rl.qty_per_unit, rl.custom_name, rl.custom_unit, rl.custom_cost_paisa
           FROM recipe_lines rl
           LEFT JOIN ingredients ing ON ing.id = rl.ingredient_id
          ORDER BY rl.created_at`,
      );
      const byRecipe = new Map<string, Row[]>();
      for (const l of lines) {
        const list = byRecipe.get(s(l.recipe_id)) ?? [];
        list.push(l);
        byRecipe.set(s(l.recipe_id), list);
      }
      const out: (string | number)[][] = [
        ["dish_sku", "dish_name", "variant_name", "line_type", "line_name", "qty", "unit", "cost_rs"],
      ];
      for (const r of recipes) {
        for (const l of byRecipe.get(s(r.id)) ?? []) {
          if (l.kind === "other") {
            out.push([
              s(r.dish_sku),
              s(r.dish_name),
              s(r.variant_name),
              "other",
              s(l.custom_name),
              numCell(l.qty_per_unit),
              s(l.custom_unit),
              l.custom_cost_paisa == null ? "" : paisaToRupees(n(l.custom_cost_paisa)),
            ]);
          } else {
            out.push([
              s(r.dish_sku),
              s(r.dish_name),
              s(r.variant_name),
              "ingredient",
              s(l.ing_name),
              numCell(l.qty_per_unit),
              s(l.ing_unit),
              "",
            ]);
          }
        }
      }
      return rowsToCsv(out);
    }
    case "customers": {
      const list = await rows(
        client,
        `SELECT name, phone, phone2, email, address, notes, date_of_birth
           FROM customers WHERE merged_into_id IS NULL ORDER BY name`,
      );
      const out: (string | number)[][] = [
        ["name", "phone", "phone2", "email", "address", "notes", "date_of_birth"],
      ];
      for (const c of list) {
        out.push([
          s(c.name),
          s(c.phone),
          s(c.phone2),
          s(c.email),
          s(c.address),
          s(c.notes),
          dateCell(c.date_of_birth),
        ]);
      }
      return rowsToCsv(out);
    }
    case "suppliers": {
      const list = await rows(
        client,
        `SELECT name, contact_name, phone, email, address, notes, is_active
           FROM suppliers ORDER BY name`,
      );
      const out: (string | number)[][] = [
        ["name", "contact_name", "phone", "email", "address", "notes", "is_active"],
      ];
      for (const sup of list) {
        out.push([
          s(sup.name),
          s(sup.contact_name),
          s(sup.phone),
          s(sup.email),
          s(sup.address),
          s(sup.notes),
          sup.is_active === false ? "false" : "true",
        ]);
      }
      return rowsToCsv(out);
    }
    case "staff": {
      const list = await rows(
        client,
        `SELECT u.email, u.full_name, r.name AS role, b.name AS branch,
                sec.name AS section, u.phone, u.is_active,
                p.designation, p.salary_type, p.monthly_salary_paisa,
                p.daily_rate_paisa, p.join_date
           FROM users u
           LEFT JOIN roles r ON r.id = u.role_id
           LEFT JOIN branches b ON b.id = u.branch_id
           LEFT JOIN inventory_sections sec ON sec.id = u.section_id
           LEFT JOIN employee_profiles p ON p.user_id = u.id
          ORDER BY u.full_name`,
      );
      const out: (string | number)[][] = [
        ["email", "full_name", "role", "branch", "section", "phone", "is_active", "designation", "salary_type", "monthly_salary_rs", "daily_rate_rs", "join_date"],
      ];
      for (const u of list) {
        out.push([
          s(u.email),
          s(u.full_name),
          s(u.role),
          s(u.branch),
          s(u.section),
          s(u.phone),
          u.is_active === false ? "false" : "true",
          s(u.designation),
          s(u.salary_type),
          u.monthly_salary_paisa == null ? "" : paisaToRupees(n(u.monthly_salary_paisa)),
          u.daily_rate_paisa == null ? "" : paisaToRupees(n(u.daily_rate_paisa)),
          dateCell(u.join_date),
        ]);
      }
      return rowsToCsv(out);
    }
  }
}

/** Expenses are export-only (no import — the books stay clean). */
export async function exportExpensesCsv(client: PoolClient): Promise<string> {
  const list = await rows(
    client,
    `SELECT e.expense_date, b.name AS branch, c.name AS category,
            e.amount_paisa, e.paid_from, e.status, e.note
       FROM expenses e
       JOIN branches b ON b.id = e.branch_id
       JOIN expense_categories c ON c.id = e.category_id
      ORDER BY e.expense_date DESC, e.created_at DESC`,
  );
  const out: (string | number)[][] = [
    ["date", "branch", "category", "amount_rs", "paid_from", "status", "note"],
  ];
  for (const e of list) {
    out.push([
      dateCell(e.expense_date),
      s(e.branch),
      s(e.category),
      paisaToRupees(n(e.amount_paisa)),
      s(e.paid_from),
      s(e.status),
      s(e.note),
    ]);
  }
  return rowsToCsv(out);
}

// =====================================================================
// PLANS
// =====================================================================

export async function buildModulePlan(
  client: PoolClient,
  tenantId: string,
  module: ModuleName,
  csvText: string,
  opts: { selfEmail: string },
): Promise<Plan> {
  switch (module) {
    case "items":
      return planItems(client, tenantId, csvText);
    case "ingredients":
      return planIngredients(client, tenantId, csvText);
    case "recipes":
      return planRecipes(client, tenantId, csvText);
    case "customers":
      return planCustomers(client, tenantId, csvText);
    case "suppliers":
      return planSuppliers(client, tenantId, csvText);
    case "staff":
      return planStaff(client, tenantId, csvText, opts.selfEmail);
  }
}

// ---------------------------------------------------------------- items

async function planItems(
  client: PoolClient,
  tenantId: string,
  csvText: string,
): Promise<Plan> {
  const result = baseResult("items");
  const { drafts, errors } = parseModuleCsv("items", csvText) as {
    drafts: import("./module-csv").ItemDraft[];
    errors: RowError[];
  };
  result.errors.push(...errors);

  const catRows = await rows(client, "SELECT id, name FROM menu_categories");
  const catByName = new Map<string, string>();
  const catAmbiguous = new Set<string>();
  for (const c of catRows) {
    const k = s(c.name).toLowerCase();
    if (catByName.has(k)) catAmbiguous.add(k);
    else catByName.set(k, s(c.id));
  }
  const itemRows = await rows(
    client,
    `SELECT id, sku, name, category_id, price_paisa, description, name_ur,
            is_available FROM menu_items`,
  );
  const bySku = new Map<string, Row>();
  const byName = new Map<string, Row>();
  for (const it of itemRows) {
    if (s(it.sku)) bySku.set(s(it.sku).toLowerCase(), it);
    const nk = s(it.name).toLowerCase();
    if (!byName.has(nk)) byName.set(nk, it);
  }
  const variantRows = await rows(
    client,
    "SELECT id, item_id, name, price_paisa, price_delta_paisa FROM item_variants",
  );
  const itemPriceById = new Map(itemRows.map((it) => [s(it.id), n(it.price_paisa)]));
  /** itemId → lower(variant name) → { id, effective price } */
  const variantsByItem = new Map<string, Map<string, { id: string; price: number }>>();
  for (const v of variantRows) {
    const m =
      variantsByItem.get(s(v.item_id)) ??
      new Map<string, { id: string; price: number }>();
    const price =
      v.price_paisa == null
        ? (itemPriceById.get(s(v.item_id)) ?? 0) + n(v.price_delta_paisa)
        : n(v.price_paisa);
    m.set(s(v.name).toLowerCase(), { id: s(v.id), price });
    variantsByItem.set(s(v.item_id), m);
  }

  const newCategories = new Map<string, string>(); // lower name → display name
  interface ItemOp {
    draft: (typeof drafts)[number];
    existingId: string | null;
    categoryKey: string;
    /** Whether the item row itself must be written. */
    writeItem: boolean;
    /** The item's price after this import (for variant deltas). */
    basePrice: number;
    /** lower(variant name) → what to do with it. */
    variantActions: Map<string, "create" | "update" | "same">;
  }
  const itemOps: ItemOp[] = [];
  let unchangedItems = 0;
  for (const d of drafts) {
    const catKey = d.categoryName.toLowerCase();
    if (catAmbiguous.has(catKey)) {
      result.errors.push({
        row: d.row,
        message: `Category "${d.categoryName}" exists more than once — rename one in Menu first`,
      });
      continue;
    }
    if (!catByName.has(catKey) && !newCategories.has(catKey)) {
      newCategories.set(catKey, d.categoryName);
    }
    const existing =
      (d.sku ? bySku.get(d.sku.toLowerCase()) : undefined) ??
      (d.name ? byName.get(d.name.toLowerCase()) : undefined);
    if (!existing && !d.name) {
      result.errors.push({
        row: d.row,
        message: "item_name is required for a new item",
      });
      continue;
    }
    if (!existing && d.pricePaisa === null) {
      result.errors.push({
        row: d.row,
        message: `Price is required for the new item "${d.name}"`,
      });
      continue;
    }
    const variantActions = new Map<string, "create" | "update" | "same">();
    if (!existing) {
      for (const v of d.variants) variantActions.set(v.name.toLowerCase(), "create");
      itemOps.push({
        draft: d,
        existingId: null,
        categoryKey: catKey,
        writeItem: true,
        basePrice: d.pricePaisa ?? 0,
        variantActions,
      });
      result.creates += 1 + d.variants.length;
      continue;
    }
    // Existing item: diff every field the file actually fills.
    const knownVariants = variantsByItem.get(s(existing.id));
    let anyVariantChange = false;
    for (const v of d.variants) {
      const known = knownVariants?.get(v.name.toLowerCase());
      if (!known) {
        variantActions.set(v.name.toLowerCase(), "create");
        result.creates += 1;
        anyVariantChange = true;
      } else if (known.price !== v.pricePaisa) {
        variantActions.set(v.name.toLowerCase(), "update");
        result.updates += 1;
        anyVariantChange = true;
      } else {
        variantActions.set(v.name.toLowerCase(), "same");
      }
    }
    const resolvedCatId = catByName.get(catKey);
    const itemChanged =
      (d.name !== "" && d.name !== s(existing.name)) ||
      (d.sku !== "" && d.sku.toLowerCase() !== s(existing.sku).toLowerCase()) ||
      resolvedCatId === undefined || // category will be created → assignment changes
      resolvedCatId !== (existing.category_id == null ? "" : s(existing.category_id)) ||
      (d.pricePaisa !== null && d.pricePaisa !== n(existing.price_paisa)) ||
      (d.description !== "" && d.description !== s(existing.description)) ||
      (d.nameUr !== "" && d.nameUr !== s(existing.name_ur)) ||
      (d.isAvailable !== null && d.isAvailable !== (existing.is_available !== false));
    if (itemChanged) result.updates += 1;
    if (!itemChanged && !anyVariantChange) {
      unchangedItems += 1;
      result.skipped += 1;
      continue;
    }
    itemOps.push({
      draft: d,
      existingId: s(existing.id),
      categoryKey: catKey,
      writeItem: itemChanged,
      basePrice: d.pricePaisa ?? n(existing.price_paisa),
      variantActions,
    });
  }
  noteUnchanged(result, unchangedItems);
  if (newCategories.size > 0) {
    result.details.push(
      `${newCategories.size} new ${newCategories.size === 1 ? "category" : "categories"} will be created: ${[...newCategories.values()].join(", ")}`,
    );
  }

  const run = async () => {
    const catIds = new Map(catByName);
    for (const [key, display] of newCategories) {
      const ins = await rows(
        client,
        "INSERT INTO menu_categories (tenant_id, name) VALUES ($1, $2) RETURNING id",
        [tenantId, display],
      );
      catIds.set(key, s(ins[0].id));
    }
    for (const op of itemOps) {
      const d = op.draft;
      const categoryId = catIds.get(op.categoryKey) ?? null;
      let itemId = op.existingId;
      if (itemId && !op.writeItem) {
        // Item row already matches; only variant writes may follow.
      } else if (itemId) {
        await client.query(
          `UPDATE menu_items
              SET name = CASE WHEN $2 = '' THEN name ELSE $2 END,
                  sku = COALESCE(NULLIF($3, ''), sku), category_id = $4,
                  price_paisa = COALESCE($5, price_paisa),
                  description = CASE WHEN $6 = '' THEN description ELSE $6 END,
                  name_ur = CASE WHEN $7 = '' THEN name_ur ELSE $7 END,
                  is_available = COALESCE($8, is_available)
            WHERE id = $1`,
          [
            itemId,
            d.name,
            d.sku,
            categoryId,
            d.pricePaisa,
            d.description,
            d.nameUr,
            d.isAvailable,
          ],
        );
      } else {
        const ins = await rows(
          client,
          `INSERT INTO menu_items
             (tenant_id, category_id, name, name_ur, sku, price_paisa, description, is_available)
           VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6, NULLIF($7, ''), COALESCE($8, true))
           RETURNING id`,
          [
            tenantId,
            categoryId,
            d.name,
            d.nameUr || null,
            d.sku,
            d.pricePaisa ?? 0,
            d.description,
            d.isAvailable,
          ],
        );
        itemId = s(ins[0].id);
      }
      const knownVariants =
        variantsByItem.get(itemId) ??
        new Map<string, { id: string; price: number }>();
      for (const v of d.variants) {
        const action = op.variantActions.get(v.name.toLowerCase()) ?? "create";
        if (action === "same") continue;
        const delta = v.pricePaisa - op.basePrice;
        const known = knownVariants.get(v.name.toLowerCase());
        if (action === "update" && known) {
          await client.query(
            "UPDATE item_variants SET price_paisa = $2, price_delta_paisa = $3 WHERE id = $1",
            [known.id, v.pricePaisa, delta],
          );
        } else {
          await client.query(
            `INSERT INTO item_variants (tenant_id, item_id, name, price_paisa, price_delta_paisa)
             VALUES ($1, $2, $3, $4, $5)`,
            [tenantId, itemId, v.name, v.pricePaisa, delta],
          );
        }
      }
    }
  };
  return { result, run };
}

// ------------------------------------------------------------ ingredients

async function planIngredients(
  client: PoolClient,
  tenantId: string,
  csvText: string,
): Promise<Plan> {
  const result = baseResult("ingredients");
  const { drafts, errors } = parseModuleCsv("ingredients", csvText) as {
    drafts: IngredientDraft[];
    errors: RowError[];
  };
  result.errors.push(...errors);

  const existing = await rows(
    client,
    `SELECT id, name, unit, cost_rate_milli_paisa, reorder_level, category,
            section_id, supplier_id, purchase_unit_label, purchase_unit_qty FROM ingredients`,
  );
  const byName = new Map<string, Row>();
  for (const g of existing) byName.set(s(g.name).toLowerCase(), g);
  const sections = await rows(client, "SELECT id, name FROM inventory_sections");
  const sectionByName = new Map(sections.map((x) => [s(x.name).toLowerCase(), s(x.id)]));
  const suppliers = await rows(client, "SELECT id, name FROM suppliers");
  const supplierByName = new Map(suppliers.map((x) => [s(x.name).toLowerCase(), s(x.id)]));

  interface Op {
    d: IngredientDraft;
    existingId: string | null;
    sectionId: string | null | undefined; // undefined = leave unchanged
    supplierId: string | null | undefined;
    /** Matched rows whose values already agree are not ops at all. */
    changed: boolean;
  }
  const ops: Op[] = [];
  let unchangedIngredients = 0;
  const FAMILY: Record<string, string> = {
    kg: "weight",
    g: "weight",
    l: "volume",
    ml: "volume",
    pcs: "count",
    piece: "count",
  };
  for (const d of drafts) {
    const match = byName.get(d.name.toLowerCase());
    if (match && s(match.unit) !== d.unit) {
      result.errors.push({
        row: d.row,
        message: `"${d.name}" already exists with unit ${s(match.unit)} — the unit cannot be changed by an import. Edit it in Inventory → Ingredients if it is really wrong`,
      });
      continue;
    }
    if (
      d.rateMilli !== null &&
      d.ratePer &&
      FAMILY[d.ratePer] !== FAMILY[d.unit]
    ) {
      result.errors.push({
        row: d.row,
        message: `Rate is "per ${d.ratePer}" but "${d.name}" is measured in ${d.unit} — the rate unit must match the ingredient (kg/g, L/ml or piece)`,
      });
      continue;
    }
    let sectionId: string | null | undefined;
    if (d.sectionName) {
      if (d.sectionName.toLowerCase() === "none") sectionId = null;
      else {
        sectionId = sectionByName.get(d.sectionName.toLowerCase());
        if (!sectionId) {
          result.errors.push({
            row: d.row,
            message: `Section "${d.sectionName}" does not exist — create it in Settings → Sections first`,
          });
          continue;
        }
      }
    }
    let supplierId: string | null | undefined;
    if (d.supplierName) {
      if (d.supplierName.toLowerCase() === "none") supplierId = null;
      else {
        supplierId = supplierByName.get(d.supplierName.toLowerCase());
        if (!supplierId) {
          result.errors.push({
            row: d.row,
            message: `Supplier "${d.supplierName}" does not exist — add them in Suppliers first`,
          });
          continue;
        }
      }
    }
    let changed = true;
    if (match) {
      changed =
        (d.rateMilli !== null && d.rateMilli !== n(match.cost_rate_milli_paisa)) ||
        (d.reorderLevel !== "" &&
          Number(d.reorderLevel) !== Number(match.reorder_level ?? 0)) ||
        (d.category !== "" && d.category !== s(match.category)) ||
        (sectionId !== undefined &&
          sectionId !== (match.section_id == null ? null : s(match.section_id))) ||
        (supplierId !== undefined &&
          supplierId !== (match.supplier_id == null ? null : s(match.supplier_id))) ||
        // Purchase unit (Train 41, G8): the file only speaks when
        // it carries the pair — a blank pair leaves the stored
        // purchase unit exactly as it is.
        (d.purchaseUnitLabel !== "" &&
          (d.purchaseUnitLabel !== s(match.purchase_unit_label) ||
            Number(d.purchaseUnitQty) !== Number(match.purchase_unit_qty ?? 0)));
    }
    if (match && !changed) {
      unchangedIngredients += 1;
      result.skipped += 1;
      continue;
    }
    ops.push({
      d,
      existingId: match ? s(match.id) : null,
      sectionId,
      supplierId,
      changed,
    });
    if (match) result.updates += 1;
    else result.creates += 1;
  }
  noteUnchanged(result, unchangedIngredients);

  const run = async () => {
    for (const op of ops) {
      const d = op.d;
      const shadow =
        d.rateMilli === null ? null : Math.round(d.rateMilli / 1000);
      if (op.existingId) {
        await client.query(
          `UPDATE ingredients SET
             cost_rate_milli_paisa = COALESCE($2, cost_rate_milli_paisa),
             cost_per_unit_paisa = COALESCE($3, cost_per_unit_paisa),
             reorder_level = CASE WHEN $4 = '' THEN reorder_level ELSE $4::numeric END,
             category = CASE WHEN $5 = '' THEN category ELSE $5 END,
             section_id = CASE WHEN $6::boolean THEN $7 ELSE section_id END,
             supplier_id = CASE WHEN $8::boolean THEN $9 ELSE supplier_id END,
             purchase_unit_label = CASE WHEN $10 = '' THEN purchase_unit_label ELSE $10 END,
             purchase_unit_qty = CASE WHEN $10 = '' THEN purchase_unit_qty ELSE $11::numeric END
           WHERE id = $1`,
          [
            op.existingId,
            d.rateMilli,
            shadow,
            d.reorderLevel,
            d.category,
            op.sectionId !== undefined,
            op.sectionId ?? null,
            op.supplierId !== undefined,
            op.supplierId ?? null,
            d.purchaseUnitLabel,
            d.purchaseUnitQty === "" ? null : d.purchaseUnitQty,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO ingredients
             (tenant_id, name, unit, cost_per_unit_paisa, cost_rate_milli_paisa,
              reorder_level, category, section_id, supplier_id,
              purchase_unit_label, purchase_unit_qty)
           VALUES ($1, $2, $3, $4, $5, $6::numeric, NULLIF($7, ''), $8, $9,
                   NULLIF($10, ''), CASE WHEN $10 = '' THEN NULL ELSE $11::numeric END)`,
          [
            tenantId,
            d.name,
            d.unit,
            shadow ?? 0,
            d.rateMilli ?? 0,
            d.reorderLevel === "" ? "0" : d.reorderLevel,
            d.category,
            op.sectionId ?? null,
            op.supplierId ?? null,
            d.purchaseUnitLabel,
            d.purchaseUnitQty === "" ? null : d.purchaseUnitQty,
          ],
        );
      }
    }
  };
  return { result, run };
}

// ---------------------------------------------------------------- recipes

async function planRecipes(
  client: PoolClient,
  tenantId: string,
  csvText: string,
): Promise<Plan> {
  const result = baseResult("recipes");
  const { drafts, errors } = parseModuleCsv("recipes", csvText) as {
    drafts: RecipeDraft[];
    errors: RowError[];
  };
  result.errors.push(...errors);

  const items = await rows(client, "SELECT id, sku, name FROM menu_items");
  const itemBySku = new Map<string, Row>();
  for (const it of items) {
    if (s(it.sku) && !itemBySku.has(s(it.sku).toLowerCase())) {
      itemBySku.set(s(it.sku).toLowerCase(), it);
    }
  }
  const variantRows = await rows(
    client,
    "SELECT id, item_id, name FROM item_variants",
  );
  const variantByItemName = new Map<string, string>();
  for (const v of variantRows) {
    variantByItemName.set(`${s(v.item_id)}::${s(v.name).toLowerCase()}`, s(v.id));
  }
  const ings = await rows(client, "SELECT id, name, unit FROM ingredients");
  const ingByName = new Map<string, Row>();
  for (const g of ings) ingByName.set(s(g.name).toLowerCase(), g);
  const recipeRows = await rows(
    client,
    "SELECT id, menu_item_id, variant_id FROM recipes",
  );
  const recipeByKey = new Map<string, string>();
  for (const r of recipeRows) {
    recipeByKey.set(`${s(r.menu_item_id)}::${s(r.variant_id)}`, s(r.id));
  }
  const lineRows = await rows(
    client,
    `SELECT recipe_id, ingredient_id, qty_per_unit, kind, custom_name,
            custom_unit, custom_cost_paisa FROM recipe_lines`,
  );
  /** Canonical one-line fingerprints so a file whose lines already
   *  match the stored recipe counts as "already up to date". */
  const canonExisting = (l: Row): string =>
    l.kind === "other"
      ? `o|${s(l.custom_name).toLowerCase()}|${s(l.custom_unit).toLowerCase()}|${Number(l.qty_per_unit)}|${l.custom_cost_paisa == null ? "" : n(l.custom_cost_paisa)}`
      : `i|${s(l.ingredient_id)}|${Number(l.qty_per_unit)}`;
  const linesByRecipe = new Map<string, string[]>();
  for (const l of lineRows) {
    const list = linesByRecipe.get(s(l.recipe_id)) ?? [];
    list.push(canonExisting(l));
    linesByRecipe.set(s(l.recipe_id), list);
  }
  const canonPlanned = (l: {
    ingredientId: string | null;
    qty: string;
    kind: "ingredient" | "other";
    customName: string | null;
    customUnit: string | null;
    customCost: number | null;
  }): string =>
    l.kind === "other"
      ? `o|${(l.customName ?? "").toLowerCase()}|${(l.customUnit ?? "").toLowerCase()}|${Number(l.qty)}|${l.customCost == null ? "" : l.customCost}`
      : `i|${l.ingredientId}|${Number(l.qty)}`;

  interface LineOp {
    ingredientId: string | null;
    qty: string;
    kind: "ingredient" | "other";
    customName: string | null;
    customUnit: string | null;
    customCost: number | null;
  }
  interface Op {
    itemId: string;
    variantId: string | null;
    existingRecipeId: string | null;
    lines: LineOp[];
    label: string;
  }
  const ops: Op[] = [];
  let unchangedRecipes = 0;
  for (const d of drafts) {
    const item = itemBySku.get(d.dishSku.toLowerCase());
    if (!item) {
      result.errors.push({
        row: d.row,
        message: `No menu item has SKU "${d.dishSku}" — add the item first (Menu Items import), recipes come after items`,
      });
      continue;
    }
    let variantId: string | null = null;
    if (d.variantName) {
      variantId =
        variantByItemName.get(`${s(item.id)}::${d.variantName.toLowerCase()}`) ?? null;
      if (!variantId) {
        result.errors.push({
          row: d.row,
          message: `"${s(item.name)}" has no variant named "${d.variantName}"`,
        });
        continue;
      }
    }
    const lineOps: LineOp[] = [];
    const seenIngredients = new Set<string>();
    let bad = false;
    for (const line of d.lines) {
      if (line.type === "other") {
        lineOps.push({
          ingredientId: null,
          qty: line.qty,
          kind: "other",
          customName: line.name,
          customUnit: line.unit,
          customCost: line.costPaisa,
        });
        continue;
      }
      const ing = ingByName.get(line.name.toLowerCase());
      if (!ing) {
        result.errors.push({
          row: d.row,
          message: `Ingredient "${line.name}" does not exist — add it first (Ingredients import). The whole recipe for "${s(item.name)}" was skipped`,
        });
        bad = true;
        break;
      }
      const ingId = s(ing.id);
      if (seenIngredients.has(ingId)) {
        result.errors.push({
          row: d.row,
          message: `Ingredient "${line.name}" is listed twice for "${s(item.name)}" — keep one row per ingredient`,
        });
        bad = true;
        break;
      }
      seenIngredients.add(ingId);
      const qty = convertQtyString(line.qty, line.unit, s(ing.unit));
      if (qty === null) {
        result.errors.push({
          row: d.row,
          message: `Quantity ${line.qty} ${line.unit} cannot be used for "${line.name}" (stored in ${s(ing.unit)})`,
        });
        bad = true;
        break;
      }
      lineOps.push({
        ingredientId: ingId,
        qty,
        kind: "ingredient",
        customName: null,
        customUnit: null,
        customCost: null,
      });
    }
    if (bad) continue;
    const key = `${s(item.id)}::${variantId ?? ""}`;
    const existingRecipeId = recipeByKey.get(key) ?? null;
    if (existingRecipeId) {
      const current = [...(linesByRecipe.get(existingRecipeId) ?? [])].sort();
      const planned = lineOps.map(canonPlanned).sort();
      if (JSON.stringify(current) === JSON.stringify(planned)) {
        unchangedRecipes += 1;
        result.skipped += 1;
        continue;
      }
    }
    ops.push({
      itemId: s(item.id),
      variantId,
      existingRecipeId,
      lines: lineOps,
      label: s(item.name) + (d.variantName ? ` (${d.variantName})` : ""),
    });
    if (existingRecipeId) result.updates += 1;
    else result.creates += 1;
  }
  noteUnchanged(result, unchangedRecipes);
  const totalLines = ops.reduce((acc, o) => acc + o.lines.length, 0);
  if (ops.length > 0) {
    result.details.push(`${totalLines} recipe lines will be written across ${ops.length} dish(es)`);
  }

  const run = async () => {
    for (const op of ops) {
      let recipeId = op.existingRecipeId;
      if (!recipeId) {
        const ins = await rows(
          client,
          `INSERT INTO recipes (tenant_id, menu_item_id, variant_id)
           VALUES ($1, $2, $3) RETURNING id`,
          [tenantId, op.itemId, op.variantId],
        );
        recipeId = s(ins[0].id);
      }
      await client.query("DELETE FROM recipe_lines WHERE recipe_id = $1", [recipeId]);
      let sort = 0;
      for (const line of op.lines) {
        sort += 1;
        await client.query(
          `INSERT INTO recipe_lines
             (tenant_id, recipe_id, ingredient_id, qty_per_unit, kind,
              custom_name, custom_unit, custom_cost_paisa, sort_order)
           VALUES ($1, $2, $3, $4::numeric, $5, $6, $7, $8, $9)`,
          [
            tenantId,
            recipeId,
            line.ingredientId,
            line.qty,
            line.kind,
            line.customName,
            line.customUnit,
            line.customCost,
            sort,
          ],
        );
      }
    }
  };
  return { result, run };
}

// -------------------------------------------------------------- customers

async function planCustomers(
  client: PoolClient,
  tenantId: string,
  csvText: string,
): Promise<Plan> {
  const result = baseResult("customers");
  const { drafts, errors } = parseModuleCsv("customers", csvText) as {
    drafts: import("./module-csv").CustomerDraft[];
    errors: RowError[];
  };
  result.errors.push(...errors);

  const existing = await rows(
    client,
    `SELECT id, phone_normalized, is_owner_khata, name, phone2, email,
            address, notes, date_of_birth FROM customers
      WHERE merged_into_id IS NULL`,
  );
  const byPhone = new Map<string, Row>();
  for (const c of existing) {
    if (s(c.phone_normalized)) byPhone.set(s(c.phone_normalized), c);
  }

  const ops: { d: (typeof drafts)[number]; existingId: string | null; normalized: string }[] = [];
  let unchangedCustomers = 0;
  for (const d of drafts) {
    const normalized = normalizePhone(d.phone);
    if (!normalized) {
      result.errors.push({
        row: d.row,
        message: `Phone "${d.phone}" does not look like a usable number`,
      });
      continue;
    }
    const match = byPhone.get(normalized);
    if (match && match.is_owner_khata === true) {
      result.skipped += 1;
      result.details.push(
        `Row ${d.row}: the Owner Credit customer is protected and was not changed`,
      );
      continue;
    }
    if (match) {
      const changed =
        d.name !== s(match.name) ||
        (d.phone2 !== "" && d.phone2 !== s(match.phone2)) ||
        (d.email !== "" && d.email !== s(match.email)) ||
        (d.address !== "" && d.address !== s(match.address)) ||
        (d.notes !== "" && d.notes !== s(match.notes)) ||
        (d.dob !== "" && d.dob !== dateCell(match.date_of_birth));
      if (!changed) {
        unchangedCustomers += 1;
        result.skipped += 1;
        continue;
      }
    }
    ops.push({ d, existingId: match ? s(match.id) : null, normalized });
    if (match) result.updates += 1;
    else result.creates += 1;
  }
  noteUnchanged(result, unchangedCustomers);

  const run = async () => {
    for (const op of ops) {
      const d = op.d;
      if (op.existingId) {
        await client.query(
          `UPDATE customers SET
             name = $2,
             phone2 = CASE WHEN $3 = '' THEN phone2 ELSE $3 END,
             email = CASE WHEN $4 = '' THEN email ELSE $4 END,
             address = CASE WHEN $5 = '' THEN address ELSE $5 END,
             notes = CASE WHEN $6 = '' THEN notes ELSE $6 END,
             date_of_birth = COALESCE(NULLIF($7, '')::date, date_of_birth)
           WHERE id = $1`,
          [op.existingId, d.name, d.phone2, d.email, d.address, d.notes, d.dob],
        );
      } else {
        await client.query(
          `INSERT INTO customers
             (tenant_id, name, phone, phone_normalized, phone2, email, address, notes, date_of_birth)
           VALUES ($1, $2, $3, $4, NULLIF($5, ''), NULLIF($6, ''), NULLIF($7, ''), NULLIF($8, ''), NULLIF($9, '')::date)`,
          [
            tenantId,
            d.name,
            d.phone,
            op.normalized,
            d.phone2,
            d.email,
            d.address,
            d.notes,
            d.dob,
          ],
        );
      }
    }
  };
  return { result, run };
}

// -------------------------------------------------------------- suppliers

async function planSuppliers(
  client: PoolClient,
  tenantId: string,
  csvText: string,
): Promise<Plan> {
  const result = baseResult("suppliers");
  const { drafts, errors } = parseModuleCsv("suppliers", csvText) as {
    drafts: import("./module-csv").SupplierDraft[];
    errors: RowError[];
  };
  result.errors.push(...errors);

  const existing = await rows(
    client,
    `SELECT id, name, contact_name, phone, email, address, notes, is_active
       FROM suppliers`,
  );
  const byName = new Map(existing.map((x) => [s(x.name).toLowerCase(), x]));

  const ops: { d: (typeof drafts)[number]; existingId: string | null }[] = [];
  let unchangedSuppliers = 0;
  for (const d of drafts) {
    const match = byName.get(d.name.toLowerCase());
    if (match) {
      const changed =
        (d.contactName !== "" && d.contactName !== s(match.contact_name)) ||
        (d.phone !== "" && d.phone !== s(match.phone)) ||
        (d.email !== "" && d.email !== s(match.email)) ||
        (d.address !== "" && d.address !== s(match.address)) ||
        (d.notes !== "" && d.notes !== s(match.notes)) ||
        (d.isActive !== null && d.isActive !== (match.is_active !== false));
      if (!changed) {
        unchangedSuppliers += 1;
        result.skipped += 1;
        continue;
      }
    }
    ops.push({ d, existingId: match ? s(match.id) : null });
    if (match) result.updates += 1;
    else result.creates += 1;
  }
  noteUnchanged(result, unchangedSuppliers);

  const run = async () => {
    for (const op of ops) {
      const d = op.d;
      if (op.existingId) {
        await client.query(
          `UPDATE suppliers SET
             contact_name = CASE WHEN $2 = '' THEN contact_name ELSE $2 END,
             phone = CASE WHEN $3 = '' THEN phone ELSE $3 END,
             email = CASE WHEN $4 = '' THEN email ELSE $4 END,
             address = CASE WHEN $5 = '' THEN address ELSE $5 END,
             notes = CASE WHEN $6 = '' THEN notes ELSE $6 END,
             is_active = COALESCE($7, is_active)
           WHERE id = $1`,
          [op.existingId, d.contactName, d.phone, d.email, d.address, d.notes, d.isActive],
        );
      } else {
        await client.query(
          `INSERT INTO suppliers (tenant_id, name, contact_name, phone, email, address, notes, is_active)
           VALUES ($1, $2, NULLIF($3, ''), NULLIF($4, ''), NULLIF($5, ''), NULLIF($6, ''), NULLIF($7, ''), COALESCE($8, true))`,
          [tenantId, d.name, d.contactName, d.phone, d.email, d.address, d.notes, d.isActive],
        );
      }
    }
  };
  return { result, run };
}

// ------------------------------------------------------------------ staff

async function planStaff(
  client: PoolClient,
  tenantId: string,
  csvText: string,
  selfEmail: string,
): Promise<Plan> {
  const result = baseResult("staff");
  const { drafts, errors } = parseModuleCsv("staff", csvText) as {
    drafts: import("./module-csv").StaffDraft[];
    errors: RowError[];
  };
  result.errors.push(...errors);

  const userRows = await rows(
    client,
    `SELECT u.id, u.email, u.full_name, u.phone, u.branch_id, u.section_id,
            u.is_active, r.name AS role FROM users u
       LEFT JOIN roles r ON r.id = u.role_id`,
  );
  const byEmail = new Map<string, Row>();
  for (const u of userRows) byEmail.set(s(u.email).toLowerCase(), u);
  const profileRows = await rows(
    client,
    `SELECT user_id, designation, salary_type, monthly_salary_paisa,
            daily_rate_paisa, join_date FROM employee_profiles`,
  );
  const profileByUser = new Map(
    profileRows.map((p) => [s(p.user_id), p]),
  );
  const branchRows = await rows(client, "SELECT id, name FROM branches");
  const branchByName = new Map(branchRows.map((b) => [s(b.name).toLowerCase(), s(b.id)]));
  const sectionRows = await rows(client, "SELECT id, name FROM inventory_sections");
  const sectionByName = new Map(sectionRows.map((x) => [s(x.name).toLowerCase(), s(x.id)]));

  interface Op {
    d: (typeof drafts)[number];
    existingId: string | null;
    existingRole: string;
    branchId: string | null | undefined;
    sectionId: string | null | undefined;
    applyActive: boolean | null;
  }
  const ops: Op[] = [];
  let unchangedStaff = 0;
  for (const d of drafts) {
    if (d.email === selfEmail.toLowerCase()) {
      result.skipped += 1;
      result.details.push(
        `Row ${d.row}: your own account (${d.email}) is never changed by an import`,
      );
      continue;
    }
    if (!isStaffRole(d.role)) {
      result.errors.push({
        row: d.row,
        message: `Role "${d.role}" is not a staff role (owner, supervisor, cashier, kitchen, waiter, rider, purchaser, section_staff, accountant)`,
      });
      continue;
    }
    let branchId: string | null | undefined;
    if (d.branchName) {
      branchId = branchByName.get(d.branchName.toLowerCase());
      if (!branchId) {
        result.errors.push({
          row: d.row,
          message: `Branch "${d.branchName}" does not exist`,
        });
        continue;
      }
    }
    let sectionId: string | null | undefined;
    if (d.sectionName) {
      if (d.sectionName.toLowerCase() === "none") sectionId = null;
      else {
        sectionId = sectionByName.get(d.sectionName.toLowerCase());
        if (!sectionId) {
          result.errors.push({
            row: d.row,
            message: `Section "${d.sectionName}" does not exist — create it in Settings → Sections first`,
          });
          continue;
        }
      }
    }
    const match = byEmail.get(d.email);
    const existingRole = match ? s(match.role) : "";
    if (match && existingRole === "owner" && d.role !== "owner") {
      result.errors.push({
        row: d.row,
        message: `${d.email} is an owner — an owner's role cannot be changed by an import`,
      });
      continue;
    }
    let applyActive = d.isActive;
    if (match && existingRole === "owner" && d.isActive === false) {
      applyActive = null;
      result.details.push(
        `Row ${d.row}: ${d.email} is an owner and cannot be switched off by an import`,
      );
    }
    if (match) {
      const profile = profileByUser.get(s(match.id));
      const profileChanged =
        (d.designation !== "" && d.designation !== s(profile?.designation)) ||
        (d.salaryType !== "" && d.salaryType !== s(profile?.salary_type)) ||
        (d.monthlySalaryPaisa !== null &&
          d.monthlySalaryPaisa !==
            (profile?.monthly_salary_paisa == null
              ? null
              : n(profile.monthly_salary_paisa))) ||
        (d.dailyRatePaisa !== null &&
          d.dailyRatePaisa !==
            (profile?.daily_rate_paisa == null
              ? null
              : n(profile.daily_rate_paisa))) ||
        (d.joinDate !== "" && d.joinDate !== dateCell(profile?.join_date));
      const changed =
        d.fullName !== s(match.full_name) ||
        d.role !== existingRole ||
        (d.phone !== "" && d.phone !== s(match.phone)) ||
        (branchId !== undefined &&
          branchId !== (match.branch_id == null ? null : s(match.branch_id))) ||
        (sectionId !== undefined &&
          sectionId !== (match.section_id == null ? null : s(match.section_id))) ||
        (applyActive !== null && applyActive !== (match.is_active !== false)) ||
        profileChanged;
      if (!changed) {
        unchangedStaff += 1;
        result.skipped += 1;
        continue;
      }
    }
    ops.push({
      d,
      existingId: match ? s(match.id) : null,
      existingRole,
      branchId,
      sectionId,
      applyActive,
    });
    if (match) result.updates += 1;
    else result.creates += 1;
  }
  noteUnchanged(result, unchangedStaff);
  const created = ops.filter((o) => !o.existingId).length;
  if (created > 0) {
    result.details.push(
      `${created} new account(s) will be created switched OFF with no password — set each password in Staff before the person can sign in`,
    );
  }

  const run = async () => {
    for (const op of ops) {
      const d = op.d;
      // Role row: find-or-create exactly like the Staff screen does.
      const roleRes = await rows(
        client,
        `INSERT INTO roles (tenant_id, name, permissions)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [tenantId, d.role, d.role === "owner" ? { all: true } : {}],
      );
      const roleId = s(roleRes[0].id);
      let userId = op.existingId;
      if (userId) {
        await client.query(
          `UPDATE users SET
             full_name = $2, role_id = $3,
             phone = CASE WHEN $4 = '' THEN phone ELSE $4 END,
             branch_id = CASE WHEN $5::boolean THEN $6 ELSE branch_id END,
             section_id = CASE WHEN $7::boolean THEN $8 ELSE section_id END,
             is_active = COALESCE($9, is_active),
             -- (Mixfix A6, Dec 17) A role change clears the till
             -- identity, like the Users screen: a promoted counter
             -- user kept till 1 and punched into Counter 1's
             -- hisaab. ensureTillCounterNo assigns the new range.
             till_counter_no = CASE WHEN $10::boolean THEN NULL ELSE till_counter_no END
           WHERE id = $1`,
          [
            userId,
            d.fullName,
            roleId,
            d.phone,
            op.branchId !== undefined,
            op.branchId ?? null,
            op.sectionId !== undefined,
            op.sectionId ?? null,
            op.applyActive,
            op.existingRole.toLowerCase() !== d.role.toLowerCase(),
          ],
        );
      } else {
        const ins = await rows(
          client,
          `INSERT INTO users (tenant_id, branch_id, role_id, full_name, email, phone, section_id, is_active)
           VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7, false) RETURNING id`,
          [
            tenantId,
            op.branchId ?? null,
            roleId,
            d.fullName,
            d.email,
            d.phone,
            d.role === "section_staff" ? (op.sectionId ?? null) : (op.sectionId ?? null),
          ],
        );
        userId = s(ins[0].id);
        await client.query(
          `INSERT INTO user_credentials (user_id, tenant_id, password_hash, pin_hash)
           VALUES ($1, $2, NULL, NULL)`,
          [userId, tenantId],
        );
      }
      // Payroll profile — only the columns the file actually fills.
      const hasProfile =
        d.designation !== "" ||
        d.salaryType !== "" ||
        d.monthlySalaryPaisa !== null ||
        d.dailyRatePaisa !== null ||
        d.joinDate !== "";
      if (hasProfile && userId) {
        const upd = await client.query(
          `UPDATE employee_profiles SET
             designation = CASE WHEN $2 = '' THEN designation ELSE $2 END,
             salary_type = CASE WHEN $3 = '' THEN salary_type ELSE $3 END,
             monthly_salary_paisa = COALESCE($4, monthly_salary_paisa),
             daily_rate_paisa = COALESCE($5, daily_rate_paisa),
             join_date = COALESCE(NULLIF($6, '')::date, join_date)
           WHERE user_id = $1`,
          [
            userId,
            d.designation,
            d.salaryType,
            d.monthlySalaryPaisa,
            d.dailyRatePaisa,
            d.joinDate,
          ],
        );
        if (upd.rowCount === 0) {
          await client.query(
            `INSERT INTO employee_profiles
               (tenant_id, user_id, designation, salary_type, monthly_salary_paisa, daily_rate_paisa, join_date)
             VALUES ($1, $2, NULLIF($3, ''), NULLIF($4, ''), $5, $6, NULLIF($7, '')::date)`,
            [
              tenantId,
              userId,
              d.designation,
              d.salaryType,
              d.monthlySalaryPaisa,
              d.dailyRatePaisa,
              d.joinDate,
            ],
          );
        }
      }
    }
  };
  return { result, run };
}
