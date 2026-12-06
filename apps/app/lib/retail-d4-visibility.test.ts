// Phase B/D4.5 tests — karkhana visibility layer (spec §4):
// the Karkhana dashboard, the raw-materials view and the production
// report. Read/visibility only — no D4 engine behaviour is
// re-tested here (recipes, production flow, FEFO, RAW_SHORT,
// wastage, transfers all live in lib/retail-d4-bakery.test.ts).
//
// The store functions run against a small fake PoolClient that
// answers ONLY the SQL the visibility store issues (threshold,
// karkhana location, order heads, raw materials + batches,
// consumption). Anything it cannot answer throws, so a store
// change that adds a query fails loudly here.
//
// Fixture numbers (all exact, all tied to the rows below):
//   threshold 10 (not the default 5 — proves the tenant setting
//   is honoured): Maida on hand 8 -> LOW, Cheeni 25 -> OK.
//   Today 2026-11-09: completed PRD-3 (Bread 20, wastage 2) +
//   PRD-4 (Rusk 10, wastage 0) -> produced 30, wastage 2.
//   Report 2026-11-01..2026-11-09: PRD-3 + PRD-4 + PRD-5 (Bread 15,
//   wastage 1, 2026-11-08) -> 3 orders, output 45, wastage 3;
//   consumption Maida 36 @ mixed cost = 296000, Cheeni 2 = 24000,
//   optional Ghee 0.5 = 10000 -> total 330000 paisa.
//   PRD-6 (2026-10-15) and the cancelled PRD-8's consumption are
//   outside the period / not completed and must never count.
//
// Run: npm test (apps/app/package.json) — this file imports store
// modules, which need test-loader.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  KARKHANA_READ_ROLES,
  buildProductionReport,
  inProgressForRole,
  isRawLowStock,
  parseReportPeriod,
  summarizeTodayOutput,
  summarizeWastage,
  type KarkhanaConsumptionRow,
  type KarkhanaOrderHead,
} from "./bakery-karkhana.ts";
import {
  fetchKarkhanaDashboard,
  fetchProductionReport,
  fetchRawMaterials,
} from "./bakery-karkhana-store.ts";
import {
  gateFeatureKey,
  isBakeryNavAllowed,
  isDepartmentNavAllowed,
  navHiddenByBusinessType,
} from "./business-type.ts";
import { navAllowedForRole } from "./staff-roles.ts";
import type { SessionClaims } from "./api.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAIN = "11111111-1111-4111-8111-111111111111";
const KARKHANA = "22222222-2222-4222-8222-222222222222";
const MAIN_STORE = "33333333-3333-4333-8333-333333333333";
const OWNER = "44444444-4444-4444-8444-444444444444";
const KARIGAR = "66666666-6666-4666-8666-666666666666";
const KARIGAR2 = "77777777-7777-4777-8777-777777777777";
const MAIDA = "88888888-8888-4888-8888-888888888888";
const CHEENI = "99999999-9999-4999-8999-999999999999";
const GHEE = "13131313-1313-4131-8131-313131313131";
const BREAD = "14141414-1414-4141-8141-414141414141";
const RUSK = "15151515-1515-4151-8151-515151515151";
const R_BREAD = "24242424-2424-4242-8242-424242424242";
const R_RUSK = "25252525-2525-4252-8252-525252525252";

type Row = Record<string, unknown>;

function session(userId: string, role = "owner"): SessionClaims {
  return { userId, tenantId: TENANT, pinVerified: true, role };
}

interface FixtureOrder extends KarkhanaOrderHead {
  createdAt: string;
}

function order(partial: Partial<FixtureOrder> & { id: string }): FixtureOrder {
  return {
    orderNo: partial.id,
    recipeId: R_BREAD,
    recipeName: "Milk Bread",
    finishedProductId: BREAD,
    finishedProductName: "Milk Bread",
    yieldUnit: "piece",
    plannedQty: 20,
    status: "draft",
    producedBy: KARIGAR,
    producedByName: "Karigar One",
    startedAt: null,
    completedAt: null,
    actualYieldQty: null,
    wastageQty: 0,
    wastageReason: null,
    createdAt: "2026-11-09T00:00:00.000Z",
    ...partial,
  };
}

// The fixture orders, in created order.
const ORDERS: FixtureOrder[] = [
  order({ id: "o1", orderNo: "PRD-1", status: "in_progress", startedAt: "2026-11-09T05:00:00.000Z", createdAt: "2026-11-09T04:00:00.000Z" }),
  order({ id: "o2", orderNo: "PRD-2", recipeId: R_RUSK, recipeName: "Rusk", finishedProductId: RUSK, finishedProductName: "Rusk", status: "in_progress", producedBy: KARIGAR2, producedByName: "Karigar Two", plannedQty: 10, startedAt: "2026-11-09T05:30:00.000Z", createdAt: "2026-11-09T04:30:00.000Z" }),
  order({ id: "o3", orderNo: "PRD-3", status: "completed", startedAt: "2026-11-09T05:00:00.000Z", completedAt: "2026-11-09T06:00:00.000Z", actualYieldQty: 20, wastageQty: 2, wastageReason: "Two loaves burnt", createdAt: "2026-11-09T05:00:00.000Z" }),
  order({ id: "o4", orderNo: "PRD-4", recipeId: R_RUSK, recipeName: "Rusk", finishedProductId: RUSK, finishedProductName: "Rusk", status: "completed", producedBy: KARIGAR2, producedByName: "Karigar Two", plannedQty: 10, startedAt: "2026-11-09T07:00:00.000Z", completedAt: "2026-11-09T08:00:00.000Z", actualYieldQty: 10, wastageQty: 0, createdAt: "2026-11-09T06:00:00.000Z" }),
  order({ id: "o5", orderNo: "PRD-5", status: "completed", startedAt: "2026-11-08T06:00:00.000Z", completedAt: "2026-11-08T07:00:00.000Z", actualYieldQty: 15, wastageQty: 1, wastageReason: "Stale", createdAt: "2026-11-08T06:00:00.000Z" }),
  order({ id: "o6", orderNo: "PRD-6", status: "completed", startedAt: "2026-10-15T06:00:00.000Z", completedAt: "2026-10-15T07:00:00.000Z", actualYieldQty: 5, wastageQty: 0, createdAt: "2026-10-15T06:00:00.000Z" }),
  order({ id: "o7", orderNo: "PRD-7", status: "draft", createdAt: "2026-11-09T09:00:00.000Z" }),
  order({ id: "o8", orderNo: "PRD-8", status: "cancelled", createdAt: "2026-11-09T03:00:00.000Z" }),
];

const CONSUMPTION: (KarkhanaConsumptionRow & { completedAt: string; status: string })[] = [
  { productionOrderId: "o3", ingredientProductId: MAIDA, ingredientName: "Maida", qty: 16, costPaisa: 8000, isOptional: false, completedAt: "2026-11-09T06:00:00.000Z", status: "completed" },
  { productionOrderId: "o3", ingredientProductId: CHEENI, ingredientName: "Cheeni", qty: 2, costPaisa: 12000, isOptional: false, completedAt: "2026-11-09T06:00:00.000Z", status: "completed" },
  { productionOrderId: "o3", ingredientProductId: GHEE, ingredientName: "Ghee", qty: 0.5, costPaisa: 20000, isOptional: true, completedAt: "2026-11-09T06:00:00.000Z", status: "completed" },
  { productionOrderId: "o4", ingredientProductId: MAIDA, ingredientName: "Maida", qty: 8, costPaisa: 9000, isOptional: false, completedAt: "2026-11-09T08:00:00.000Z", status: "completed" },
  { productionOrderId: "o5", ingredientProductId: MAIDA, ingredientName: "Maida", qty: 12, costPaisa: 8000, isOptional: false, completedAt: "2026-11-08T07:00:00.000Z", status: "completed" },
  { productionOrderId: "o6", ingredientProductId: MAIDA, ingredientName: "Maida", qty: 4, costPaisa: 8000, isOptional: false, completedAt: "2026-10-15T07:00:00.000Z", status: "completed" },
  { productionOrderId: "o8", ingredientProductId: MAIDA, ingredientName: "Maida", qty: 99, costPaisa: 8000, isOptional: false, completedAt: "2026-11-09T03:00:00.000Z", status: "cancelled" },
];

const PRODUCTS: Row[] = [
  { id: MAIDA, name: "Maida", base_unit: "kg", category: "Raw Material", shelf_life_days: null, cost_paisa: 9000, is_sellable: false },
  { id: CHEENI, name: "Cheeni", base_unit: "kg", category: "Raw Material", shelf_life_days: null, cost_paisa: 12000, is_sellable: false },
  { id: GHEE, name: "Ghee", base_unit: "kg", category: "Raw Material", shelf_life_days: null, cost_paisa: 20000, is_sellable: false },
  { id: BREAD, name: "Milk Bread", base_unit: "piece", category: "Bread", shelf_life_days: 3, cost_paisa: 9150, is_sellable: true },
];

const BATCHES: Row[] = [
  { id: "b-m2", product_id: MAIDA, batch_no: "M-2", expiry_date: "2026-12-01", qty_on_hand: 5, cost_paisa: 8000, location_id: KARKHANA, location_name: "Karkhana", received_at: "2026-11-01T00:00:00.000Z" },
  { id: "b-m1", product_id: MAIDA, batch_no: "M-1", expiry_date: "2027-01-01", qty_on_hand: 3, cost_paisa: 9000, location_id: KARKHANA, location_name: "Karkhana", received_at: "2026-11-02T00:00:00.000Z" },
  { id: "b-c1", product_id: CHEENI, batch_no: "C-1", expiry_date: null, qty_on_hand: 25, cost_paisa: 12000, location_id: MAIN_STORE, location_name: "Main Store", received_at: "2026-11-01T00:00:00.000Z" },
  { id: "b-bb1", product_id: BREAD, batch_no: "PRD-3", expiry_date: "2026-11-12", qty_on_hand: 20, cost_paisa: 9150, location_id: KARKHANA, location_name: "Karkhana", received_at: "2026-11-09T06:00:00.000Z" },
];

function headRow(o: FixtureOrder): Row {
  return {
    id: o.id,
    order_no: o.orderNo,
    recipe_id: o.recipeId,
    planned_qty: o.plannedQty,
    status: o.status,
    planned_date: null,
    produced_by: o.producedBy,
    started_at: o.startedAt,
    completed_at: o.completedAt,
    actual_yield_qty: o.actualYieldQty,
    wastage_qty: o.wastageQty,
    wastage_reason: o.wastageReason,
    created_at: o.createdAt,
    recipe_name: o.recipeName,
    yield_qty: 20,
    yield_unit: o.yieldUnit,
    finished_product_id: o.finishedProductId,
    finished_product_name: o.finishedProductName,
    produced_by_name: o.producedByName,
  };
}

class FakeDb {
  queries: string[] = [];
  async query(sql: string, params: unknown[] = []): Promise<{ rows: Row[]; rowCount: number }> {
    this.queries.push(sql);
    const rows = this.answer(sql, params);
    return { rows, rowCount: rows.length };
  }

  answer(sql: string, params: unknown[]): Row[] {
    if (sql.includes("retail_low_stock_threshold")) {
      return [{ retail_low_stock_threshold: 10 }];
    }
    if (sql.includes("FROM branches")) {
      return [{ id: MAIN }];
    }
    if (sql.includes("FROM stock_locations")) {
      return [
        { id: KARKHANA, name: "Karkhana", kind: "godown", branch_id: MAIN },
        { id: MAIN_STORE, name: "Main Store", kind: "store", branch_id: MAIN },
      ];
    }
    if (sql.includes("bakery_production_consumption")) {
      const [from, to] = params as [string, string];
      return CONSUMPTION.filter(
        (c) =>
          c.status === "completed" &&
          c.completedAt.slice(0, 10) >= from &&
          c.completedAt.slice(0, 10) <= to,
      ).map((c) => ({
        production_order_id: c.productionOrderId,
        ingredient_product_id: c.ingredientProductId,
        ingredient_name: c.ingredientName,
        qty: c.qty,
        cost_paisa: c.costPaisa,
        is_optional: c.isOptional,
      }));
    }
    if (sql.includes("is_sellable = false")) {
      const raws = PRODUCTS.filter((p) => p.is_sellable === false).sort((a, b) =>
        String(a.name).localeCompare(String(b.name)),
      );
      const out: Row[] = [];
      for (const p of raws) {
        const batches = BATCHES.filter((b) => b.product_id === p.id).sort((a, b) => {
          const ea = (a.expiry_date as string | null) ?? null;
          const eb = (b.expiry_date as string | null) ?? null;
          if (ea === null && eb === null) return 0;
          if (ea === null) return 1;
          if (eb === null) return -1;
          return ea.localeCompare(eb);
        });
        if (batches.length === 0) {
          out.push({
            product_id: p.id, product_name: p.name, base_unit: p.base_unit,
            category: p.category, shelf_life_days: p.shelf_life_days,
            cost_paisa: p.cost_paisa, batch_id: null, batch_no: null,
            expiry_date: null, qty_on_hand: null, batch_cost_paisa: null,
            location_id: null, location_name: null,
          });
        }
        for (const b of batches) {
          out.push({
            product_id: p.id, product_name: p.name, base_unit: p.base_unit,
            category: p.category, shelf_life_days: p.shelf_life_days,
            cost_paisa: p.cost_paisa, batch_id: b.id, batch_no: b.batch_no,
            expiry_date: b.expiry_date, qty_on_hand: b.qty_on_hand,
            batch_cost_paisa: b.cost_paisa, location_id: b.location_id,
            location_name: b.location_name,
          });
        }
      }
      return out;
    }
    if (sql.includes("completed_at::date >= $1::date")) {
      const [from, to] = params as [string, string];
      return ORDERS.filter(
        (o) =>
          o.status === "completed" &&
          o.completedAt !== null &&
          o.completedAt.slice(0, 10) >= from &&
          o.completedAt.slice(0, 10) <= to,
      )
        .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""))
        .map(headRow);
    }
    if (sql.includes("wastage_qty > 0")) {
      return ORDERS.filter((o) => o.status === "completed" && o.wastageQty > 0)
        .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""))
        .slice(0, 20)
        .map(headRow);
    }
    if (sql.includes("completed_at::date = $1::date")) {
      const [today] = params as [string];
      return ORDERS.filter(
        (o) => o.status === "completed" && o.completedAt !== null && o.completedAt.slice(0, 10) === today,
      )
        .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""))
        .map(headRow);
    }
    if (sql.includes("FROM bakery_production_orders o")) {
      const [status] = params as [string];
      return ORDERS.filter((o) => o.status === status)
        .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
        .map(headRow);
    }
    throw new Error(`FakeDb cannot answer: ${sql.slice(0, 120)}`);
  }
}

function db(): PoolClient {
  return new FakeDb() as unknown as PoolClient;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test("parseReportPeriod defaults to the last 30 days ending today", () => {
  assert.deepEqual(parseReportPeriod({}, "2026-11-09"), {
    from: "2026-10-11",
    to: "2026-11-09",
  });
  assert.deepEqual(
    parseReportPeriod({ from: "2026-11-01", to: "2026-11-09" }, "2026-11-09"),
    { from: "2026-11-01", to: "2026-11-09" },
  );
});

test("parseReportPeriod refuses a bad date and a from-after-to period", () => {
  assert.deepEqual(parseReportPeriod({ from: "2026-13-01", to: "2026-11-09" }, "2026-11-09"), {
    error: "Invalid from date: 2026-13-01",
  });
  assert.deepEqual(parseReportPeriod({ from: "2026-11-10", to: "2026-11-09" }, "2026-11-09"), {
    error: "From date must be on or before To date",
  });
});

test("summarizeTodayOutput counts good units only, per finished product", () => {
  const out = summarizeTodayOutput(ORDERS, "2026-11-09");
  assert.equal(out.totalProduced, 30);
  assert.equal(out.totalWastage, 2);
  assert.deepEqual(
    out.byProduct.map((r) => [r.finishedProductName, r.qty, r.orders]),
    [
      ["Milk Bread", 20, 1],
      ["Rusk", 10, 1],
    ],
  );
  // Another day sees only that day's completions.
  assert.equal(summarizeTodayOutput(ORDERS, "2026-11-08").totalProduced, 15);
  assert.equal(summarizeTodayOutput(ORDERS, "2026-10-15").totalProduced, 5);
});

test("summarizeWastage totals today and lists recent wastage most-recent first", () => {
  const w = summarizeWastage(ORDERS, "2026-11-09");
  assert.equal(w.todayQty, 2);
  assert.equal(w.todayOrders, 1);
  assert.deepEqual(
    w.recent.map((o) => o.orderNo),
    ["PRD-3", "PRD-5"],
  );
});

test("inProgressForRole: a karigar sees only their own in-progress orders", () => {
  const mine = inProgressForRole(ORDERS, "karigar", KARIGAR);
  assert.deepEqual(mine.map((o) => o.orderNo), ["PRD-1"]);
  assert.deepEqual(
    inProgressForRole(ORDERS, "owner", OWNER).map((o) => o.orderNo),
    ["PRD-1", "PRD-2"],
  );
  assert.deepEqual(
    inProgressForRole(ORDERS, "supervisor", OWNER).map((o) => o.orderNo),
    ["PRD-1", "PRD-2"],
  );
});

test("isRawLowStock uses the tenant threshold semantics (at-or-below is low)", () => {
  assert.equal(isRawLowStock(8, 10), true);
  assert.equal(isRawLowStock(10, 10), true);
  assert.equal(isRawLowStock(11, 10), false);
  assert.equal(isRawLowStock(5, 5), true);
  assert.equal(isRawLowStock(6, 5), false);
});

test("buildProductionReport ties per-recipe and per-ingredient rows to the totals", () => {
  const inPeriod = ORDERS.filter(
    (o) => o.status === "completed" && o.completedAt !== null && o.completedAt.slice(0, 10) >= "2026-11-01" && o.completedAt.slice(0, 10) <= "2026-11-09",
  );
  const consumption: KarkhanaConsumptionRow[] = CONSUMPTION.filter(
    (c) => c.status === "completed",
  ).map((c) => ({
    productionOrderId: c.productionOrderId,
    ingredientProductId: c.ingredientProductId,
    ingredientName: c.ingredientName,
    qty: c.qty,
    costPaisa: c.costPaisa,
    isOptional: c.isOptional,
  }));
  // One stray row for an order outside the period — the report must ignore it.
  consumption.push({
    productionOrderId: "o6",
    ingredientProductId: MAIDA,
    ingredientName: "Maida",
    qty: 4,
    costPaisa: 8000,
    isOptional: false,
  });
  const report = buildProductionReport(inPeriod, consumption);
  assert.equal(report.orders, 3);
  assert.equal(report.outputQty, 45);
  assert.equal(report.wastageQty, 3);
  assert.equal(report.consumptionCostPaisa, 330000);
  // Per-recipe rows sum to the totals.
  assert.equal(report.perRecipe.reduce((s, r) => s + r.outputQty, 0), report.outputQty);
  assert.equal(report.perRecipe.reduce((s, r) => s + r.wastageQty, 0), report.wastageQty);
  assert.equal(report.perRecipe.reduce((s, r) => s + r.orders, 0), report.orders);
  assert.deepEqual(
    report.perRecipe.map((r) => [r.recipeName, r.orders, r.outputQty, r.wastageQty]),
    [
      ["Milk Bread", 2, 35, 3],
      ["Rusk", 1, 10, 0],
    ],
  );
  // Consumption cost is qty x PER-UNIT cost (8000 x 16, not 8000 alone).
  assert.deepEqual(
    report.perIngredient.map((r) => [r.ingredientName, r.totalQty, r.totalCostPaisa, r.optionalQty, r.optionalCostPaisa]),
    [
      ["Cheeni", 2, 24000, 0, 0],
      ["Ghee", 0.5, 10000, 0.5, 10000],
      ["Maida", 36, 296000, 0, 0],
    ],
  );
  assert.equal(
    report.perIngredient.reduce((s, r) => s + r.totalCostPaisa, 0),
    report.consumptionCostPaisa,
  );
});

// ---------------------------------------------------------------------------
// Store: dashboard
// ---------------------------------------------------------------------------

test("dashboard stats tie to the underlying rows (owner)", async () => {
  const fake = db();
  const d = await fetchKarkhanaDashboard(fake, session(OWNER), "2026-11-09");
  // D6 regression: a LIMIT embedded in a WHERE fragment used to land
  // before ORDER BY ("... LIMIT 20 ORDER BY ..."), a Postgres 42601
  // the substring-matching mock could not see — the live dashboard
  // 500'd. Every issued query must keep LIMIT after ORDER BY.
  for (const q of fake.queries) {
    const u = q.toUpperCase();
    const limitAt = u.indexOf("LIMIT");
    const orderAt = u.indexOf("ORDER BY");
    assert.ok(
      limitAt === -1 || orderAt === -1 || limitAt > orderAt,
      `LIMIT before ORDER BY in: ${q}`,
    );
  }
  assert.equal(d.date, "2026-11-09");
  assert.equal(d.karkhanaLocation?.name, "Karkhana");
  assert.equal(d.threshold, 10);
  assert.equal(d.inProgressCount, 2);
  assert.deepEqual(d.inProgress.map((o) => o.orderNo), ["PRD-2", "PRD-1"]);
  assert.equal(d.todayOutput.totalProduced, 30);
  assert.equal(d.todayOutput.totalWastage, 2);
  assert.deepEqual(
    d.todayOutput.byProduct.map((r) => [r.finishedProductName, r.qty]),
    [
      ["Milk Bread", 20],
      ["Rusk", 10],
    ],
  );
  // Wastage is counted once even though PRD-3 is in both the
  // today query and the recent-wastage query.
  assert.equal(d.wastageTodayQty, 2);
  assert.equal(d.wastageTodayOrders, 1);
  assert.deepEqual(d.recentWastage.map((o) => o.orderNo), ["PRD-3", "PRD-5"]);
  assert.equal(d.lowStockCount, 2);
  assert.equal(d.rawMaterials.length, 3);
});

test("dashboard scopes the in-progress list to the karigar's own orders", async () => {
  const d = await fetchKarkhanaDashboard(db(), session(KARIGAR, "karigar"), "2026-11-09");
  assert.equal(d.inProgressCount, 1);
  assert.deepEqual(d.inProgress.map((o) => o.orderNo), ["PRD-1"]);
  // Karkhana-wide figures stay visible to the karigar.
  assert.equal(d.todayOutput.totalProduced, 30);
  assert.equal(d.lowStockCount, 2);
});

// D6: pg returns timestamptz columns as Date objects, not the ISO
// strings the mocks deliver — the dashboard 500'd on
// completedAt.slice before the presenters normalised them.
test("summaries tolerate pg Date objects in completedAt (live driver shape)", async () => {
  const heads = [
    order({
      id: "o-date-1",
      status: "completed",
      completedAt: new Date("2026-11-09T06:00:00.000Z") as unknown as string,
      actualYieldQty: 20,
      wastageQty: 2,
      wastageReason: "Burnt edges",
    }),
    order({
      id: "o-date-2",
      status: "completed",
      completedAt: new Date("2026-11-08T06:00:00.000Z") as unknown as string,
      actualYieldQty: 10,
      wastageQty: 1,
      wastageReason: "Burnt edges",
    }),
  ];
  const out = summarizeTodayOutput(heads, "2026-11-09");
  assert.equal(out.totalProduced, 20);
  assert.equal(out.totalWastage, 2);
  const w = summarizeWastage(heads, "2026-11-09");
  assert.equal(w.todayQty, 2);
  assert.equal(w.todayOrders, 1);
  assert.deepEqual(w.recent.map((o) => o.orderNo), ["o-date-1", "o-date-2"]);
});

// ---------------------------------------------------------------------------
// Store: raw materials
// ---------------------------------------------------------------------------

test("raw materials lists only is_sellable=false products with correct stock and FEFO batches", async () => {
  const { materials, threshold } = await fetchRawMaterials(db(), TENANT);
  assert.equal(threshold, 10);
  assert.deepEqual(
    materials.map((m) => m.name),
    ["Cheeni", "Ghee", "Maida"],
  );
  const maida = materials.find((m) => m.name === "Maida")!;
  assert.equal(maida.onHand, 8);
  assert.equal(maida.lowStock, true);
  // FEFO: earliest expiry first.
  assert.deepEqual(maida.batches.map((b) => b.batchNo), ["M-2", "M-1"]);
  assert.deepEqual(maida.batches.map((b) => [b.qtyOnHand, b.costPaisa, b.locationName]), [
    [5, 8000, "Karkhana"],
    [3, 9000, "Karkhana"],
  ]);
  const cheeni = materials.find((m) => m.name === "Cheeni")!;
  assert.equal(cheeni.onHand, 25);
  assert.equal(cheeni.lowStock, false);
  assert.equal(cheeni.batches[0].expiryDate, null);
  const ghee = materials.find((m) => m.name === "Ghee")!;
  assert.equal(ghee.onHand, 0);
  assert.equal(ghee.lowStock, true);
  assert.deepEqual(ghee.batches, []);
  // The sellable finished batch (Milk Bread PRD-3, qty 20) never appears.
  assert.equal(materials.some((m) => m.name === "Milk Bread"), false);
});

// ---------------------------------------------------------------------------
// Store: production report
// ---------------------------------------------------------------------------

test("production report period totals tie to the orders in that period", async () => {
  const { report } = await fetchProductionReport(db(), "2026-11-01", "2026-11-09");
  assert.equal(report.orders, 3);
  assert.equal(report.outputQty, 45);
  assert.equal(report.wastageQty, 3);
  assert.equal(report.consumptionCostPaisa, 330000);
  assert.deepEqual(
    report.perRecipe.map((r) => [r.recipeName, r.orders, r.outputQty, r.wastageQty]),
    [
      ["Milk Bread", 2, 35, 3],
      ["Rusk", 1, 10, 0],
    ],
  );
  assert.deepEqual(
    report.perIngredient.map((r) => [r.ingredientName, r.totalQty, r.totalCostPaisa]),
    [
      ["Cheeni", 2, 24000],
      ["Ghee", 0.5, 10000],
      ["Maida", 36, 296000],
    ],
  );
});

test("production report for a single day outside the main period sees only that day", async () => {
  const { report } = await fetchProductionReport(db(), "2026-10-15", "2026-10-15");
  assert.equal(report.orders, 1);
  assert.equal(report.outputQty, 5);
  assert.equal(report.wastageQty, 0);
  assert.equal(report.consumptionCostPaisa, 32000);
  assert.deepEqual(
    report.perIngredient.map((r) => [r.ingredientName, r.totalQty]),
    [["Maida", 4]],
  );
});

// ---------------------------------------------------------------------------
// Gates + nav: non-bakery tenants get nothing, karigar stays scoped
// ---------------------------------------------------------------------------

test("karkhana read roles are owner/supervisor/karigar only — never cashier, never finance", () => {
  assert.deepEqual([...KARKHANA_READ_ROLES], ["owner", "supervisor", "karigar"]);
  for (const role of ["cashier", "accountant", "purchaser", "salesman"]) {
    assert.equal((KARKHANA_READ_ROLES as readonly string[]).includes(role), false, role);
  }
});

test("non-bakery tenants get the karkhana pages hidden and the key forced OFF", () => {
  for (const href of ["/bakery/karkhana", "/bakery/raw-materials"]) {
    assert.equal(isBakeryNavAllowed(href), true, href);
    for (const type of ["retail", "department_store"] as const) {
      assert.equal(navHiddenByBusinessType(href, type), true, `${type} ${href}`);
      assert.equal(isDepartmentNavAllowed(href), false, href);
    }
    assert.equal(navHiddenByBusinessType(href, "bakery"), false, href);
  }
  // The API gate behind this is requireBakeryTenant (403
  // FEATURE_DISABLED for non-bakery) + the bakery_karkhana key,
  // which the business-type gate forces OFF for every other type
  // — the same gate the D4 tests pin for /bakery/production.
  for (const type of ["retail", "restaurant", "desi_restaurant", "department_store"] as const) {
    assert.equal(gateFeatureKey("bakery_karkhana", true, type), false, type);
  }
});

test("karigar nav allows the dashboard + raw materials and still refuses counter and finance", () => {
  assert.equal(navAllowedForRole("karigar", "/bakery/karkhana"), true);
  assert.equal(navAllowedForRole("karigar", "/bakery/raw-materials"), true);
  for (const href of ["/retail/counter", "/accounting", "/owner-dashboard", "/retail/prices"]) {
    assert.equal(navAllowedForRole("karigar", href), false, href);
  }
});
