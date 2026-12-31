// Phase B/D4 tests — karkhana recipes + production orders (spec §4,
// §7 Phase B/D4), plus the counter-catalog sellable gate and the
// karkhana → shop transfer through the EXISTING stock_transfers flow.
//
// The store modules run against a fake in-memory PoolClient here, in
// the D3 pattern (lib/retail-d3-transfers.test.ts): the fake answers
// the exact SQL the stores issue and mutates its tables like
// Postgres would, so create → start → complete runs through the REAL
// store functions end to end. Anything it cannot answer throws.
//
// Run: npm test (apps/app/package.json) — this file imports store
// modules, which need test-loader.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import type { PoolClient } from "pg";
import {
  cancelProductionOrder,
  completeProductionOrder,
  createProductionOrder,
  createRecipe,
  deleteRecipe,
  fetchProductionOrder,
  fetchRecipe,
  fetchRecipes,
  startProductionOrder,
  updateRecipe,
} from "./bakery-store.ts";
import { fetchCounterCatalog, createRetailSale } from "./retail-sale-store.ts";
import {
  createTransfer,
  dispatchTransfer,
  receiveTransfer,
} from "./retail-transfer-store.ts";
import { resolveBranchStockScope } from "./branch-stock.ts";
import { allFeaturesEnabled } from "./feature-keys.ts";
import {
  gateFeatureKey,
  applyBusinessTypeGate,
  isBakeryNavAllowed,
  navHiddenByBusinessType,
} from "./business-type.ts";
import { grossProfitEstimatePaisa } from "./retail-dashboard.ts";
import type { SessionClaims } from "./api.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAIN = "11111111-1111-4111-8111-111111111111"; // Main Branch
const KARKHANA = "22222222-2222-4222-8222-222222222222"; // godown "Karkhana"
const MAIN_STORE = "33333333-3333-4333-8333-333333333333"; // store "Main Store"
const OWNER = "44444444-4444-4444-8444-444444444444";
const SUPERVISOR = "55555555-5555-4555-8555-555555555555";
const KARIGAR = "66666666-6666-4666-8666-666666666666";
const KARIGAR2 = "77777777-7777-4777-8777-777777777777";
const MAIDA = "88888888-8888-4888-8888-888888888888"; // raw, kg, cost 9000
const CHEENI = "99999999-9999-4999-8999-999999999999"; // raw, kg, cost 12000
const YEAST = "12121212-1212-4121-8121-212121212121"; // raw, kg, cost 50000
const GHEE = "13131313-1313-4131-8131-313131313131"; // raw, kg, cost 20000
const BREAD = "14141414-1414-4141-8141-414141414141"; // finished, shelf 3d
const RUSK = "15151515-1515-4151-8151-515151515151"; // finished, shelf 7d
const CUPCAKE = "23232323-2323-4232-8232-323232323232"; // finished, shelf NULL (tenant default)
const M1 = "16161616-1616-4161-8161-616161616161"; // Maida M-1, exp 2027-01-01, qty 12 @ 9000
const M2 = "17171717-1717-4171-8171-717171717171"; // Maida M-2, exp 2026-12-01, qty 5 @ 8000
const C1 = "18181818-1818-4181-8181-818181818181"; // Cheeni, qty 25 @ 12000
const Y1 = "19191919-1919-4191-8191-919191919191"; // Yeast, qty 2 @ 50000
const G1 = "20202020-2020-4202-8202-020202020202"; // Ghee, qty 10 @ MAIN STORE only
const BB1 = "21212121-2121-4212-8121-212121212121"; // Bread, qty 7 @ Karkhana
const BB2 = "22222222-2222-4222-8222-222222222223"; // Bread, qty 3 @ Main Store

type Row = Record<string, unknown>;

const num = (v: unknown): number =>
  typeof v === "string" ? Number(v) : (v as number);

function session(userId: string, role = "owner"): SessionClaims {
  return { userId, tenantId: TENANT, pinVerified: true, role };
}

/** In-memory Postgres stand-in for the D4 stores (+ the transfer
 *  store, the counter catalog and the sale prefix). Anything it
 *  cannot answer throws, so a store change that adds a query fails
 *  loudly here instead of silently passing. */
class FakeDb {
  businessType = "bakery";
  tenantSettings: Row | null = null;
  seq = 0;
  queries: string[] = [];
  branches: Row[] = [];
  users: Row[] = [];
  roles: Row[] = [];
  locations: Row[] = [];
  products: Row[] = [];
  batches: Row[] = [];
  units: Row[] = [];
  recipes: Row[] = [];
  recipeLines: Row[] = [];
  orders: Row[] = [];
  orderItems: Row[] = [];
  consumption: Row[] = [];
  adjustments: Row[] = [];
  transfers: Row[] = [];
  transferItems: Row[] = [];
  transferBatches: Row[] = [];
  auditLog: Row[] = [];

  stamp(): string {
    this.seq += 1;
    return new Date(Date.UTC(2026, 10, 9, 0, 0, this.seq)).toISOString();
  }

  nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  product(id: string): Row | undefined {
    return this.products.find((p) => p.id === id);
  }

  batch(id: string): Row | undefined {
    return this.batches.find((b) => b.id === id);
  }

  location(id: string): Row | undefined {
    return this.locations.find((l) => l.id === id);
  }

  /** FEFO order: earliest expiry first, NULL expiry last, then received_at. */
  fefo(rows: Row[]): Row[] {
    return [...rows].sort((a, b) => {
      const ea = (a.expiry_date as string | null) ?? null;
      const eb = (b.expiry_date as string | null) ?? null;
      if (ea === null && eb !== null) return 1;
      if (ea !== null && eb === null) return -1;
      if (ea !== null && eb !== null && ea !== eb) return ea < eb ? -1 : 1;
      if (a.received_at !== b.received_at)
        return (a.received_at as string) < (b.received_at as string) ? -1 : 1;
      return (a.id as string) < (b.id as string) ? -1 : 1;
    });
  }

  recipeHead(row: Row): Row {
    const p = this.product(row.finished_product_id as string)!;
    return {
      ...row,
      finished_product_name: p.name,
      shelf_life_days: p.shelf_life_days ?? null,
    };
  }

  orderHead(row: Row): Row {
    const recipe = this.recipes.find((r) => r.id === row.recipe_id)!;
    const p = this.product(recipe.finished_product_id as string)!;
    const user = this.users.find((u) => u.id === row.produced_by);
    return {
      ...row,
      recipe_name: recipe.name,
      yield_qty: recipe.yield_qty,
      yield_unit: recipe.yield_unit,
      finished_product_id: recipe.finished_product_id,
      finished_product_name: p.name,
      produced_by_name: (user?.full_name as string | null) ?? null,
    };
  }

  async query(sql: string, params: unknown[] = []) {
    this.queries.push(sql);
    const s = sql.replace(/\s+/g, " ");
    const rows: Row[] = [];
    const done = () => ({ rows, rowCount: rows.length });

    // Month closing (183): no closed months in this fake.
    if (s.includes("FROM retail_closed_months")) {
      return done();
    }
    // audit log
    if (s.includes("INSERT INTO audit_log")) {
      this.auditLog.push({
        tenant_id: params[0],
        actor_user_id: params[1],
        action: params[2],
        entity_type: params[3],
        entity_id: params[4],
        details: params[5],
      });
      return done();
    }
    // tenant lock / business type
    if (s.includes("SELECT id FROM tenants WHERE id = $1 FOR UPDATE")) {
      rows.push({ id: TENANT });
      return done();
    }
    if (s.includes("SELECT business_type FROM tenants WHERE id = $1")) {
      rows.push({ business_type: this.businessType });
      return done();
    }
    // branches
    if (s.includes("SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1")) {
      const sorted = [...this.branches].sort((a, b) =>
        (a.created_at as string) < (b.created_at as string) ? -1 : 1,
      );
      if (sorted[0]) rows.push({ id: sorted[0].id });
      return done();
    }
    if (s.includes("SELECT id FROM branches WHERE id = $1 AND is_active = true")) {
      const b = this.branches.find((x) => x.id === params[0] && x.is_active === true);
      if (b) rows.push({ id: b.id });
      return done();
    }
    // locations
    if (s.includes("SELECT id, branch_id FROM stock_locations WHERE tenant_id = $1")) {
      for (const l of this.locations) rows.push({ id: l.id, branch_id: l.branch_id });
      return done();
    }
    if (s.includes("SELECT id, name, kind, branch_id FROM stock_locations")) {
      for (const l of this.locations) {
        if (l.is_active === true) rows.push({ ...l });
      }
      return done();
    }
    if (s.includes("SELECT id FROM stock_locations WHERE id = $1 AND is_active = true")) {
      const l = this.locations.find((x) => x.id === params[0] && x.is_active === true);
      if (l) rows.push({ id: l.id });
      return done();
    }
    if (s.includes("SELECT branch_id FROM stock_locations WHERE id = $1 AND tenant_id = $2")) {
      const l = this.location(params[0] as string);
      if (l) rows.push({ branch_id: l.branch_id });
      return done();
    }
    // users
    if (s.includes("SELECT branch_id FROM users WHERE id = $1")) {
      const u = this.users.find((x) => x.id === params[0]);
      if (u) rows.push({ branch_id: u.branch_id ?? null });
      return done();
    }
    // (Dec 8, 2026 — Branch Switcher) The stores read the actor's
    // branch AND role in one query: owner/supervisor are head-office
    // (never branch-bound). Resolve the role through the fixture's
    // roles table, like the real LEFT JOIN would.
    if (s.includes("SELECT u.branch_id, lower(r.name) AS role_name")) {
      const u = this.users.find((x) => x.id === params[0]);
      if (u) {
        const role = this.roles.find((r) => r.id === u.role_id);
        rows.push({
          branch_id: u.branch_id ?? null,
          role_name: role ? (role.name as string).toLowerCase() : null,
        });
      }
      return done();
    }
    if (s.includes("SELECT id FROM users WHERE id = $1")) {
      const u = this.users.find((x) => x.id === params[0]);
      if (u) rows.push({ id: u.id });
      return done();
    }
    if (s.includes("FROM users u") && s.includes("JOIN user_credentials c")) {
      // verifySupervisorPassword: every active owner/supervisor
      // with an account password (PIN system removed Dec 31, 2026).
      for (const u of this.users) {
        const role = this.roles.find((r) => r.id === u.role_id);
        if (!role) continue;
        if (u.is_active !== true || !u.password_hash) continue;
        if (!["owner", "supervisor"].includes((role.name as string).toLowerCase())) continue;
        rows.push({
          id: u.id,
          full_name: u.full_name,
          role_name: role.name,
          password_hash: u.password_hash,
        });
      }
      return done();
    }
    // tenant settings (tier flag)
    if (s.includes("SELECT retail_tier_pricing_enabled FROM tenant_settings LIMIT 1")) {
      rows.push({ retail_tier_pricing_enabled: true });
      return done();
    }
    // (187, Candela completion T4; 188 T5; 190 T7) Counter
    // behaviour settings — defaults keep the sale path exactly
    // as before.
    if (s.includes("SELECT retail_cashier_price_edit_enabled, retail_negative_stock_mode, retail_auto_hold_on_new_enabled, retail_default_salesperson_id, retail_item_wise_salesperson_enabled, retail_separate_line_per_scan, retail_cashier_backdate_enabled FROM tenant_settings LIMIT 1")) {
      rows.push({
        retail_cashier_price_edit_enabled: true,
        retail_negative_stock_mode: "block",
        retail_auto_hold_on_new_enabled: false,
        retail_default_salesperson_id: null,
        retail_item_wise_salesperson_enabled: false,
        retail_separate_line_per_scan: false,
        retail_cashier_backdate_enabled: true,
      });
      return done();
    }
    // tenant settings (bakery shelf-life default — D6 fallback)
    if (s.includes("SELECT bakery_shelf_life_default_days FROM tenant_settings WHERE tenant_id = $1")) {
      if (this.tenantSettings) rows.push({ ...this.tenantSettings });
      return done();
    }
    // tenant settings (P1 true-cost karigar rate + overhead — 164).
    // The row always carries both fields (0 when unset) — presentRecipe
    // must never see an undefined rate, or the true cost goes NaN.
    if (s.includes("SELECT bakery_labour_rate_paisa_per_hour, bakery_overhead_percent")) {
      rows.push({
        bakery_labour_rate_paisa_per_hour:
          this.tenantSettings?.bakery_labour_rate_paisa_per_hour ?? 0,
        bakery_overhead_percent:
          this.tenantSettings?.bakery_overhead_percent ?? 0,
      });
      return done();
    }
    // products
    if (s.includes("FROM products WHERE is_active = true AND is_sellable = true ORDER BY name")) {
      for (const p of this.products) {
        if (p.is_active === true && p.is_sellable === true) rows.push({ ...p });
      }
      return done();
    }
    // (171, Candela C3) Alternate barcodes ride the counter catalog;
    // this seed has none, so the query answers with zero rows.
    if (s.includes("FROM product_barcodes ORDER BY created_at")) {
      return done();
    }
    if (s.includes("FROM products WHERE id = $1 AND is_active = true AND is_sellable = true")) {
      const p = this.product(params[0] as string);
      if (p && p.is_active === true && p.is_sellable === true) rows.push({ ...p });
      return done();
    }
    if (s.includes("SELECT cost_paisa FROM products WHERE id = $1")) {
      const p = this.product(params[0] as string);
      if (p) rows.push({ cost_paisa: p.cost_paisa });
      return done();
    }
    if (s.includes("SELECT id, name, shelf_life_days FROM products WHERE id = $1")) {
      const p = this.product(params[0] as string);
      if (p) rows.push({ id: p.id, name: p.name, shelf_life_days: p.shelf_life_days ?? null });
      return done();
    }
    if (s.includes("SELECT id, name, is_sellable, is_active, department_id FROM products WHERE id = $1")) {
      const p = this.product(params[0] as string);
      if (p) {
        rows.push({ id: p.id, name: p.name, is_sellable: p.is_sellable, is_active: p.is_active, department_id: p.department_id ?? null });
      }
      return done();
    }
    if (s.includes("SELECT id, name, is_sellable, is_active FROM products WHERE id = $1")) {
      const p = this.product(params[0] as string);
      if (p) {
        rows.push({ id: p.id, name: p.name, is_sellable: p.is_sellable, is_active: p.is_active });
      }
      return done();
    }
    if (s.includes("SELECT id, name FROM products WHERE id = $1")) {
      const p = this.product(params[0] as string);
      if (p) rows.push({ id: p.id, name: p.name });
      return done();
    }
    if (s.includes("UPDATE products SET cost_paisa = $1 WHERE id = $2")) {
      const p = this.product(params[1] as string);
      if (p) p.cost_paisa = params[0];
      return done();
    }
    if (s.includes("SELECT id, product_id, unit_name, factor_to_base")) {
      for (const u of this.units) rows.push({ ...u });
      return done();
    }
    if (s.includes("FROM retail_price_tiers ORDER BY min_qty")) {
      return done();
    }
    // stock_batches reads
    if (s.includes("FROM stock_batches WHERE 1=1")) {
      // Counter catalog stock sum (scoped: location ids array in $1).
      const ids = Array.isArray(params[0]) ? (params[0] as string[]) : [];
      const includeNull = s.includes("OR location_id IS NULL");
      const sums = new Map<string, number>();
      for (const b of this.batches) {
        const loc = (b.location_id as string | null) ?? null;
        if (loc !== null && !ids.includes(loc)) continue;
        if (loc === null && !includeNull) continue;
        sums.set(b.product_id as string, (sums.get(b.product_id as string) ?? 0) + num(b.qty_on_hand));
      }
      for (const [product_id, stock_qty] of sums) rows.push({ product_id, stock_qty });
      return done();
    }
    if (s.includes("SELECT cost_paisa FROM stock_batches")) {
      // FEFO cost: karkhana first (location_id = $2), then tenant-wide.
      const productId = params[0] as string;
      const locationId = params.length > 1 ? (params[1] as string) : null;
      let pool = this.batches.filter(
        (b) => b.product_id === productId && num(b.qty_on_hand) > 0,
      );
      if (locationId) pool = pool.filter((b) => b.location_id === locationId);
      const first = this.fefo(pool)[0];
      if (first) rows.push({ cost_paisa: first.cost_paisa });
      return done();
    }
    if (s.includes("COALESCE(SUM(qty_on_hand), 0) AS qty FROM stock_batches")) {
      const sum = this.batches
        .filter((b) => b.product_id === params[0] && b.location_id === params[1])
        .reduce((acc, b) => acc + num(b.qty_on_hand), 0);
      rows.push({ qty: sum });
      return done();
    }
    if (s.includes("FROM stock_batches WHERE product_id = $1 AND location_id = $2 AND qty_on_hand > 0")) {
      // Completion FEFO pool (FOR UPDATE).
      const pool = this.fefo(
        this.batches.filter(
          (b) =>
            b.product_id === params[0] &&
            b.location_id === params[1] &&
            num(b.qty_on_hand) > 0,
        ),
      );
      for (const b of pool) {
        rows.push({
          id: b.id,
          batch_no: b.batch_no,
          expiry_date: b.expiry_date ?? null,
          qty_on_hand: b.qty_on_hand,
          cost_paisa: b.cost_paisa,
        });
      }
      return done();
    }
    if (s.includes("location_id IS NOT DISTINCT FROM $2") && s.includes("FROM stock_batches")) {
      // Dispatch FEFO pool (transfer store).
      const pool = this.fefo(
        this.batches.filter(
          (b) =>
            b.product_id === params[0] &&
            num(b.qty_on_hand) > 0 &&
            ((b.location_id as string | null) ?? null) === (params[1] as string | null),
        ),
      );
      for (const b of pool) {
        rows.push({
          id: b.id,
          batch_no: b.batch_no,
          expiry_date: b.expiry_date ?? null,
          qty_on_hand: b.qty_on_hand,
          cost_paisa: b.cost_paisa,
          location_id: b.location_id,
          received_at: b.received_at,
        });
      }
      return done();
    }
    if (s.includes("SELECT id, batch_no, expiry_date::text AS expiry_date, location_id FROM stock_batches WHERE id = $1 AND product_id = $2")) {
      const b = this.batch(params[0] as string);
      if (b && b.product_id === params[1]) {
        rows.push({ id: b.id, batch_no: b.batch_no, expiry_date: b.expiry_date ?? null, location_id: b.location_id });
      }
      return done();
    }
    if (s.includes("SELECT batch_no, expiry_date::text AS expiry_date FROM stock_batches WHERE id = $1")) {
      const b = this.batch(params[0] as string);
      if (b) rows.push({ batch_no: b.batch_no, expiry_date: b.expiry_date ?? null });
      return done();
    }
    if (s.includes("FROM stock_batches WHERE product_id = $1 AND batch_no = $2")) {
      const found = this.batches.find(
        (b) =>
          b.product_id === params[0] &&
          b.batch_no === params[1] &&
          ((b.expiry_date as string | null) ?? null) === (params[2] as string | null) &&
          ((b.location_id as string | null) ?? null) === (params[3] as string | null),
      );
      // (DoE combined) The receive merge reads the pile's qty +
      // cost for the weighted average — return the whole row, like
      // production does, not just the id.
      if (found) rows.push({ id: found.id, qty_on_hand: found.qty_on_hand, cost_paisa: found.cost_paisa });
      return done();
    }
    if (s.includes("UPDATE stock_batches SET qty_on_hand = qty_on_hand - $2")) {
      const b = this.batch(params[0] as string);
      if (b) b.qty_on_hand = Math.round((num(b.qty_on_hand) - num(params[1])) * 1000) / 1000;
      return done();
    }
    if (s.includes("UPDATE stock_batches SET qty_on_hand = qty_on_hand + $1, cost_paisa = $2")) {
      const b = this.batch(params[2] as string);
      if (b) {
        b.qty_on_hand = Math.round((num(b.qty_on_hand) + num(params[0])) * 1000) / 1000;
        b.cost_paisa = params[1];
      }
      return done();
    }
    if (s.includes("INSERT INTO stock_batches")) {
      const id = this.nextId("batch");
      this.batches.push({
        id,
        tenant_id: params[0],
        product_id: params[1],
        batch_no: params[2],
        expiry_date: params[3] ?? null,
        qty_on_hand: params[4],
        cost_paisa: params[5],
        location_id: params[6] ?? null,
        received_at: this.stamp(),
        created_at: this.stamp(),
      });
      rows.push({ id });
      return done();
    }
    // recipes
    if (s.includes("FROM bakery_recipes r")) {
      if (s.includes("WHERE r.id = $1")) {
        const r = this.recipes.find((x) => x.id === params[0]);
        if (r) rows.push(this.recipeHead(r));
        return done();
      }
      let list = [...this.recipes];
      if (s.includes("r.is_active = true")) list = list.filter((r) => r.is_active === true);
      list.sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? 1 : -1));
      for (const r of list) rows.push(this.recipeHead(r));
      return done();
    }
    if (s.includes("FROM bakery_recipe_lines l")) {
      const lines = this.recipeLines
        .filter((l) => l.recipe_id === params[0])
        .map((l) => {
          const p = this.product(l.ingredient_product_id as string)!;
          return {
            ...l,
            ingredient_name: p.name,
            base_unit: p.base_unit,
          };
        });
      for (const l of lines) rows.push(l);
      return done();
    }
    if (s.includes("FROM bakery_recipes WHERE finished_product_id = $1 AND is_active = true AND id <> $2")) {
      const found = this.recipes.find(
        (r) => r.finished_product_id === params[0] && r.is_active === true && r.id !== params[1],
      );
      if (found) rows.push({ id: found.id });
      return done();
    }
    if (s.includes("FROM bakery_recipes WHERE finished_product_id = $1 AND is_active = true")) {
      const found = this.recipes.find(
        (r) => r.finished_product_id === params[0] && r.is_active === true,
      );
      if (found) rows.push({ id: found.id });
      return done();
    }
    if (s.includes("SELECT id, finished_product_id, yield_qty, yield_unit, is_active, department_id FROM bakery_recipes WHERE id = $1")) {
      const r = this.recipes.find((x) => x.id === params[0]);
      if (r) rows.push({ ...r });
      return done();
    }
    if (s.includes("SELECT id, finished_product_id, yield_qty FROM bakery_recipes WHERE id = $1")) {
      const r = this.recipes.find((x) => x.id === params[0]);
      if (r) rows.push({ ...r });
      return done();
    }
    if (s.includes("SELECT id, yield_qty, department_id FROM bakery_recipes WHERE id = $1")) {
      const r = this.recipes.find((x) => x.id === params[0]);
      if (r) rows.push({ id: r.id, yield_qty: r.yield_qty, department_id: r.department_id ?? null });
      return done();
    }
    if (s.includes("SELECT id, finished_product_id, is_active FROM bakery_recipes WHERE id = $1 FOR UPDATE")) {
      const r = this.recipes.find((x) => x.id === params[0]);
      if (r) rows.push({ ...r });
      return done();
    }
    if (s.includes("SELECT id FROM bakery_recipes WHERE id = $1 FOR UPDATE")) {
      const r = this.recipes.find((x) => x.id === params[0]);
      if (r) rows.push({ id: r.id });
      return done();
    }
    if (s.includes("INSERT INTO bakery_recipes")) {
      const id = this.nextId("recipe");
      this.recipes.push({
        id,
        tenant_id: params[0],
        finished_product_id: params[1],
        name: params[2],
        yield_qty: params[3],
        yield_unit: params[4],
        notes: params[5],
        is_active: params[6],
        labour_minutes: params[7] ?? 0,
        packaging_cost_paisa: params[8] ?? 0,
        department_id: params[9] ?? null,
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      rows.push({ id });
      return done();
    }
    if (s.includes("INSERT INTO bakery_recipe_lines")) {
      const id = this.nextId("line");
      this.recipeLines.push({
        id,
        tenant_id: params[0],
        recipe_id: params[1],
        ingredient_product_id: params[2],
        qty_per_yield: params[3],
        unit: params[4],
        is_optional: params[5],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      return done();
    }
    if (s.includes("UPDATE bakery_recipes SET")) {
      const r = this.recipes.find((x) => x.id === params[params.length - 1]);
      if (r) {
        const pairs = [...sql.matchAll(/(\w+) = \$(\d+)/g)];
        for (const [, col, idx] of pairs) {
          r[col] = params[Number(idx) - 1];
        }
        r.updated_at = this.stamp();
      }
      return done();
    }
    if (s.includes("DELETE FROM bakery_recipe_lines WHERE recipe_id = $1")) {
      this.recipeLines = this.recipeLines.filter((l) => l.recipe_id !== params[0]);
      return done();
    }
    if (s.includes("DELETE FROM bakery_recipes WHERE id = $1")) {
      this.recipes = this.recipes.filter((r) => r.id !== params[0]);
      return done();
    }
    // production orders
    if (s.includes("FROM bakery_production_orders o")) {
      if (s.includes("WHERE o.id = $1")) {
        const o = this.orders.find((x) => x.id === params[0]);
        if (o) rows.push(this.orderHead(o));
        return done();
      }
      let list = [...this.orders];
      if (s.includes("WHERE o.status = $1")) {
        list = list.filter((o) => o.status === params[0]);
      }
      list.sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? 1 : -1));
      for (const o of list) rows.push(this.orderHead(o));
      return done();
    }
    if (s.includes("FROM bakery_production_order_items")) {
      const items = this.orderItems.filter((i) => i.production_order_id === params[0]);
      for (const i of items) rows.push({ ...i });
      return done();
    }
    if (s.includes("FROM bakery_production_consumption c")) {
      const list = this.consumption.filter((c) => c.production_order_id === params[0]);
      for (const c of list) {
        const p = this.product(c.ingredient_product_id as string)!;
        const b = c.batch_id ? this.batch(c.batch_id as string) : undefined;
        rows.push({ ...c, ingredient_name: p.name, batch_no: b?.batch_no ?? null });
      }
      return done();
    }
    if (s.includes("SELECT id FROM bakery_production_orders WHERE recipe_id = $1 LIMIT 1")) {
      const o = this.orders.find((x) => x.recipe_id === params[0]);
      if (o) rows.push({ id: o.id });
      return done();
    }
    if (s.includes("substring(order_no FROM 5)") && s.includes("bakery_production_orders")) {
      let max = 0;
      for (const o of this.orders) {
        const m = /^PRD-(\d+)$/.exec(o.order_no as string);
        if (m) max = Math.max(max, Number(m[1]));
      }
      rows.push({ n: String(max + 1) });
      return done();
    }
    if (s.includes("INSERT INTO bakery_production_orders")) {
      const id = this.nextId("order");
      this.orders.push({
        id,
        tenant_id: params[0],
        order_no: params[1],
        recipe_id: params[2],
        planned_qty: params[3],
        planned_date: params[4],
        produced_by: params[5],
        department_id: params[6] ?? null,
        status: "draft",
        started_at: null,
        completed_at: null,
        actual_yield_qty: null,
        wastage_qty: 0,
        wastage_reason: null,
        approved_by: null,
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      rows.push({ id });
      return done();
    }
    if (s.includes("SELECT id, order_no, recipe_id, planned_qty, status, produced_by, department_id FROM bakery_production_orders WHERE id = $1 FOR UPDATE")) {
      const o = this.orders.find((x) => x.id === params[0]);
      if (o) rows.push({ ...o });
      return done();
    }
    if (s.includes("INSERT INTO bakery_production_order_items")) {
      const id = this.nextId("snap");
      this.orderItems.push({
        id,
        tenant_id: params[0],
        production_order_id: params[1],
        ingredient_product_id: params[2],
        ingredient_name: params[3],
        qty_per_yield: params[4],
        unit: params[5],
        is_optional: params[6],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      return done();
    }
    if (s.includes("INSERT INTO bakery_production_consumption")) {
      const id = this.nextId("cons");
      if (s.includes(",NULL,")) {
        // Optional line: (tenant, order, ingredient, qty, cost, true).
        this.consumption.push({
          id,
          tenant_id: params[0],
          production_order_id: params[1],
          ingredient_product_id: params[2],
          batch_id: null,
          qty: params[3],
          cost_paisa: params[4],
          is_optional: true,
          created_at: this.stamp(),
          updated_at: this.stamp(),
        });
      } else {
        this.consumption.push({
          id,
          tenant_id: params[0],
          production_order_id: params[1],
          ingredient_product_id: params[2],
          batch_id: params[3],
          qty: params[4],
          cost_paisa: params[5],
          is_optional: false,
          created_at: this.stamp(),
          updated_at: this.stamp(),
        });
      }
      return done();
    }
    if (s.includes("INSERT INTO retail_stock_adjustments")) {
      const id = this.nextId("adj");
      this.adjustments.push({
        id,
        tenant_id: params[0],
        product_id: params[1],
        batch_id: params[2],
        location_id: params[3],
        qty_delta: params[4],
        reason_code: "production_wastage",
        note: params[5],
        created_by: params[6],
        created_at: this.stamp(),
      });
      return done();
    }
    if (s.includes("UPDATE bakery_production_orders SET status = 'in_progress'")) {
      const o = this.orders.find((x) => x.id === params[1]);
      if (o) {
        o.status = "in_progress";
        o.started_at = this.stamp();
        o.approved_by = params[0];
        o.updated_at = this.stamp();
      }
      return done();
    }
    if (s.includes("UPDATE bakery_production_orders SET status = 'completed'")) {
      const o = this.orders.find((x) => x.id === params[4]);
      if (o) {
        o.status = "completed";
        o.completed_at = this.stamp();
        o.actual_yield_qty = params[0];
        o.wastage_qty = params[1];
        o.wastage_reason = params[2];
        o.approved_by = params[3];
        o.updated_at = this.stamp();
      }
      return done();
    }
    if (s.includes("UPDATE bakery_production_orders SET status = 'cancelled'")) {
      const o = this.orders.find((x) => x.id === params[0]);
      if (o) {
        o.status = "cancelled";
        o.updated_at = this.stamp();
      }
      return done();
    }
    // transfers (existing flow)
    if (s.includes("substring(transfer_no FROM 5)") && s.includes("stock_transfers")) {
      let max = 0;
      for (const t of this.transfers) {
        const m = /^TRF-(\d+)$/.exec(t.transfer_no as string);
        if (m) max = Math.max(max, Number(m[1]));
      }
      rows.push({ n: String(max + 1) });
      return done();
    }
    if (s.includes("INSERT INTO stock_transfers")) {
      const id = this.nextId("transfer");
      this.transfers.push({
        id,
        tenant_id: params[0],
        transfer_no: params[1],
        from_location_id: params[2],
        to_location_id: params[3],
        status: "draft",
        created_by: params[4],
        dispatched_by: null,
        dispatched_at: null,
        received_by: null,
        received_at: null,
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      rows.push({ id });
      return done();
    }
    if (s.includes("INSERT INTO stock_transfer_items")) {
      const id = this.nextId("titem");
      this.transferItems.push({
        id,
        tenant_id: params[0],
        transfer_id: params[1],
        product_id: params[2],
        batch_id: params[3],
        qty: params[4],
        batch_no: params[5],
        expiry_date: params[6],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      return done();
    }
    if (s.includes("INSERT INTO stock_transfer_batches")) {
      const id = this.nextId("tbatch");
      this.transferBatches.push({
        id,
        tenant_id: params[0],
        transfer_item_id: params[1],
        batch_id: params[2],
        qty: params[3],
        batch_no: params[4],
        expiry_date: params[5],
        cost_paisa: params[6],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      });
      return done();
    }
    if (s.includes("FROM stock_transfers t")) {
      const t = this.transfers.find((x) => x.id === params[0]);
      if (t) {
        const fl = t.from_location_id ? this.location(t.from_location_id as string) : undefined;
        const tl = t.to_location_id ? this.location(t.to_location_id as string) : undefined;
        rows.push({
          ...t,
          from_location_name: fl?.name ?? null,
          to_location_name: tl?.name ?? null,
          from_branch_id: fl?.branch_id ?? null,
          to_branch_id: tl?.branch_id ?? null,
        });
      }
      return done();
    }
    if (s.includes("FROM stock_transfer_items i") && s.includes("i.batch_no")) {
      // Detail items (batch_no snapshot in the SELECT list).
      const items = this.transferItems.filter((i) => i.transfer_id === params[0]);
      for (const i of items) {
        const p = this.product(i.product_id as string)!;
        rows.push({
          ...i,
          product_name: p.name,
          sku: p.sku ?? null,
          base_unit: p.base_unit,
        });
      }
      return done();
    }
    if (s.includes("FROM stock_transfer_items i LEFT JOIN products p ON p.id = i.product_id")) {
      // Dispatch items.
      const items = this.transferItems.filter((i) => i.transfer_id === params[0]);
      for (const i of items) {
        const p = this.product(i.product_id as string)!;
        rows.push({
          id: i.id,
          product_id: i.product_id,
          batch_id: i.batch_id,
          qty: i.qty,
          product_name: p.name,
        });
      }
      return done();
    }
    if (s.includes("FROM stock_transfer_batches ab") && s.includes("SELECT ab.id, ab.transfer_item_id")) {
      const allocs = this.transferBatches.filter((a) => {
        const item = this.transferItems.find((i) => i.id === a.transfer_item_id);
        return item?.transfer_id === params[0];
      });
      for (const a of allocs) rows.push({ ...a });
      return done();
    }
    if (s.includes("FROM stock_transfer_batches ab") && s.includes("i.product_id")) {
      const allocs = this.transferBatches.filter((a) => {
        const item = this.transferItems.find((i) => i.id === a.transfer_item_id);
        return item?.transfer_id === params[0];
      });
      for (const a of allocs) {
        const item = this.transferItems.find((i) => i.id === a.transfer_item_id)!;
        rows.push({
          batch_id: a.batch_id,
          qty: a.qty,
          batch_no: a.batch_no,
          expiry_date: a.expiry_date,
          cost_paisa: a.cost_paisa,
          product_id: item.product_id,
        });
      }
      return done();
    }
    if (s.includes("SELECT id, transfer_no, from_location_id, to_location_id, status FROM stock_transfers WHERE id = $1 FOR UPDATE")) {
      const t = this.transfers.find((x) => x.id === params[0]);
      if (t) rows.push({ ...t });
      return done();
    }
    if (s.includes("UPDATE stock_transfers SET status = 'in_transit'")) {
      const t = this.transfers.find((x) => x.id === params[1]);
      if (t) {
        t.status = "in_transit";
        t.dispatched_by = params[0];
        t.dispatched_at = this.stamp();
        t.updated_at = this.stamp();
      }
      return done();
    }
    if (s.includes("UPDATE stock_transfers SET status = 'received'")) {
      const t = this.transfers.find((x) => x.id === params[1]);
      if (t) {
        t.status = "received";
        t.received_by = params[0];
        t.received_at = this.stamp();
        t.updated_at = this.stamp();
      }
      return done();
    }
    if (s.includes("UPDATE stock_transfers SET status = 'cancelled'")) {
      const t = this.transfers.find((x) => x.id === params[0]);
      if (t) {
        t.status = "cancelled";
        t.updated_at = this.stamp();
      }
      return done();
    }
    throw new Error(`FakeDb cannot answer: ${sql.slice(0, 160)}`);
  }
}

function seedDb(): FakeDb {
  const db = new FakeDb();
  const pinHash = bcrypt.hashSync("1234", 4);
  db.branches = [
    { id: MAIN, tenant_id: TENANT, name: "Main Branch", code: "MAIN", is_active: true, created_at: db.stamp() },
  ];
  db.roles = [
    { id: "role-owner", name: "owner" },
    { id: "role-supervisor", name: "supervisor" },
    { id: "role-karigar", name: "karigar" },
  ];
  db.users = [
    { id: OWNER, full_name: "Owner", role_id: "role-owner", branch_id: null, is_active: true, password_hash: pinHash },
    { id: SUPERVISOR, full_name: "Supervisor", role_id: "role-supervisor", branch_id: null, is_active: true, password_hash: pinHash },
    { id: KARIGAR, full_name: "Karigar One", role_id: "role-karigar", branch_id: null, is_active: true, pin_hash: null },
    { id: KARIGAR2, full_name: "Karigar Two", role_id: "role-karigar", branch_id: null, is_active: true, pin_hash: null },
  ];
  db.locations = [
    { id: KARKHANA, tenant_id: TENANT, name: "Karkhana", kind: "godown", branch_id: MAIN, is_active: true },
    { id: MAIN_STORE, tenant_id: TENANT, name: "Main Store", kind: "store", branch_id: MAIN, is_active: true },
  ];
  db.products = [
    { id: MAIDA, name: "Maida", sku: "RM-MAIDA", base_unit: "kg", cost_paisa: 9000, retail_price_paisa: 0, wholesale_price_paisa: 0, is_sellable: false, is_active: true, department_id: null, category: "Raw Material" },
    { id: CHEENI, name: "Cheeni", sku: "RM-CHEENI", base_unit: "kg", cost_paisa: 12000, retail_price_paisa: 0, wholesale_price_paisa: 0, is_sellable: false, is_active: true, department_id: null, category: "Raw Material" },
    { id: YEAST, name: "Yeast", sku: "RM-YEAST", base_unit: "kg", cost_paisa: 50000, retail_price_paisa: 0, wholesale_price_paisa: 0, is_sellable: false, is_active: true, department_id: null, category: "Raw Material" },
    { id: GHEE, name: "Ghee", sku: "RM-GHEE", base_unit: "kg", cost_paisa: 20000, retail_price_paisa: 0, wholesale_price_paisa: 0, is_sellable: false, is_active: true, department_id: null, category: "Raw Material" },
    { id: BREAD, name: "Milk Bread", sku: "FG-BREAD", base_unit: "piece", cost_paisa: 8000, retail_price_paisa: 15000, wholesale_price_paisa: 14000, is_sellable: true, is_active: true, department_id: null, category: "Bread", shelf_life_days: 3 },
    { id: RUSK, name: "Rusk", sku: "FG-RUSK", base_unit: "piece", cost_paisa: 6000, retail_price_paisa: 12000, wholesale_price_paisa: 11000, is_sellable: true, is_active: true, department_id: null, category: "Bread", shelf_life_days: 7 },
    { id: CUPCAKE, name: "Cupcake", sku: "FG-CUPCAKE", base_unit: "piece", cost_paisa: 6000, retail_price_paisa: 18000, wholesale_price_paisa: 15000, is_sellable: true, is_active: true, department_id: null, category: "Cakes", shelf_life_days: null },
  ];
  const stamp = (n: number) => new Date(Date.UTC(2026, 10, 1, 0, 0, n)).toISOString();
  db.batches = [
    { id: M1, tenant_id: TENANT, product_id: MAIDA, batch_no: "M-1", expiry_date: "2027-01-01", qty_on_hand: 12, cost_paisa: 9000, location_id: KARKHANA, received_at: stamp(2) },
    { id: M2, tenant_id: TENANT, product_id: MAIDA, batch_no: "M-2", expiry_date: "2026-12-01", qty_on_hand: 5, cost_paisa: 8000, location_id: KARKHANA, received_at: stamp(1) },
    { id: C1, tenant_id: TENANT, product_id: CHEENI, batch_no: "C-1", expiry_date: null, qty_on_hand: 25, cost_paisa: 12000, location_id: KARKHANA, received_at: stamp(3) },
    { id: Y1, tenant_id: TENANT, product_id: YEAST, batch_no: "Y-1", expiry_date: null, qty_on_hand: 2, cost_paisa: 50000, location_id: KARKHANA, received_at: stamp(4) },
    { id: G1, tenant_id: TENANT, product_id: GHEE, batch_no: "G-1", expiry_date: null, qty_on_hand: 10, cost_paisa: 20000, location_id: MAIN_STORE, received_at: stamp(5) },
    { id: BB1, tenant_id: TENANT, product_id: BREAD, batch_no: "B-1", expiry_date: "2026-11-12", qty_on_hand: 7, cost_paisa: 8000, location_id: KARKHANA, received_at: stamp(6) },
    { id: BB2, tenant_id: TENANT, product_id: BREAD, batch_no: "B-1", expiry_date: "2026-11-12", qty_on_hand: 3, cost_paisa: 8000, location_id: MAIN_STORE, received_at: stamp(7) },
  ];
  return db;
}

function milkBreadRecipe() {
  return {
    name: "Milk Bread",
    finishedProductId: BREAD,
    yieldQty: 20,
    yieldUnit: "piece",
    notes: null,
    isActive: true,
    lines: [
      { ingredientProductId: MAIDA, qtyPerYield: 16, unit: "kg", isOptional: false },
      { ingredientProductId: CHEENI, qtyPerYield: 2, unit: "kg", isOptional: false },
      { ingredientProductId: YEAST, qtyPerYield: 0.4, unit: "kg", isOptional: true },
    ],
  };
}

// D6: the finished product has NO per-product shelf life (null) —
// the tenant default must apply at completion.
function cupcakeRecipe() {
  return {
    name: "Cupcake",
    finishedProductId: CUPCAKE,
    yieldQty: 10,
    yieldUnit: "piece",
    notes: null,
    isActive: true,
    lines: [
      { ingredientProductId: MAIDA, qtyPerYield: 5, unit: "kg", isOptional: false },
      { ingredientProductId: CHEENI, qtyPerYield: 1, unit: "kg", isOptional: false },
    ],
  };
}

async function makeCupcakeOrder(db: FakeDb) {
  const client = db as unknown as PoolClient;
  const created = await createRecipe(client, session(OWNER), cupcakeRecipe());
  if ("error" in created) throw new Error(`seed recipe failed: ${created.error}`);
  const order = await createProductionOrder(client, session(KARIGAR, "karigar"), {
    recipeId: created.value.id,
    plannedQty: 10,
    plannedDate: null,
    producedBy: KARIGAR,
  });
  if ("error" in order) throw new Error(`seed order failed: ${order.error}`);
  const started = await startProductionOrder(client, session(KARIGAR, "karigar"), order.value.id);
  if ("error" in started) throw new Error(`seed start failed: ${started.error}`);
  return order.value;
}

async function makeRecipeAndOrder(db: FakeDb) {
  const client = db as unknown as PoolClient;
  const created = await createRecipe(client, session(OWNER), milkBreadRecipe());
  if ("error" in created) throw new Error(`seed recipe failed: ${created.error}`);
  const order = await createProductionOrder(client, session(KARIGAR, "karigar"), {
    recipeId: created.value.id,
    plannedQty: 20,
    plannedDate: null,
    producedBy: KARIGAR,
  });
  if ("error" in order) throw new Error(`seed order failed: ${order.error}`);
  return { recipe: created.value, order: order.value };
}

function expectedExpiry(shelfLifeDays: number): string {
  const d = new Date();
  const exp = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + shelfLifeDays),
  );
  return exp.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

test("recipe create validates finished sellable + ingredients raw, and previews cost from FEFO", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;

  // A raw material cannot be the finished product.
  const rawAsFinished = await createRecipe(client, session(OWNER), {
    ...milkBreadRecipe(),
    finishedProductId: MAIDA,
  });
  assert.ok("error" in rawAsFinished);
  assert.equal(rawAsFinished.status, 400);
  assert.match(rawAsFinished.error, /raw material/);

  // A sellable product cannot be an ingredient.
  const sellableAsIngredient = await createRecipe(client, session(OWNER), {
    ...milkBreadRecipe(),
    lines: [{ ingredientProductId: BREAD, qtyPerYield: 1, unit: "piece", isOptional: false }],
  });
  assert.ok("error" in sellableAsIngredient);
  assert.equal(sellableAsIngredient.status, 400);
  assert.match(sellableAsIngredient.error, /sellable product/);

  // Cost preview: maida FEFO cost is the earliest-expiry batch (M-2
  // @ 8000, not M-1 @ 9000): 16x8000 + 2x12000 + 0.4x50000 = 172000.
  const created = await createRecipe(client, session(OWNER), milkBreadRecipe());
  assert.ok(!("error" in created));
  if ("error" in created) return;
  assert.equal(created.value.costPreview.totalCostPaisa, 172000);
  assert.equal(created.value.costPreview.perUnitCostPaisa, 8600);
  assert.equal(created.value.lines.length, 3);

  // One active recipe per finished product.
  const second = await createRecipe(client, session(OWNER), {
    ...milkBreadRecipe(),
    name: "Milk Bread v2",
  });
  assert.ok("error" in second);
  assert.equal(second.status, 409);
  assert.match(second.error, /already an active recipe/);

  // Deactivate, then a new active recipe is allowed.
  const deactivated = await updateRecipe(client, session(OWNER), created.value.id, { isActive: false });
  assert.ok(!("error" in deactivated));
  const v2 = await createRecipe(client, session(OWNER), {
    ...milkBreadRecipe(),
    name: "Milk Bread v2",
  });
  assert.ok(!("error" in v2));

  // A recipe with production orders cannot be deleted.
  const order = await createProductionOrder(client, session(KARIGAR, "karigar"), {
    recipeId: (v2 as { value: { id: string } }).value.id,
    plannedQty: 20,
    plannedDate: null,
    producedBy: KARIGAR,
  });
  assert.ok(!("error" in order));
  const deleted = await deleteRecipe(client, session(OWNER), (v2 as { value: { id: string } }).value.id);
  assert.ok("error" in deleted);
  assert.equal(deleted.status, 409);
});

test("fetchRecipes lists active recipes with their lines and cost preview", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const created = await createRecipe(client, session(OWNER), milkBreadRecipe());
  assert.ok(!("error" in created));
  const list = await fetchRecipes(client, TENANT);
  assert.equal(list.length, 1);
  assert.equal(list[0].finishedProductName, "Milk Bread");
  assert.equal(list[0].shelfLifeDays, 3);
  const detail = await fetchRecipe(client, TENANT, list[0].id);
  assert.ok(detail);
  assert.equal(detail?.lines[0].ingredientName, "Maida");
});

// ---------------------------------------------------------------------------
// The full production flow: 20 pcs from a recipe
// ---------------------------------------------------------------------------

test("produce 20 pcs: raw deducted FEFO-exact, finished batch qty/expiry/cost exact, sale COGS uses the production cost", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { recipe, order } = await makeRecipeAndOrder(db);
  assert.equal(order.orderNo, "PRD-1");
  assert.equal(order.status, "draft");

  // Start snapshots the lines and deducts nothing yet.
  const started = await startProductionOrder(client, session(KARIGAR, "karigar"), order.id);
  assert.ok(!("error" in started));
  if ("error" in started) return;
  assert.equal(started.value.status, "in_progress");
  assert.equal(started.value.snapshotItems.length, 3);
  assert.equal(db.batch(M2)?.qty_on_hand, 5);
  assert.equal(db.batch(M1)?.qty_on_hand, 12);
  assert.equal(db.batch(C1)?.qty_on_hand, 25);
  assert.equal(db.batch(Y1)?.qty_on_hand, 2);

  // Complete 20 pcs, no wastage.
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 20,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok(!("error" in completed));
  if ("error" in completed) return;
  assert.equal(completed.value.status, "completed");
  assert.equal(completed.value.actualYieldQty, 20);

  // FEFO-exact deduction: maida 16 = M-2 (5 @ 8000, earliest expiry)
  // + M-1 (11 @ 9000); cheeni 2 @ 12000; yeast (optional) untouched.
  assert.equal(db.batch(M2)?.qty_on_hand, 0);
  assert.equal(db.batch(M1)?.qty_on_hand, 1);
  assert.equal(db.batch(C1)?.qty_on_hand, 23);
  assert.equal(db.batch(Y1)?.qty_on_hand, 2);
  const maidaUsed = completed.value.consumption.filter((c) => c.ingredientName === "Maida");
  assert.equal(maidaUsed.length, 2);
  assert.deepEqual(
    maidaUsed.map((c) => [c.qty, c.costPaisa]).sort((a, b) => a[0] - b[0]),
    [[5, 8000], [11, 9000]],
  );
  const cheeniUsed = completed.value.consumption.filter((c) => c.ingredientName === "Cheeni");
  assert.deepEqual(
    cheeniUsed.map((c) => [c.qty, c.costPaisa, c.batchId !== null]),
    [[2, 12000, true]],
  );
  const yeastUsed = completed.value.consumption.filter((c) => c.ingredientName === "Yeast");
  assert.equal(yeastUsed.length, 1);
  assert.equal(yeastUsed[0].batchId, null);
  assert.equal(yeastUsed[0].qty, 0.4);
  assert.equal(yeastUsed[0].isOptional, true);

  // Finished batch: 20 pcs at the Karkhana, batch PRD-1, expiry =
  // today + 3 days (Milk Bread shelf life), cost = total raw cost /
  // 20 = (5x8000 + 11x9000 + 2x12000 + 0.4x50000) / 20 = 183000/20.
  const finished = completed.value.finishedBatch!;
  assert.equal(finished.batchNo, "PRD-1");
  assert.equal(finished.qty, 20);
  assert.equal(finished.costPaisa, 9150);
  assert.equal(finished.expiryDate, expectedExpiry(3));
  assert.equal(finished.locationId, KARKHANA);
  const finishedRow = db.batches.find((b) => b.id === finished.id)!;
  assert.equal(finishedRow.qty_on_hand, 20);
  assert.equal(finishedRow.cost_paisa, 9150);
  // The finished product's standing cost is its production cost, so
  // the dashboard's profit estimate (which reads the catalog cost)
  // is exact for produced goods.
  assert.equal(db.product(BREAD)?.cost_paisa, 9150);

  // Sale COGS uses the production cost: 5 pcs sold at Rs 150 = Rs 750
  // revenue, COGS 5 x Rs 91.50 = Rs 457.50, profit Rs 292.50.
  assert.equal(
    grossProfitEstimatePaisa(75000, [{ base_qty: 5, cost_paisa: 9150 }]),
    29250,
  );
});

// D6: no per-product shelf life -> the tenant default applies.
test("no per-product shelf life: completion uses the tenant default (5 days)", async () => {
  const db = seedDb();
  db.tenantSettings = { bakery_shelf_life_default_days: 5 };
  const client = db as unknown as PoolClient;
  const order = await makeCupcakeOrder(db);
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 10,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok(!("error" in completed));
  if ("error" in completed) return;
  assert.equal(completed.value.status, "completed");
  assert.equal(completed.value.finishedBatch!.expiryDate, expectedExpiry(5));
  const finishedRow = db.batches.find((b) => b.id === completed.value.finishedBatch!.id)!;
  assert.equal(finishedRow.expiry_date, expectedExpiry(5));
});

// D6: no per-product shelf life and no settings row -> the built-in
// 7-day default applies (a batch must never come out with no expiry).
test("no per-product shelf life and no settings row: completion uses the built-in 7-day default", async () => {
  const db = seedDb();
  db.tenantSettings = null;
  const client = db as unknown as PoolClient;
  const order = await makeCupcakeOrder(db);
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 10,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok(!("error" in completed));
  if ("error" in completed) return;
  assert.equal(completed.value.finishedBatch!.expiryDate, expectedExpiry(7));
});

test("wastage is written out through the adjustment ledger and leaves exactly the actual yield on hand", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { order } = await makeRecipeAndOrder(db);
  const started = await startProductionOrder(client, session(KARIGAR, "karigar"), order.id);
  assert.ok(!("error" in started));
  // 18 good + 2 burnt = 20 baked, so raw scales to the full 20.
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 18,
    wastageQty: 2,
    wastageReason: "Two loaves burnt",
    approvalPassword: null,
  });
  assert.ok(!("error" in completed));
  if ("error" in completed) return;
  // Unit cost absorbs the wastage: 183000 / 18 = 10167.
  assert.equal(completed.value.finishedBatch!.costPaisa, 10167);
  assert.equal(completed.value.finishedBatch!.qty, 18);
  const finishedRow = db.batches.find((b) => b.id === completed.value.finishedBatch!.id)!;
  assert.equal(finishedRow.qty_on_hand, 18);
  assert.equal(db.adjustments.length, 1);
  assert.equal(db.adjustments[0].reason_code, "production_wastage");
  assert.equal(db.adjustments[0].qty_delta, -2);
  assert.equal(db.adjustments[0].note, "Two loaves burnt");
  assert.equal(db.adjustments[0].product_id, BREAD);
  // Raw still scaled to 20 baked: maida M-2 0, M-1 1.
  assert.equal(db.batch(M2)?.qty_on_hand, 0);
  assert.equal(db.batch(M1)?.qty_on_hand, 1);
});

// ---------------------------------------------------------------------------
// RAW_SHORT, password overrides, over-yield
// ---------------------------------------------------------------------------

test("short raw stock refuses 400 RAW_SHORT naming the ingredient, and start deducts nothing", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  // Ghee lives only at the Main Store — the karkhana has none.
  const recipe = await createRecipe(client, session(OWNER), {
    name: "Ghee Cake",
    finishedProductId: RUSK,
    yieldQty: 10,
    yieldUnit: "piece",
    notes: null,
    isActive: true,
    lines: [{ ingredientProductId: GHEE, qtyPerYield: 5, unit: "kg", isOptional: false }],
  });
  assert.ok(!("error" in recipe));
  if ("error" in recipe) return;
  const order = await createProductionOrder(client, session(KARIGAR, "karigar"), {
    recipeId: recipe.value.id,
    plannedQty: 10,
    plannedDate: null,
    producedBy: KARIGAR,
  });
  assert.ok(!("error" in order));
  if ("error" in order) return;
  const refused = await startProductionOrder(client, session(KARIGAR, "karigar"), order.value.id);
  assert.ok("error" in refused);
  assert.equal(refused.status, 400);
  assert.equal(refused.code, "RAW_SHORT");
  assert.match(refused.error, /Ghee/);
  assert.match(refused.error, /available 0/);
  assert.doesNotMatch(refused.error, /RAW_SHORT/);
  const still = await fetchProductionOrder(client, order.value.id);
  assert.equal(still?.status, "draft");
  assert.equal(still?.snapshotItems.length, 0);

  // A supervisor password overrides the start (the shortfall must be
  // covered by a GRN before completion).
  const started = await startProductionOrder(client, session(KARIGAR, "karigar"), order.value.id, {
    approvalPassword: "1234",
  });
  assert.ok(!("error" in started));
  if ("error" in started) return;
  assert.equal(started.value.status, "in_progress");

  // Completion never overrides a shortfall — the order stays in progress.
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.value.id, {
    actualYieldQty: 10,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: "1234",
  });
  assert.ok("error" in completed);
  assert.equal(completed.status, 400);
  assert.equal(completed.code, "RAW_SHORT");
  const stuck = await fetchProductionOrder(client, order.value.id);
  assert.equal(stuck?.status, "in_progress");
});

test("short maida names Maida with the exact available quantity", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { recipe } = await makeRecipeAndOrder(db);
  void recipe;
  const order = await createProductionOrder(client, session(KARIGAR, "karigar"), {
    recipeId: (await fetchRecipes(client, TENANT))[0].id,
    plannedQty: 40,
    plannedDate: null,
    producedBy: KARIGAR,
  });
  assert.ok(!("error" in order));
  if ("error" in order) return;
  const refused = await startProductionOrder(client, session(KARIGAR, "karigar"), order.value.id);
  assert.ok("error" in refused);
  assert.equal(refused.code, "RAW_SHORT");
  assert.match(refused.error, /Maida/);
  assert.match(refused.error, /available 17/);
  assert.match(refused.error, /required 32/);
});

test("over-yield needs a supervisor password for a karigar, never for owner/supervisor", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { order } = await makeRecipeAndOrder(db);
  await startProductionOrder(client, session(KARIGAR, "karigar"), order.id);
  // 22 > planned 20, karigar, no password → refused.
  const refused = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 22,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok("error" in refused);
  assert.equal(refused.status, 409);
  assert.match(refused.error, /supervisor password/);
  // Wrong password → refused.
  const wrongPin = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 22,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: "9999",
  });
  assert.ok("error" in wrongPin);
  assert.equal(wrongPin.status, 409);
  // Right password → completes (raw scales to 22: maida 17.6 — M-2 5 + M-1 12 = 17, short!).
  // Maida on hand is 17, so 22 pcs needs 17.6 kg — completion refuses RAW_SHORT first.
  const shortPin = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 22,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: "1234",
  });
  assert.ok("error" in shortPin);
  assert.equal(shortPin.code, "RAW_SHORT");
  // Owner completes the same order at 21 pcs (maida 16.8 — still
  // short: 17 on hand covers 16.8) with no password at all.
  const done = await completeProductionOrder(client, session(OWNER), order.id, {
    actualYieldQty: 21,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok(!("error" in done));
  if ("error" in done) return;
  assert.equal(done.value.actualYieldQty, 21);
});

// ---------------------------------------------------------------------------
// Completed orders never change; recipes never rewrite a started order
// ---------------------------------------------------------------------------

test("a completed order refuses start, complete and cancel — it is never edited", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { order } = await makeRecipeAndOrder(db);
  await startProductionOrder(client, session(KARIGAR, "karigar"), order.id);
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 20,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok(!("error" in completed));
  for (const [fn, label] of [
    [() => startProductionOrder(client, session(OWNER), order.id), "start"],
    [
      () =>
        completeProductionOrder(client, session(OWNER), order.id, {
          actualYieldQty: 20,
          wastageQty: 0,
          wastageReason: null,
          approvalPassword: null,
        }),
      "complete",
    ],
    [() => cancelProductionOrder(client, session(OWNER), order.id), "cancel"],
  ] as const) {
    const out = await fn();
    assert.ok("error" in out, label);
    assert.equal(out.status, 409, label);
    assert.match(out.error, /already completed and can never be changed/, label);
  }
  const still = await fetchProductionOrder(client, order.id);
  assert.equal(still?.status, "completed");
  assert.equal(still?.actualYieldQty, 20);
});

test("a cancelled draft returns nothing, and a cancelled order stays cancelled", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { order } = await makeRecipeAndOrder(db);
  const cancelled = await cancelProductionOrder(client, session(OWNER), order.id);
  assert.ok(!("error" in cancelled));
  assert.equal(db.batch(M2)?.qty_on_hand, 5);
  assert.equal(db.batch(M1)?.qty_on_hand, 12);
  const again = await cancelProductionOrder(client, session(OWNER), order.id);
  assert.ok("error" in again);
  assert.equal(again.status, 409);
});

test("changing a recipe after start does not rewrite the started order's snapshot", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { recipe, order } = await makeRecipeAndOrder(db);
  await startProductionOrder(client, session(KARIGAR, "karigar"), order.id);
  // The recipe changes under the started order: maida 16 → 10, cheeni 2 → 5.
  const updated = await updateRecipe(client, session(OWNER), recipe.id, {
    lines: [
      { ingredientProductId: MAIDA, qtyPerYield: 10, unit: "kg", isOptional: false },
      { ingredientProductId: CHEENI, qtyPerYield: 5, unit: "kg", isOptional: false },
      { ingredientProductId: YEAST, qtyPerYield: 0.4, unit: "kg", isOptional: true },
    ],
  });
  assert.ok(!("error" in updated));
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 20,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok(!("error" in completed));
  if ("error" in completed) return;
  // Completion consumed the SNAPSHOT (maida 16, cheeni 2), not the new recipe.
  const maidaUsed = completed.value.consumption
    .filter((c) => c.ingredientName === "Maida")
    .reduce((s, c) => s + c.qty, 0);
  const cheeniUsed = completed.value.consumption
    .filter((c) => c.ingredientName === "Cheeni")
    .reduce((s, c) => s + c.qty, 0);
  assert.equal(maidaUsed, 16);
  assert.equal(cheeniUsed, 2);
  assert.equal(db.batch(M1)?.qty_on_hand, 1);
  assert.equal(db.batch(C1)?.qty_on_hand, 23);
});

// ---------------------------------------------------------------------------
// Karigar own-order rule
// ---------------------------------------------------------------------------

test("a karigar works only on their own orders; owner/supervisor work any order", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { order } = await makeRecipeAndOrder(db);
  const refused = await startProductionOrder(client, session(KARIGAR2, "karigar"), order.id);
  assert.ok("error" in refused);
  assert.equal(refused.status, 403);
  assert.match(refused.error, /only work on their own/);
  const started = await startProductionOrder(client, session(OWNER), order.id);
  assert.ok(!("error" in started));
  const refusedComplete = await completeProductionOrder(
    client,
    session(KARIGAR2, "karigar"),
    order.id,
    { actualYieldQty: 20, wastageQty: 0, wastageReason: null, approvalPassword: null },
  );
  assert.ok("error" in refusedComplete);
  assert.equal(refusedComplete.status, 403);
});

// ---------------------------------------------------------------------------
// Counter catalog + sale refusal for raw materials
// ---------------------------------------------------------------------------

test("raw materials never appear in the counter catalog and cannot be sold", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const scope = await resolveBranchStockScope(client, TENANT, MAIN);
  assert.equal(scope.scoped, true);
  const catalog = await fetchCounterCatalog(client, scope);
  const names = catalog.map((p) => p.name as string);
  assert.ok(names.includes("Milk Bread"));
  assert.ok(names.includes("Rusk"));
  for (const raw of ["Maida", "Cheeni", "Yeast", "Ghee"]) {
    assert.ok(!names.includes(raw), raw);
  }
  // The filter is in the SQL itself, for every retail-family type.
  const catalogSql = db.queries.find((q) => q.includes("FROM products WHERE is_active = true AND is_sellable = true"));
  assert.ok(catalogSql, "catalog query must filter is_sellable = true");
  // Branch-scoped stock: Bread has 7 at the Karkhana + 3 at the Main
  // Store (both Main Branch) = 10 visible at this counter.
  const bread = catalog.find((p) => p.name === "Milk Bread")!;
  assert.equal(bread.stock_qty, 10);

  // A bill naming a raw material is refused at the sale's line check.
  const refused = await createRetailSale(client, TENANT, OWNER, {
    items: [{ productId: MAIDA, unitId: null, qty: 1 }],
    paymentMethod: "cash",
    givenPaisa: null,
    discountPaisa: 0,
    customerId: null,
    branchId: MAIN,
    counterNo: 1,
    rateType: "retail",
    rateTypeExplicit: true,
    approvalPassword: null,
    loyaltyRedeemPoints: null,
    clientRef: null,
  });
  assert.ok("error" in refused);
  assert.equal(refused.status, 400);
  assert.match(refused.error, /not found or is inactive/);
  assert.equal(db.queries.filter((q) => q.includes("INSERT INTO retail_sales")).length, 0);
});

// ---------------------------------------------------------------------------
// Karkhana → shop transfer through the existing flow
// ---------------------------------------------------------------------------

test("karkhana to shop transfer moves the finished batch through the existing flow", async () => {
  const db = seedDb();
  const client = db as unknown as PoolClient;
  const { order } = await makeRecipeAndOrder(db);
  await startProductionOrder(client, session(KARIGAR, "karigar"), order.id);
  const completed = await completeProductionOrder(client, session(KARIGAR, "karigar"), order.id, {
    actualYieldQty: 20,
    wastageQty: 0,
    wastageReason: null,
    approvalPassword: null,
  });
  assert.ok(!("error" in completed));
  if ("error" in completed) return;
  const finishedId = completed.value.finishedBatch!.id;
  assert.equal(db.batch(finishedId)?.location_id, KARKHANA);
  assert.equal(db.batch(finishedId)?.qty_on_hand, 20);

  const created = await createTransfer(client, session(OWNER), {
    from_location_id: KARKHANA,
    to_location_id: MAIN_STORE,
    items: [{ product_id: BREAD, batch_id: finishedId, qty: 20 }],
  });
  assert.ok(!("error" in created));
  if ("error" in created) return;
  assert.equal(created.value.transfer_no, "TRF-1");
  assert.equal(created.value.status, "draft");
  // A draft moves no stock.
  assert.equal(db.batch(finishedId)?.qty_on_hand, 20);

  const dispatched = await dispatchTransfer(client, session(OWNER), created.value.id);
  assert.ok(!("error" in dispatched));
  if ("error" in dispatched) return;
  assert.equal(dispatched.value.status, "in_transit");
  assert.equal(db.batch(finishedId)?.qty_on_hand, 0);

  const received = await receiveTransfer(client, session(OWNER), created.value.id);
  assert.ok(!("error" in received));
  if ("error" in received) return;
  assert.equal(received.value.status, "received");
  const shopBatch = db.batches.find(
    (b) => b.product_id === BREAD && b.location_id === MAIN_STORE && b.batch_no === "PRD-1",
  )!;
  assert.equal(shopBatch.qty_on_hand, 20);
  assert.equal(shopBatch.expiry_date, expectedExpiry(3));
  assert.equal(shopBatch.cost_paisa, 9150);
  assert.equal(db.batch(finishedId)?.qty_on_hand, 0);
  // No transfer ever touches retail_sales.
  assert.equal(db.queries.filter((q) => q.includes("retail_sales")).length, 0);
});

// ---------------------------------------------------------------------------
// Non-bakery tenants are refused the karkhana (gate level — the routes
// call requireBakeryTenant + requireFeature("bakery_karkhana"), which
// read exactly these gate functions; live route checks are D6)
// ---------------------------------------------------------------------------

test("non-bakery tenants get the karkhana key forced OFF and the bakery pages hidden", () => {
  for (const type of ["department_store", "retail", "restaurant", "desi_restaurant"] as const) {
    assert.equal(gateFeatureKey("bakery_karkhana", true, type), false, type);
    assert.equal(gateFeatureKey("bakery_advance_orders", true, type), false, type);
    assert.equal(applyBusinessTypeGate(allFeaturesEnabled(), type).bakery_karkhana, false, type);
  }
  // navHiddenByBusinessType hides only for the retail family, by
  // design — restaurant/desi hide bakery entries via NAV_RETAIL_ONLY
  // + the feature gates in the shell, not via this function.
  for (const type of ["department_store", "retail"] as const) {
    assert.equal(navHiddenByBusinessType("/bakery/production", type), true, type);
    assert.equal(navHiddenByBusinessType("/bakery/recipes", type), true, type);
  }
  assert.equal(gateFeatureKey("bakery_karkhana", true, "bakery"), true);
  assert.equal(applyBusinessTypeGate(allFeaturesEnabled(), "bakery").bakery_karkhana, true);
  assert.equal(navHiddenByBusinessType("/bakery/production", "bakery"), false);
  assert.equal(isBakeryNavAllowed("/bakery/production"), true);
  assert.equal(isBakeryNavAllowed("/bakery/recipes"), true);
});

