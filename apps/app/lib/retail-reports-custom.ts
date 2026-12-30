import type { PoolClient } from "pg";
import { fetchLowStockThreshold } from "@/lib/retail-stock-store";

// Custom Report Builder datasets (owner Dec 7, 2026): "All items" —
// every product in the catalog with its price, cost, supplier and
// stock on hand. One SQL read (products + department + supplier +
// batch aggregates), the same figures the Products list and the
// Stock screen already show, so the report can never disagree with
// either screen. No date range: this is the catalog as it is now.

export type AllItemsStatus = "in" | "low" | "out";

export interface AllItemsRow {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  category: string | null;
  base_unit: string;
  department_id: string | null;
  department_name: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  cost_paisa: number;
  average_cost_paisa: number | null;
  retail_price_paisa: number;
  wholesale_price_paisa: number | null;
  is_active: boolean;
  total_qty: number;
  stock_value_paisa: number;
  /** (Owner Dec 30, 2026) Profit/loss locked in the stock on
   *  hand — see computeAllItemsProfitLossPaisa. Carried on every
   *  row; the Report Builder shows it only when the user turns
   *  the optional Profit/Loss column on. */
  profit_loss_paisa: number;
  status: AllItemsStatus;
}

/** (Owner Dec 30, 2026) Per-item profit/loss for the All Items
 *  report: what the stock on hand would earn over its cost when
 *  sold at the retail price — (retail price × qty on hand) −
 *  stock value. A negative figure is a loss (the stock cost more
 *  than it will sell for). Zero when nothing is on hand. Ties
 *  exactly to the row's own Stock Value column, which is the
 *  batch-cost value of the same stock. */
export function computeAllItemsProfitLossPaisa(
  retailPricePaisa: number,
  totalQty: number,
  stockValuePaisa: number,
): number {
  return Math.round(retailPricePaisa * totalQty) - stockValuePaisa;
}

export interface AllItemsFilters {
  itemId?: string | null;
  supplierId?: string | null;
  /** uuid, or "general" for products with no department. */
  departmentId?: string | null;
  status?: AllItemsStatus | "all" | null;
  /** (Mix audit Dec 17, B2) Branch lock: qty/value from that
   *  branch's stock locations only (NULL pool = main branch). */
  branchId?: string | null;
}

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** Stock status from on-hand qty and the product's effective
 *  low-stock level (its own alert, else the tenant default). */
export function classifyItemStatus(
  totalQty: number,
  effectiveThreshold: number,
): AllItemsStatus {
  if (totalQty <= 0) return "out";
  if (totalQty <= effectiveThreshold) return "low";
  return "in";
}

/** Pure narrowing — the same rule the API route and the export
 *  branch both apply, so screen and file always agree. */
export function filterAllItemsRows(
  rows: AllItemsRow[],
  filters: AllItemsFilters,
): AllItemsRow[] {
  return rows.filter((r) => {
    if (filters.itemId && r.id !== filters.itemId) return false;
    if (filters.supplierId && r.supplier_id !== filters.supplierId)
      return false;
    if (filters.departmentId === "general") {
      if (r.department_id !== null) return false;
    } else if (filters.departmentId && r.department_id !== filters.departmentId) {
      return false;
    }
    if (
      filters.status &&
      filters.status !== "all" &&
      r.status !== filters.status
    )
      return false;
    return true;
  });
}

export async function fetchAllItemsReport(
  client: PoolClient,
  tenantId: string,
  filters: AllItemsFilters = {},
): Promise<AllItemsRow[]> {
  const threshold = await fetchLowStockThreshold(client, tenantId);
  // (speed round 2) Filters in SQL + batch aggregate join — the
  // old shape grouped the whole catalog then filtered in JS.
  // Status uses classifyItemStatus' rule against the effective
  // threshold (per-product alert, else tenant level).
  const values: unknown[] = [];
  const conds: string[] = [];
  let tParam = "";
  if (filters.status === "low" || filters.status === "in") {
    values.push(threshold);
    tParam = `$${values.length}`;
  }
  if (filters.itemId) {
    values.push(filters.itemId);
    conds.push(`p.id = $${values.length}`);
  }
  if (filters.supplierId) {
    values.push(filters.supplierId);
    conds.push(`p.supplier_id = $${values.length}`);
  }
  if (filters.departmentId === "general") {
    conds.push(`p.department_id IS NULL`);
  } else if (filters.departmentId) {
    values.push(filters.departmentId);
    conds.push(`p.department_id = $${values.length}`);
  }
  if (filters.status && filters.status !== "all") {
    if (filters.status === "out") conds.push(`COALESCE(b.total_qty, 0) <= 0`);
    else if (filters.status === "low")
      conds.push(
        `COALESCE(b.total_qty, 0) > 0 AND COALESCE(b.total_qty, 0) <= COALESCE(p.low_stock_alert, ${tParam})`,
      );
    else
      conds.push(
        `COALESCE(b.total_qty, 0) > COALESCE(p.low_stock_alert, ${tParam})`,
      );
  }
  values.push(filters.branchId ?? null);
  const branchParam = values.length;
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const res = await client.query(
    `SELECT p.id, p.sku, p.barcode, p.name, p.brand, p.category, p.base_unit,
            p.department_id, d.name AS department_name,
            p.supplier_id, s.name AS supplier_name,
            p.cost_paisa, p.retail_price_paisa, p.wholesale_price_paisa,
            p.is_active, p.low_stock_alert,
            COALESCE(b.total_qty, 0) AS total_qty,
            COALESCE(b.stock_value_paisa, 0) AS stock_value_paisa,
            b.average_cost_paisa
       FROM products p
       LEFT JOIN departments d ON d.id = p.department_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN (
         SELECT product_id, SUM(qty_on_hand) AS total_qty,
                SUM(qty_on_hand * cost_paisa) AS stock_value_paisa,
                CASE WHEN SUM(qty_on_hand) > 0
                     THEN ROUND(SUM(qty_on_hand * cost_paisa) / SUM(qty_on_hand))
                     ELSE NULL END AS average_cost_paisa
           FROM stock_batches sb
           WHERE ($${branchParam}::uuid IS NULL OR COALESCE(
                   (SELECT l.branch_id FROM stock_locations l WHERE l.id = sb.location_id),
                   (SELECT id FROM branches ORDER BY created_at, name LIMIT 1)) = $${branchParam})
           GROUP BY product_id
       ) b ON b.product_id = p.id
      ${where}
      ORDER BY p.name`,
    values,
  );
  const rows: AllItemsRow[] = res.rows.map((r) => {
    const totalQty = Math.round(num(r.total_qty) * 1000) / 1000;
    const stockValuePaisa = Math.round(num(r.stock_value_paisa));
    const effective =
      (r.low_stock_alert as number | null) ?? threshold;
    return {
      id: r.id as string,
      sku: r.sku as string,
      barcode: (r.barcode as string | null) ?? null,
      name: r.name as string,
      brand: (r.brand as string | null) ?? null,
      category: (r.category as string | null) ?? null,
      base_unit: r.base_unit as string,
      department_id: (r.department_id as string | null) ?? null,
      department_name: (r.department_name as string | null) ?? null,
      supplier_id: (r.supplier_id as string | null) ?? null,
      supplier_name: (r.supplier_name as string | null) ?? null,
      cost_paisa: num(r.cost_paisa),
      average_cost_paisa:
        r.average_cost_paisa === null ? null : num(r.average_cost_paisa),
      retail_price_paisa: num(r.retail_price_paisa),
      wholesale_price_paisa:
        r.wholesale_price_paisa === null
          ? null
          : num(r.wholesale_price_paisa),
      is_active: Boolean(r.is_active),
      total_qty: totalQty,
      stock_value_paisa: stockValuePaisa,
      profit_loss_paisa: computeAllItemsProfitLossPaisa(
        num(r.retail_price_paisa),
        totalQty,
        stockValuePaisa,
      ),
      status: classifyItemStatus(totalQty, effective),
    };
  });
  return filterAllItemsRows(rows, filters);
}
