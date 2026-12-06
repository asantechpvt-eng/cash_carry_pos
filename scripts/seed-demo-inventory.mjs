// Demo inventory seed — gives a demo tenant a WORKING inventory, so the
// module is seen the way a real restaurant uses it: ingredients on the
// shelf, recipes on the menu, food cost computing — instead of an empty
// 0% / Rs 0 screen.
//
//   node scripts/seed-demo-inventory.mjs
//   TENANT_SLUG=cheezenes node scripts/seed-demo-inventory.mjs
//
// Env: DATABASE_URL (required — same privileged server-side pattern as
// scripts/seed.mjs), TENANT_SLUG (default "demo").
//
// What it seeds, into the tenant's first active branch:
//   * 8 ingredients with realistic units + costs (chicken, bun, cheese…)
//   * one opening "purchase" movement per ingredient (the shelf stock)
//   * recipes for Zinger Burger (+ its Large variant) and Mint Margarita,
//     so recipe coverage reads 100% for the demo menu, a paid sale deducts
//     stock automatically, and the food-cost % card computes.
//
// Idempotent and non-destructive:
//   * ingredients/recipes are upserted by name — re-runs refresh them;
//   * opening stock is added ONLY for an ingredient that has no movements
//     yet in that branch, so a re-run can never double the shelf;
//   * nothing is ever deleted.
//
// Costs are stored exactly like the app stores them: integer paisa per
// BASE unit (g / ml / pc). Recipes below are written in base units too.

import { Client } from "pg";

const { DATABASE_URL, TENANT_SLUG } = process.env;
const SLUG = TENANT_SLUG || "demo";
if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const factorOf = (unit) => (unit === "kg" || unit === "l" ? 1000 : 1);
const rs = (paisa) => `Rs ${(paisa / 100).toFixed(2)}`;

// name, display unit, Rs paid per ONE display unit, reorder level (base
// units), opening stock (base units).
const INGREDIENTS = [
  { name: "Chicken",     unit: "kg",  costRsPerUnit: 900, reorderBase: 2000, openingBase: 8000 },
  { name: "Burger Bun",  unit: "pcs", costRsPerUnit: 35,  reorderBase: 20,   openingBase: 120 },
  { name: "Cheese Slice", unit: "pcs", costRsPerUnit: 40, reorderBase: 20,   openingBase: 120 },
  { name: "Cooking Oil", unit: "l",   costRsPerUnit: 450, reorderBase: 2000, openingBase: 10000 },
  { name: "Mint Leaves", unit: "kg",  costRsPerUnit: 300, reorderBase: 200,  openingBase: 1000 },
  { name: "Lemon",       unit: "pcs", costRsPerUnit: 20,  reorderBase: 10,   openingBase: 60 },
  { name: "Soda Water",  unit: "l",   costRsPerUnit: 100, reorderBase: 2000, openingBase: 12000 },
  { name: "Sugar Syrup", unit: "l",   costRsPerUnit: 300, reorderBase: 1000, openingBase: 3000 },
];

// Recipes in BASE units per ONE serving. `variants` override the base
// recipe for that size (same fallback rules as the app: variant first,
// base otherwise). Variant rows are skipped quietly if the item has no
// such variant in this tenant.
const RECIPES = [
  {
    item: "Zinger Burger",
    lines: [["Chicken", 110], ["Burger Bun", 1], ["Cheese Slice", 1], ["Cooking Oil", 15]],
    variants: [
      { name: "Large", lines: [["Chicken", 160], ["Burger Bun", 1], ["Cheese Slice", 2], ["Cooking Oil", 20]] },
    ],
  },
  {
    item: "Mint Margarita",
    lines: [["Mint Leaves", 10], ["Lemon", 0.5], ["Soda Water", 250], ["Sugar Syrup", 30]],
    variants: [],
  },
];

const client = new Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  await client.query("BEGIN");

  const tenantRes = await client.query("SELECT id, name FROM tenants WHERE slug = $1", [SLUG]);
  if (!tenantRes.rows[0]) throw new Error(`tenant with slug "${SLUG}" not found`);
  const tenant = tenantRes.rows[0];
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.id]);

  const branchRes = await client.query(
    `SELECT id, name FROM branches
      WHERE tenant_id = $1 AND is_active = true
      ORDER BY created_at LIMIT 1`,
    [tenant.id],
  );
  if (!branchRes.rows[0]) throw new Error(`tenant "${SLUG}" has no active branch`);
  const branch = branchRes.rows[0];

  // Movements need a created_by user — use the tenant's owner.
  const actorRes = await client.query(
    `SELECT u.id FROM users u
       LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.tenant_id = $1
      ORDER BY (r.name = 'owner') DESC, u.created_at
      LIMIT 1`,
    [tenant.id],
  );
  if (!actorRes.rows[0]) throw new Error(`tenant "${SLUG}" has no users`);
  const actorId = actorRes.rows[0].id;

  console.log(`Seeding inventory for "${tenant.name}" (${SLUG}) → branch "${branch.name}"`);

  // --- Ingredients + opening stock -------------------------------------
  const ingByName = new Map(); // name -> { id, costPerUnitPaisa }
  let openingValueTotal = 0;
  for (const ing of INGREDIENTS) {
    const costPerUnitPaisa = Math.round((ing.costRsPerUnit * 100) / factorOf(ing.unit));
    const existing = await client.query(
      "SELECT id FROM ingredients WHERE tenant_id = $1 AND lower(name) = lower($2)",
      [tenant.id, ing.name],
    );
    let id;
    if (existing.rows[0]) {
      id = existing.rows[0].id;
      await client.query(
        `UPDATE ingredients
            SET unit = $2, cost_per_unit_paisa = $3, reorder_level = $4,
                is_active = true, updated_at = now()
          WHERE id = $1`,
        [id, ing.unit, costPerUnitPaisa, ing.reorderBase],
      );
    } else {
      const ins = await client.query(
        `INSERT INTO ingredients (tenant_id, name, unit, cost_per_unit_paisa, reorder_level)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [tenant.id, ing.name, ing.unit, costPerUnitPaisa, ing.reorderBase],
      );
      id = ins.rows[0].id;
    }
    ingByName.set(ing.name, { id, costPerUnitPaisa });

    const moved = await client.query(
      `SELECT count(*)::int AS n FROM stock_movements
        WHERE tenant_id = $1 AND branch_id = $2 AND ingredient_id = $3`,
      [tenant.id, branch.id, id],
    );
    if (moved.rows[0].n === 0) {
      const value = Math.round(ing.openingBase * costPerUnitPaisa);
      await client.query(
        `INSERT INTO stock_movements
           (tenant_id, branch_id, ingredient_id, kind, qty_delta,
            unit_cost_paisa, value_paisa, note, created_by)
         VALUES ($1, $2, $3, 'purchase', $4, $5, $6, $7, $8)`,
        [tenant.id, branch.id, id, ing.openingBase, costPerUnitPaisa, value,
         "Opening stock (demo seed)", actorId],
      );
      openingValueTotal += value;
      console.log(`  + ${ing.name}: opening stock ${ing.openingBase} base units (${rs(value)})`);
    } else {
      console.log(`  = ${ing.name}: already has movements — opening stock skipped`);
    }
  }
  console.log(`  Opening stock value (this run): ${rs(openingValueTotal)}`);

  // --- Recipes ----------------------------------------------------------
  async function upsertRecipe(itemId, variantId, lines) {
    const found = await client.query(
      variantId
        ? "SELECT id FROM recipes WHERE tenant_id = $1 AND menu_item_id = $2 AND variant_id = $3"
        : "SELECT id FROM recipes WHERE tenant_id = $1 AND menu_item_id = $2 AND variant_id IS NULL",
      variantId ? [tenant.id, itemId, variantId] : [tenant.id, itemId],
    );
    let recipeId = found.rows[0]?.id;
    if (!recipeId) {
      const ins = await client.query(
        "INSERT INTO recipes (tenant_id, menu_item_id, variant_id) VALUES ($1, $2, $3) RETURNING id",
        [tenant.id, itemId, variantId],
      );
      recipeId = ins.rows[0].id;
    }
    await client.query("DELETE FROM recipe_lines WHERE recipe_id = $1", [recipeId]);
    let costPaisa = 0;
    for (const [ingName, qty] of lines) {
      const ing = ingByName.get(ingName);
      if (!ing) throw new Error(`recipe references unknown ingredient "${ingName}"`);
      await client.query(
        `INSERT INTO recipe_lines (tenant_id, recipe_id, ingredient_id, qty_per_unit)
         VALUES ($1, $2, $3, $4)`,
        [tenant.id, recipeId, ing.id, qty],
      );
      costPaisa += Math.round(qty * ing.costPerUnitPaisa);
    }
    return costPaisa;
  }

  for (const r of RECIPES) {
    const itemRes = await client.query(
      "SELECT id, price_paisa FROM menu_items WHERE tenant_id = $1 AND lower(name) = lower($2)",
      [tenant.id, r.item],
    );
    const item = itemRes.rows[0];
    if (!item) {
      console.log(`  ! menu item "${r.item}" not found in this tenant — recipe skipped`);
      continue;
    }
    const cost = await upsertRecipe(item.id, null, r.lines);
    const pct = item.price_paisa > 0 ? ((cost / item.price_paisa) * 100).toFixed(1) : "—";
    console.log(`  ✓ recipe: ${r.item} — costs ${rs(cost)} vs price ${rs(item.price_paisa)} → food cost ${pct}%`);
    for (const v of r.variants ?? []) {
      const varRes = await client.query(
        "SELECT id, price_paisa, price_delta_paisa FROM item_variants WHERE tenant_id = $1 AND item_id = $2 AND lower(name) = lower($3)",
        [tenant.id, item.id, v.name],
      );
      const variant = varRes.rows[0];
      if (!variant) {
        console.log(`    (variant "${v.name}" not present — override skipped)`);
        continue;
      }
      const vCost = await upsertRecipe(item.id, variant.id, v.lines);
      const vPrice = variant.price_paisa ?? item.price_paisa + variant.price_delta_paisa;
      const vPct = vPrice > 0 ? ((vCost / vPrice) * 100).toFixed(1) : "—";
      console.log(`  ✓ recipe: ${r.item} (${v.name}) — costs ${rs(vCost)} vs price ${rs(vPrice)} → food cost ${vPct}%`);
    }
  }

  // --- Coverage, computed exactly like GET /api/inventory/coverage -----
  const cov = await client.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM recipes r
               WHERE r.menu_item_id = mi.id AND r.variant_id IS NULL))::int AS mapped
       FROM menu_items mi
      WHERE mi.tenant_id = $1 AND mi.is_available = true`,
    [tenant.id],
  );
  const { total, mapped } = cov.rows[0];
  const pct = total === 0 ? 100 : Math.round((mapped / total) * 10000) / 100;
  console.log(`  Recipe coverage: ${mapped}/${total} active items = ${pct}%`);

  await client.query("COMMIT");
  console.log("Demo inventory seed complete.");
} catch (e) {
  await client.query("ROLLBACK").catch(() => {});
  console.error(`seed failed, rolled back: ${e.message}`);
  process.exit(1);
} finally {
  await client.end();
}
