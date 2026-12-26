// DB access for the karkhana visibility layer (Phase B/D4.5, spec
// §4) — READ ONLY. The dashboard, raw-materials view and production
// report read the real tables (bakery_production_orders,
// bakery_production_consumption, stock_batches, products) through
// the caller's withTenant transaction, so RLS confines every read
// to the caller's tenant. Nothing here writes, and nothing here
// changes the D4 engine: recipes, production flow, FEFO, RAW_SHORT,
// wastage and transfers are untouched.
//
// The order-head SELECT mirrors lib/bakery-store.ts ORDER_HEAD_COLS
// / ORDER_HEAD_FROM (same joins, same aliases) so the two views of
// an order can never disagree on a name or a quantity; if the D4
// head changes, this mirror must change with it.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import {
  fetchKarkhanaLocation,
  type KarkhanaLocation,
} from "@/lib/bakery-locations";
import {
  fetchProductionOrders,
} from "@/lib/bakery-store";
import { fetchLowStockThreshold } from "@/lib/retail-stock-store";
import {
  buildProductionReport,
  inProgressForRole,
  isRawLowStock,
  summarizeTodayOutput,
  summarizeWastage,
  type KarkhanaConsumptionRow,
  type KarkhanaOrderHead,
  type ProductionReport,
  type RawMaterialBatch,
  type RawMaterialRow,
  type TodayOutput,
} from "@/lib/bakery-karkhana";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** pg returns timestamp columns as Date objects, but the head type
 *  promises ISO strings — normalise at the DB boundary. A Date
 *  reaching completedDate().slice() 500s the karkhana dashboard
 *  (D6: the unit mocks return strings, so only live data showed it). */
function isoString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return value as string;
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

function presentOrderHead(row: Record<string, unknown>): KarkhanaOrderHead {
  return {
    id: row.id as string,
    orderNo: row.order_no as string,
    recipeId: row.recipe_id as string,
    recipeName: row.recipe_name as string,
    finishedProductId: row.finished_product_id as string,
    finishedProductName: row.finished_product_name as string,
    yieldUnit: row.yield_unit as string,
    plannedQty: num(row.planned_qty),
    status: row.status as string,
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
  };
}

async function fetchCompletedOrders(
  client: PoolClient,
  where: string,
  params: unknown[],
  limit?: number,
): Promise<KarkhanaOrderHead[]> {
  // D6 fix: a LIMIT must live AFTER ORDER BY. The recent-wastage
  // caller used to embed "LIMIT 20" inside the WHERE fragment, which
  // produced "... WHERE ... LIMIT 20 ORDER BY ..." — a Postgres
  // syntax error (42601) that the substring-matching unit mocks
  // could not see, so the live karkhana dashboard 500'd.
  const limitClause =
    limit !== undefined && Number.isInteger(limit) && limit > 0
      ? ` LIMIT ${limit}`
      : "";
  const res = await client.query(
    `SELECT ${ORDER_HEAD_COLS} FROM ${ORDER_HEAD_FROM} ${where} ORDER BY o.completed_at DESC, o.id${limitClause}`,
    params,
  );
  return res.rows.map((r) => presentOrderHead(r));
}

// ---------------------------------------------------------------------------
// Raw materials — every product with is_sellable = false, with its
// on-hand stock (SUM of stock_batches.qty_on_hand across ALL
// locations — the karkhana and the shop hold the same material) and
// its FEFO batch list (earliest expiry first). The low-stock flag
// uses the tenant's retail_low_stock_threshold (default 5, the
// same semantics as the stock screen). No is_active filter: a
// deactivated raw material with stock on hand must still be
// visible, or its stock would vanish from every screen.
// ---------------------------------------------------------------------------

export async function fetchRawMaterials(
  client: PoolClient,
  tenantId: string,
): Promise<{ materials: RawMaterialRow[]; threshold: number }> {
  const threshold = await fetchLowStockThreshold(client, tenantId);
  const res = await client.query(
    `SELECT p.id AS product_id, p.name AS product_name, p.base_unit,
            p.category, p.shelf_life_days, p.cost_paisa,
            b.id AS batch_id, b.batch_no,
            b.expiry_date::text AS expiry_date, b.qty_on_hand,
            b.cost_paisa AS batch_cost_paisa, b.location_id,
            l.name AS location_name
       FROM products p
       LEFT JOIN stock_batches b ON b.product_id = p.id
       LEFT JOIN stock_locations l ON l.id = b.location_id
      WHERE p.is_sellable = false
      ORDER BY p.name, b.expiry_date NULLS LAST, b.received_at, b.id`,
  );
  const byProduct = new Map<string, RawMaterialRow>();
  for (const r of res.rows) {
    const id = r.product_id as string;
    let material = byProduct.get(id);
    if (!material) {
      material = {
        productId: id,
        name: r.product_name as string,
        baseUnit: (r.base_unit as string) ?? "piece",
        category: (r.category as string | null) ?? null,
        shelfLifeDays:
          r.shelf_life_days === null || r.shelf_life_days === undefined
            ? null
            : num(r.shelf_life_days),
        costPaisa: num(r.cost_paisa ?? 0),
        onHand: 0,
        lowStock: false,
        batches: [],
      };
      byProduct.set(id, material);
    }
    if (r.batch_id !== null && r.batch_id !== undefined) {
      const batch: RawMaterialBatch = {
        id: r.batch_id as string,
        batchNo: (r.batch_no as string | null) ?? null,
        expiryDate: (r.expiry_date as string | null) ?? null,
        qtyOnHand: num(r.qty_on_hand ?? 0),
        costPaisa: num(r.batch_cost_paisa ?? 0),
        locationId: (r.location_id as string | null) ?? null,
        locationName: (r.location_name as string | null) ?? null,
      };
      material.batches.push(batch);
      material.onHand += batch.qtyOnHand;
    }
  }
  const materials = [...byProduct.values()];
  for (const m of materials) m.lowStock = isRawLowStock(m.onHand, threshold);
  return { materials, threshold };
}

// ---------------------------------------------------------------------------
// Karkhana dashboard
// ---------------------------------------------------------------------------

export interface KarkhanaDashboard {
  date: string;
  karkhanaLocation: KarkhanaLocation | null;
  threshold: number;
  inProgress: KarkhanaOrderHead[];
  inProgressCount: number;
  todayOutput: TodayOutput;
  productionCostTodayPaisa: number;
  wastageTodayQty: number;
  wastageTodayOrders: number;
  recentWastage: KarkhanaOrderHead[];
  rawMaterials: RawMaterialRow[];
  lowStockCount: number;
}

export async function fetchKarkhanaDashboard(
  client: PoolClient,
  session: SessionClaims,
  today: string,
): Promise<KarkhanaDashboard> {
  const tenantId = session.tenantId;
  const [karkhanaLocation, threshold, inProgressAll, completedToday, recentWastage, raw] =
    await Promise.all([
      fetchKarkhanaLocation(client, tenantId),
      fetchLowStockThreshold(client, tenantId),
      fetchProductionOrders(client, { status: "in_progress" }),
      fetchCompletedOrders(
        client,
        `WHERE o.status = 'completed' AND o.completed_at::date = $1::date`,
        [today],
      ),
      fetchCompletedOrders(
        client,
        `WHERE o.status = 'completed' AND o.wastage_qty > 0`,
        [],
        20,
      ),
      fetchRawMaterials(client, tenantId),
    ]);
  // Karigar sees only their own in-progress orders (the D4
  // own-orders rule); owner/supervisor see all of them. Today's
  // output and wastage are karkhana-wide figures, not finance, so
  // they are the same for every role that may open the dashboard.
  const inProgress = inProgressForRole(
    inProgressAll as KarkhanaOrderHead[],
    session.role ?? "",
    session.userId,
  );
  const costRes = await client.query(
    `SELECT COALESCE(SUM(c.cost_paisa), 0) AS total
       FROM bakery_production_consumption c
       JOIN bakery_production_orders o ON o.id = c.production_order_id
      WHERE o.status = 'completed' AND o.completed_at::date = $1::date`,
    [today],
  );
  const productionCostTodayPaisa = num(costRes.rows[0]?.total ?? 0);
  const todayOutput = summarizeTodayOutput(completedToday, today);
  // Today's completed orders also appear in the recent-wastage
  // query — dedupe by id first, or today's wastage would count
  // twice and the recent list would repeat rows.
  const wastageRows = new Map<string, KarkhanaOrderHead>();
  for (const o of [...completedToday, ...recentWastage]) {
    wastageRows.set(o.id, o);
  }
  const wastage = summarizeWastage([...wastageRows.values()], today);
  const lowStockCount = raw.materials.filter((m) => m.lowStock).length;
  return {
    date: today,
    karkhanaLocation,
    threshold,
    inProgress,
    inProgressCount: inProgress.length,
    todayOutput,
    productionCostTodayPaisa,
    wastageTodayQty: wastage.todayQty,
    wastageTodayOrders: wastage.todayOrders,
    recentWastage: wastage.recent,
    rawMaterials: raw.materials,
    lowStockCount,
  };
}

// ---------------------------------------------------------------------------
// Production report — completed orders in [from, to] plus the
// consumption rows that belong to exactly those orders, so every
// figure ties to the orders in the period.
// ---------------------------------------------------------------------------

export async function fetchProductionReport(
  client: PoolClient,
  from: string,
  to: string,
): Promise<{ from: string; to: string; report: ProductionReport }> {
  const orders = await fetchCompletedOrders(
    client,
    `WHERE o.status = 'completed'
       AND o.completed_at::date >= $1::date
       AND o.completed_at::date <= $2::date`,
    [from, to],
  );
  const consumptionRes = await client.query(
    `SELECT c.production_order_id, c.ingredient_product_id,
            p.name AS ingredient_name, c.qty, c.cost_paisa, c.is_optional
       FROM bakery_production_consumption c
       JOIN bakery_production_orders o ON o.id = c.production_order_id
       JOIN products p ON p.id = c.ingredient_product_id
      WHERE o.status = 'completed'
        AND o.completed_at::date >= $1::date
        AND o.completed_at::date <= $2::date
      ORDER BY p.name, c.created_at, c.id`,
    [from, to],
  );
  const consumption: KarkhanaConsumptionRow[] = consumptionRes.rows.map(
    (r) => ({
      productionOrderId: r.production_order_id as string,
      ingredientProductId: r.ingredient_product_id as string,
      ingredientName: r.ingredient_name as string,
      qty: num(r.qty),
      costPaisa: num(r.cost_paisa),
      isOptional: r.is_optional === true,
    }),
  );
  return { from, to, report: buildProductionReport(orders, consumption) };
}
