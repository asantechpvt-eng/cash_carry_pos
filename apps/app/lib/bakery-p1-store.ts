// Bakery P1 store — DB access (164, Bakery P1).
// All queries run inside the caller's withTenant transaction, so RLS
// confines every read and write to the caller's tenant and each step
// is atomic — one transaction per step, same discipline as retail
// sales and the D4 karkhana store.
//
//   * Bake plan: suggestions are computed from real sales (last N
//     days, Karachi dates) + finished stock on hand; applying a plan
//     creates DRAFT production orders through the existing
//     createProductionOrder (same numbering, same audit).
//   * Cake Matrix: sizes / options / slots are tenant data; the
//     server prices every custom cake from them (the client never
//     sends a price). Daily limit + slot capacity are counted here.
//   * Delivery sheet: one row per advance order; the sheet never
//     posts money — "Deliver now" runs the existing delivery sale.
//   * Leftover write-off: deducts the batch through the existing
//     applyStockDelta + adjustment ledger (reason
//     'leftover_spoilage') and records one write-off row.

import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { applyStockDelta } from "@/lib/retail-stock-counts-store";
import {
  priceCustomCake,
  type CakeConfigInput,
  type CakeOptionInput,
  type CakeSizeInput,
} from "@/lib/bakery-cake-matrix";
import {
  bakePlanActionRefusal,
  canBakePlanAction,
  suggestBakeQty,
  type BakePlanLineInput,
} from "@/lib/bakery-bake-plan";
import {
  cashToCollectPaisa,
  canDeliveryAction,
  deliveryActionRefusal,
} from "@/lib/bakery-deliveries";
import { requiredIngredients } from "@/lib/bakery-recipes";
import {
  resolveBakeryP1Settings,
  type BakeryP1Settings,
} from "@/lib/bakery-p1-settings";
import {
  createProductionOrder,
  fetchKarkhanaLocation,
  type BakeryOutcome,
} from "@/lib/bakery-store";
import { deliverAdvanceOrder } from "@/lib/bakery-advance-store";
import { balanceDuePaisa } from "@/lib/bakery-advance-orders";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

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

const P1_SETTINGS_COLS = `bakery_bake_plan_enabled, bakery_bake_plan_lookback_days,
  bakery_cake_matrix_enabled, bakery_cake_pricing_basis,
  bakery_daily_cake_limit, bakery_delivery_enabled,
  bakery_labour_rate_paisa_per_hour, bakery_overhead_percent,
  bakery_leftover_enabled`;

/** Read + resolve the tenant's P1 settings (defaults when the row
 *  is missing or a column is null). */
export async function fetchP1Settings(
  client: PoolClient,
  tenantId: string,
): Promise<BakeryP1Settings> {
  const res = await client.query(
    `SELECT ${P1_SETTINGS_COLS} FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolveBakeryP1Settings(
    (res.rows[0] ?? null) as Parameters<
      typeof resolveBakeryP1Settings
    >[0],
  );
}

/** The Main Store: the Main Branch's store named "Main Store" first,
 *  then any store on the Main Branch, then any store at all. */
export async function fetchMainStoreLocation(
  client: PoolClient,
  tenantId: string,
): Promise<{ id: string; name: string } | null> {
  const main = await client.query<{ id: string }>(
    "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1",
    [tenantId],
  );
  const mainBranchId = main.rows[0]?.id ?? null;
  if (!mainBranchId) return null;
  const locs = await client.query<{
    id: string;
    name: string;
    kind: string;
    branch_id: string | null;
  }>(
    `SELECT id, name, kind, branch_id FROM stock_locations
      WHERE tenant_id = $1 AND is_active = true ORDER BY name`,
    [tenantId],
  );
  const rows = locs.rows;
  const named =
    rows.find(
      (l) =>
        l.kind === "store" &&
        l.branch_id === mainBranchId &&
        l.name.toLowerCase() === "main store",
    ) ??
    rows.find((l) => l.kind === "store" && l.branch_id === mainBranchId) ??
    rows.find((l) => l.kind === "store");
  if (!named) return null;
  return { id: named.id, name: named.name };
}

// ---------------------------------------------------------------------------
// Bake plan
// ---------------------------------------------------------------------------

export interface BakePlanLineRow {
  id: string;
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  suggestedQty: number;
  plannedQty: number;
  avgDailyQty: number;
  onHandQty: number;
  rawShort: boolean;
  rawShortNote: string | null;
}

export interface BakePlanRow {
  id: string;
  planDate: string;
  status: string;
  createdBy: string | null;
  createdAt: string | null;
  lines: BakePlanLineRow[];
}

export interface BakePlanSuggestionRow {
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  yieldQty: number;
  yieldUnit: string;
  avgDailyQty: number;
  onHandQty: number;
  suggestedQty: number;
  rawShort: boolean;
  rawShortNote: string | null;
}

/**
 * Suggest tomorrow's bake: for every ACTIVE recipe, average daily
 * sales over the lookback days before the plan date, minus finished
 * stock on hand. Raw-short lines name the short ingredient.
 */
export async function suggestBakePlanData(
  client: PoolClient,
  tenantId: string,
  planDate: string,
  lookbackDays: number,
): Promise<BakePlanSuggestionRow[]> {
  const recipes = await client.query<{
    id: string;
    name: string;
    finished_product_id: string;
    finished_product_name: string;
    yield_qty: number | string;
    yield_unit: string;
  }>(
    `SELECT r.id, r.name, r.finished_product_id, p.name AS finished_product_name,
            r.yield_qty, r.yield_unit
       FROM bakery_recipes r
       JOIN products p ON p.id = r.finished_product_id
      WHERE r.is_active = true AND p.is_active = true
      ORDER BY p.name`,
  );
  if (recipes.rowCount === 0) return [];
  const productIds = recipes.rows.map((r) => r.finished_product_id);
  // Sales in the lookback window (Karachi dates, completed sales
  // only, base quantities — a pack sale counts its base pieces).
  const sales = await client.query<{
    product_id: string;
    sold_qty: number | string;
  }>(
    `SELECT i.product_id, COALESCE(SUM(i.base_qty), 0) AS sold_qty
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
      WHERE i.product_id = ANY($1::uuid[])
        AND s.status = 'completed'
        AND (s.created_at AT TIME ZONE 'Asia/Karachi')::date >= ($2::date - $3::int)
        AND (s.created_at AT TIME ZONE 'Asia/Karachi')::date < $2::date
      GROUP BY i.product_id`,
    [productIds, planDate, lookbackDays],
  );
  const soldByProduct = new Map<string, number>();
  for (const row of sales.rows) {
    soldByProduct.set(row.product_id, num(row.sold_qty));
  }
  // Finished stock on hand, all locations (Main Store + Karkhana).
  const stock = await client.query<{
    product_id: string;
    on_hand: number | string;
  }>(
    `SELECT product_id, COALESCE(SUM(qty_on_hand), 0) AS on_hand
       FROM stock_batches WHERE product_id = ANY($1::uuid[])
      GROUP BY product_id`,
    [productIds],
  );
  const onHandByProduct = new Map<string, number>();
  for (const row of stock.rows) {
    onHandByProduct.set(row.product_id, num(row.on_hand));
  }
  // Recipe lines + raw stock on hand, for the raw-short flag.
  const lines = await client.query<{
    recipe_id: string;
    ingredient_product_id: string;
    ingredient_name: string;
    qty_per_yield: number | string;
    unit: string;
    is_optional: boolean;
  }>(
    `SELECT l.recipe_id, l.ingredient_product_id, p.name AS ingredient_name,
            l.qty_per_yield, l.unit, l.is_optional
       FROM bakery_recipe_lines l
       JOIN products p ON p.id = l.ingredient_product_id
      WHERE l.recipe_id = ANY($1::uuid[])`,
    [recipes.rows.map((r) => r.id)],
  );
  const linesByRecipe = new Map<string, typeof lines.rows>();
  for (const row of lines.rows) {
    const list = linesByRecipe.get(row.recipe_id) ?? [];
    list.push(row);
    linesByRecipe.set(row.recipe_id, list);
  }
  const ingredientIds = [...new Set(lines.rows.map((r) => r.ingredient_product_id))];
  const rawStock = new Map<string, number>();
  if (ingredientIds.length > 0) {
    const raw = await client.query<{
      product_id: string;
      on_hand: number | string;
    }>(
      `SELECT product_id, COALESCE(SUM(qty_on_hand), 0) AS on_hand
         FROM stock_batches WHERE product_id = ANY($1::uuid[])
        GROUP BY product_id`,
      [ingredientIds],
    );
    for (const row of raw.rows) rawStock.set(row.product_id, num(row.on_hand));
  }
  const inputs = recipes.rows.map((r) => {
    const { avgDailyQty, suggestedQty } = suggestBakeQty(
      soldByProduct.get(r.finished_product_id) ?? 0,
      lookbackDays,
      onHandByProduct.get(r.finished_product_id) ?? 0,
    );
    // Raw-short check for the suggestion (non-optional lines only).
    let shortName: string | null = null;
    if (suggestedQty > 0) {
      const recipeLines = (linesByRecipe.get(r.id) ?? []).map((l) => ({
        ingredientProductId: l.ingredient_product_id,
        qtyPerYield: num(l.qty_per_yield),
        unit: l.unit ?? "",
        isOptional: l.is_optional === true,
      }));
      for (const req of requiredIngredients(
        recipeLines,
        suggestedQty,
        num(r.yield_qty),
      )) {
        const have = rawStock.get(req.ingredientProductId) ?? 0;
        if (have < req.requiredQty) {
          shortName =
            lines.rows.find(
              (l) => l.ingredient_product_id === req.ingredientProductId,
            )?.ingredient_name ?? "a raw material";
          break;
        }
      }
    }
    return {
      recipeId: r.id,
      recipeName: r.name as string,
      finishedProductId: r.finished_product_id,
      finishedProductName: r.finished_product_name as string,
      yieldQty: num(r.yield_qty),
      yieldUnit: r.yield_unit as string,
      avgDailyQty,
      onHandQty: Math.max(onHandByProduct.get(r.finished_product_id) ?? 0, 0),
      suggestedQty,
      rawShort: shortName !== null && suggestedQty > 0,
      rawShortNote:
        shortName !== null && suggestedQty > 0
          ? `Not enough ${shortName} in the Karkhana for ${suggestedQty} — receive more stock first, or lower the planned quantity`
          : null,
    };
  });
  return inputs;
}

export async function createBakePlan(
  client: PoolClient,
  session: SessionClaims,
  planDate: string,
  lines: BakePlanLineInput[],
  suggestions: BakePlanSuggestionRow[],
): Promise<BakeryOutcome<BakePlanRow>> {
  const existing = await client.query(
    "SELECT id, status FROM bakery_bake_plans WHERE plan_date = $1",
    [planDate],
  );
  if (existing.rowCount) {
    return {
      error: `A bake plan already exists for ${planDate} — open it and change the quantities instead of making a second plan`,
      status: 409,
    };
  }
  const byRecipe = new Map(suggestions.map((s) => [s.recipeId, s]));
  for (const line of lines) {
    if (!byRecipe.has(line.recipeId)) {
      return { error: "One of the bake plan lines is not from the suggestion — regenerate the plan", status: 400 };
    }
  }
  const head = await client.query(
    `INSERT INTO bakery_bake_plans (tenant_id, plan_date, status, created_by)
     VALUES ($1,$2,'draft',$3) RETURNING id`,
    [session.tenantId, planDate, session.userId],
  );
  const planId = head.rows[0].id as string;
  for (const line of lines) {
    const s = byRecipe.get(line.recipeId)!;
    await client.query(
      `INSERT INTO bakery_bake_plan_lines
         (tenant_id, plan_id, recipe_id, finished_product_id,
          suggested_qty, planned_qty, avg_daily_qty, on_hand_qty,
          raw_short, raw_short_note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        session.tenantId,
        planId,
        line.recipeId,
        s.finishedProductId,
        s.suggestedQty,
        line.plannedQty,
        s.avgDailyQty,
        s.onHandQty,
        s.rawShort,
        s.rawShortNote,
      ],
    );
  }
  await audit(client, session, "bakery.bake_plan.create", "bakery_bake_plan", planId, {
    plan_date: planDate,
    lines: lines.length,
  });
  return { value: (await fetchBakePlan(client, planId))! };
}

export async function fetchBakePlans(
  client: PoolClient,
): Promise<BakePlanRow[]> {
  const res = await client.query(
    `SELECT id, plan_date, status, created_by, created_at
       FROM bakery_bake_plans ORDER BY plan_date DESC, created_at DESC LIMIT 30`,
  );
  const out: BakePlanRow[] = [];
  for (const row of res.rows) {
    const plan = await fetchBakePlan(client, row.id as string);
    if (plan) out.push(plan);
  }
  return out;
}

export async function fetchBakePlan(
  client: PoolClient,
  planId: string,
): Promise<BakePlanRow | null> {
  const res = await client.query(
    `SELECT id, plan_date, status, created_by, created_at
       FROM bakery_bake_plans WHERE id = $1`,
    [planId],
  );
  if (res.rowCount === 0) return null;
  const head = res.rows[0];
  const lines = await client.query(
    `SELECT l.id, l.recipe_id, r.name AS recipe_name,
            l.finished_product_id, p.name AS finished_product_name,
            l.suggested_qty, l.planned_qty, l.avg_daily_qty,
            l.on_hand_qty, l.raw_short, l.raw_short_note
       FROM bakery_bake_plan_lines l
       JOIN bakery_recipes r ON r.id = l.recipe_id
       JOIN products p ON p.id = l.finished_product_id
      WHERE l.plan_id = $1 ORDER BY p.name`,
    [planId],
  );
  return {
    id: head.id as string,
    planDate: dateString(head.plan_date)!,
    status: head.status as string,
    createdBy: (head.created_by as string | null) ?? null,
    createdAt: isoString(head.created_at),
    lines: lines.rows.map((r) => ({
      id: r.id as string,
      recipeId: r.recipe_id as string,
      recipeName: r.recipe_name as string,
      finishedProductId: r.finished_product_id as string,
      finishedProductName: r.finished_product_name as string,
      suggestedQty: num(r.suggested_qty),
      plannedQty: num(r.planned_qty),
      avgDailyQty: num(r.avg_daily_qty),
      onHandQty: num(r.on_hand_qty),
      rawShort: r.raw_short === true,
      rawShortNote: (r.raw_short_note as string | null) ?? null,
    })),
  };
}

/**
 * Apply a draft plan: one DRAFT production order per line with a
 * planned quantity above zero, then the plan becomes 'applied'.
 * A line with 0 stays on the plan as "not baked". The plan date
 * becomes the orders' planned date.
 */
export async function applyBakePlan(
  client: PoolClient,
  session: SessionClaims,
  planId: string,
): Promise<BakeryOutcome<{ plan: BakePlanRow; orderNos: string[] }>> {
  const locked = await client.query(
    "SELECT id, plan_date, status FROM bakery_bake_plans WHERE id = $1 FOR UPDATE",
    [planId],
  );
  if (locked.rowCount === 0) {
    return { error: "Bake plan not found", status: 404, missing: true };
  }
  const plan = await fetchBakePlan(client, planId);
  if (!plan) return { error: "Bake plan not found", status: 404, missing: true };
  if (!canBakePlanAction(plan.status, "apply")) {
    return {
      error: bakePlanActionRefusal(plan.planDate, plan.status, "apply"),
      status: 409,
    };
  }
  const orderNos: string[] = [];
  for (const line of plan.lines) {
    if (line.plannedQty <= 0) continue;
    const created = await createProductionOrder(client, session, {
      recipeId: line.recipeId,
      plannedQty: line.plannedQty,
      plannedDate: plan.planDate,
      producedBy: null,
    });
    if ("error" in created) return created;
    orderNos.push(created.value.orderNo);
  }
  await client.query(
    "UPDATE bakery_bake_plans SET status = 'applied', updated_at = now() WHERE id = $1",
    [planId],
  );
  await audit(client, session, "bakery.bake_plan.apply", "bakery_bake_plan", planId, {
    plan_date: plan.planDate,
    orders: orderNos.length,
  });
  return { value: { plan: (await fetchBakePlan(client, planId))!, orderNos } };
}

export async function cancelBakePlan(
  client: PoolClient,
  session: SessionClaims,
  planId: string,
): Promise<BakeryOutcome<BakePlanRow>> {
  const locked = await client.query(
    "SELECT id, plan_date, status FROM bakery_bake_plans WHERE id = $1 FOR UPDATE",
    [planId],
  );
  if (locked.rowCount === 0) {
    return { error: "Bake plan not found", status: 404, missing: true };
  }
  const plan = await fetchBakePlan(client, planId);
  if (!plan) return { error: "Bake plan not found", status: 404, missing: true };
  if (!canBakePlanAction(plan.status, "cancel")) {
    return {
      error: bakePlanActionRefusal(plan.planDate, plan.status, "cancel"),
      status: 409,
    };
  }
  await client.query(
    "UPDATE bakery_bake_plans SET status = 'cancelled', updated_at = now() WHERE id = $1",
    [planId],
  );
  await audit(client, session, "bakery.bake_plan.cancel", "bakery_bake_plan", planId, {
    plan_date: plan.planDate,
  });
  return { value: (await fetchBakePlan(client, planId))! };
}

// ---------------------------------------------------------------------------
// Cake Matrix
// ---------------------------------------------------------------------------

export interface CakeSizeRow {
  id: string;
  name: string;
  weightKg: number;
  servings: number;
  basePricePaisa: number;
  isActive: boolean;
  sortOrder: number;
}

export interface CakeOptionRow {
  id: string;
  kind: string;
  name: string;
  pricePaisa: number;
  priceMode: string;
  isActive: boolean;
  sortOrder: number;
}

export interface PickupSlotRow {
  id: string;
  label: string;
  startTime: string;
  endTime: string;
  maxOrders: number;
  isActive: boolean;
  sortOrder: number;
}

export interface CakeMatrix {
  sizes: CakeSizeRow[];
  options: CakeOptionRow[];
  slots: PickupSlotRow[];
}

export async function fetchCakeMatrix(
  client: PoolClient,
): Promise<CakeMatrix> {
  const sizes = await client.query(
    `SELECT id, name, weight_kg, servings, base_price_paisa, is_active, sort_order
       FROM bakery_cake_sizes ORDER BY sort_order, created_at, id`,
  );
  const options = await client.query(
    `SELECT id, kind, name, price_paisa, price_mode, is_active, sort_order
       FROM bakery_cake_options ORDER BY kind, sort_order, created_at, id`,
  );
  const slots = await client.query(
    `SELECT id, label, start_time, end_time, max_orders, is_active, sort_order
       FROM bakery_pickup_slots ORDER BY sort_order, start_time, created_at, id`,
  );
  return {
    sizes: sizes.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      weightKg: num(r.weight_kg),
      servings: num(r.servings),
      basePricePaisa: num(r.base_price_paisa),
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    })),
    options: options.rows.map((r) => ({
      id: r.id as string,
      kind: r.kind as string,
      name: r.name as string,
      pricePaisa: num(r.price_paisa),
      priceMode: r.price_mode as string,
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    })),
    slots: slots.rows.map((r) => ({
      id: r.id as string,
      label: r.label as string,
      startTime: (r.start_time as string).slice(0, 5),
      endTime: (r.end_time as string).slice(0, 5),
      maxOrders: num(r.max_orders),
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    })),
  };
}

export async function createCakeSize(
  client: PoolClient,
  session: SessionClaims,
  input: { name: string; weightKg: number; servings: number; basePricePaisa: number },
): Promise<BakeryOutcome<CakeSizeRow>> {
  const res = await client.query(
    `INSERT INTO bakery_cake_sizes
       (tenant_id, name, weight_kg, servings, base_price_paisa)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING id, name, weight_kg, servings, base_price_paisa, is_active, sort_order`,
    [session.tenantId, input.name, input.weightKg, input.servings, input.basePricePaisa],
  );
  const r = res.rows[0];
  await audit(client, session, "bakery.cake_size.create", "bakery_cake_size", r.id as string, {
    name: input.name,
  });
  return {
    value: {
      id: r.id as string,
      name: r.name as string,
      weightKg: num(r.weight_kg),
      servings: num(r.servings),
      basePricePaisa: num(r.base_price_paisa),
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    },
  };
}

export async function updateCakeSize(
  client: PoolClient,
  session: SessionClaims,
  id: string,
  patch: Partial<{ name: string; weightKg: number; servings: number; basePricePaisa: number; isActive: boolean }>,
): Promise<BakeryOutcome<CakeSizeRow>> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (patch.weightKg !== undefined) set("weight_kg", patch.weightKg);
  if (patch.servings !== undefined) set("servings", patch.servings);
  if (patch.basePricePaisa !== undefined) set("base_price_paisa", patch.basePricePaisa);
  if (patch.isActive !== undefined) set("is_active", patch.isActive);
  if (sets.length === 0) return { error: "Nothing to update", status: 400 };
  params.push(id);
  const res = await client.query(
    `UPDATE bakery_cake_sizes SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${params.length}
      RETURNING id, name, weight_kg, servings, base_price_paisa, is_active, sort_order`,
    params,
  );
  if (res.rowCount === 0) return { error: "Cake size not found", status: 404, missing: true };
  const r = res.rows[0];
  await audit(client, session, "bakery.cake_size.update", "bakery_cake_size", id, {});
  return {
    value: {
      id: r.id as string,
      name: r.name as string,
      weightKg: num(r.weight_kg),
      servings: num(r.servings),
      basePricePaisa: num(r.base_price_paisa),
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    },
  };
}

export async function createCakeOption(
  client: PoolClient,
  session: SessionClaims,
  input: { kind: string; name: string; pricePaisa: number; priceMode: string },
): Promise<BakeryOutcome<CakeOptionRow>> {
  const res = await client.query(
    `INSERT INTO bakery_cake_options
       (tenant_id, kind, name, price_paisa, price_mode)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING id, kind, name, price_paisa, price_mode, is_active, sort_order`,
    [session.tenantId, input.kind, input.name, input.pricePaisa, input.priceMode],
  );
  const r = res.rows[0];
  await audit(client, session, "bakery.cake_option.create", "bakery_cake_option", r.id as string, {
    kind: input.kind,
    name: input.name,
  });
  return {
    value: {
      id: r.id as string,
      kind: r.kind as string,
      name: r.name as string,
      pricePaisa: num(r.price_paisa),
      priceMode: r.price_mode as string,
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    },
  };
}

export async function updateCakeOption(
  client: PoolClient,
  session: SessionClaims,
  id: string,
  patch: Partial<{ name: string; pricePaisa: number; priceMode: string; isActive: boolean }>,
): Promise<BakeryOutcome<CakeOptionRow>> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (patch.pricePaisa !== undefined) set("price_paisa", patch.pricePaisa);
  if (patch.priceMode !== undefined) set("price_mode", patch.priceMode);
  if (patch.isActive !== undefined) set("is_active", patch.isActive);
  if (sets.length === 0) return { error: "Nothing to update", status: 400 };
  params.push(id);
  const res = await client.query(
    `UPDATE bakery_cake_options SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${params.length}
      RETURNING id, kind, name, price_paisa, price_mode, is_active, sort_order`,
    params,
  );
  if (res.rowCount === 0) return { error: "Cake option not found", status: 404, missing: true };
  const r = res.rows[0];
  await audit(client, session, "bakery.cake_option.update", "bakery_cake_option", id, {});
  return {
    value: {
      id: r.id as string,
      kind: r.kind as string,
      name: r.name as string,
      pricePaisa: num(r.price_paisa),
      priceMode: r.price_mode as string,
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    },
  };
}

export async function createPickupSlot(
  client: PoolClient,
  session: SessionClaims,
  input: { label: string; startTime: string; endTime: string; maxOrders: number },
): Promise<BakeryOutcome<PickupSlotRow>> {
  const res = await client.query(
    `INSERT INTO bakery_pickup_slots
       (tenant_id, label, start_time, end_time, max_orders)
     VALUES ($1,$2,$3,$4,$5)
     RETURNING id, label, start_time, end_time, max_orders, is_active, sort_order`,
    [session.tenantId, input.label, input.startTime, input.endTime, input.maxOrders],
  );
  const r = res.rows[0];
  await audit(client, session, "bakery.pickup_slot.create", "bakery_pickup_slot", r.id as string, {
    label: input.label,
  });
  return {
    value: {
      id: r.id as string,
      label: r.label as string,
      startTime: (r.start_time as string).slice(0, 5),
      endTime: (r.end_time as string).slice(0, 5),
      maxOrders: num(r.max_orders),
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    },
  };
}

export async function updatePickupSlot(
  client: PoolClient,
  session: SessionClaims,
  id: string,
  patch: Partial<{ label: string; startTime: string; endTime: string; maxOrders: number; isActive: boolean }>,
): Promise<BakeryOutcome<PickupSlotRow>> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.label !== undefined) set("label", patch.label);
  if (patch.startTime !== undefined) set("start_time", patch.startTime);
  if (patch.endTime !== undefined) set("end_time", patch.endTime);
  if (patch.maxOrders !== undefined) set("max_orders", patch.maxOrders);
  if (patch.isActive !== undefined) set("is_active", patch.isActive);
  if (sets.length === 0) return { error: "Nothing to update", status: 400 };
  params.push(id);
  const res = await client.query(
    `UPDATE bakery_pickup_slots SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${params.length}
      RETURNING id, label, start_time, end_time, max_orders, is_active, sort_order`,
    params,
  );
  if (res.rowCount === 0) return { error: "Pickup slot not found", status: 404, missing: true };
  const r = res.rows[0];
  await audit(client, session, "bakery.pickup_slot.update", "bakery_pickup_slot", id, {});
  return {
    value: {
      id: r.id as string,
      label: r.label as string,
      startTime: (r.start_time as string).slice(0, 5),
      endTime: (r.end_time as string).slice(0, 5),
      maxOrders: num(r.max_orders),
      isActive: r.is_active === true,
      sortOrder: num(r.sort_order),
    },
  };
}

/**
 * Price a custom cake from the matrix tables (server-side only —
 * the client never sends a price). Returns the breakdown plus the
 * resolved size/options, so the advance-order route can store the
 * choices on the order.
 */
export async function priceCakeFromMatrix(
  client: PoolClient,
  tenantId: string,
  config: CakeConfigInput,
): Promise<
  | {
      breakdown: ReturnType<typeof priceCustomCake>;
      size: CakeSizeInput;
      tiers: CakeOptionInput[];
      fillings: CakeOptionInput[];
      decorations: CakeOptionInput[];
    }
  | { error: string; status: number }
> {
  const settings = await fetchP1Settings(client, tenantId);
  const sizeRes = await client.query(
    `SELECT id, name, weight_kg, servings, base_price_paisa
       FROM bakery_cake_sizes WHERE id = $1 AND is_active = true`,
    [config.sizeId],
  );
  if (sizeRes.rowCount === 0) {
    return { error: "The picked cake size is no longer available — pick another size", status: 400 };
  }
  const s = sizeRes.rows[0];
  const size: CakeSizeInput = {
    id: s.id as string,
    name: s.name as string,
    weightKg: num(s.weight_kg),
    servings: num(s.servings),
    basePricePaisa: num(s.base_price_paisa),
  };
  const fetchOptions = async (
    ids: string[],
    kind: string,
  ): Promise<CakeOptionInput[] | { error: string; status: number }> => {
    if (ids.length === 0) return [];
    const res = await client.query(
      `SELECT id, kind, name, price_paisa, price_mode
         FROM bakery_cake_options
        WHERE id = ANY($1::uuid[]) AND kind = $2 AND is_active = true`,
      [ids, kind],
    );
    if (res.rowCount !== ids.length) {
      return { error: `One of the picked ${kind} choices is no longer available — pick again`, status: 400 };
    }
    return res.rows.map((r) => ({
      id: r.id as string,
      kind: r.kind as string,
      name: r.name as string,
      pricePaisa: num(r.price_paisa),
      priceMode: r.price_mode as string,
    })) as CakeOptionInput[];
  };
  const tiers = await fetchOptions(config.tierOptionIds, "tier");
  if ("error" in tiers) return tiers;
  const fillings = await fetchOptions(config.fillingOptionIds, "filling");
  if ("error" in fillings) return fillings;
  const decorations = await fetchOptions(config.decorationOptionIds, "decoration");
  if ("error" in decorations) return decorations;
  return {
    breakdown: priceCustomCake({
      size,
      tiers,
      fillings,
      decorations,
      pricingBasis: settings.bakery_cake_pricing_basis,
    }),
    size,
    tiers,
    fillings,
    decorations,
  };
}

/** Custom cakes booked for one delivery date (open/partial only). */
export async function countCustomCakesOn(
  client: PoolClient,
  deliveryDate: string,
): Promise<number> {
  const res = await client.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM bakery_advance_orders
      WHERE delivery_date = $1 AND is_custom_cake = true
        AND status IN ('open', 'partial')`,
    [deliveryDate],
  );
  return Number(res.rows[0].n);
}

/** Custom cakes booked into one pickup slot on one date. */
export async function countSlotBookingsOn(
  client: PoolClient,
  slotId: string,
  deliveryDate: string,
): Promise<number> {
  const res = await client.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM bakery_advance_orders
      WHERE delivery_date = $1 AND pickup_slot_id = $2
        AND is_custom_cake = true AND status IN ('open', 'partial')`,
    [deliveryDate, slotId],
  );
  return Number(res.rows[0].n);
}

// ---------------------------------------------------------------------------
// Riders
// ---------------------------------------------------------------------------

export interface RiderRow {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
}

export async function fetchRiders(
  client: PoolClient,
  opts?: { includeInactive?: boolean },
): Promise<RiderRow[]> {
  const res = await client.query(
    `SELECT id, name, phone, is_active FROM bakery_riders
      ${opts?.includeInactive ? "" : "WHERE is_active = true "}
      ORDER BY name`,
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    phone: (r.phone as string | null) ?? null,
    isActive: r.is_active === true,
  }));
}

export async function createRider(
  client: PoolClient,
  session: SessionClaims,
  input: { name: string; phone: string | null },
): Promise<BakeryOutcome<RiderRow>> {
  const res = await client.query(
    `INSERT INTO bakery_riders (tenant_id, name, phone)
     VALUES ($1,$2,$3) RETURNING id, name, phone, is_active`,
    [session.tenantId, input.name, input.phone],
  );
  const r = res.rows[0];
  await audit(client, session, "bakery.rider.create", "bakery_rider", r.id as string, {
    name: input.name,
  });
  return {
    value: {
      id: r.id as string,
      name: r.name as string,
      phone: (r.phone as string | null) ?? null,
      isActive: r.is_active === true,
    },
  };
}

export async function updateRider(
  client: PoolClient,
  session: SessionClaims,
  id: string,
  patch: Partial<{ name: string; phone: string | null; isActive: boolean }>,
): Promise<BakeryOutcome<RiderRow>> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown) => {
    params.push(value);
    sets.push(`${sql} = $${params.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (patch.phone !== undefined) set("phone", patch.phone);
  if (patch.isActive !== undefined) set("is_active", patch.isActive);
  if (sets.length === 0) return { error: "Nothing to update", status: 400 };
  params.push(id);
  const res = await client.query(
    `UPDATE bakery_riders SET ${sets.join(", ")}, updated_at = now()
      WHERE id = $${params.length}
      RETURNING id, name, phone, is_active`,
    params,
  );
  if (res.rowCount === 0) return { error: "Rider not found", status: 404, missing: true };
  const r = res.rows[0];
  await audit(client, session, "bakery.rider.update", "bakery_rider", id, {});
  return {
    value: {
      id: r.id as string,
      name: r.name as string,
      phone: (r.phone as string | null) ?? null,
      isActive: r.is_active === true,
    },
  };
}

// ---------------------------------------------------------------------------
// Deliveries
// ---------------------------------------------------------------------------

export interface DeliveryRow {
  id: string;
  advanceOrderId: string;
  orderNo: string;
  customerName: string;
  deliveryDate: string;
  orderStatus: string;
  deliveryMode: string;
  riderId: string | null;
  riderName: string | null;
  riderPhone: string | null;
  address: string | null;
  status: string;
  cashToCollectPaisa: number;
  cashCollectedPaisa: number;
  totalPaisa: number;
  advancePaisa: number;
  notes: string | null;
  deliveredAt: string | null;
}

const DELIVERY_COLS = `d.id, d.advance_order_id, o.order_no, c.name AS customer_name,
  o.delivery_date, o.status AS order_status, o.delivery_mode,
  d.rider_id, r.name AS rider_name, r.phone AS rider_phone,
  d.address, d.status, d.cash_to_collect_paisa, d.cash_collected_paisa,
  o.total_paisa, o.advance_paisa, d.notes, d.delivered_at`;
const DELIVERY_FROM = `bakery_deliveries d
  JOIN bakery_advance_orders o ON o.id = d.advance_order_id
  JOIN customers c ON c.id = o.customer_id
  LEFT JOIN bakery_riders r ON r.id = d.rider_id`;

function presentDelivery(r: Record<string, unknown>): DeliveryRow {
  return {
    id: r.id as string,
    advanceOrderId: r.advance_order_id as string,
    orderNo: r.order_no as string,
    customerName: r.customer_name as string,
    deliveryDate: dateString(r.delivery_date)!,
    orderStatus: r.order_status as string,
    deliveryMode: r.delivery_mode as string,
    riderId: (r.rider_id as string | null) ?? null,
    riderName: (r.rider_name as string | null) ?? null,
    riderPhone: (r.rider_phone as string | null) ?? null,
    address: (r.address as string | null) ?? null,
    status: r.status as string,
    cashToCollectPaisa: num(r.cash_to_collect_paisa),
    cashCollectedPaisa: num(r.cash_collected_paisa),
    totalPaisa: num(r.total_paisa),
    advancePaisa: num(r.advance_paisa),
    notes: (r.notes as string | null) ?? null,
    deliveredAt: isoString(r.delivered_at),
  };
}

/**
 * The delivery sheet: delivery-mode advance orders that still need
 * a rider, out for delivery, or delivered today. A delivery row is
 * created lazily the first time the sheet is opened for an order
 * (cash to collect = balance due at that moment).
 */
export async function fetchDeliverySheet(
  client: PoolClient,
  tenantId: string,
  opts?: { date?: string },
): Promise<DeliveryRow[]> {
  const date = opts?.date ?? new Date().toISOString().slice(0, 10);
  // Create missing delivery rows for delivery-mode orders due
  // today or earlier that are still open/partial.
  const missing = await client.query<{ id: string; total_paisa: number | string; advance_paisa: number | string; delivery_address: string | null }>(
    `SELECT o.id, o.total_paisa, o.advance_paisa, o.delivery_address
       FROM bakery_advance_orders o
       LEFT JOIN bakery_deliveries d ON d.advance_order_id = o.id
      WHERE o.delivery_mode = 'delivery'
        AND o.status IN ('open', 'partial')
        AND o.delivery_date <= $1
        AND d.id IS NULL`,
    [date],
  );
  for (const row of missing.rows) {
    await client.query(
      `INSERT INTO bakery_deliveries
         (tenant_id, advance_order_id, address, status, cash_to_collect_paisa)
       VALUES ($1,$2,$3,'scheduled',$4)
       ON CONFLICT (tenant_id, advance_order_id) DO NOTHING`,
      [
        tenantId,
        row.id,
        row.delivery_address ?? null,
        cashToCollectPaisa(num(row.total_paisa), num(row.advance_paisa)),
      ],
    );
  }
  const res = await client.query(
    `SELECT ${DELIVERY_COLS} FROM ${DELIVERY_FROM}
      WHERE o.delivery_date <= $1
        AND (d.status IN ('scheduled', 'out_for_delivery')
             OR (d.status = 'delivered' AND (d.delivered_at AT TIME ZONE 'Asia/Karachi')::date = $1::date))
      ORDER BY o.delivery_date, d.created_at`,
    [date],
  );
  return res.rows.map(presentDelivery);
}

export async function fetchDelivery(
  client: PoolClient,
  deliveryId: string,
): Promise<DeliveryRow | null> {
  const res = await client.query(
    `SELECT ${DELIVERY_COLS} FROM ${DELIVERY_FROM} WHERE d.id = $1`,
    [deliveryId],
  );
  if (res.rowCount === 0) return null;
  return presentDelivery(res.rows[0]);
}

export async function assignDeliveryRider(
  client: PoolClient,
  session: SessionClaims,
  deliveryId: string,
  riderId: string,
): Promise<BakeryOutcome<DeliveryRow>> {
  const locked = await client.query(
    "SELECT id, status, advance_order_id FROM bakery_deliveries WHERE id = $1 FOR UPDATE",
    [deliveryId],
  );
  if (locked.rowCount === 0) return { error: "Delivery not found", status: 404, missing: true };
  const row = locked.rows[0];
  if (!canDeliveryAction(row.status as string, "assign")) {
    const orderNo = await client.query(
      "SELECT order_no FROM bakery_advance_orders WHERE id = $1",
      [row.advance_order_id],
    );
    return {
      error: deliveryActionRefusal(
        (orderNo.rows[0]?.order_no as string) ?? "This order",
        row.status as string,
        "assign",
      ),
      status: 409,
    };
  }
  const rider = await client.query(
    "SELECT id FROM bakery_riders WHERE id = $1 AND is_active = true",
    [riderId],
  );
  if (rider.rowCount === 0) {
    return { error: "That rider is not available — pick an active rider", status: 400 };
  }
  await client.query(
    "UPDATE bakery_deliveries SET rider_id = $1, updated_at = now() WHERE id = $2",
    [riderId, deliveryId],
  );
  await audit(client, session, "bakery.delivery.assign", "bakery_delivery", deliveryId, {
    rider_id: riderId,
  });
  return { value: (await fetchDelivery(client, deliveryId))! };
}

export async function markDeliveryOut(
  client: PoolClient,
  session: SessionClaims,
  deliveryId: string,
): Promise<BakeryOutcome<DeliveryRow>> {
  const locked = await client.query(
    "SELECT id, status, advance_order_id, rider_id FROM bakery_deliveries WHERE id = $1 FOR UPDATE",
    [deliveryId],
  );
  if (locked.rowCount === 0) return { error: "Delivery not found", status: 404, missing: true };
  const row = locked.rows[0];
  if (!row.rider_id) {
    return { error: "Assign a rider first — a delivery cannot go out without one", status: 400 };
  }
  if (!canDeliveryAction(row.status as string, "out")) {
    const orderNo = await client.query(
      "SELECT order_no FROM bakery_advance_orders WHERE id = $1",
      [row.advance_order_id],
    );
    return {
      error: deliveryActionRefusal(
        (orderNo.rows[0]?.order_no as string) ?? "This order",
        row.status as string,
        "out",
      ),
      status: 409,
    };
  }
  await client.query(
    "UPDATE bakery_deliveries SET status = 'out_for_delivery', updated_at = now() WHERE id = $1",
    [deliveryId],
  );
  await audit(client, session, "bakery.delivery.out", "bakery_delivery", deliveryId, {});
  return { value: (await fetchDelivery(client, deliveryId))! };
}

/**
 * Mark a delivery delivered. When the advance order is still open,
 * the existing delivery sale runs FIRST (balance cash/card/credit)
 * — the sheet never posts money itself. When the order is already
 * delivered, only the cash collected is recorded.
 */
export async function markDeliveryDelivered(
  client: PoolClient,
  session: SessionClaims,
  deliveryId: string,
  input: { cashCollectedPaisa: number | null; balanceMethod: "cash" | "card" | "credit"; notes: string | null },
): Promise<BakeryOutcome<DeliveryRow>> {
  const locked = await client.query(
    `SELECT d.id, d.status, d.advance_order_id, d.cash_to_collect_paisa,
            o.order_no, o.status AS order_status, o.total_paisa, o.advance_paisa
       FROM bakery_deliveries d
       JOIN bakery_advance_orders o ON o.id = d.advance_order_id
      WHERE d.id = $1 FOR UPDATE`,
    [deliveryId],
  );
  if (locked.rowCount === 0) return { error: "Delivery not found", status: 404, missing: true };
  const row = locked.rows[0];
  if (!canDeliveryAction(row.status as string, "delivered")) {
    return {
      error: deliveryActionRefusal(
        row.order_no as string,
        row.status as string,
        "delivered",
      ),
      status: 409,
    };
  }
  let cashCollected = input.cashCollectedPaisa;
  if (row.order_status === "open" || row.order_status === "partial") {
    const delivered = await deliverAdvanceOrder(client, session, row.advance_order_id as string, {
      balanceMethod: input.balanceMethod,
      counterNo: 1,
      approvalPassword: null,
    });
    if ("error" in delivered) return delivered;
    // Cash the rider brought back: the balance paid in cash, or the
    // amount the owner typed (never more than the balance due).
    const balancePaid = delivered.value.balancePaidPaisa;
    cashCollected =
      input.balanceMethod === "cash"
        ? Math.min(input.cashCollectedPaisa ?? balancePaid, balanceDuePaisa(num(row.total_paisa), num(row.advance_paisa)))
        : 0;
  } else if (row.order_status !== "delivered") {
    return {
      error: `This order is ${row.order_status as string} and cannot be delivered`,
      status: 409,
    };
  } else {
    // Already delivered (sale exists): record the cash collected.
    cashCollected = Math.min(
      input.cashCollectedPaisa ?? num(row.cash_to_collect_paisa),
      num(row.cash_to_collect_paisa),
    );
  }
  await client.query(
    `UPDATE bakery_deliveries
        SET status = 'delivered', cash_collected_paisa = $1,
            notes = COALESCE($2, notes), delivered_at = now(), updated_at = now()
      WHERE id = $3`,
    [cashCollected, input.notes, deliveryId],
  );
  await audit(client, session, "bakery.delivery.delivered", "bakery_delivery", deliveryId, {
    cash_collected_paisa: cashCollected,
  });
  return { value: (await fetchDelivery(client, deliveryId))! };
}

export async function markDeliveryFailed(
  client: PoolClient,
  session: SessionClaims,
  deliveryId: string,
  notes: string,
): Promise<BakeryOutcome<DeliveryRow>> {
  const locked = await client.query(
    "SELECT id, status, advance_order_id FROM bakery_deliveries WHERE id = $1 FOR UPDATE",
    [deliveryId],
  );
  if (locked.rowCount === 0) return { error: "Delivery not found", status: 404, missing: true };
  const row = locked.rows[0];
  if (!canDeliveryAction(row.status as string, "failed")) {
    const orderNo = await client.query(
      "SELECT order_no FROM bakery_advance_orders WHERE id = $1",
      [row.advance_order_id],
    );
    return {
      error: deliveryActionRefusal(
        (orderNo.rows[0]?.order_no as string) ?? "This order",
        row.status as string,
        "failed",
      ),
      status: 409,
    };
  }
  await client.query(
    `UPDATE bakery_deliveries
        SET status = 'failed', notes = $1, updated_at = now() WHERE id = $2`,
    [notes, deliveryId],
  );
  await audit(client, session, "bakery.delivery.failed", "bakery_delivery", deliveryId, {
    notes,
  });
  return { value: (await fetchDelivery(client, deliveryId))! };
}

// ---------------------------------------------------------------------------
// Leftover write-off
// ---------------------------------------------------------------------------

export interface LeftoverShelfRow {
  productId: string;
  productName: string;
  batchId: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  baseUnit: string;
  locationName: string;
}

export interface LeftoverWriteoffRow {
  id: string;
  writeoffDate: string;
  productId: string;
  productName: string;
  batchId: string | null;
  qty: number;
  reason: string;
  createdAt: string | null;
}

/**
 * What is left on the shelf: finished bakery goods (products with
 * an active recipe) with stock on hand at the Main Store, oldest
 * batch first. Expiry today or past shows first — that is what
 * usually gets written off.
 */
export async function fetchLeftoverShelf(
  client: PoolClient,
  tenantId: string,
): Promise<LeftoverShelfRow[]> {
  const store = await fetchMainStoreLocation(client, tenantId);
  if (!store) return [];
  const res = await client.query(
    `SELECT b.product_id, p.name AS product_name, b.id AS batch_id,
            b.batch_no, b.expiry_date, b.qty_on_hand, p.base_unit,
            $2::text AS location_name
       FROM stock_batches b
       JOIN products p ON p.id = b.product_id
      WHERE b.location_id = $1 AND b.qty_on_hand > 0
        AND EXISTS (
          SELECT 1 FROM bakery_recipes r
           WHERE r.finished_product_id = b.product_id AND r.is_active = true
        )
      ORDER BY b.expiry_date NULLS LAST, b.received_at, b.id`,
    [store.id, store.name],
  );
  return res.rows.map((r) => ({
    productId: r.product_id as string,
    productName: r.product_name as string,
    batchId: (r.batch_id as string | null) ?? null,
    batchNo: (r.batch_no as string | null) ?? null,
    expiryDate: dateString(r.expiry_date),
    qtyOnHand: num(r.qty_on_hand),
    baseUnit: (r.base_unit as string) ?? "",
    locationName: r.location_name as string,
  }));
}

/**
 * Write off leftover goods: deduct the batch through the existing
 * adjustment ledger (reason 'leftover_spoilage') and record one
 * write-off row. Without a batch the oldest (FEFO) batch is used.
 */
export async function writeOffLeftover(
  client: PoolClient,
  session: SessionClaims,
  input: { writeoffDate: string; productId: string; batchId: string | null; qty: number; reason: string },
): Promise<BakeryOutcome<LeftoverWriteoffRow>> {
  const product = await client.query(
    "SELECT id, name FROM products WHERE id = $1 AND is_active = true",
    [input.productId],
  );
  if (product.rowCount === 0) {
    return { error: "Product not found", status: 400 };
  }
  let batchId = input.batchId;
  if (!batchId) {
    const fefo = await client.query(
      `SELECT id FROM stock_batches
        WHERE product_id = $1 AND qty_on_hand > 0
        ORDER BY expiry_date NULLS LAST, received_at, id LIMIT 1`,
      [input.productId],
    );
    if (fefo.rowCount === 0) {
      return { error: `No stock left for "${product.rows[0].name as string}" — nothing to write off`, status: 400 };
    }
    batchId = fefo.rows[0].id as string;
  }
  const batch = await client.query(
    "SELECT id, qty_on_hand, location_id FROM stock_batches WHERE id = $1 AND product_id = $2 FOR UPDATE",
    [batchId, input.productId],
  );
  if (batch.rowCount === 0) {
    return { error: "The selected batch was not found for this product", status: 400 };
  }
  if (num(batch.rows[0].qty_on_hand) < input.qty) {
    return {
      error: `Only ${num(batch.rows[0].qty_on_hand)} left in this batch — write off that much or less`,
      status: 400,
    };
  }
  const applied = await applyStockDelta(client, session.tenantId, {
    productId: input.productId,
    batchId,
    locationId: (batch.rows[0].location_id as string | null) ?? null,
    delta: -input.qty,
  });
  if ("error" in applied) return { error: applied.error, status: 400 };
  await client.query(
    `INSERT INTO retail_stock_adjustments
       (tenant_id, product_id, batch_id, location_id, qty_delta, reason_code, note, created_by)
     VALUES ($1,$2,$3,$4,$5,'leftover_spoilage',$6,$7)`,
    [
      session.tenantId,
      input.productId,
      batchId,
      (batch.rows[0].location_id as string | null) ?? null,
      -input.qty,
      input.reason,
      session.userId,
    ],
  );
  const res = await client.query(
    `INSERT INTO bakery_leftover_writeoffs
       (tenant_id, writeoff_date, product_id, batch_id, qty, reason, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, writeoff_date, product_id, batch_id, qty, reason, created_at`,
    [
      session.tenantId,
      input.writeoffDate,
      input.productId,
      batchId,
      input.qty,
      input.reason,
      session.userId,
    ],
  );
  const r = res.rows[0];
  await audit(client, session, "bakery.leftover.writeoff", "bakery_leftover_writeoff", r.id as string, {
    product_id: input.productId,
    qty: input.qty,
    reason: input.reason,
  });
  return {
    value: {
      id: r.id as string,
      writeoffDate: dateString(r.writeoff_date)!,
      productId: r.product_id as string,
      productName: product.rows[0].name as string,
      batchId: (r.batch_id as string | null) ?? null,
      qty: num(r.qty),
      reason: r.reason as string,
      createdAt: isoString(r.created_at),
    },
  };
}

export async function fetchLeftoverWriteoffs(
  client: PoolClient,
  opts?: { date?: string },
): Promise<LeftoverWriteoffRow[]> {
  const res = await client.query(
    `SELECT w.id, w.writeoff_date, w.product_id, p.name AS product_name,
            w.batch_id, w.qty, w.reason, w.created_at
       FROM bakery_leftover_writeoffs w
       JOIN products p ON p.id = w.product_id
      ${opts?.date ? "WHERE w.writeoff_date = $1 " : ""}
      ORDER BY w.writeoff_date DESC, w.created_at DESC LIMIT 100`,
    opts?.date ? [opts.date] : [],
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    writeoffDate: dateString(r.writeoff_date)!,
    productId: r.product_id as string,
    productName: r.product_name as string,
    batchId: (r.batch_id as string | null) ?? null,
    qty: num(r.qty),
    reason: r.reason as string,
    createdAt: isoString(r.created_at),
  }));
}
