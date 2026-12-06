// Karkhana visibility layer (Phase B/D4.5, spec §4) — PURE helpers for
// the Karkhana dashboard, the raw-materials view and the production
// reports. Read/visibility only: nothing here touches the D4 engine
// (recipes, production flow, FEFO, RAW_SHORT, wastage, transfers).
// Every figure the dashboard shows is an aggregation of real rows
// from bakery_production_orders / bakery_production_consumption /
// stock_batches / products — no mock data, no hardcoded numbers.
//
// Cost note (D4 store): bakery_production_consumption.cost_paisa is
// the PER-UNIT batch cost snapshot, not a line total — so a
// consumption line's cost is qty x cost_paisa, and the report's
// per-ingredient cost is SUM(qty x cost_paisa). Getting this wrong
// would understate consumption cost by the quantity factor.
import { isLowStock } from "./retail-stock.ts";

/** Who may read the karkhana visibility pages/APIs: owner and
 *  supervisor run the karkhana, the karigar works it. No distinct
 *  "manager" role exists in this codebase — supervisor IS the
 *  manager. Karigar sees the dashboard, raw materials and reports,
 *  plus their OWN production orders (the in-progress list is
 *  scoped to produced_by = self for karigar — see
 *  inProgressForRole); the APIs never widen karigar to finance,
 *  counter or price change. */
export const KARKHANA_READ_ROLES = ["owner", "supervisor", "karigar"] as const;

export type KarkhanaRole = (typeof KARKHANA_READ_ROLES)[number];

/** One production order, as the visibility views need it — the
 *  same head shape lib/bakery-store.ts presents (ORDER_HEAD_COLS),
 *  minus the snapshot/consumption detail. */
export interface KarkhanaOrderHead {
  id: string;
  orderNo: string;
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  yieldUnit: string;
  plannedQty: number;
  status: string;
  producedBy: string | null;
  producedByName: string | null;
  /** The department (section) this order is made in (169). */
  departmentId: string | null;
  departmentName: string | null;
  startedAt: string | null;
  completedAt: string | null;
  actualYieldQty: number | null;
  wastageQty: number;
  wastageReason: string | null;
}

/** One raw-material batch (FEFO order: earliest expiry first). */
export interface RawMaterialBatch {
  id: string | null;
  batchNo: string | null;
  expiryDate: string | null;
  qtyOnHand: number;
  costPaisa: number;
  locationId: string | null;
  locationName: string | null;
}

/** One raw material (a product with is_sellable = false) with its
 *  on-hand stock and FEFO batches. */
export interface RawMaterialRow {
  productId: string;
  name: string;
  baseUnit: string;
  category: string | null;
  shelfLifeDays: number | null;
  costPaisa: number;
  onHand: number;
  lowStock: boolean;
  batches: RawMaterialBatch[];
}

/** One consumption row as the report reads it — costPaisa is the
 *  per-unit batch cost snapshot (see the header note). */
export interface KarkhanaConsumptionRow {
  productionOrderId: string;
  ingredientProductId: string;
  ingredientName: string;
  qty: number;
  costPaisa: number;
  isOptional: boolean;
}

// ---------------------------------------------------------------------------
// Dates (YYYY-MM-DD, UTC — the same day string the dashboard API
// takes as ?date= and the report API as ?from=/&to=)
// ---------------------------------------------------------------------------

export function todayString(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

function isDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The report period: ?from=&to=, defaulting to the last 30 days
 *  ending today. A bad date or from-after-to is a plain error, never
 *  a silent fallback to a different period. */
export function parseReportPeriod(
  params: { from?: string | null; to?: string | null },
  today = todayString(),
): { from: string; to: string } | { error: string } {
  const from = params.from ?? addDays(today, -29);
  const to = params.to ?? today;
  if (!isDateString(from)) return { error: `Invalid from date: ${from}` };
  if (!isDateString(to)) return { error: `Invalid to date: ${to}` };
  if (from > to) return { error: "From date must be on or before To date" };
  return { from, to };
}

function completedDate(order: KarkhanaOrderHead): string | null {
  if (order.status !== "completed" || !order.completedAt) return null;
  // Belt and braces: the presenters normalise pg Dates to ISO
  // strings, but a Date reaching here must not 500 the dashboard.
  const at = order.completedAt as unknown;
  if (at instanceof Date) return at.toISOString().slice(0, 10);
  return (at as string).slice(0, 10);
}

// ---------------------------------------------------------------------------
// Dashboard summaries
// ---------------------------------------------------------------------------

export interface TodayOutputRow {
  finishedProductId: string;
  finishedProductName: string;
  yieldUnit: string;
  qty: number;
  orders: number;
}

export interface TodayOutput {
  totalProduced: number;
  totalWastage: number;
  byProduct: TodayOutputRow[];
}

/** Today's output: completed orders whose completed_at falls on
 *  `today`, grouped per finished product. Wastage is counted
 *  separately — totalProduced is good units only (actual yield),
 *  never actual + wastage. */
export function summarizeTodayOutput(
  orders: KarkhanaOrderHead[],
  today: string,
): TodayOutput {
  const byProduct = new Map<string, TodayOutputRow>();
  let totalProduced = 0;
  let totalWastage = 0;
  for (const order of orders) {
    if (completedDate(order) !== today) continue;
    const produced = order.actualYieldQty ?? 0;
    totalProduced += produced;
    totalWastage += order.wastageQty;
    const row = byProduct.get(order.finishedProductId) ?? {
      finishedProductId: order.finishedProductId,
      finishedProductName: order.finishedProductName,
      yieldUnit: order.yieldUnit,
      qty: 0,
      orders: 0,
    };
    row.qty += produced;
    row.orders += 1;
    byProduct.set(order.finishedProductId, row);
  }
  return {
    totalProduced,
    totalWastage,
    byProduct: [...byProduct.values()].sort((a, b) =>
      a.finishedProductName.localeCompare(b.finishedProductName),
    ),
  };
}

/** Today's + recent wastage: every completed order with
 *  wastage_qty > 0, most recent first (today's total is the sum
 *  over the same rows whose completed date is today). */
export function summarizeWastage(
  orders: KarkhanaOrderHead[],
  today: string,
  limit = 10,
): { todayQty: number; todayOrders: number; recent: KarkhanaOrderHead[] } {
  const wasted = orders
    .filter((o) => o.status === "completed" && o.wastageQty > 0)
    // Sort by the normalised date key, never by the raw field: a pg
    // Date has no localeCompare and would throw here.
    .sort((a, b) => (completedDate(b) ?? "").localeCompare(completedDate(a) ?? ""));
  const todayRows = wasted.filter((o) => completedDate(o) === today);
  return {
    todayQty: todayRows.reduce((s, o) => s + o.wastageQty, 0),
    todayOrders: todayRows.length,
    recent: wasted.slice(0, limit),
  };
}

/** The in-progress list a role may see. Owner/supervisor see every
 *  in-progress order; a karigar sees only the orders where
 *  produced_by is themself — the existing own-orders rule (D4),
 *  applied to the read view. Any other role sees nothing (the API
 *  refuses them before this runs). */
export function inProgressForRole(
  orders: KarkhanaOrderHead[],
  role: string,
  userId: string,
): KarkhanaOrderHead[] {
  const inProgress = orders.filter((o) => o.status === "in_progress");
  if (role === "karigar") {
    return inProgress.filter((o) => o.producedBy === userId);
  }
  return inProgress;
}

/** Low-stock flag for a raw material — the SAME threshold semantics
 *  as the rest of retail: on-hand at or below the tenant's
 *  retail_low_stock_threshold (default 5 base units, migration
 *  140; lib/retail-stock.ts isLowStock). */
export function isRawLowStock(onHand: number, threshold: number): boolean {
  return isLowStock(onHand, threshold);
}

// ---------------------------------------------------------------------------
// Production report (per period)
// ---------------------------------------------------------------------------

export interface ReportRecipeRow {
  recipeId: string;
  recipeName: string;
  finishedProductId: string;
  finishedProductName: string;
  yieldUnit: string;
  orders: number;
  outputQty: number;
  wastageQty: number;
}

export interface ReportConsumptionRow {
  ingredientProductId: string;
  ingredientName: string;
  totalQty: number;
  totalCostPaisa: number;
  optionalQty: number;
  optionalCostPaisa: number;
}

export interface ProductionReport {
  orders: number;
  outputQty: number;
  wastageQty: number;
  consumptionCostPaisa: number;
  perRecipe: ReportRecipeRow[];
  perIngredient: ReportConsumptionRow[];
}

/** Build the period report from the completed orders in that period
 *  and their consumption rows. The tie-out the tests pin: every
 *  total is the sum of its rows — per-recipe output sums to
 *  outputQty, per-recipe wastage sums to wastageQty, and the
 *  consumption cost is SUM(qty x per-unit cost_paisa) across the
 *  rows (optional lines costed, never deducted — same split as D4).
 *  Consumption rows whose order is not in `orders` are ignored, so
 *  the report can never count consumption from outside the period. */
export function buildProductionReport(
  orders: KarkhanaOrderHead[],
  consumption: KarkhanaConsumptionRow[],
): ProductionReport {
  const completed = orders.filter((o) => o.status === "completed");
  const orderIds = new Set(completed.map((o) => o.id));
  const perRecipe = new Map<string, ReportRecipeRow>();
  let outputQty = 0;
  let wastageQty = 0;
  for (const order of completed) {
    outputQty += order.actualYieldQty ?? 0;
    wastageQty += order.wastageQty;
    const row = perRecipe.get(order.recipeId) ?? {
      recipeId: order.recipeId,
      recipeName: order.recipeName,
      finishedProductId: order.finishedProductId,
      finishedProductName: order.finishedProductName,
      yieldUnit: order.yieldUnit,
      orders: 0,
      outputQty: 0,
      wastageQty: 0,
    };
    row.orders += 1;
    row.outputQty += order.actualYieldQty ?? 0;
    row.wastageQty += order.wastageQty;
    perRecipe.set(order.recipeId, row);
  }
  const perIngredient = new Map<string, ReportConsumptionRow>();
  let consumptionCostPaisa = 0;
  for (const row of consumption) {
    if (!orderIds.has(row.productionOrderId)) continue;
    const lineCost = Math.round(row.qty * row.costPaisa);
    consumptionCostPaisa += lineCost;
    const agg = perIngredient.get(row.ingredientProductId) ?? {
      ingredientProductId: row.ingredientProductId,
      ingredientName: row.ingredientName,
      totalQty: 0,
      totalCostPaisa: 0,
      optionalQty: 0,
      optionalCostPaisa: 0,
    };
    agg.totalQty += row.qty;
    agg.totalCostPaisa += lineCost;
    if (row.isOptional) {
      agg.optionalQty += row.qty;
      agg.optionalCostPaisa += lineCost;
    }
    perIngredient.set(row.ingredientProductId, agg);
  }
  return {
    orders: completed.length,
    outputQty,
    wastageQty,
    consumptionCostPaisa,
    perRecipe: [...perRecipe.values()].sort((a, b) =>
      a.recipeName.localeCompare(b.recipeName),
    ),
    perIngredient: [...perIngredient.values()].sort((a, b) =>
      a.ingredientName.localeCompare(b.ingredientName),
    ),
  };
}
