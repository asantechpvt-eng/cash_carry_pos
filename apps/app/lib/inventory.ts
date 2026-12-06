// Inventory (Phase 7, module M10) — the stock ledger and everything
// that writes to it.
//
// THE LEDGER IS THE TRUTH: current stock is SUM(qty_delta) over
// stock_movements per branch + ingredient. There is no balance column
// anywhere, so there is nothing that can drift. Every figure the UI or
// a report shows is derived from the ledger in the same transaction
// shape as the Phase 4 reports derive theirs from orders.
//
// Auto-deduction hangs off the ONE payment chokepoint: the till pay
// route (which is also where waiter orders are settled — payment always
// happens at the cashier) and applyOfflinePayments() for sales that
// were rung up offline and synced later. Both call
// deductStockForPaidOrder() inside their own transaction, AFTER the
// order flips to 'paid' — so a deduction can never exist for an unpaid
// order, and a paid order can never lack its deduction verdict (either
// movements, or names in orders.inventory_unmapped).
//
// Refunds mirror: reverseStockForRefund() copies the order's deduction
// movements back as positive 'reversal' rows referencing the void row,
// at the SAME cost snapshots — the shelf and the money both rewind.
//
// "Other" recipe lines (054/055) never enter this ledger. Their cost
// portion of a sale is snapshotted by the same two hooks into
// order_other_cogs ('charge' at finalize, an exactly-equal 'reversal'
// at refund, read back from the stored charge — never recomputed from
// a possibly-since-edited recipe), and cogsReport() nets that table
// into its total alongside the movements, so displayed recipe cost and
// posted COGS are the same figure.
//
// Quantities are numeric base units (g / ml / pcs); money is integer
// paisa. A movement's value_paisa = round(|qty| * unit_cost_paisa) with
// the qty's sign, computed once at write time: reports value history
// at the cost OF THE DAY, never at today's cost. Since 070 the
// ingredient's standing rate is exact milli-paisa
// (cost_rate_milli_paisa), so a movement written at the standing rate
// values at round(|qty| * milli / 1000) — the same single rounding,
// one step later — while unit_cost_paisa stamped on the movement
// stays the integer-paisa rate snapshot (round(milli / 1000), the
// value the ingredient's shadow column holds).
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import {
  milliPaisaToBasePaisa,
  movementValueMilliPaisa,
  otherLinesCostPaisa,
  partitionRecipeLines,
  stockLevelValuePaisa,
  type OtherRecipeLine,
} from "@/lib/inventory-custom";
import { tradingDayOf } from "@/lib/reports";
import {
  aggregateInOut,
  type InOutMovementGroup,
} from "@/lib/stock-in-out";
import {
  buildSectionPlReport,
  type SectionPlOrderInput,
  type SectionPlReportData,
} from "@/lib/section-pl";
import { dominantSectionId } from "@/lib/recipe-sections";
import { daysOfStock } from "@/lib/days-of-stock";
import {
  findScopeConflict,
  scopeConflictMessage,
  type OpenCountScope,
} from "@/lib/count-scope";

// ---------------------------------------------------------------------------
// Units — display unit vs base unit. Storage is ALWAYS base units.
// ---------------------------------------------------------------------------
export const INGREDIENT_UNITS = ["g", "kg", "ml", "l", "pcs"] as const;
export type IngredientUnit = (typeof INGREDIENT_UNITS)[number];

export function baseUnitOf(unit: string): "g" | "ml" | "pcs" {
  if (unit === "g" || unit === "kg") return "g";
  if (unit === "ml" || unit === "l") return "ml";
  return "pcs";
}
export function unitFactor(unit: string): number {
  return unit === "kg" || unit === "l" ? 1000 : 1;
}

/** pg returns numeric as string; quantities carry at most 3 decimals. */
export const qtyNum = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v ?? 0);
  return Math.round(n * 1000) / 1000;
};

/** Validate a quantity from an API body: finite, within range, ≤3dp. */
export function parseQty(
  value: unknown,
  opts: { allowZero?: boolean; allowNegative?: boolean; max?: number } = {},
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const max = opts.max ?? 1_000_000_000;
  if (Math.abs(value) > max) return null;
  if (!opts.allowZero && value === 0) return null;
  if (!opts.allowNegative && value < 0) return null;
  if (Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) return null;
  return Math.round(value * 1000) / 1000;
}

/** Signed movement value in paisa for a qty at a per-base-unit cost. */
export function movementValuePaisa(qtyDelta: number, unitCostPaisa: number): number {
  const v = Math.round(Math.abs(qtyDelta) * unitCostPaisa);
  return qtyDelta < 0 ? -v : v;
}

/** Signed movement value in paisa for a qty at an exact milli-paisa
 *  rate (070): round(|qty| × milli / 1000) with the qty's sign — the
 *  SAME single rounding movementValuePaisa makes, with the division
 *  folded in, so a deduction of 150 g at Rs 495/kg (49,500 milli)
 *  values at exactly 7,425 paisa, not the 7,500 the pre-070 rounded
 *  rate produced. This is the finalize path's pricing rule: the
 *  deduction aggregates an order's consumption per ingredient, then
 *  rounds ONCE per ingredient movement. The arithmetic itself is
 *  movementValueMilliPaisa in lib/inventory-custom.ts (the pure
 *  module the test runner can import); this wrapper is the name the
 *  server code calls. */
export function movementValuePaisaFromMilli(
  qtyDelta: number,
  costRateMilliPaisa: number,
): number {
  return movementValueMilliPaisa(qtyDelta, costRateMilliPaisa);
}

// ---------------------------------------------------------------------------
// Stock levels — the ledger summed. With a branch: that branch only.
// Without: every branch (the low-stock sweep).
// ---------------------------------------------------------------------------
export interface StockLevel {
  ingredient_id: string;
  name: string;
  unit: string;
  base_unit: string;
  /** The rounded shadow rate (round(milli / 1000)) — kept for
   *  readers that have not migrated to the exact rate. */
  cost_per_unit_paisa: number;
  /** The exact standing rate, milli-paisa per base unit (070). */
  cost_rate_milli_paisa: number;
  reorder_level: number;
  branch_id: string;
  stock_qty: number;
  stock_value_paisa: number;
  low_stock: boolean;
  /** Train 43 (G16): quantity deducted (net of reversals) in the
   *  last 7 days at this branch, and the days-of-stock forecast
   *  derived from it — filled by fetchLowStock; undefined elsewhere. */
  usage_last_7d_qty?: number;
  days_of_stock?: number | null;
}

export async function fetchStockLevels(
  client: PoolClient,
  branchId: string | null,
): Promise<StockLevel[]> {
  const res = await client.query(
    `SELECT i.id AS ingredient_id, i.name, i.unit, i.cost_per_unit_paisa,
            i.cost_rate_milli_paisa,
            i.reorder_level, b.id AS branch_id,
            COALESCE(SUM(m.qty_delta), 0) AS stock_qty,
            COALESCE(SUM(m.value_paisa), 0)::bigint AS movement_value_paisa,
            EXISTS (SELECT 1 FROM production_recipes pr
                     WHERE pr.output_ingredient_id = i.id) AS is_production_output
       FROM ingredients i
       CROSS JOIN branches b
       LEFT JOIN stock_movements m
         ON m.ingredient_id = i.id AND m.branch_id = b.id
      WHERE i.is_active = true AND b.is_active = true
        ${branchId ? "AND b.id = $1" : ""}
      GROUP BY i.id, b.id
      ORDER BY i.name, b.name`,
    branchId ? [branchId] : [],
  );
  return res.rows.map((r) => {
    const qty = qtyNum(r.stock_qty);
    const reorder = qtyNum(r.reorder_level);
    // pg returns BIGINT as a string — coerce before any math.
    const milli = Number(r.cost_rate_milli_paisa ?? 0);
    return {
      ingredient_id: r.ingredient_id,
      name: r.name,
      unit: r.unit,
      base_unit: baseUnitOf(r.unit),
      cost_per_unit_paisa: r.cost_per_unit_paisa,
      cost_rate_milli_paisa: milli,
      reorder_level: reorder,
      branch_id: r.branch_id,
      stock_qty: qty,
      // Stock value (FAIL-3): produced stock is valued from the
      // ledger's cumulative movement values — its standing milli
      // rate is a rounded division, so qty × milli drifts 1 paisa
      // per 3,000 g on hand. Everything else stays at the exact
      // standing rate: one rounding, the movement rule — 10 kg of
      // chicken at Rs 495/kg is worth exactly Rs 4,950, not Rs 5,000.
      stock_value_paisa: stockLevelValuePaisa({
        qty,
        costRateMilliPaisa: milli,
        movementValuePaisaSum: Number(r.movement_value_paisa ?? 0),
        isProductionOutput: r.is_production_output === true,
      }),
      low_stock: qty <= reorder,
    };
  });
}

/** Usage in the last 7 days (Train 43, G16): per ingredient, the
 *  quantity the ledger deducted at one branch, net of reversals —
 *  SUM(-qty_delta) over kinds 'deduction' + 'reversal', the same
 *  expression every usage/COGS read in this module uses, over a
 *  rolling 7-day window. Ingredients with no deduction movement in
 *  the window are simply absent from the map (usage 0). The figure
 *  feeds the days-of-stock forecast (lib/days-of-stock.ts). */
export async function fetchUsageLast7d(
  client: PoolClient,
  branchId: string,
  ingredientIds: readonly string[],
): Promise<Map<string, number>> {
  const usage = new Map<string, number>();
  if (ingredientIds.length === 0) return usage;
  const res = await client.query<{ ingredient_id: string; used: string }>(
    `SELECT ingredient_id, SUM(-qty_delta) AS used
       FROM stock_movements
      WHERE branch_id = $1
        AND kind IN ('deduction', 'reversal')
        AND created_at >= now() - interval '7 days'
        AND ingredient_id = ANY($2::uuid[])
      GROUP BY ingredient_id`,
    [branchId, [...ingredientIds]],
  );
  for (const r of res.rows) {
    // A window whose reversals outweigh its deductions nets negative;
    // that is "no use", not negative use.
    usage.set(r.ingredient_id, Math.max(0, qtyNum(r.used)));
  }
  return usage;
}

/** Low-stock rows across all (or one) branches — but only for pairs the
 *  tenant actually tracks: the ingredient has movements in that branch
 *  or a reorder level was set for it. A never-stocked, never-configured
 *  ingredient is not an alert, it is just a new ingredient. Each row
 *  carries the G16 days-of-stock forecast for its own branch. */
export async function fetchLowStock(
  client: PoolClient,
  branchId: string | null,
): Promise<StockLevel[]> {
  const levels = await fetchStockLevels(client, branchId);
  const moved = await client.query<{ branch_id: string; ingredient_id: string }>(
    "SELECT DISTINCT branch_id, ingredient_id FROM stock_movements",
  );
  const movedSet = new Set(moved.rows.map((r) => `${r.branch_id}:${r.ingredient_id}`));
  const low = levels.filter(
    (l) =>
      l.low_stock &&
      (l.reorder_level > 0 || movedSet.has(`${l.branch_id}:${l.ingredient_id}`)),
  );
  const byBranch = new Map<string, string[]>();
  for (const l of low) {
    const ids = byBranch.get(l.branch_id) ?? [];
    ids.push(l.ingredient_id);
    byBranch.set(l.branch_id, ids);
  }
  for (const [branch, ids] of byBranch) {
    const usage = await fetchUsageLast7d(client, branch, ids);
    for (const l of low) {
      if (l.branch_id !== branch) continue;
      const used = usage.get(l.ingredient_id) ?? 0;
      l.usage_last_7d_qty = used;
      l.days_of_stock = daysOfStock(l.stock_qty, used);
    }
  }
  return low;
}

/** One ingredient's stock in one branch, straight from the ledger. */
export async function stockOf(
  client: PoolClient,
  branchId: string,
  ingredientId: string,
): Promise<number> {
  const res = await client.query<{ qty: string }>(
    `SELECT COALESCE(SUM(qty_delta), 0) AS qty FROM stock_movements
      WHERE branch_id = $1 AND ingredient_id = $2`,
    [branchId, ingredientId],
  );
  return qtyNum(res.rows[0]?.qty);
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------
async function findRecipeId(
  client: PoolClient,
  itemId: string,
  variantId: string | null,
): Promise<string | null> {
  if (variantId) {
    const v = await client.query<{ id: string }>(
      "SELECT id FROM recipes WHERE menu_item_id = $1 AND variant_id = $2",
      [itemId, variantId],
    );
    if (v.rows[0]) return v.rows[0].id;
  }
  const base = await client.query<{ id: string }>(
    "SELECT id FROM recipes WHERE menu_item_id = $1 AND variant_id IS NULL",
    [itemId],
  );
  return base.rows[0]?.id ?? null;
}

/** All lines of a recipe, partitioned for the deduction hook: only the
 *  ingredient lines come back as consumable; "Other" lines (054) are
 *  costed components that never deduct stock. The partition's Other
 *  side rides along for COST ONLY (055) — it feeds the order's
 *  Other-COGS snapshot in order_other_cogs. `hasAnyLines` separates
 *  "recipe exists but has no lines at all" (a coverage gap) from "the
 *  recipe is made only of Other lines" (mapped — nothing to deduct). */
async function recipeLinesOf(
  client: PoolClient,
  recipeId: string,
): Promise<{
  ingredientLines: { ingredient_id: string; qty_per_unit: number }[];
  otherLines: OtherRecipeLine[];
  hasAnyLines: boolean;
}> {
  const res = await client.query<{
    kind: string; ingredient_id: string | null; qty_per_unit: string;
    custom_cost_paisa: number | null;
  }>(
    "SELECT kind, ingredient_id, qty_per_unit, custom_cost_paisa FROM recipe_lines WHERE recipe_id = $1",
    [recipeId],
  );
  return partitionRecipeLines(
    res.rows.map((r) => ({
      kind: r.kind,
      ingredient_id: r.ingredient_id,
      qty_per_unit: qtyNum(r.qty_per_unit),
      custom_cost_paisa: r.custom_cost_paisa,
    })),
  );
}

/** % of active menu items that carry a base recipe, plus the names of
 *  those that do not — the anti-NOSH coverage view (their inventory
 *  silently sat at ~33% mapped; here the gap is a number with names). */
export async function recipeCoverage(client: PoolClient) {
  const res = await client.query<{
    id: string; name: string; has_recipe: boolean;
  }>(
    `SELECT mi.id, mi.name,
            EXISTS (SELECT 1 FROM recipes r
                     WHERE r.menu_item_id = mi.id AND r.variant_id IS NULL) AS has_recipe
       FROM menu_items mi
      WHERE mi.is_available = true
      ORDER BY mi.name`,
  );
  const total = res.rows.length;
  const mapped = res.rows.filter((r) => r.has_recipe).length;
  const variants = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM recipes WHERE variant_id IS NOT NULL",
  );
  return {
    total_items: total,
    mapped_items: mapped,
    coverage_percent: total === 0 ? 100 : Math.round((mapped / total) * 10000) / 100,
    variant_recipes: variants.rows[0]?.n ?? 0,
    unmapped_items: res.rows
      .filter((r) => !r.has_recipe)
      .map((r) => ({ id: r.id, name: r.name })),
  };
}

// ---------------------------------------------------------------------------
// Deduction at PAID + reversal at refund — the finalize hooks.
// ---------------------------------------------------------------------------
export interface UnmappedEntry {
  name: string;
  item_id: string | null;
  qty: number;
  via?: string;
}

interface Consumption {
  ingredient_id: string;
  qty: number; // positive, base units
}

export async function deductStockForPaidOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
): Promise<{
  alreadyDeducted: boolean; movements: number; unmapped: UnmappedEntry[];
  otherCogsPaisa: number;
}> {
  // Idempotency: a finalize path that somehow runs twice for one order
  // (the offline duplicate-pay leg is the realistic case) must not
  // deduct twice. The ledger itself is the record — and for a recipe
  // made ONLY of "Other" lines there are no movements, so the
  // Other-COGS snapshot table is checked as a second record (055).
  const prior = await client.query(
    "SELECT 1 FROM stock_movements WHERE order_id = $1 AND kind = 'deduction' LIMIT 1",
    [orderId],
  );
  const priorOther = await client.query<{ total: number }>(
    `SELECT COALESCE(SUM(amount_paisa), 0)::int AS total FROM order_other_cogs
      WHERE order_id = $1 AND kind = 'charge'`,
    [orderId],
  );
  const orderRes = await client.query<{
    id: string; branch_id: string; order_number: number;
    inventory_unmapped: UnmappedEntry[];
  }>(
    "SELECT id, branch_id, order_number, inventory_unmapped FROM orders WHERE id = $1",
    [orderId],
  );
  const order = orderRes.rows[0];
  if (!order) return { alreadyDeducted: false, movements: 0, unmapped: [], otherCogsPaisa: 0 };
  if (prior.rowCount || (priorOther.rows[0]?.total ?? 0) > 0) {
    return {
      alreadyDeducted: true,
      movements: 0,
      unmapped: order.inventory_unmapped ?? [],
      otherCogsPaisa: priorOther.rows[0]?.total ?? 0,
    };
  }

  const lines = await client.query<{
    item_id: string | null; deal_id: string | null; variant_id: string | null;
    name_snapshot: string; qty: number;
    addons: { id: string | null; name: string; qty: number; deal_component?: boolean }[];
  }>(
    `SELECT item_id, deal_id, variant_id, name_snapshot, qty, addons
       FROM order_items
      WHERE order_id = $1 AND is_voided = false
      ORDER BY sort_order, created_at`,
    [orderId],
  );

  const consumption = new Map<string, number>();
  const unmapped: UnmappedEntry[] = [];
  // The order's non-stock ("Other" line) COGS portion, in paisa (055):
  // accumulated per sold line from the partition's Other side, at the
  // same per-serving rounding the recipe's displayed cost uses.
  let otherCostTotal = 0;
  const addConsumption = async (
    itemId: string,
    variantId: string | null,
    soldQty: number,
    label: { name: string; via?: string },
  ) => {
    const recipeId = await findRecipeId(client, itemId, variantId);
    if (!recipeId) {
      unmapped.push({ name: label.name, item_id: itemId, qty: soldQty, ...(label.via ? { via: label.via } : {}) });
      return;
    }
    const { ingredientLines: rls, otherLines, hasAnyLines } = await recipeLinesOf(client, recipeId);
    if (!hasAnyLines) {
      unmapped.push({ name: label.name, item_id: itemId, qty: soldQty, ...(label.via ? { via: label.via } : {}) });
      return;
    }
    // A recipe made ONLY of "Other" lines (054) is mapped — it simply
    // consumes no stock, so there is nothing to deduct and no gap to
    // flag. Ingredient lines deduct exactly as before; the Other side
    // only adds its cost to the order's COGS snapshot.
    otherCostTotal += otherLinesCostPaisa(otherLines) * soldQty;
    for (const rl of rls) {
      consumption.set(
        rl.ingredient_id,
        (consumption.get(rl.ingredient_id) ?? 0) + rl.qty_per_unit * soldQty,
      );
    }
  };

  for (const line of lines.rows) {
    if (line.deal_id) {
      // Deal line: the components ride the addons snapshot
      // (deal_component: true, id = the component's menu item). Each
      // component resolves through its own item's base recipe.
      let comps = (line.addons ?? []).filter((a) => a.deal_component && a.id);
      if (comps.length === 0) {
        const live = await client.query<{ item_id: string; item_name: string; qty: number }>(
          `SELECT di.item_id, mi.name AS item_name, di.qty
             FROM deal_items di JOIN menu_items mi ON mi.id = di.item_id
            WHERE di.deal_id = $1 ORDER BY di.sort_order, mi.name`,
          [line.deal_id],
        );
        comps = live.rows.map((c) => ({ id: c.item_id, name: c.item_name, qty: c.qty, deal_component: true }));
      }
      for (const comp of comps) {
        await addConsumption(comp.id as string, null, comp.qty * line.qty, {
          name: comp.name,
          via: line.name_snapshot,
        });
      }
    } else if (line.item_id) {
      await addConsumption(line.item_id, line.variant_id, line.qty, {
        name: line.name_snapshot,
      });
    }
    // Free lines carry no menu identity — there is nothing to map.
  }

  let movements = 0;
  for (const [ingredientId, qty] of consumption) {
    if (qty <= 0) continue;
    const ing = await client.query<{
      cost_per_unit_paisa: number;
      cost_rate_milli_paisa: string | number;
    }>(
      "SELECT cost_per_unit_paisa, cost_rate_milli_paisa FROM ingredients WHERE id = $1",
      [ingredientId],
    );
    // The stamped unit_cost_paisa stays the integer-paisa snapshot of
    // the rate (the shadow column's value); the movement's VALUE is
    // priced from the exact milli rate (070) — round(|qty| × milli /
    // 1000), once, here at the per-ingredient movement, the same
    // rounding placement the pre-070 code used with the rounded rate.
    // COGS (cogsReport → the day-posting journal) sums value_paisa,
    // so the journal inherits the exact figure unchanged.
    const cost = ing.rows[0]?.cost_per_unit_paisa ?? 0;
    const milli = Number(ing.rows[0]?.cost_rate_milli_paisa ?? 0);
    await client.query(
      `INSERT INTO stock_movements
         (tenant_id, branch_id, ingredient_id, kind, qty_delta,
          unit_cost_paisa, value_paisa, order_id, note, created_by)
       VALUES ($1,$2,$3,'deduction',$4,$5,$6,$7,$8,$9)`,
      [
        session.tenantId,
        order.branch_id,
        ingredientId,
        -qty,
        cost,
        movementValuePaisaFromMilli(-qty, milli),
        orderId,
        `Sale — order #${order.order_number}`,
        session.userId,
      ],
    );
    movements++;
  }

  // The Other-COGS snapshot (055): one charge row per order, written
  // alongside the movements in the same transaction — the non-stock
  // twin of the deduction rows above. Zero (recipes without Other
  // lines, or Other lines typed free) writes nothing, so those orders
  // stay byte-identical to pre-055.
  const otherCogsPaisa = Math.round(otherCostTotal);
  if (otherCogsPaisa > 0) {
    await client.query(
      `INSERT INTO order_other_cogs
         (tenant_id, branch_id, order_id, kind, amount_paisa, note, created_by)
       VALUES ($1,$2,$3,'charge',$4,$5,$6)`,
      [
        session.tenantId,
        order.branch_id,
        orderId,
        otherCogsPaisa,
        `Sale — order #${order.order_number}`,
        session.userId,
      ],
    );
  }

  await client.query(
    "UPDATE orders SET inventory_unmapped = $2 WHERE id = $1",
    [orderId, JSON.stringify(unmapped)],
  );
  await audit(client, session, "inventory.deduct", "order", orderId, {
    order_number: order.order_number,
    movements,
    other_cogs_paisa: otherCogsPaisa,
    unmapped: unmapped.map((u) => u.name),
  });
  return { alreadyDeducted: false, movements, unmapped, otherCogsPaisa };
}

export async function reverseStockForRefund(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  voidId: string,
): Promise<{ movements: number; otherCogsReversedPaisa: number }> {
  // The stock reversal and the Other-COGS reversal (055) carry their
  // own idempotency guards: a refund path that somehow runs twice
  // must not rewind either side twice. (They are written in one
  // transaction by the first run, so in practice they move together;
  // the separate guards keep an Other-only order — no movements at
  // all — reversible too.)
  let movements = 0;
  const prior = await client.query(
    "SELECT 1 FROM stock_movements WHERE order_id = $1 AND kind = 'reversal' LIMIT 1",
    [orderId],
  );
  if (!prior.rowCount) {
    const ded = await client.query<{
      branch_id: string; ingredient_id: string; qty_delta: string;
      unit_cost_paisa: number; value_paisa: number;
    }>(
      `SELECT branch_id, ingredient_id, qty_delta, unit_cost_paisa, value_paisa
         FROM stock_movements
        WHERE order_id = $1 AND kind = 'deduction'
        ORDER BY created_at`,
      [orderId],
    );
    for (const d of ded.rows) {
      await client.query(
        `INSERT INTO stock_movements
           (tenant_id, branch_id, ingredient_id, kind, qty_delta,
            unit_cost_paisa, value_paisa, order_id, order_void_id, note, created_by)
         VALUES ($1,$2,$3,'reversal',$4,$5,$6,$7,$8,$9,$10)`,
        [
          session.tenantId,
          d.branch_id,
          d.ingredient_id,
          -qtyNum(d.qty_delta),
          d.unit_cost_paisa,
          -d.value_paisa,
          orderId,
          voidId,
          "Refund — stock returned",
          session.userId,
        ],
      );
      movements++;
    }
  }

  // The Other-COGS reversal reads the STORED charge back and reverses
  // exactly that — never a recomputation from the (possibly since
  // edited) recipe — so a refund rewinds the Other portion fully and
  // exactly, to the paisa.
  let otherCogsReversedPaisa = 0;
  const priorOtherReversal = await client.query(
    "SELECT 1 FROM order_other_cogs WHERE order_id = $1 AND kind = 'reversal' LIMIT 1",
    [orderId],
  );
  if (!priorOtherReversal.rowCount) {
    const charge = await client.query<{ total: number; branch_id: string | null }>(
      `SELECT COALESCE(SUM(amount_paisa), 0)::int AS total,
              (SELECT branch_id FROM order_other_cogs
                WHERE order_id = $1 AND kind = 'charge'
                ORDER BY created_at LIMIT 1) AS branch_id
         FROM order_other_cogs
        WHERE order_id = $1 AND kind = 'charge'`,
      [orderId],
    );
    const total = charge.rows[0]?.total ?? 0;
    const branchId = charge.rows[0]?.branch_id ?? null;
    if (total > 0 && branchId) {
      await client.query(
        `INSERT INTO order_other_cogs
           (tenant_id, branch_id, order_id, kind, amount_paisa,
            order_void_id, note, created_by)
         VALUES ($1,$2,$3,'reversal',$4,$5,$6,$7)`,
        [
          session.tenantId,
          branchId,
          orderId,
          total,
          voidId,
          "Refund — Other-line COGS reversed",
          session.userId,
        ],
      );
      otherCogsReversedPaisa = total;
    }
  }

  if (movements > 0 || otherCogsReversedPaisa > 0) {
    await audit(client, session, "inventory.reverse", "order", orderId, {
      void_id: voidId,
      movements,
      other_cogs_reversed_paisa: otherCogsReversedPaisa,
    });
  }
  return { movements, otherCogsReversedPaisa };
}

// ---------------------------------------------------------------------------
// Manual movements (purchase / adjustment / wastage)
// ---------------------------------------------------------------------------
export const MANUAL_KINDS = ["purchase", "adjustment", "wastage"] as const;

export async function recordManualMovement(
  client: PoolClient,
  session: SessionClaims,
  args: {
    branchId: string;
    ingredientId: string;
    kind: (typeof MANUAL_KINDS)[number];
    qtyDelta: number;
    unitCostPaisa?: number | null;
    /** An explicit cost at exact milli-paisa precision (Train 39):
     *  a rate typed as Rs 495/kg is 49.5 paisa/g — no integer-paisa
     *  price can hold it. When given (and unitCostPaisa is not), the
     *  movement is valued from the milli rate and the stored
     *  unit_cost_paisa keeps the usual rounded shadow. Added for
     *  the demand-receive path; every existing caller is untouched. */
    costRateMilliPaisa?: number | null;
    note: string | null;
  },
) {
  const ing = await client.query<{
    cost_per_unit_paisa: number;
    cost_rate_milli_paisa: string | number;
    name: string;
  }>(
    "SELECT cost_per_unit_paisa, cost_rate_milli_paisa, name FROM ingredients WHERE id = $1 AND is_active = true",
    [args.ingredientId],
  );
  if (!ing.rows[0]) return null;
  // An explicit unit cost (a typed purchase price) prices the
  // movement exactly as before. The standing-rate default (070)
  // stamps the shadow column's integer rate but values the movement
  // from the exact milli rate, like the deduction hook does.
  const explicit = args.unitCostPaisa !== undefined && args.unitCostPaisa !== null;
  const explicitMilli =
    !explicit && args.costRateMilliPaisa !== undefined && args.costRateMilliPaisa !== null;
  const cost = explicit
    ? (args.unitCostPaisa as number)
    : explicitMilli
      ? milliPaisaToBasePaisa(args.costRateMilliPaisa as number)
      : ing.rows[0].cost_per_unit_paisa;
  const value = explicit
    ? movementValuePaisa(args.qtyDelta, cost)
    : explicitMilli
      ? movementValuePaisaFromMilli(args.qtyDelta, args.costRateMilliPaisa as number)
      : movementValuePaisaFromMilli(args.qtyDelta, Number(ing.rows[0].cost_rate_milli_paisa ?? 0));
  const res = await client.query(
    `INSERT INTO stock_movements
       (tenant_id, branch_id, ingredient_id, kind, qty_delta,
        unit_cost_paisa, value_paisa, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING *`,
    [
      session.tenantId,
      args.branchId,
      args.ingredientId,
      args.kind,
      args.qtyDelta,
      cost,
      value,
      args.note,
      session.userId,
    ],
  );
  await audit(client, session, `inventory.${args.kind}`, "ingredient", args.ingredientId, {
    branch_id: args.branchId,
    qty_delta: args.qtyDelta,
    note: args.note,
  });
  return res.rows[0];
}

// ---------------------------------------------------------------------------
// Stock counts — open (prefill), save counted lines, close (variance).
// ---------------------------------------------------------------------------
export async function openStockCount(
  client: PoolClient,
  session: SessionClaims,
  branchId: string,
  note: string | null,
  sectionId: string | null = null,
) {
  const count = await client.query(
    `INSERT INTO stock_counts (tenant_id, branch_id, opened_by, note, section_id)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [session.tenantId, branchId, session.userId, note, sectionId],
  );
  const row = count.rows[0];
  // Lines prefilled for every active ingredient — or, for a
  // section-scoped count (Train 43 / G12), only that section's.
  await client.query(
    `INSERT INTO stock_count_lines (tenant_id, count_id, ingredient_id)
     SELECT $1, $2, id FROM ingredients
      WHERE is_active = true AND ($3::uuid IS NULL OR section_id = $3)
     ON CONFLICT (tenant_id, count_id, ingredient_id) DO NOTHING`,
    [session.tenantId, row.id, sectionId],
  );
  await audit(client, session, "inventory.count_open", "stock_count", row.id, {
    branch_id: branchId,
    section_id: sectionId,
  });
  return row;
}

/** The one-open-count rule (Train 43 / G12): the open count that
 *  blocks a new count of the given scope on this branch, with a
 *  plain-English reason, or null when the open may proceed. The rule
 *  itself is lib/count-scope.ts (unit-tested); this is its DB half —
 *  it reads the branch's open counts and names the blocker. The
 *  same-scope half is also the unique index in migration 080. */
export async function findOpenCountConflict(
  client: PoolClient,
  branchId: string,
  sectionId: string | null,
): Promise<{ conflictId: string; message: string } | null> {
  const open = await client.query<OpenCountScope>(
    `SELECT c.id, c.section_id FROM stock_counts c
      WHERE c.branch_id = $1 AND c.status = 'open'
      ORDER BY c.created_at`,
    [branchId],
  );
  const conflict = findScopeConflict(open.rows, sectionId);
  if (!conflict) return null;
  const names = new Map<string, string>();
  const sec = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM inventory_sections",
  );
  for (const s of sec.rows) names.set(s.id, s.name);
  return {
    conflictId: conflict.id,
    message: scopeConflictMessage(conflict, sectionId, (id) => names.get(id) ?? null),
  };
}

/** Save counted quantities into an open count — the ONE save path
 *  every count surface (Inventory, Warehouse, My Section) drives.
 *  Returns the refreshed detail, null when the count does not
 *  exist, "closed" when it is frozen, or "out_of_scope" when a
 *  section-scoped count was handed an ingredient outside its
 *  section (Train 43 / G12: a scoped count can never write another
 *  section's line — the whole save is refused, nothing is written).
 *  Unscoped counts keep the historical upsert behaviour exactly. */
export async function saveCountLines(
  client: PoolClient,
  session: SessionClaims,
  countId: string,
  lines: { ingredientId: string; countedQty: number | null }[],
) {
  const head = await client.query(
    "SELECT status, section_id FROM stock_counts WHERE id = $1",
    [countId],
  );
  if (!head.rows[0]) return null;
  if (head.rows[0].status === "closed") return "closed" as const;
  const sectionId = (head.rows[0].section_id as string | null) ?? null;
  if (sectionId !== null && lines.length > 0) {
    const ids = [...new Set(lines.map((l) => l.ingredientId))];
    // Writable = the count's own prefilled lines (in scope when the
    // count opened — a line must stay writable even if the ingredient
    // is later deactivated or re-tagged) plus any currently active
    // ingredient of the section. Anything else is another section's
    // stock and is refused.
    const writable = await client.query<{ id: string }>(
      `SELECT ingredient_id AS id FROM stock_count_lines
        WHERE count_id = $1 AND ingredient_id = ANY($2::uuid[])
       UNION
       SELECT id FROM ingredients
        WHERE id = ANY($2::uuid[]) AND section_id = $3 AND is_active = true`,
      [countId, ids, sectionId],
    );
    const allowed = new Set(writable.rows.map((r) => r.id));
    if (ids.some((id) => !allowed.has(id))) return "out_of_scope" as const;
  }
  for (const l of lines) {
    await client.query(
      `INSERT INTO stock_count_lines (tenant_id, count_id, ingredient_id, counted_qty)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id, count_id, ingredient_id)
       DO UPDATE SET counted_qty = EXCLUDED.counted_qty, updated_at = now()`,
      [session.tenantId, countId, l.ingredientId, l.countedQty],
    );
  }
  return fetchCountDetail(client, countId);
}

export interface CountLineView {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  /** The base unit counted quantities are stored in (g/ml/pcs) —
   *  the same field StockLevel and the variance summary send, so
   *  every count surface can label its counted-qty inputs. */
  base_unit: "g" | "ml" | "pcs";
  counted_qty: number | null;
  expected_qty: number | null;
  variance_qty: number | null;
  variance_value_paisa: number | null;
}

export async function fetchCountDetail(client: PoolClient, countId: string) {
  const head = await client.query(
    `SELECT c.*, s.name AS section_name
       FROM stock_counts c
       LEFT JOIN inventory_sections s ON s.id = c.section_id
      WHERE c.id = $1`,
    [countId],
  );
  if (!head.rows[0]) return null;
  const count = head.rows[0];
  const lines = await client.query(
    `SELECT l.*, i.name AS ingredient_name, i.unit, i.cost_per_unit_paisa
       FROM stock_count_lines l
       JOIN ingredients i ON i.id = l.ingredient_id
      WHERE l.count_id = $1
      ORDER BY i.name`,
    [countId],
  );
  const view: CountLineView[] = [];
  for (const l of lines.rows) {
    const closed = count.status === "closed";
    view.push({
      id: l.id,
      ingredient_id: l.ingredient_id,
      ingredient_name: l.ingredient_name,
      unit: l.unit,
      base_unit: baseUnitOf(l.unit),
      counted_qty: l.counted_qty === null ? null : qtyNum(l.counted_qty),
      expected_qty: closed
        ? l.expected_qty === null
          ? null
          : qtyNum(l.expected_qty)
        : await stockOf(client, count.branch_id, l.ingredient_id),
      variance_qty: l.variance_qty === null ? null : qtyNum(l.variance_qty),
      variance_value_paisa: l.variance_value_paisa,
    });
  }
  const totalVarianceValue = view.reduce(
    (a, l) => a + (l.variance_value_paisa ?? 0),
    0,
  );
  return { count, lines: view, total_variance_value_paisa: totalVarianceValue };
}

export async function closeStockCount(
  client: PoolClient,
  session: SessionClaims,
  countId: string,
) {
  const head = await client.query("SELECT * FROM stock_counts WHERE id = $1", [countId]);
  const count = head.rows[0];
  if (!count) return null;
  if (count.status === "closed") return { alreadyClosed: true as const };

  const lines = await client.query(
    `SELECT l.*, i.cost_per_unit_paisa, i.cost_rate_milli_paisa
       FROM stock_count_lines l
       JOIN ingredients i ON i.id = l.ingredient_id
      WHERE l.count_id = $1`,
    [countId],
  );
  let posted = 0;
  for (const l of lines.rows) {
    if (l.counted_qty === null) continue; // not counted — posts nothing
    const expected = await stockOf(client, count.branch_id, l.ingredient_id);
    const counted = qtyNum(l.counted_qty);
    const variance = Math.round((counted - expected) * 1000) / 1000;
    // Variance valued at the exact standing rate (070); the movement
    // below still stamps the integer-paisa shadow rate.
    const varianceValue = movementValuePaisaFromMilli(
      variance,
      Number(l.cost_rate_milli_paisa ?? 0),
    );
    await client.query(
      `UPDATE stock_count_lines
          SET expected_qty = $2, variance_qty = $3, variance_value_paisa = $4,
              updated_at = now()
        WHERE id = $1`,
      [l.id, expected, variance, varianceValue],
    );
    if (variance !== 0) {
      await client.query(
        `INSERT INTO stock_movements
           (tenant_id, branch_id, ingredient_id, kind, qty_delta,
            unit_cost_paisa, value_paisa, stock_count_id, note, created_by)
         VALUES ($1,$2,$3,'count_variance',$4,$5,$6,$7,$8,$9)`,
        [
          session.tenantId,
          count.branch_id,
          l.ingredient_id,
          variance,
          l.cost_per_unit_paisa,
          varianceValue,
          countId,
          "Stock count variance",
          session.userId,
        ],
      );
      posted++;
    }
  }
  await client.query(
    `UPDATE stock_counts
        SET status = 'closed', closed_by = $2, closed_at = now(), updated_at = now()
      WHERE id = $1`,
    [countId, session.userId],
  );
  await audit(client, session, "inventory.count_close", "stock_count", countId, {
    branch_id: count.branch_id,
    variance_movements: posted,
  });
  const detail = await fetchCountDetail(client, countId);
  return { alreadyClosed: false as const, detail };
}

// ---------------------------------------------------------------------------
// COGS + variance period summaries — Phase 4 conventions: trading day
// from the row's own created_at (the Karachi calendar date), gross sales =
// grand totals of orders with status 'paid'.
// ---------------------------------------------------------------------------
export interface PeriodFilters {
  from: string | null;
  to: string | null;
  branchId: string | null;
}

function periodClause(
  f: PeriodFilters,
  column: string,
  branchColumn: string,
  values: unknown[],
): string {
  const day = tradingDayOf(column);
  const parts: string[] = [];
  if (f.from) {
    values.push(f.from);
    parts.push(`${day} >= $${values.length}::date`);
  }
  if (f.to) {
    values.push(f.to);
    parts.push(`${day} <= $${values.length}::date`);
  }
  if (!f.from && !f.to) {
    // Default scope: the current trading day (the Karachi calendar date).
    parts.push(
      `${day} = (now() AT TIME ZONE 'Asia/Karachi')::date`,
    );
  }
  if (f.branchId) {
    values.push(f.branchId);
    parts.push(`${branchColumn} = $${values.length}`);
  }
  return parts.join(" AND ");
}

export async function cogsReport(client: PoolClient, f: PeriodFilters) {
  const mValues: unknown[] = [];
  const mClause = periodClause(f, "m.created_at", "m.branch_id", mValues);
  const cogs = await client.query<{ total: number }>(
    `SELECT COALESCE(SUM(-m.value_paisa), 0)::int AS total
       FROM stock_movements m
      WHERE m.kind IN ('deduction', 'reversal') AND ${mClause}`,
    mValues,
  );
  // The non-stock portion (055): order_other_cogs charges net of their
  // reversals, by event date — the same period semantics as the
  // movements above, so a refund rewinds COGS in the refund's period
  // exactly like a stock reversal does. This is the ONLY place the
  // Other figure enters a total: every consumer (Owner Dashboard,
  // the inventory COGS report, the accounting day posting) reads this
  // one computation, so displayed recipe cost == posted COGS.
  const ocValues: unknown[] = [];
  const ocClause = periodClause(f, "oc.created_at", "oc.branch_id", ocValues);
  const other = await client.query<{ total: number }>(
    `SELECT COALESCE(SUM(CASE WHEN oc.kind = 'charge' THEN oc.amount_paisa
                              ELSE -oc.amount_paisa END), 0)::int AS total
       FROM order_other_cogs oc
      WHERE ${ocClause}`,
    ocValues,
  );
  const byIngredient = await client.query(
    `SELECT m.ingredient_id, i.name AS ingredient_name, i.unit,
            SUM(-m.qty_delta) AS qty_used, SUM(-m.value_paisa)::int AS value_paisa
       FROM stock_movements m
       JOIN ingredients i ON i.id = m.ingredient_id
      WHERE m.kind IN ('deduction', 'reversal') AND ${mClause}
      GROUP BY m.ingredient_id, i.name, i.unit
      ORDER BY value_paisa DESC`,
    mValues,
  );
  const oValues: unknown[] = [];
  const oClause = periodClause(f, "o.created_at", "o.branch_id", oValues);
  const gross = await client.query<{ total: number; orders: number }>(
    `SELECT COALESCE(SUM(o.grand_total_paisa), 0)::int AS total, count(*)::int AS orders
       FROM orders o
      WHERE o.status = 'paid' AND ${oClause}`,
    oValues,
  );
  const stockCogsPaisa = cogs.rows[0]?.total ?? 0;
  const otherCogsPaisa = other.rows[0]?.total ?? 0;
  const cogsPaisa = stockCogsPaisa + otherCogsPaisa;
  const grossPaisa = gross.rows[0]?.total ?? 0;
  return {
    cogs_paisa: cogsPaisa,
    stock_cogs_paisa: stockCogsPaisa,
    other_cogs_paisa: otherCogsPaisa,
    gross_sales_paisa: grossPaisa,
    paid_orders: gross.rows[0]?.orders ?? 0,
    food_cost_percent:
      grossPaisa > 0 ? Math.round((cogsPaisa / grossPaisa) * 10000) / 100 : null,
    by_ingredient: byIngredient.rows.map((r) => ({
      ingredient_id: r.ingredient_id,
      ingredient_name: r.ingredient_name,
      unit: r.unit,
      qty_used: qtyNum(r.qty_used),
      value_paisa: r.value_paisa,
    })),
  };
}

/** Section Profit & Loss for a period (owner order, Oct 22, 2026):
 *  per kitchen section — Sales (paid line revenue attributed to the
 *  section that MAKES the dish, via its recipe's dominant section),
 *  Spend (food cost consumed, attributed by each ingredient's own
 *  section), Profit = Sales − Spend. The full definitions live in
 *  lib/section-pl.ts; this fetch is assembled so both totals tie BY
 *  CONSTRUCTION to the figures the owner already trusts:
 *    Σ Sales == Σ (subtotal − discount_total) over the period's paid
 *               orders — the Reports merchandise revenue;
 *    Σ Spend == cogsReport's cogs_paisa for the same period — the
 *               Ingredient Usage report's total value.
 *  To keep those ties exact, the three period clauses below reuse
 *  this module's periodClause with the same columns cogsReport
 *  uses (movements by m.created_at, Other-cogs by oc.created_at,
 *  orders by o.created_at), the stock spend re-runs cogsReport's
 *  by-ingredient query with the section added to the grouping, and
 *  the pure builder in lib/section-pl.ts does all allocation.
 *  Read-only — nothing is written. */
export async function sectionPlReport(
  client: PoolClient,
  f: PeriodFilters,
): Promise<SectionPlReportData> {
  const sectionsRes = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM inventory_sections
      WHERE is_active = true ORDER BY sort_order, name`,
  );
  const sections = sectionsRes.rows.map((r) => ({ id: r.id, name: r.name }));

  // Stock spend per ingredient section — cogsReport's by-ingredient
  // query verbatim, plus i.section_id in the grouping.
  const mValues: unknown[] = [];
  const mClause = periodClause(f, "m.created_at", "m.branch_id", mValues);
  const stockSpend = await client.query<{ section_id: string | null; value_paisa: number }>(
    `SELECT i.section_id, SUM(-m.value_paisa)::int AS value_paisa
       FROM stock_movements m
       JOIN ingredients i ON i.id = m.ingredient_id
      WHERE m.kind IN ('deduction', 'reversal') AND ${mClause}
      GROUP BY i.section_id`,
    mValues,
  );
  const stockSpendBySection = new Map<string | null, number>();
  for (const r of stockSpend.rows) {
    stockSpendBySection.set(r.section_id ?? null, r.value_paisa ?? 0);
  }

  // Other-cogs net per order — cogsReport's Other query verbatim,
  // plus the order id in the grouping.
  const ocValues: unknown[] = [];
  const ocClause = periodClause(f, "oc.created_at", "oc.branch_id", ocValues);
  const otherByOrder = await client.query<{ order_id: string; net: number }>(
    `SELECT oc.order_id,
            SUM(CASE WHEN oc.kind = 'charge' THEN oc.amount_paisa
                     ELSE -oc.amount_paisa END)::int AS net
       FROM order_other_cogs oc
      WHERE ${ocClause}
      GROUP BY oc.order_id`,
    ocValues,
  );
  const otherNetByOrder = new Map<string, number>(
    otherByOrder.rows.map((r) => [r.order_id, r.net ?? 0]),
  );

  // The period's paid orders — cogsReport's gross-sales set
  // (status 'paid', trading day of o.created_at).
  const oValues: unknown[] = [];
  const oClause = periodClause(f, "o.created_at", "o.branch_id", oValues);
  const paidOrders = await client.query<{ id: string; discount_total_paisa: number; subtotal_paisa: number }>(
    `SELECT o.id, o.discount_total_paisa, o.subtotal_paisa
       FROM orders o
      WHERE o.status = 'paid' AND ${oClause}`,
    oValues,
  );
  const paidDiscountByOrder = new Map<string, number>(
    paidOrders.rows.map((r) => [r.id, r.discount_total_paisa ?? 0]),
  );
  // The order's authoritative merchandise revenue — Reports' own
  // definition (subtotal − discount_total). The pure builder
  // spreads THIS across the lines; where the lines already sum to
  // it (every ordinary order) their values pass through unchanged.
  const paidRevenueByOrder = new Map<string, number>(
    paidOrders.rows.map((r) => [
      r.id,
      (r.subtotal_paisa ?? 0) - (r.discount_total_paisa ?? 0),
    ]),
  );

  // Lines of every order that plays a part (paid in the period, or
  // carrying Other-cogs activity in the period). Voided lines are
  // excluded — the engine's stored totals exclude them too.
  const orderIds = new Set<string>([
    ...paidDiscountByOrder.keys(),
    ...otherNetByOrder.keys(),
  ]);
  const linesByOrder = new Map<string, { item_id: string | null; variant_id: string | null; net: number; line_discount: number }[]>();
  if (orderIds.size > 0) {
    const linesRes = await client.query<{
      order_id: string; item_id: string | null; variant_id: string | null;
      line_total_paisa: number; line_discount_paisa: number;
    }>(
      `SELECT order_id, item_id, variant_id, line_total_paisa, line_discount_paisa
         FROM order_items
        WHERE order_id = ANY($1::uuid[]) AND is_voided = false
        ORDER BY order_id, sort_order`,
      [[...orderIds]],
    );
    for (const r of linesRes.rows) {
      const arr = linesByOrder.get(r.order_id) ?? [];
      arr.push({
        item_id: r.item_id,
        variant_id: r.variant_id,
        net: r.line_total_paisa ?? 0,
        line_discount: r.line_discount_paisa ?? 0,
      });
      linesByOrder.set(r.order_id, arr);
    }
  }

  // Dish → dominant section, Train 37's derivation (lib/recipe-
  // sections.ts) over the tenant's CURRENT recipes — a variant
  // recipe overrides the base recipe, exactly as the stock engine
  // resolves it at deduction time (see deductStockForPaidOrder).
  const ingSectionRes = await client.query<{ id: string; section_id: string | null }>(
    "SELECT id, section_id FROM ingredients",
  );
  const sectionOfIngredient = new Map<string, string | null>(
    ingSectionRes.rows.map((r) => [r.id, r.section_id ?? null]),
  );
  const recipeLinesRes = await client.query<{
    menu_item_id: string; variant_id: string | null;
    kind: string; ingredient_id: string | null; qty_per_unit: string | number;
  }>(
    `SELECT r.menu_item_id, r.variant_id, rl.kind, rl.ingredient_id, rl.qty_per_unit
       FROM recipes r
       JOIN recipe_lines rl ON rl.recipe_id = r.id`,
  );
  const recipeKey = (itemId: string, variantId: string | null) =>
    `${itemId}|${variantId ?? "base"}`;
  const linesOfRecipe = new Map<string, { kind: "ingredient" | "other"; ingredient_id: string | null; qty_per_unit: number }[]>();
  for (const r of recipeLinesRes.rows) {
    const key = recipeKey(r.menu_item_id, r.variant_id);
    const arr = linesOfRecipe.get(key) ?? [];
    arr.push({
      kind: r.kind === "other" ? "other" : "ingredient",
      ingredient_id: r.ingredient_id,
      qty_per_unit: Number(r.qty_per_unit ?? 0),
    });
    linesOfRecipe.set(key, arr);
  }
  const dominantCache = new Map<string, string | null>();
  const dominantFor = (itemId: string, variantId: string | null): string | null => {
    const key = recipeKey(itemId, variantId);
    if (!dominantCache.has(key)) {
      const lines =
        linesOfRecipe.get(key) ??
        (variantId ? linesOfRecipe.get(recipeKey(itemId, null)) : undefined);
      dominantCache.set(
        key,
        lines
          ? dominantSectionId(lines, (id) => sectionOfIngredient.get(id) ?? null)
          : null,
      );
    }
    return dominantCache.get(key) ?? null;
  };

  const orders: SectionPlOrderInput[] = [];
  for (const orderId of orderIds) {
    const rawLines = linesByOrder.get(orderId) ?? [];
    const countSales = paidDiscountByOrder.has(orderId);
    const lineDiscountSum = rawLines.reduce((s, l) => s + l.line_discount, 0);
    orders.push({
      count_sales: countSales,
      order_discount_paisa: countSales
        ? Math.max(0, (paidDiscountByOrder.get(orderId) ?? 0) - lineDiscountSum)
        : 0,
      order_revenue_paisa: countSales ? (paidRevenueByOrder.get(orderId) ?? 0) : 0,
      other_cogs_paisa: otherNetByOrder.get(orderId) ?? 0,
      lines: rawLines.map((l) => ({
        net_paisa: l.net,
        section_id: l.item_id ? dominantFor(l.item_id, l.variant_id) : null,
      })),
    });
  }

  return buildSectionPlReport({ sections, stockSpendBySection, orders });
}

/** Stock in & out for a period: EVERY ledger movement (not just the
 *  sale deductions COGS reads), grouped by ingredient + kind +
 *  direction and folded by lib/stock-in-out.ts into per-ingredient
 *  In / Out / Net plus a kind breakdown. Same period semantics as
 *  cogsReport (trading day from the movement's own created_at), so
 *  the two cards on the Inventory page can never disagree about
 *  which day a movement belongs to. Read-only — nothing is written. */
export async function stockInOutReport(client: PoolClient, f: PeriodFilters) {
  const values: unknown[] = [];
  const clause = periodClause(f, "m.created_at", "m.branch_id", values);
  const grouped = await client.query(
    `SELECT m.ingredient_id, i.name AS ingredient_name, i.unit, m.kind,
            (m.qty_delta > 0) AS is_in,
            SUM(m.qty_delta) AS qty_delta,
            SUM(m.value_paisa)::int AS value_paisa
       FROM stock_movements m
       JOIN ingredients i ON i.id = m.ingredient_id
      WHERE ${clause}
      GROUP BY m.ingredient_id, i.name, i.unit, m.kind, (m.qty_delta > 0)
      ORDER BY i.name`,
    values,
  );
  const groups: InOutMovementGroup[] = grouped.rows.map((r) => ({
    ingredient_id: r.ingredient_id,
    ingredient_name: r.ingredient_name,
    unit: r.unit,
    kind: r.kind,
    qty_delta: qtyNum(r.qty_delta),
    value_paisa: r.value_paisa,
  }));
  return aggregateInOut(groups);
}

export async function varianceSummary(client: PoolClient, f: PeriodFilters) {
  const values: unknown[] = [];
  const clause = periodClause(f, "m.created_at", "m.branch_id", values);
  const rows = await client.query(
    `SELECT m.ingredient_id, i.name AS ingredient_name, i.unit,
            SUM(m.qty_delta) AS variance_qty, SUM(m.value_paisa)::int AS variance_value_paisa,
            count(*)::int AS movements
       FROM stock_movements m
       JOIN ingredients i ON i.id = m.ingredient_id
      WHERE m.kind = 'count_variance' AND ${clause}
      GROUP BY m.ingredient_id, i.name, i.unit
      ORDER BY i.name`,
    values,
  );
  return {
    ingredients: rows.rows.map((r) => ({
      ingredient_id: r.ingredient_id,
      name: r.ingredient_name,
      unit: r.unit,
      base_unit: baseUnitOf(r.unit as IngredientUnit),
      variance_qty: qtyNum(r.variance_qty),
      variance_value_paisa: r.variance_value_paisa,
      counts: r.movements,
    })),
    total_variance_value_paisa: rows.rows.reduce(
      (a, r) => a + (r.variance_value_paisa ?? 0),
      0,
    ),
  };
}
