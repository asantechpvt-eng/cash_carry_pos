/**
 * Ingredient merge (Train 42, gap G9) — the server half. The owner
 * picks a duplicate (the "loser") and the ingredient it folds into
 * (the "keeper"); the merge then, in ONE tenant transaction:
 *
 *   1. repoints every CONFIGURATION reference to the keeper —
 *      recipe lines, demand lines, PO lines, production recipe
 *      lines and production outputs. Where the parent already has
 *      a keeper line, the loser line folds into it (quantities add;
 *      lib/ingredient-merge.ts holds the exact combine rules).
 *   2. moves the loser's on-hand stock to the keeper per branch
 *      via two reasoned ADJUSTMENT movements ("Merged into X" out
 *      of the loser, "Merged from Y" into the keeper, valued at the
 *      loser's exact rate so the pair is value-neutral) — ledger
 *      rows are NEVER rewritten, per the design and the ledger's
 *      own append-only rule.
 *   3. deactivates the loser and appends a pointer detail
 *      ({label: "Merged into", value: keeper name}) to its custom
 *      details, so anyone who finds the old row learns where it
 *      went; the merge audit row carries the full summary.
 *
 * History is never touched: stock movements, count lines, transfer
 * lines and order snapshots keep pointing where they always
 * pointed — they describe the day they happened.
 *
 * Owner-only: the routes gate requireRole(["owner"]) before
 * calling here (ingredient single-edits are owner/supervisor; the
 * design makes Merge owner-only).
 */
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { baseUnitOf, qtyNum, recordManualMovement, stockOf } from "@/lib/inventory";
import {
  combineApprovedQty,
  combinePoUnitCost,
  combineQty,
  combineReceivedQty,
  combineUrgency,
  type MergePreview,
} from "@/lib/ingredient-merge";

export class MergeError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface IngredientPairRow {
  id: string;
  name: string;
  unit: string;
  is_active: boolean;
  cost_rate_milli_paisa: string | number;
  custom_details: unknown;
}

async function loadPair(
  client: PoolClient,
  loserId: string,
  keeperId: string,
  lock: boolean,
): Promise<{ loser: IngredientPairRow; keeper: IngredientPairRow }> {
  if (loserId === keeperId) {
    throw new MergeError(
      400,
      "Pick a different ingredient to merge into — an ingredient can't merge into itself.",
    );
  }
  const res = await client.query<IngredientPairRow>(
    `SELECT id, name, unit, is_active, cost_rate_milli_paisa, custom_details
       FROM ingredients WHERE id = ANY($1::uuid[]) ${lock ? "ORDER BY id FOR UPDATE" : ""}`,
    [[loserId, keeperId]],
  );
  const loser = res.rows.find((r) => r.id === loserId);
  const keeper = res.rows.find((r) => r.id === keeperId);
  if (!loser) throw new MergeError(404, "Ingredient not found");
  if (!keeper) {
    throw new MergeError(400, "That ingredient no longer exists — pick another one to merge into.");
  }
  if (!loser.is_active) {
    throw new MergeError(400, `"${loser.name}" is already inactive — there's nothing to merge.`);
  }
  if (!keeper.is_active) {
    throw new MergeError(400, `"${keeper.name}" is inactive — pick an active ingredient to merge into.`);
  }
  const loserBase = baseUnitOf(loser.unit);
  const keeperBase = baseUnitOf(keeper.unit);
  if (loserBase !== keeperBase) {
    throw new MergeError(
      400,
      `These can't merge — "${loser.name}" is counted in ${loserBase} and "${keeper.name}" in ${keeperBase}. ` +
        "Quantities can only merge when both share the same base unit.",
    );
  }
  return { loser, keeper };
}

/** The exact preview the owner confirms (design: "recipes
 *  affected, stock qty, open demands" — plus the rest of what will
 *  move, counted the same way the merge will move it). */
export async function getMergePreview(
  client: PoolClient,
  loserId: string,
  keeperId: string,
): Promise<MergePreview> {
  const { loser, keeper } = await loadPair(client, loserId, keeperId, false);
  const one = async (sql: string, params: unknown[]): Promise<number> => {
    const r = await client.query<{ n: string }>(sql, params);
    return Number(r.rows[0]?.n ?? 0);
  };
  const recipe_lines = await one(
    "SELECT count(*) AS n FROM recipe_lines WHERE ingredient_id = $1 AND kind = 'ingredient'",
    [loserId],
  );
  const recipes_affected = await one(
    "SELECT count(DISTINCT recipe_id) AS n FROM recipe_lines WHERE ingredient_id = $1 AND kind = 'ingredient'",
    [loserId],
  );
  const recipe_lines_combined = await one(
    `SELECT count(*) AS n FROM recipe_lines l
      WHERE l.ingredient_id = $1 AND l.kind = 'ingredient'
        AND EXISTS (SELECT 1 FROM recipe_lines k
                     WHERE k.recipe_id = l.recipe_id AND k.ingredient_id = $2 AND k.kind = 'ingredient')`,
    [loserId, keeperId],
  );
  const demand_lines = await one(
    "SELECT count(*) AS n FROM stock_demand_lines WHERE ingredient_id = $1",
    [loserId],
  );
  const open_demands = await one(
    `SELECT count(DISTINCT l.demand_id) AS n FROM stock_demand_lines l
       JOIN stock_demands d ON d.id = l.demand_id
      WHERE l.ingredient_id = $1 AND d.status IN ('pending', 'approved')`,
    [loserId],
  );
  const demand_lines_combined = await one(
    `SELECT count(*) AS n FROM stock_demand_lines l
      WHERE l.ingredient_id = $1
        AND EXISTS (SELECT 1 FROM stock_demand_lines k
                     WHERE k.demand_id = l.demand_id AND k.ingredient_id = $2)`,
    [loserId, keeperId],
  );
  const po_lines = await one(
    "SELECT count(*) AS n FROM purchase_order_lines WHERE ingredient_id = $1",
    [loserId],
  );
  const po_lines_combined = await one(
    `SELECT count(*) AS n FROM purchase_order_lines l
      WHERE l.ingredient_id = $1
        AND EXISTS (SELECT 1 FROM purchase_order_lines k
                     WHERE k.po_id = l.po_id AND k.ingredient_id = $2)`,
    [loserId, keeperId],
  );
  const production_recipe_lines = await one(
    "SELECT count(*) AS n FROM production_recipe_lines WHERE ingredient_id = $1",
    [loserId],
  );
  const production_lines_combined = await one(
    `SELECT count(*) AS n FROM production_recipe_lines l
      WHERE l.ingredient_id = $1
        AND EXISTS (SELECT 1 FROM production_recipe_lines k
                     WHERE k.recipe_id = l.recipe_id AND k.ingredient_id = $2)`,
    [loserId, keeperId],
  );
  const production_outputs = await one(
    "SELECT count(*) AS n FROM production_recipes WHERE output_ingredient_id = $1",
    [loserId],
  );
  // The loser's balances, branch by branch — only branches the
  // ledger has ever seen it in can hold one.
  const branchRows = await client.query<{ branch_id: string; branch_name: string }>(
    `SELECT DISTINCT m.branch_id, b.name AS branch_name
       FROM stock_movements m JOIN branches b ON b.id = m.branch_id
      WHERE m.ingredient_id = $1 ORDER BY b.name`,
    [loserId],
  );
  const stock_to_move: MergePreview["stock_to_move"] = [];
  for (const b of branchRows.rows) {
    const qty = await stockOf(client, b.branch_id, loserId);
    if (qty !== 0) {
      stock_to_move.push({ branch_id: b.branch_id, branch_name: b.branch_name, qty });
    }
  }
  const shape = (r: IngredientPairRow) => ({
    id: r.id,
    name: r.name,
    unit: r.unit,
    base_unit: baseUnitOf(r.unit),
  });
  return {
    loser: shape(loser),
    keeper: shape(keeper),
    recipe_lines,
    recipes_affected,
    recipe_lines_combined,
    demand_lines,
    open_demands,
    demand_lines_combined,
    po_lines,
    po_lines_combined,
    production_recipe_lines,
    production_lines_combined,
    production_outputs,
    stock_to_move,
  };
}

/** Perform the merge inside the caller's tenant transaction.
 *  Returns the preview shape (what was true at merge time) — the
 *  applied counts equal the preview counts by construction. */
export async function performMerge(
  client: PoolClient,
  session: SessionClaims,
  loserId: string,
  keeperId: string,
): Promise<MergePreview> {
  const { loser, keeper } = await loadPair(client, loserId, keeperId, true);
  const preview = await getMergePreview(client, loserId, keeperId);

  // --- 1a. Recipe lines: fold twins, repoint the rest. ----------
  const loserRecipeLines = await client.query<{ id: string; recipe_id: string; qty_per_unit: string }>(
    "SELECT id, recipe_id, qty_per_unit FROM recipe_lines WHERE ingredient_id = $1 AND kind = 'ingredient'",
    [loserId],
  );
  for (const l of loserRecipeLines.rows) {
    const twin = await client.query<{ id: string; qty_per_unit: string }>(
      "SELECT id, qty_per_unit FROM recipe_lines WHERE recipe_id = $1 AND ingredient_id = $2 AND kind = 'ingredient'",
      [l.recipe_id, keeperId],
    );
    if (twin.rows[0]) {
      await client.query("UPDATE recipe_lines SET qty_per_unit = $1 WHERE id = $2", [
        combineQty(qtyNum(twin.rows[0].qty_per_unit), qtyNum(l.qty_per_unit)),
        twin.rows[0].id,
      ]);
      await client.query("DELETE FROM recipe_lines WHERE id = $1", [l.id]);
    } else {
      await client.query("UPDATE recipe_lines SET ingredient_id = $1 WHERE id = $2", [keeperId, l.id]);
    }
  }

  // --- 1b. Demand lines (qty_requested is NEVER overwritten on a
  // plain repoint; on a fold the two asks ADD — the 078 rule that
  // the original ask survives applies per line, and the folded
  // line's ask is the sum of the two asks it now represents). ----
  const loserDemandLines = await client.query<{
    id: string; demand_id: string; qty_requested: string;
    qty_received: string | null; qty_approved: string | null;
    unit_cost_paisa: number | null; urgency: string;
  }>(
    `SELECT id, demand_id, qty_requested, qty_received, qty_approved, unit_cost_paisa, urgency
       FROM stock_demand_lines WHERE ingredient_id = $1`,
    [loserId],
  );
  for (const l of loserDemandLines.rows) {
    const twin = await client.query<{
      id: string; qty_requested: string;
      qty_received: string | null; qty_approved: string | null;
      unit_cost_paisa: number | null; urgency: string;
    }>(
      `SELECT id, qty_requested, qty_received, qty_approved, unit_cost_paisa, urgency
         FROM stock_demand_lines WHERE demand_id = $1 AND ingredient_id = $2`,
      [l.demand_id, keeperId],
    );
    if (twin.rows[0]) {
      const t = twin.rows[0];
      await client.query(
        `UPDATE stock_demand_lines
            SET qty_requested = $1, qty_received = $2, qty_approved = $3,
                unit_cost_paisa = $4, urgency = $5, updated_at = now()
          WHERE id = $6`,
        [
          combineQty(qtyNum(t.qty_requested), qtyNum(l.qty_requested)),
          combineReceivedQty(
            t.qty_received === null ? null : qtyNum(t.qty_received),
            l.qty_received === null ? null : qtyNum(l.qty_received),
          ),
          combineApprovedQty(
            {
              qty_requested: qtyNum(t.qty_requested),
              qty_approved: t.qty_approved === null ? null : qtyNum(t.qty_approved),
            },
            {
              qty_requested: qtyNum(l.qty_requested),
              qty_approved: l.qty_approved === null ? null : qtyNum(l.qty_approved),
            },
          ),
          t.unit_cost_paisa ?? l.unit_cost_paisa,
          combineUrgency(t.urgency, l.urgency),
          t.id,
        ],
      );
      await client.query("DELETE FROM stock_demand_lines WHERE id = $1", [l.id]);
    } else {
      await client.query("UPDATE stock_demand_lines SET ingredient_id = $1 WHERE id = $2", [keeperId, l.id]);
    }
  }

  // --- 1c. PO lines: fold at the weighted-average cost so the
  // order's total value survives; repoint the rest. --------------
  const loserPoLines = await client.query<{ id: string; po_id: string; qty_base: string; unit_cost_paisa: string }>(
    "SELECT id, po_id, qty_base, unit_cost_paisa FROM purchase_order_lines WHERE ingredient_id = $1",
    [loserId],
  );
  for (const l of loserPoLines.rows) {
    const twin = await client.query<{ id: string; qty_base: string; unit_cost_paisa: string }>(
      "SELECT id, qty_base, unit_cost_paisa FROM purchase_order_lines WHERE po_id = $1 AND ingredient_id = $2",
      [l.po_id, keeperId],
    );
    if (twin.rows[0]) {
      const t = twin.rows[0];
      const avg = combinePoUnitCost(
        qtyNum(t.qty_base),
        BigInt(t.unit_cost_paisa),
        qtyNum(l.qty_base),
        BigInt(l.unit_cost_paisa),
      );
      await client.query(
        "UPDATE purchase_order_lines SET qty_base = $1, unit_cost_paisa = $2, updated_at = now() WHERE id = $3",
        [combineQty(qtyNum(t.qty_base), qtyNum(l.qty_base)), avg.toString(), t.id],
      );
      await client.query("DELETE FROM purchase_order_lines WHERE id = $1", [l.id]);
    } else {
      await client.query("UPDATE purchase_order_lines SET ingredient_id = $1 WHERE id = $2", [keeperId, l.id]);
    }
  }

  // --- 1d. Production recipes: lines fold/repoint like recipes;
  // a recipe that PRODUCED the loser now produces the keeper. ----
  const loserProdLines = await client.query<{ id: string; recipe_id: string; qty_base: string }>(
    "SELECT id, recipe_id, qty_base FROM production_recipe_lines WHERE ingredient_id = $1",
    [loserId],
  );
  for (const l of loserProdLines.rows) {
    const twin = await client.query<{ id: string; qty_base: string }>(
      "SELECT id, qty_base FROM production_recipe_lines WHERE recipe_id = $1 AND ingredient_id = $2",
      [l.recipe_id, keeperId],
    );
    if (twin.rows[0]) {
      await client.query("UPDATE production_recipe_lines SET qty_base = $1, updated_at = now() WHERE id = $2", [
        combineQty(qtyNum(twin.rows[0].qty_base), qtyNum(l.qty_base)),
        twin.rows[0].id,
      ]);
      await client.query("DELETE FROM production_recipe_lines WHERE id = $1", [l.id]);
    } else {
      await client.query("UPDATE production_recipe_lines SET ingredient_id = $1 WHERE id = $2", [keeperId, l.id]);
    }
  }
  await client.query("UPDATE production_recipes SET output_ingredient_id = $1, updated_at = now() WHERE output_ingredient_id = $2", [
    keeperId,
    loserId,
  ]);

  // --- 2. Stock: two reasoned adjustments per branch with a
  // balance. The OUT movement values at the loser's own standing
  // rate (recordManualMovement's default); the IN movement is
  // priced at the SAME (loser's) exact rate — the pair is
  // value-neutral, so no phantom gain or loss lands in the
  // Stock In & Out report on merge day. Written BEFORE the
  // deactivation below: recordManualMovement serves active
  // ingredients only. --------------------------------------------
  const loserMilli = Number(loser.cost_rate_milli_paisa ?? 0);
  for (const move of preview.stock_to_move) {
    await recordManualMovement(client, session, {
      branchId: move.branch_id,
      ingredientId: loserId,
      kind: "adjustment",
      qtyDelta: -move.qty,
      note: `Merged into ${keeper.name}`,
    });
    await recordManualMovement(client, session, {
      branchId: move.branch_id,
      ingredientId: keeperId,
      kind: "adjustment",
      qtyDelta: move.qty,
      costRateMilliPaisa: loserMilli,
      note: `Merged from ${loser.name}`,
    });
  }

  // --- 3. Deactivate the loser, with a pointer for whoever finds
  // the old row (a "Merged into" detail beside its other custom
  // details), and the merge audit row with the full summary. -----
  const existingDetails = Array.isArray(loser.custom_details) ? loser.custom_details : [];
  const pointer = [...existingDetails, { label: "Merged into", value: keeper.name }];
  await client.query(
    "UPDATE ingredients SET is_active = false, custom_details = $1::jsonb, updated_at = now() WHERE id = $2",
    [JSON.stringify(pointer), loserId],
  );
  await audit(client, session, "inventory.ingredient.merge", "ingredient", loserId, {
    from_id: loserId,
    from_name: loser.name,
    into_id: keeperId,
    into_name: keeper.name,
    recipe_lines: preview.recipe_lines,
    recipes_affected: preview.recipes_affected,
    recipe_lines_combined: preview.recipe_lines_combined,
    demand_lines: preview.demand_lines,
    open_demands: preview.open_demands,
    po_lines: preview.po_lines,
    production_recipe_lines: preview.production_recipe_lines,
    production_outputs: preview.production_outputs,
    stock_moved: preview.stock_to_move.map((m) => ({
      branch_id: m.branch_id,
      qty: m.qty,
    })),
  });
  return preview;
}
