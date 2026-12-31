// DB access for the bakery karkhana (148/149, Phase B/D4, spec §4).
// All queries run inside the caller's withTenant transaction, so RLS
// confines every read and write to the caller's tenant and each step
// is atomic — one transaction per step, same discipline as retail
// sales: Start locks the recipe lines and checks raw stock, Complete
// deducts FEFO + creates the finished batch, or neither happens.
//
// The karkhana and the shop are one tenant, one branch, two
// stock_locations: kind godown named "Karkhana" + kind store named
// "Main Store". Finished goods move to the shop via the EXISTING
// stock_transfers flow (lib/retail-transfer-store.ts) — no new
// transfer table, no auto-transfer on completion (the
// bakery_auto_transfer_on_complete flag comes in D5 and defaults
// false).
//
// COGS (see the D4 build notes for the full account note): the
// finished batch carries cost_paisa = actual raw cost per sellable
// unit (mandatory + optional recipe lines, both costed), so the
// later retail sale's COGS is exact through the existing retail
// batch-COGS path — debit COGS 5100, credit Inventory 1200
// (lib/accounting.ts ACCOUNT_CODES). No new account is invented;
// the restaurant's Recipe Consumables 1030 account is NOT used
// here — retail sales never write the restaurant stock_movements /
// postDay journal, so a 1030 credit at sale time has no posting
// site in the retail family. The optional/mandatory split is
// preserved on the consumption rows (batch_id NULL + is_optional)
// for D5's consolidated reports. The finished product's catalog
// cost (products.cost_paisa) is also set to the production unit
// cost on completion — a produced good has no purchase cost, so its
// standing cost IS its last production cost, and the dashboard's
// profit estimate (which reads the catalog cost) becomes exact.
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { verifySupervisorPassword } from "@/lib/approver";
import { fetchKarkhanaLocation, type KarkhanaLocation } from "@/lib/bakery-locations";
import { allocateFefo } from "@/lib/retail-sale";
import {
  recipeCostPreview,
  requiredIngredients,
  scaleLineQty,
  trueRecipeCost,
  type RecipeInput,
  type RecipeLineInput,
  type RecipePatch,
} from "@/lib/bakery-recipes";
import {
  canProductionAction,
  isOverYield,
  productionActionRefusal,
  productionExpiryDate,
  productionUnitCostPaisa,
  rawShortError,
  totalProducedQty,
  type ProductionCompleteInput,
  type ProductionCreateInput,
} from "@/lib/bakery-production";
import { resolveBakerySettings } from "@/lib/bakery-settings";
import { allocateFromSlices } from "@/lib/bakery-section-stock";
import {
  departmentBalance,
  fetchOpenIssueSlices,
  writeDepartmentConsumeRows,
} from "@/lib/bakery-section-stock-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** pg returns date/timestamp columns as Date objects, but the head
 *  types promise strings — normalise at the DB boundary (D6: the
 *  karkhana dashboard 500'd on completedAt.slice because the real
 *  driver delivers a Date where the mocks deliver a string). */
function isoString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return value as string;
}

function dateString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value as string;
}

export type BakeryOutcome<T> =
  | { value: T }
  | { error: string; status: number; code?: string; missing?: boolean };

// ---------------------------------------------------------------------------
// Karkhana location — moved to lib/bakery-locations.ts (169, Nov 2026)
// so the section-stock store can use it without importing this store.
// Re-exported here so existing import sites keep working.
// ---------------------------------------------------------------------------

export { fetchKarkhanaLocation, type KarkhanaLocation } from "@/lib/bakery-locations";

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

export interface RecipeLineRow extends RecipeLineInput {
  id: string;
  ingredientName: string;
}

export interface RecipeRow {
  id: string;
  finishedProductId: string;
  finishedProductName: string;
  shelfLifeDays: number | null;
  name: string;
  yieldQty: number;
  yieldUnit: string;
  notes: string | null;
  isActive: boolean;
  /** The department (section) this recipe lives in (169). Null =
   * no department — the recipe shows under General. */
  departmentId: string | null;
  departmentName: string | null;
  lines: RecipeLineRow[];
  costPreview: ReturnType<typeof recipeCostPreview>;
  /** Karigar minutes for one yield (164). */
  labourMinutes: number;
  /** Box / bag cost for one yield, integer paisa (164). */
  packagingCostPaisa: number;
  /** True cost: ingredients + labour + packaging + overhead (164). */
  trueCost: ReturnType<typeof trueRecipeCost>;
}

/** Current FEFO batch cost for one ingredient: karkhana first, then
 *  any batch in the tenant, then the product's catalog cost.
 *  Exported (169): the demand store values a demand at FEFO cost
 *  for the auto-approve limit. */
export async function fetchIngredientFefoCost(
  client: PoolClient,
  productId: string,
  karkhanaLocationId: string | null,
): Promise<number | null> {
  if (karkhanaLocationId) {
    const atKarkhana = await client.query<{ cost_paisa: number | string }>(
      `SELECT cost_paisa FROM stock_batches
        WHERE product_id = $1 AND location_id = $2 AND qty_on_hand > 0
        ORDER BY expiry_date NULLS LAST, received_at, id LIMIT 1`,
      [productId, karkhanaLocationId],
    );
    if (atKarkhana.rowCount) return num(atKarkhana.rows[0].cost_paisa);
  }
  const any = await client.query<{ cost_paisa: number | string }>(
    `SELECT cost_paisa FROM stock_batches
        WHERE product_id = $1 AND qty_on_hand > 0
        ORDER BY expiry_date NULLS LAST, received_at, id LIMIT 1`,
    [productId],
  );
  if (any.rowCount) return num(any.rows[0].cost_paisa);
  const catalog = await client.query<{ cost_paisa: number | string | null }>(
    "SELECT cost_paisa FROM products WHERE id = $1",
    [productId],
  );
  if (catalog.rowCount && catalog.rows[0].cost_paisa !== null) {
    return num(catalog.rows[0].cost_paisa);
  }
  return null;
}

async function fetchRecipeLines(
  client: PoolClient,
  recipeId: string,
): Promise<RecipeLineRow[]> {
  const res = await client.query(
    `SELECT l.id, l.recipe_id, l.ingredient_product_id, p.name AS ingredient_name,
            l.qty_per_yield, l.unit, l.is_optional
       FROM bakery_recipe_lines l
       JOIN products p ON p.id = l.ingredient_product_id
      WHERE l.recipe_id = $1 ORDER BY l.created_at, l.id`,
    [recipeId],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    ingredientProductId: r.ingredient_product_id as string,
    ingredientName: r.ingredient_name as string,
    qtyPerYield: num(r.qty_per_yield),
    unit: (r.unit as string) ?? "",
    isOptional: r.is_optional === true,
  }));
}

async function presentRecipe(
  client: PoolClient,
  tenantId: string,
  head: Record<string, unknown>,
): Promise<RecipeRow> {
  const lines = await fetchRecipeLines(client, head.id as string);
  const karkhana = await fetchKarkhanaLocation(client, tenantId);
  const costs = new Map<string, number | null>();
  for (const line of lines) {
    costs.set(
      line.ingredientProductId,
      await fetchIngredientFefoCost(client, line.ingredientProductId, karkhana?.id ?? null),
    );
  }
  const preview = recipeCostPreview(lines, costs, num(head.yield_qty));
  // True cost (164): the tenant's karigar rate + overhead come
  // from tenant_settings; a missing row means both are 0.
  const p1 = await client.query(
    `SELECT bakery_labour_rate_paisa_per_hour, bakery_overhead_percent
       FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  const labourRate =
    p1.rowCount === 0 ? 0 : (num(p1.rows[0].bakery_labour_rate_paisa_per_hour) ?? 0);
  const overheadPercent =
    p1.rowCount === 0 ? 0 : (num(p1.rows[0].bakery_overhead_percent) ?? 0);
  const labourMinutes = num(head.labour_minutes ?? 0);
  const packagingCostPaisa = num(head.packaging_cost_paisa ?? 0);
  return {
    id: head.id as string,
    finishedProductId: head.finished_product_id as string,
    finishedProductName: head.finished_product_name as string,
    shelfLifeDays:
      head.shelf_life_days === null || head.shelf_life_days === undefined
        ? null
        : num(head.shelf_life_days),
    name: head.name as string,
    yieldQty: num(head.yield_qty),
    yieldUnit: head.yield_unit as string,
    notes: (head.notes as string | null) ?? null,
    isActive: head.is_active === true,
    departmentId: (head.department_id as string | null) ?? null,
    departmentName: (head.department_name as string | null) ?? null,
    lines,
    costPreview: preview,
    labourMinutes,
    packagingCostPaisa,
    trueCost: trueRecipeCost({
      ingredientCostPaisa: preview.totalCostPaisa,
      labourMinutes,
      labourRatePaisaPerHour: labourRate,
      packagingCostPaisa,
      overheadPercent,
      yieldQty: num(head.yield_qty),
    }),
  };
}

const RECIPE_HEAD_COLS = `r.id, r.finished_product_id, r.name, r.yield_qty,
  r.yield_unit, r.notes, r.is_active, r.created_at, r.updated_at,
  r.labour_minutes, r.packaging_cost_paisa, r.department_id,
  dep.name AS department_name,
  p.name AS finished_product_name, p.shelf_life_days`;
const RECIPE_HEAD_FROM = `bakery_recipes r
  JOIN products p ON p.id = r.finished_product_id
  LEFT JOIN departments dep ON dep.id = r.department_id`;

export async function fetchRecipes(
  client: PoolClient,
  tenantId: string,
  opts?: { includeInactive?: boolean; departmentId?: string | null },
): Promise<RecipeRow[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (!opts?.includeInactive) where.push("r.is_active = true");
  if (opts?.departmentId !== undefined) {
    if (opts.departmentId === null) where.push("r.department_id IS NULL");
    else {
      params.push(opts.departmentId);
      where.push(`r.department_id = $${params.length}`);
    }
  }
  const res = await client.query(
    `SELECT ${RECIPE_HEAD_COLS} FROM ${RECIPE_HEAD_FROM}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY r.created_at DESC, r.id`,
    params,
  );
  const out: RecipeRow[] = [];
  for (const row of res.rows) out.push(await presentRecipe(client, tenantId, row));
  return out;
}

export async function fetchRecipe(
  client: PoolClient,
  tenantId: string,
  recipeId: string,
): Promise<RecipeRow | null> {
  const res = await client.query(
    `SELECT ${RECIPE_HEAD_COLS} FROM ${RECIPE_HEAD_FROM} WHERE r.id = $1`,
    [recipeId],
  );
  if (res.rowCount === 0) return null;
  return presentRecipe(client, tenantId, res.rows[0]);
}

async function checkIngredient(
  client: PoolClient,
  ingredientProductId: string,
): Promise<{ error: string; status: number } | { name: string }> {
  const res = await client.query(
    "SELECT id, name, is_sellable, is_active FROM products WHERE id = $1",
    [ingredientProductId],
  );
  if (res.rowCount === 0) return { error: "One of the recipe ingredients was not found", status: 400 };
  const row = res.rows[0];
  if (row.is_active !== true) {
    return { error: `"${row.name as string}" is inactive and cannot be a recipe ingredient`, status: 400 };
  }
  if (row.is_sellable !== false) {
    return {
      error:
        `"${row.name as string}" is a sellable product and cannot be a recipe ingredient — raw materials are products marked not sellable`,
      status: 400,
    };
  }
  return { name: row.name as string };
}

/**
 * Resolve a recipe's department (169). An explicit id wins; null
 * means no department (the legacy godown path, open to every
 * production role); omitted means the finished product's own
 * department. The department must be an active production section
 * — recipes live in karkhana sections, never in a packaged-goods
 * department. A karigar may only file a recipe in the department
 * they are assigned to.
 */
async function resolveRecipeDepartment(
  client: PoolClient,
  session: SessionClaims,
  requested: string | null | undefined,
  productDepartmentId: string | null,
): Promise<{ departmentId: string | null } | { error: string; status: number }> {
  const departmentId = requested === undefined ? productDepartmentId : requested;
  if (departmentId === null) {
    // No department — the legacy godown path, open to every
    // production role as before (the karigar rule below only
    // applies when a department IS set).
    return { departmentId: null };
  }
  const dept = await client.query<{
    id: string;
    name: string;
    is_active: boolean;
    is_production_section: boolean;
  }>(
    "SELECT id, name, is_active, is_production_section FROM departments WHERE id = $1",
    [departmentId],
  );
  if (dept.rowCount === 0) return { error: "Department not found", status: 400 };
  if (dept.rows[0].is_active !== true)
    return { error: `${dept.rows[0].name} is inactive`, status: 400 };
  if (dept.rows[0].is_production_section !== true)
    return { error: `${dept.rows[0].name} is not a production department — recipes live in karkhana sections only`, status: 400 };
  if (session.role === "karigar") {
    const me = await client.query<{ bakery_department_id: string | null }>(
      "SELECT bakery_department_id FROM users WHERE id = $1",
      [session.userId],
    );
    if (me.rows[0]?.bakery_department_id !== departmentId)
      return { error: "You can only add a recipe to your own department", status: 403 };
  }
  return { departmentId };
}

export async function createRecipe(
  client: PoolClient,
  session: SessionClaims,
  input: RecipeInput,
): Promise<BakeryOutcome<RecipeRow>> {
  const finished = await client.query(
    "SELECT id, name, is_sellable, is_active, department_id FROM products WHERE id = $1",
    [input.finishedProductId],
  );
  if (finished.rowCount === 0) return { error: "Finished product not found", status: 400 };
  const f = finished.rows[0];
  if (f.is_active !== true) {
    return { error: `"${f.name as string}" is inactive and cannot have a recipe`, status: 400 };
  }
  if (f.is_sellable !== true) {
    return {
      error: `"${f.name as string}" is a raw material and cannot be a finished product — a recipe makes a sellable product`,
      status: 400,
    };
  }
  if (input.isActive) {
    const active = await client.query(
      "SELECT id FROM bakery_recipes WHERE finished_product_id = $1 AND is_active = true LIMIT 1",
      [input.finishedProductId],
    );
    if (active.rowCount) {
      return {
        error: `There is already an active recipe for "${f.name as string}". Deactivate it first.`,
        status: 409,
      };
    }
  }
  for (const line of input.lines) {
    const checked = await checkIngredient(client, line.ingredientProductId);
    if ("error" in checked) return checked;
  }
  const resolvedDept = await resolveRecipeDepartment(
    client,
    session,
    input.departmentId,
    (f.department_id as string | null) ?? null,
  );
  if ("error" in resolvedDept) return resolvedDept;
  const head = await client.query(
    `INSERT INTO bakery_recipes
       (tenant_id, finished_product_id, name, yield_qty, yield_unit, notes, is_active,
        labour_minutes, packaging_cost_paisa, department_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [
      session.tenantId,
      input.finishedProductId,
      input.name,
      input.yieldQty,
      input.yieldUnit,
      input.notes,
      input.isActive,
      input.labourMinutes ?? 0,
      input.packagingCostPaisa ?? 0,
      resolvedDept.departmentId,
    ],
  );
  const recipeId = head.rows[0].id as string;
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO bakery_recipe_lines
         (tenant_id, recipe_id, ingredient_product_id, qty_per_yield, unit, is_optional)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        session.tenantId,
        recipeId,
        line.ingredientProductId,
        line.qtyPerYield,
        line.unit,
        line.isOptional,
      ],
    );
  }
  await audit(client, session, "bakery.recipe.create", "bakery_recipe", recipeId, {
    name: input.name,
    finished_product_id: input.finishedProductId,
    lines: input.lines.length,
  });
  return { value: (await fetchRecipe(client, session.tenantId, recipeId))! };
}

export async function updateRecipe(
  client: PoolClient,
  session: SessionClaims,
  recipeId: string,
  patch: RecipePatch,
): Promise<BakeryOutcome<RecipeRow>> {
  const head = await client.query(
    "SELECT id, finished_product_id, is_active FROM bakery_recipes WHERE id = $1 FOR UPDATE",
    [recipeId],
  );
  if (head.rowCount === 0) return { error: "Recipe not found", status: 404, missing: true };
  if (patch.isActive === true) {
    const other = await client.query(
      `SELECT id FROM bakery_recipes
        WHERE finished_product_id = $1 AND is_active = true AND id <> $2 LIMIT 1`,
      [head.rows[0].finished_product_id, recipeId],
    );
    if (other.rowCount) {
      return {
        error: "Another recipe is already active for this product. Deactivate it first.",
        status: 409,
      };
    }
  }
  if (patch.lines) {
    for (const line of patch.lines) {
      const checked = await checkIngredient(client, line.ingredientProductId);
      if ("error" in checked) return checked;
    }
  }
  if (patch.departmentId !== undefined) {
    // Null clears the department; an id moves the recipe. The
    // finished product's department is NOT the default here — a
    // PATCH that does not mention the department leaves it alone.
    const resolved = await resolveRecipeDepartment(
      client,
      session,
      patch.departmentId,
      null,
    );
    if ("error" in resolved) return resolved;
    patch = { ...patch, departmentId: resolved.departmentId };
  }
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (patch.yieldQty !== undefined) set("yield_qty", patch.yieldQty);
  if (patch.yieldUnit !== undefined) set("yield_unit", patch.yieldUnit);
  if (patch.notes !== undefined) set("notes", patch.notes);
  if (patch.isActive !== undefined) set("is_active", patch.isActive);
  if (patch.labourMinutes !== undefined) set("labour_minutes", patch.labourMinutes);
  if (patch.packagingCostPaisa !== undefined) set("packaging_cost_paisa", patch.packagingCostPaisa);
  if (patch.departmentId !== undefined) set("department_id", patch.departmentId);
  if (sets.length > 0) {
    params.push(recipeId);
    await client.query(
      `UPDATE bakery_recipes SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length}`,
      params,
    );
  }
  if (patch.lines) {
    await client.query("DELETE FROM bakery_recipe_lines WHERE recipe_id = $1", [recipeId]);
    for (const line of patch.lines) {
      await client.query(
        `INSERT INTO bakery_recipe_lines
           (tenant_id, recipe_id, ingredient_product_id, qty_per_yield, unit, is_optional)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          session.tenantId,
          recipeId,
          line.ingredientProductId,
          line.qtyPerYield,
          line.unit,
          line.isOptional,
        ],
      );
    }
  }
  await audit(client, session, "bakery.recipe.update", "bakery_recipe", recipeId, {
    fields: Object.keys(patch),
  });
  return { value: (await fetchRecipe(client, session.tenantId, recipeId))! };
}

export async function deleteRecipe(
  client: PoolClient,
  session: SessionClaims,
  recipeId: string,
): Promise<BakeryOutcome<{ deleted: true }>> {
  const head = await client.query(
    "SELECT id FROM bakery_recipes WHERE id = $1 FOR UPDATE",
    [recipeId],
  );
  if (head.rowCount === 0) return { error: "Recipe not found", status: 404, missing: true };
  const used = await client.query(
    "SELECT id FROM bakery_production_orders WHERE recipe_id = $1 LIMIT 1",
    [recipeId],
  );
  if (used.rowCount) {
    return {
      error: "This recipe has production orders and cannot be deleted. Deactivate it instead.",
      status: 409,
    };
  }
  await client.query("DELETE FROM bakery_recipe_lines WHERE recipe_id = $1", [recipeId]);
  await client.query("DELETE FROM bakery_recipes WHERE id = $1", [recipeId]);
  await audit(client, session, "bakery.recipe.delete", "bakery_recipe", recipeId, {});
  return { value: { deleted: true } };
}

export interface RawMaterialPatch {
  name?: string;
  baseUnit?: string;
  lowStockAlert?: number | null;
}

/**
 * Edit a raw material from the Karkhana page (Karkhana simplify, Nov
 * 2026): name, low-stock alert, and the unit. The unit can only
 * change while the material has NO stock on hand — stored quantities
 * are in base units, so renaming the unit under existing stock would
 * mislabel every batch. Stock itself never changes here: quantities
 * move only through GRN / production / the adjustment ledger (with a
 * reason), so the ledger stays exact.
 */
export async function updateRawMaterial(
  client: PoolClient,
  session: SessionClaims,
  productId: string,
  patch: RawMaterialPatch,
): Promise<BakeryOutcome<{ productId: string; name: string; baseUnit: string; lowStockAlert: number | null }>> {
  const existing = await client.query(
    "SELECT id, name, base_unit, low_stock_alert, is_sellable FROM products WHERE id = $1 FOR UPDATE",
    [productId],
  );
  if (existing.rowCount === 0) return { error: "Raw material not found", status: 404, missing: true };
  const row = existing.rows[0];
  if (row.is_sellable !== false) {
    return { error: "Only raw materials (not for sale) can be edited here", status: 400 };
  }
  if (patch.baseUnit !== undefined && patch.baseUnit !== (row.base_unit as string)) {
    const stock = await client.query(
      "SELECT COALESCE(SUM(qty_on_hand), 0) AS on_hand FROM stock_batches WHERE product_id = $1",
      [productId],
    );
    if (Number(stock.rows[0].on_hand) !== 0) {
      return {
        error: "The unit can only be changed when stock is 0 — use the stock up or adjust it to 0 first",
        status: 400,
      };
    }
  }
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (patch.baseUnit !== undefined) set("base_unit", patch.baseUnit);
  if (patch.lowStockAlert !== undefined) set("low_stock_alert", patch.lowStockAlert);
  if (sets.length > 0) {
    params.push(productId);
    await client.query(
      `UPDATE products SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length}`,
      params,
    );
  }
  await audit(client, session, "bakery.raw_material.update", "product", productId, {
    fields: Object.keys(patch),
  });
  const after = await client.query(
    "SELECT id, name, base_unit, low_stock_alert FROM products WHERE id = $1",
    [productId],
  );
  const a = after.rows[0];
  return {
    value: {
      productId: a.id as string,
      name: a.name as string,
      baseUnit: a.base_unit as string,
      lowStockAlert: (a.low_stock_alert as number | null) ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Production orders
// ---------------------------------------------------------------------------

export interface ProductionSnapshotItem {
  id: string;
  ingredientProductId: string;
  ingredientName: string;
  qtyPerYield: number;
  unit: string;
  isOptional: boolean;
}

export interface ProductionConsumptionRow {
  id: string;
  ingredientProductId: string;
  ingredientName: string;
  batchId: string | null;
  batchNo: string | null;
  qty: number;
  costPaisa: number;
  isOptional: boolean;
}

export interface ProductionOrderRow {
  id: string;
  orderNo: string;
  recipeId: string;
  recipeName: string;
  yieldQty: number;
  yieldUnit: string;
  finishedProductId: string;
  finishedProductName: string;
  plannedQty: number;
  status: string;
  plannedDate: string | null;
  producedBy: string | null;
  producedByName: string | null;
  /** The department (section) this order is made in (169). Null =
   * no department — the order draws from the karkhana godown. */
  departmentId: string | null;
  departmentName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  actualYieldQty: number | null;
  wastageQty: number;
  wastageReason: string | null;
  createdAt: string;
  snapshotItems: ProductionSnapshotItem[];
  consumption: ProductionConsumptionRow[];
  finishedBatch?: {
    id: string;
    batchNo: string;
    qty: number;
    costPaisa: number;
    expiryDate: string | null;
    locationId: string;
  } | null;
}

const ORDER_HEAD_COLS = `o.id, o.order_no, o.recipe_id, o.planned_qty, o.status,
  o.planned_date, o.produced_by, o.started_at, o.completed_at,
  o.actual_yield_qty, o.wastage_qty, o.wastage_reason, o.created_at,
  o.department_id, dep.name AS department_name,
  r.name AS recipe_name, r.yield_qty, r.yield_unit,
  r.finished_product_id, p.name AS finished_product_name,
  u.full_name AS produced_by_name`;
const ORDER_HEAD_FROM = `bakery_production_orders o
  JOIN bakery_recipes r ON r.id = o.recipe_id
  JOIN products p ON p.id = r.finished_product_id
  LEFT JOIN users u ON u.id = o.produced_by
  LEFT JOIN departments dep ON dep.id = o.department_id`;

function presentOrderHead(row: Record<string, unknown>): Omit<
  ProductionOrderRow,
  "snapshotItems" | "consumption"
> {
  return {
    id: row.id as string,
    orderNo: row.order_no as string,
    recipeId: row.recipe_id as string,
    recipeName: row.recipe_name as string,
    yieldQty: num(row.yield_qty),
    yieldUnit: row.yield_unit as string,
    finishedProductId: row.finished_product_id as string,
    finishedProductName: row.finished_product_name as string,
    plannedQty: num(row.planned_qty),
    status: row.status as string,
    plannedDate: dateString(row.planned_date),
    producedBy: (row.produced_by as string | null) ?? null,
    producedByName: (row.produced_by_name as string | null) ?? null,
    departmentId: (row.department_id as string | null) ?? null,
    departmentName: (row.department_name as string | null) ?? null,
    startedAt: isoString(row.started_at),
    completedAt: isoString(row.completed_at),
    actualYieldQty:
      row.actual_yield_qty === null || row.actual_yield_qty === undefined
        ? null
        : num(row.actual_yield_qty),
    wastageQty: num(row.wastage_qty ?? 0),
    wastageReason: (row.wastage_reason as string | null) ?? null,
    createdAt: isoString(row.created_at) ?? "",
  };
}

async function fetchOrderDetail(
  client: PoolClient,
  orderId: string,
): Promise<ProductionOrderRow | null> {
  const head = await client.query(
    `SELECT ${ORDER_HEAD_COLS} FROM ${ORDER_HEAD_FROM} WHERE o.id = $1`,
    [orderId],
  );
  if (head.rowCount === 0) return null;
  const items = await client.query(
    `SELECT id, production_order_id, ingredient_product_id, ingredient_name,
            qty_per_yield, unit, is_optional
       FROM bakery_production_order_items
      WHERE production_order_id = $1 ORDER BY created_at, id`,
    [orderId],
  );
  const consumption = await client.query(
    `SELECT c.id, c.production_order_id, c.ingredient_product_id,
            p.name AS ingredient_name, c.batch_id, b.batch_no, c.qty,
            c.cost_paisa, c.is_optional
       FROM bakery_production_consumption c
       JOIN products p ON p.id = c.ingredient_product_id
       LEFT JOIN stock_batches b ON b.id = c.batch_id
      WHERE c.production_order_id = $1 ORDER BY c.created_at, c.id`,
    [orderId],
  );
  return {
    ...presentOrderHead(head.rows[0]),
    snapshotItems: items.rows.map((r) => ({
      id: r.id as string,
      ingredientProductId: r.ingredient_product_id as string,
      ingredientName: r.ingredient_name as string,
      qtyPerYield: num(r.qty_per_yield),
      unit: (r.unit as string) ?? "",
      isOptional: r.is_optional === true,
    })),
    consumption: consumption.rows.map((r) => ({
      id: r.id as string,
      ingredientProductId: r.ingredient_product_id as string,
      ingredientName: r.ingredient_name as string,
      batchId: (r.batch_id as string | null) ?? null,
      batchNo: (r.batch_no as string | null) ?? null,
      qty: num(r.qty),
      costPaisa: num(r.cost_paisa),
      isOptional: r.is_optional === true,
    })),
  };
}

export async function fetchProductionOrders(
  client: PoolClient,
  opts?: { status?: string; departmentId?: string | null },
): Promise<Omit<ProductionOrderRow, "snapshotItems" | "consumption">[]> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (opts?.status) {
    params.push(opts.status);
    where.push(`o.status = $${params.length}`);
  }
  if (opts?.departmentId !== undefined) {
    if (opts.departmentId === null) where.push("o.department_id IS NULL");
    else {
      params.push(opts.departmentId);
      where.push(`o.department_id = $${params.length}`);
    }
  }
  const res = await client.query(
    `SELECT ${ORDER_HEAD_COLS} FROM ${ORDER_HEAD_FROM}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY o.created_at DESC, o.id LIMIT 100`,
    params,
  );
  return res.rows.map((r) => presentOrderHead(r));
}

export async function fetchProductionOrder(
  client: PoolClient,
  orderId: string,
): Promise<ProductionOrderRow | null> {
  return fetchOrderDetail(client, orderId);
}

/**
 * Resolve a production order's department (169) — same rules as a
 * recipe's department: an explicit id wins, omitted means the
 * recipe's own department, null means no department (owner /
 * supervisor only). A karigar's order must be in their own
 * department, because the order draws from that department's stock.
 */
async function resolveOrderDepartment(
  client: PoolClient,
  session: SessionClaims,
  requested: string | null | undefined,
  recipeDepartmentId: string | null,
): Promise<{ departmentId: string | null } | { error: string; status: number }> {
  const departmentId = requested === undefined ? recipeDepartmentId : requested;
  if (departmentId === null) {
    // No department — the legacy godown path, open to every
    // production role as before (the karigar rule below only
    // applies when a department IS set).
    return { departmentId: null };
  }
  const dept = await client.query<{
    id: string;
    name: string;
    is_active: boolean;
    is_production_section: boolean;
  }>(
    "SELECT id, name, is_active, is_production_section FROM departments WHERE id = $1",
    [departmentId],
  );
  if (dept.rowCount === 0) return { error: "Department not found", status: 400 };
  if (dept.rows[0].is_active !== true)
    return { error: `${dept.rows[0].name} is inactive`, status: 400 };
  if (dept.rows[0].is_production_section !== true)
    return { error: `${dept.rows[0].name} is not a production department — production orders live in karkhana sections only`, status: 400 };
  if (session.role === "karigar") {
    const me = await client.query<{ bakery_department_id: string | null }>(
      "SELECT bakery_department_id FROM users WHERE id = $1",
      [session.userId],
    );
    if (me.rows[0]?.bakery_department_id !== departmentId)
      return { error: "You can only make a production order for your own department", status: 403 };
  }
  return { departmentId };
}

export async function createProductionOrder(
  client: PoolClient,
  session: SessionClaims,
  input: ProductionCreateInput,
): Promise<BakeryOutcome<ProductionOrderRow>> {
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [
    session.tenantId,
  ]);
  const recipe = await client.query(
    "SELECT id, finished_product_id, yield_qty, yield_unit, is_active, department_id FROM bakery_recipes WHERE id = $1",
    [input.recipeId],
  );
  if (recipe.rowCount === 0) return { error: "Recipe not found", status: 404, missing: true };
  if (recipe.rows[0].is_active !== true) {
    return { error: "This recipe is not active", status: 400 };
  }
  // Department (169): an explicit id wins; omitted means the
  // recipe's own department. A karigar's order must be in their own
  // department — the order then draws from that department's stock.
  const resolvedDept = await resolveOrderDepartment(
    client,
    session,
    input.departmentId,
    (recipe.rows[0].department_id as string | null) ?? null,
  );
  if ("error" in resolvedDept) return resolvedDept;
  const producedBy = input.producedBy ?? session.userId;
  const producer = await client.query("SELECT id FROM users WHERE id = $1", [producedBy]);
  if (producer.rowCount === 0) return { error: "Producer not found", status: 400 };
  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(order_no FROM 5))::bigint), 0) + 1 AS n
       FROM bakery_production_orders WHERE order_no ~ '^PRD-[0-9]+$'`,
  );
  const orderNo = `PRD-${seq.rows[0].n}`;
  const plannedDate =
    input.plannedDate ?? new Date().toISOString().slice(0, 10);
  const head = await client.query(
    `INSERT INTO bakery_production_orders
       (tenant_id, order_no, recipe_id, planned_qty, planned_date, produced_by, department_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [
      session.tenantId,
      orderNo,
      input.recipeId,
      input.plannedQty,
      plannedDate,
      producedBy,
      resolvedDept.departmentId,
    ],
  );
  const orderId = head.rows[0].id as string;
  await audit(client, session, "bakery.production.create", "bakery_production_order", orderId, {
    order_no: orderNo,
    recipe_id: input.recipeId,
    planned_qty: input.plannedQty,
  });
  return { value: (await fetchOrderDetail(client, orderId))! };
}

/** A karigar works only on their own orders; owner/supervisor on any. */
function productionActorRefusal(
  session: SessionClaims,
  order: { produced_by: string | null },
): { error: string; status: number } | null {
  const role = (session.role ?? "").toLowerCase();
  if (role === "owner" || role === "supervisor") return null;
  if (role === "karigar") {
    if (order.produced_by && order.produced_by !== session.userId) {
      return {
        error: "A karigar can only work on their own production orders",
        status: 403,
      };
    }
    return null;
  }
  return { error: "Only the production team can work on production orders", status: 403 };
}

async function lockOrder(client: PoolClient, orderId: string) {
  const res = await client.query(
    `SELECT id, order_no, recipe_id, planned_qty, status, produced_by,
            department_id
       FROM bakery_production_orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  return res.rowCount ? res.rows[0] : null;
}

export interface ProductionOrderPatch {
  plannedQty?: number;
  recipeId?: string;
  producedBy?: string | null;
  /** The department (section) this order is made in (169). Null =
   * no department. Draft orders only — like the recipe, the
   * department is fixed once the order starts. */
  departmentId?: string | null;
}

/**
 * Edit a production order from the Karkhana page (Karkhana simplify,
 * Nov 2026): quantity, karigar and — draft orders only — the recipe.
 * The recipe change is draft-only because start() snapshots the
 * recipe lines onto the order; an in-progress order already deducted
 * against its snapshot. Completed/cancelled orders never change (a
 * correction is a new adjustment with a reason). The karigar actor
 * rule applies: a karigar edits only their own orders.
 */
export async function updateProductionOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  patch: ProductionOrderPatch,
): Promise<BakeryOutcome<ProductionOrderRow>> {
  const order = await lockOrder(client, orderId);
  if (!order) return { error: "Production order not found", status: 404, missing: true };
  const status = order.status as string;
  if (status === "completed" || status === "cancelled") {
    return {
      error:
        status === "completed"
          ? `Production order ${order.order_no as string} is already completed and can never be changed — record a correction as a new adjustment with a reason`
          : `Production order ${order.order_no as string} is cancelled and cannot be changed`,
      status: 400,
    };
  }
  const actorRefusal = productionActorRefusal(session, {
    produced_by: order.produced_by as string | null,
  });
  if (actorRefusal) return actorRefusal;
  if (patch.recipeId !== undefined) {
    if (status !== "draft") {
      return {
        error: "The recipe can only be changed before the order starts — it is already in progress",
        status: 400,
      };
    }
    const recipe = await client.query(
      "SELECT id, is_active FROM bakery_recipes WHERE id = $1",
      [patch.recipeId],
    );
    if (recipe.rowCount === 0) return { error: "Recipe not found", status: 404, missing: true };
    if (recipe.rows[0].is_active !== true) {
      return { error: "This recipe is not active", status: 400 };
    }
  }
  if (patch.departmentId !== undefined) {
    // Draft-only, like the recipe: the department fixes where the
    // order draws its stock from, and start() snapshots it.
    if (status !== "draft") {
      return {
        error: "The department can only be changed before the order starts — it is already in progress",
        status: 400,
      };
    }
    const resolved = await resolveOrderDepartment(client, session, patch.departmentId, null);
    if ("error" in resolved) return resolved;
    patch = { ...patch, departmentId: resolved.departmentId };
  }
  if (patch.producedBy !== undefined && patch.producedBy !== null) {
    const producer = await client.query("SELECT id FROM users WHERE id = $1", [
      patch.producedBy,
    ]);
    if (producer.rowCount === 0) return { error: "Karigar not found", status: 400 };
  }
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.plannedQty !== undefined) set("planned_qty", patch.plannedQty);
  if (patch.recipeId !== undefined) set("recipe_id", patch.recipeId);
  if (patch.producedBy !== undefined) set("produced_by", patch.producedBy);
  if (patch.departmentId !== undefined) set("department_id", patch.departmentId);
  if (sets.length > 0) {
    params.push(orderId);
    await client.query(
      `UPDATE bakery_production_orders SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length}`,
      params,
    );
  }
  await audit(client, session, "bakery.production.update", "bakery_production_order", orderId, {
    fields: Object.keys(patch),
  });
  return { value: (await fetchOrderDetail(client, orderId))! };
}

/**
 * Start (draft → in_progress): snapshot the CURRENT recipe lines
 * onto the order, then check raw stock at the karkhana location
 * covers planned_qty x BOM. Short → 400 RAW_SHORT naming the
 * ingredient, unless a supervisor password overrides (the shortfall must
 * be covered by a GRN before the order can complete). No deduction
 * yet — stock moves only at completion.
 */
export async function startProductionOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  opts?: { approvalPassword?: string | null },
): Promise<BakeryOutcome<ProductionOrderRow>> {
  const order = await lockOrder(client, orderId);
  if (!order) return { error: "Production order not found", status: 404, missing: true };
  if (!canProductionAction(order.status as string, "start")) {
    return {
      error: productionActionRefusal(order.order_no as string, order.status as string, "start"),
      status: 409,
    };
  }
  const actorRefused = productionActorRefusal(session, {
    produced_by: (order.produced_by as string | null) ?? null,
  });
  if (actorRefused) return actorRefused;
  const recipe = await client.query(
    "SELECT id, yield_qty, department_id FROM bakery_recipes WHERE id = $1",
    [order.recipe_id],
  );
  if (recipe.rowCount === 0) return { error: "Recipe not found", status: 400 };
  const yieldQty = num(recipe.rows[0].yield_qty);
  // Department (169): an order without one takes its recipe's
  // department at start — the order then draws from that
  // department's stock, never the godown.
  let departmentId = (order.department_id as string | null) ?? null;
  let departmentName: string | null = null;
  if (departmentId === null) {
    departmentId = (recipe.rows[0].department_id as string | null) ?? null;
    if (departmentId !== null) {
      await client.query(
        "UPDATE bakery_production_orders SET department_id = $1 WHERE id = $2",
        [departmentId, orderId],
      );
    }
  }
  if (departmentId !== null) {
    const dept = await client.query<{ name: string }>(
      "SELECT name FROM departments WHERE id = $1",
      [departmentId],
    );
    departmentName = dept.rows[0]?.name ?? null;
  }
  const lines = await client.query(
    `SELECT l.id, l.ingredient_product_id, p.name AS ingredient_name,
            p.base_unit, l.qty_per_yield, l.unit, l.is_optional
       FROM bakery_recipe_lines l
       JOIN products p ON p.id = l.ingredient_product_id
      WHERE l.recipe_id = $1 ORDER BY l.created_at, l.id`,
    [order.recipe_id],
  );
  const karkhana = await fetchKarkhanaLocation(client, session.tenantId);
  if (!karkhana) {
    return {
      error: "Set up a Karkhana location first — add a godown location named “Karkhana” in Stock Locations",
      status: 400,
    };
  }
  const plannedQty = num(order.planned_qty);
  const required = requiredIngredients(
    lines.rows.map((r) => ({
      ingredientProductId: r.ingredient_product_id as string,
      qtyPerYield: num(r.qty_per_yield),
      unit: (r.unit as string) ?? "",
      isOptional: r.is_optional === true,
    })),
    plannedQty,
    yieldQty,
  );
  let approverId: string | null = null;
  for (const req of required) {
    // A department order draws from the department's own stock
    // (the ledger balance); a department-less order draws from the
    // karkhana godown, as before. Either way a shortfall refuses
    // the start unless a supervisor password overrides it.
    let available: number;
    let shortError: { error: string; status: number; code: string } | null = null;
    if (departmentId !== null) {
      available = await departmentBalance(client, session.tenantId, departmentId, req.ingredientProductId);
      if (available < req.requiredQty) {
        const line = lines.rows.find(
          (r) => r.ingredient_product_id === req.ingredientProductId,
        );
        const unit = (line?.base_unit as string | null) ?? undefined;
        const unitText = unit ? ` ${unit}` : "";
        shortError = {
          error:
            `Not enough ${(line?.ingredient_name as string) ?? "ingredient"} in the ${departmentName ?? "department"} department — available ` +
            `${available}${unitText}, required ${req.requiredQty}${unitText}. ` +
            `Issue more stock to the department first, or start with a supervisor password approval.`,
          status: 400,
          code: "SECTION_STOCK_SHORT",
        };
      }
    } else {
      const stock = await client.query(
        `SELECT COALESCE(SUM(qty_on_hand), 0) AS qty FROM stock_batches
          WHERE product_id = $1 AND location_id = $2`,
        [req.ingredientProductId, karkhana.id],
      );
      available = num(stock.rows[0]?.qty);
      if (available < req.requiredQty) {
        const line = lines.rows.find(
          (r) => r.ingredient_product_id === req.ingredientProductId,
        );
        shortError = rawShortError({
          ingredientName: (line?.ingredient_name as string) ?? "ingredient",
          availableQty: available,
          requiredQty: req.requiredQty,
          unit: (line?.base_unit as string | null) ?? undefined,
        });
      }
    }
    if (shortError) {
      if (!opts?.approvalPassword) return shortError;
      const approver = await verifySupervisorPassword(client, opts.approvalPassword);
      if (!approver) {
        return {
          error: "The approval password was not recognised. The short-stock production order was not started.",
          status: 409,
        };
      }
      approverId = approver.userId;
      break;
    }
  }
  for (const row of lines.rows) {
    await client.query(
      `INSERT INTO bakery_production_order_items
         (tenant_id, production_order_id, ingredient_product_id, ingredient_name,
          qty_per_yield, unit, is_optional)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        session.tenantId,
        orderId,
        row.ingredient_product_id,
        row.ingredient_name,
        num(row.qty_per_yield),
        (row.unit as string) ?? "",
        row.is_optional === true,
      ],
    );
  }
  await client.query(
    `UPDATE bakery_production_orders
        SET status = 'in_progress', started_at = now(), approved_by = $1, updated_at = now()
      WHERE id = $2`,
    [approverId, orderId],
  );
  await audit(client, session, "bakery.production.start", "bakery_production_order", orderId, {
    order_no: order.order_no,
    approved_by: approverId,
  });
  return { value: (await fetchOrderDetail(client, orderId))! };
}

/**
 * Complete (in_progress → completed) — PLAN then APPLY, like
 * dispatchTransfer: every deduction is planned against an
 * in-memory copy of the FEFO pools first, so a shortfall returns
 * RAW_SHORT having written nothing.
 *
 *   mandatory lines: deduct FEFO at the karkhana, one consumption
 *     row per batch slice with the cost snapshot;
 *   optional lines: costed (consumption row, batch_id NULL) but
 *     never deducted;
 *   finished batch: qty = actual + wastage, cost = total raw cost /
 *     actual yield, expiry = today + shelf_life_days; the wastage
 *     is then written out through the adjustment ledger
 *     (reason_code 'production_wastage'), leaving exactly the
 *     actual yield on hand.
 */
export async function completeProductionOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  input: ProductionCompleteInput,
): Promise<BakeryOutcome<ProductionOrderRow>> {
  const order = await lockOrder(client, orderId);
  if (!order) return { error: "Production order not found", status: 404, missing: true };
  if (!canProductionAction(order.status as string, "complete")) {
    return {
      error: productionActionRefusal(order.order_no as string, order.status as string, "complete"),
      status: 409,
    };
  }
  const actorRefused = productionActorRefusal(session, {
    produced_by: (order.produced_by as string | null) ?? null,
  });
  if (actorRefused) return actorRefused;
  const plannedQty = num(order.planned_qty);
  let approverId: string | null = null;
  if (isOverYield(input.actualYieldQty, plannedQty)) {
    const role = (session.role ?? "").toLowerCase();
    if (role === "owner" || role === "supervisor") {
      approverId = session.userId;
    } else {
      if (!input.approvalPassword) {
        return {
          error: `Actual yield ${input.actualYieldQty} is more than the planned ${plannedQty} — a supervisor password approval is required for over-yield`,
          status: 409,
        };
      }
      const approver = await verifySupervisorPassword(client, input.approvalPassword);
      if (!approver) {
        return {
          error: "The approval password was not recognised. The over-yield production order was not completed.",
          status: 409,
        };
      }
      approverId = approver.userId;
    }
  }
  const detail = await fetchOrderDetail(client, orderId);
  if (!detail) return { error: "Production order not found", status: 404, missing: true };
  const recipe = await client.query(
    "SELECT id, finished_product_id, yield_qty FROM bakery_recipes WHERE id = $1",
    [order.recipe_id],
  );
  if (recipe.rowCount === 0) return { error: "Recipe not found", status: 400 };
  const yieldQty = num(recipe.rows[0].yield_qty);
  const finishedProductId = recipe.rows[0].finished_product_id as string;
  const finished = await client.query(
    "SELECT id, name, shelf_life_days FROM products WHERE id = $1",
    [finishedProductId],
  );
  if (finished.rowCount === 0) return { error: "Finished product not found", status: 400 };
  // D6 fix: a finished product with no per-product shelf life falls
  // back to the tenant default (bakery_shelf_life_default_days, 7
  // days). Without this, no real product ever auto-expires: no
  // UI/API path set products.shelf_life_days before the payload fix,
  // so every completion wrote a batch with expiry NULL.
  let shelfLifeDays =
    finished.rows[0].shelf_life_days === null ||
    finished.rows[0].shelf_life_days === undefined
      ? null
      : num(finished.rows[0].shelf_life_days);
  if (shelfLifeDays === null) {
    const settings = await client.query(
      "SELECT bakery_shelf_life_default_days FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    shelfLifeDays = resolveBakerySettings(
      settings.rows[0] ?? null,
    ).bakery_shelf_life_default_days;
  }
  const karkhana = await fetchKarkhanaLocation(client, session.tenantId);
  if (!karkhana) {
    return {
      error: "Set up a Karkhana location first — add a godown location named “Karkhana” in Stock Locations",
      status: 400,
    };
  }
  const totalQty = totalProducedQty(input.actualYieldQty, input.wastageQty);
  const snapshot = detail.snapshotItems;
  // A department order draws from the department's own stock (the
  // ledger); a department-less order draws from the karkhana
  // godown, as before.
  const departmentId = detail.departmentId;
  let departmentName: string | null = null;
  if (departmentId !== null) {
    const dept = await client.query<{ name: string }>(
      "SELECT name FROM departments WHERE id = $1",
      [departmentId],
    );
    departmentName = dept.rows[0]?.name ?? null;
  }
  // PLAN — no writes. Mandatory lines allocate FEFO; a shortfall
  // anywhere refuses the whole completion (RAW_SHORT, nothing moved).
  interface PlannedSlice {
    ingredientProductId: string;
    ingredientName: string;
    batchId: string | null;
    qty: number;
    costPaisa: number;
    /** The department issue row this slice draws from (department
     * orders only) — the consume row links to it, so the FEFO
     * lineage stays exact. */
    sourceMovementId?: string | null;
  }
  const planned: PlannedSlice[] = [];
  let totalCostPaisa = 0;
  for (const line of snapshot) {
    const required = scaleLineQty(line.qtyPerYield, totalQty, yieldQty);
    if (required <= 0) continue;
    if (line.isOptional) {
      const unitCost = await fetchIngredientFefoCost(
        client,
        line.ingredientProductId,
        karkhana.id,
      );
      totalCostPaisa += Math.round(required * (unitCost ?? 0));
      continue;
    }
    if (departmentId !== null) {
      // Department order: draw from the department's open issue
      // slices (FEFO within the department), never the godown.
      const slices = await fetchOpenIssueSlices(
        client,
        session.tenantId,
        departmentId,
        line.ingredientProductId,
      );
      const allocation = allocateFromSlices(slices, required);
      if (allocation.shortfallQty > 0) {
        const balance = await departmentBalance(
          client,
          session.tenantId,
          departmentId,
          line.ingredientProductId,
        );
        const unitText = line.unit ? ` ${line.unit}` : "";
        return {
          error:
            `Not enough ${line.ingredientName} in the ${departmentName ?? "department"} department — ` +
            `${balance}${unitText} on hand, ${required}${unitText} needed. ` +
            `Issue more stock to the department first.`,
          status: 400,
          code: "SECTION_STOCK_SHORT",
        };
      }
      for (const alloc of allocation.allocations) {
        planned.push({
          ingredientProductId: line.ingredientProductId,
          ingredientName: line.ingredientName,
          batchId: alloc.batchId,
          qty: alloc.qty,
          costPaisa: alloc.unitCostPaisa ?? 0,
          sourceMovementId: alloc.movementId,
        });
        totalCostPaisa += Math.round(alloc.qty * (alloc.unitCostPaisa ?? 0));
      }
      continue;
    }
    const batchesRes = await client.query(
      `SELECT id, batch_no, expiry_date::text AS expiry_date, qty_on_hand, cost_paisa
         FROM stock_batches
        WHERE product_id = $1 AND location_id = $2 AND qty_on_hand > 0
        ORDER BY expiry_date NULLS LAST, received_at, id
        FOR UPDATE`,
      [line.ingredientProductId, karkhana.id],
    );
    const allocation = allocateFefo(
      batchesRes.rows.map((b) => ({ id: b.id as string, qty_on_hand: num(b.qty_on_hand) })),
      required,
    );
    if (!allocation) {
      const available = batchesRes.rows.reduce(
        (s, b) => Math.round((s + num(b.qty_on_hand)) * 1000) / 1000,
        0,
      );
      return rawShortError({
        ingredientName: line.ingredientName,
        availableQty: available,
        requiredQty: required,
        unit: line.unit || undefined,
      });
    }
    for (const alloc of allocation) {
      const batch = batchesRes.rows.find((b) => b.id === alloc.batch_id)!;
      const cost = num(batch.cost_paisa);
      planned.push({
        ingredientProductId: line.ingredientProductId,
        ingredientName: line.ingredientName,
        batchId: alloc.batch_id,
        qty: alloc.qty,
        costPaisa: cost,
      });
      totalCostPaisa += Math.round(alloc.qty * cost);
    }
  }
  const unitCost = productionUnitCostPaisa(totalCostPaisa, input.actualYieldQty);
  if (unitCost === null) {
    return { error: "Actual yield must be greater than zero", status: 400 };
  }
  // APPLY — every line planned, so the deductions land whole.
  if (departmentId !== null) {
    // Department orders deduct from the department ledger (consume
    // rows linked to their issue slices); the godown batches are
    // untouched — the stock left the godown when it was issued.
    const byIngredient = new Map<string, PlannedSlice[]>();
    for (const slice of planned) {
      const list = byIngredient.get(slice.ingredientProductId) ?? [];
      list.push(slice);
      byIngredient.set(slice.ingredientProductId, list);
    }
    for (const [ingredientProductId, slices] of byIngredient) {
      await writeDepartmentConsumeRows(
        client,
        session,
        departmentId,
        ingredientProductId,
        slices.map((s) => ({
          movementId: s.sourceMovementId ?? null,
          batchId: s.batchId,
          unitCostPaisa: s.costPaisa,
          qty: s.qty,
        })),
        { refType: "production_order", refId: orderId },
      );
      for (const slice of slices) {
        await client.query(
          `INSERT INTO bakery_production_consumption
             (tenant_id, production_order_id, ingredient_product_id, batch_id, qty, cost_paisa, is_optional)
           VALUES ($1,$2,$3,$4,$5,$6,false)`,
          [
            session.tenantId,
            orderId,
            slice.ingredientProductId,
            slice.batchId,
            slice.qty,
            slice.costPaisa,
          ],
        );
      }
    }
  } else {
  for (const slice of planned) {
    await client.query(
      `UPDATE stock_batches
          SET qty_on_hand = qty_on_hand - $2, updated_at = now()
        WHERE id = $1`,
      [slice.batchId, slice.qty],
    );
    await client.query(
      `INSERT INTO bakery_production_consumption
         (tenant_id, production_order_id, ingredient_product_id, batch_id, qty, cost_paisa, is_optional)
       VALUES ($1,$2,$3,$4,$5,$6,false)`,
      [
        session.tenantId,
        orderId,
        slice.ingredientProductId,
        slice.batchId,
        slice.qty,
        slice.costPaisa,
      ],
    );
  }
  }
  // Optional lines: costed on the record (batch_id NULL), never deducted.
  for (const line of snapshot) {
    if (!line.isOptional) continue;
    const required = scaleLineQty(line.qtyPerYield, totalQty, yieldQty);
    if (required <= 0) continue;
    const unitCostOpt = await fetchIngredientFefoCost(
      client,
      line.ingredientProductId,
      karkhana.id,
    );
    await client.query(
      `INSERT INTO bakery_production_consumption
         (tenant_id, production_order_id, ingredient_product_id, batch_id, qty, cost_paisa, is_optional)
       VALUES ($1,$2,$3,NULL,$4,$5,true)`,
      [
        session.tenantId,
        orderId,
        line.ingredientProductId,
        required,
        unitCostOpt ?? 0,
      ],
    );
  }
  const completedAt = new Date();
  const expiryDate = productionExpiryDate(completedAt, shelfLifeDays);
  const batchRes = await client.query(
    `INSERT INTO stock_batches
       (tenant_id, product_id, batch_no, expiry_date, qty_on_hand, cost_paisa, location_id)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7) RETURNING id`,
    [
      session.tenantId,
      finishedProductId,
      order.order_no,
      expiryDate,
      totalQty,
      unitCost,
      karkhana.id,
    ],
  );
  const finishedBatchId = batchRes.rows[0].id as string;
  // The finished good's standing cost IS its last production cost
  // (a produced good has no purchase cost) — this is what makes the
  // dashboard's profit estimate exact for produced goods.
  await client.query("UPDATE products SET cost_paisa = $1 WHERE id = $2", [
    unitCost,
    finishedProductId,
  ]);
  if (input.wastageQty > 0) {
    await client.query(
      `UPDATE stock_batches SET qty_on_hand = qty_on_hand - $2, updated_at = now()
        WHERE id = $1`,
      [finishedBatchId, input.wastageQty],
    );
    await client.query(
      `INSERT INTO retail_stock_adjustments
         (tenant_id, product_id, batch_id, location_id, qty_delta, reason_code, note, created_by)
       VALUES ($1,$2,$3,$4,$5,'production_wastage',$6,$7)`,
      [
        session.tenantId,
        finishedProductId,
        finishedBatchId,
        karkhana.id,
        -input.wastageQty,
        input.wastageReason ?? "Production wastage",
        session.userId,
      ],
    );
  }
  await client.query(
    `UPDATE bakery_production_orders
        SET status = 'completed', completed_at = now(),
            actual_yield_qty = $1, wastage_qty = $2, wastage_reason = $3,
            approved_by = $4, updated_at = now()
      WHERE id = $5`,
    [
      input.actualYieldQty,
      input.wastageQty,
      input.wastageReason,
      approverId,
      orderId,
    ],
  );
  await audit(client, session, "bakery.production.complete", "bakery_production_order", orderId, {
    order_no: order.order_no,
    actual_yield_qty: input.actualYieldQty,
    wastage_qty: input.wastageQty,
    unit_cost_paisa: unitCost,
    finished_batch_id: finishedBatchId,
  });
  const done = await fetchOrderDetail(client, orderId);
  if (!done) return { error: "Production order not found", status: 404, missing: true };
  done.finishedBatch = {
    id: finishedBatchId,
    batchNo: order.order_no as string,
    qty: input.actualYieldQty,
    costPaisa: unitCost,
    expiryDate,
    locationId: karkhana.id,
  };
  return { value: done };
}

/**
 * Cancel (draft, or in_progress before completion): returns nothing
 * — nothing was deducted. A completed order can never be cancelled.
 */
export async function cancelProductionOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
): Promise<BakeryOutcome<ProductionOrderRow>> {
  const order = await lockOrder(client, orderId);
  if (!order) return { error: "Production order not found", status: 404, missing: true };
  if (!canProductionAction(order.status as string, "cancel")) {
    return {
      error: productionActionRefusal(order.order_no as string, order.status as string, "cancel"),
      status: 409,
    };
  }
  const actorRefused = productionActorRefusal(session, {
    produced_by: (order.produced_by as string | null) ?? null,
  });
  if (actorRefused) return actorRefused;
  await client.query(
    "UPDATE bakery_production_orders SET status = 'cancelled', updated_at = now() WHERE id = $1",
    [orderId],
  );
  await audit(client, session, "bakery.production.cancel", "bakery_production_order", orderId, {
    order_no: order.order_no,
    from_status: order.status,
  });
  return { value: (await fetchOrderDetail(client, orderId))! };
}
