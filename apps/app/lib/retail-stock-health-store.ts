// DB access for retail stock-health reports (060, Wave 1 c6/c7).
// Reads per-product stock + sales facts and batch ages, then lets
// lib/retail-stock-health.ts do every classification and figure —
// the SQL only gathers, the pure lib decides.
import type { PoolClient } from "pg";
import {
  buildReorderSuggestions,
  buildSlowStockRows,
  findDeadStock,
  rankMovers,
  summarizeAgeing,
  type BatchAgeFact,
  type ProductSalesFact,
} from "@/lib/retail-stock-health";
import type { RetailWave1Settings } from "@/lib/retail-wave1-settings";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** Today as YYYY-MM-DD in UTC (expiry/age dates are calendar dates). */
export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export async function fetchStockHealth(
  client: PoolClient,
  settings: RetailWave1Settings,
  today = todayIso(),
) {
  const products = await client.query(
    `SELECT p.id, p.sku, p.name, p.base_unit,
            COALESCE((SELECT SUM(qty_on_hand) FROM stock_batches b WHERE b.product_id = p.id), 0) AS stock_qty,
            COALESCE((SELECT SUM(qty_on_hand * cost_paisa) FROM stock_batches b WHERE b.product_id = p.id), 0) AS stock_value,
            (SELECT MAX(s.created_at)::date::text FROM retail_sale_items i
               JOIN retail_sales s ON s.id = i.sale_id
              WHERE i.product_id = p.id AND s.status = 'completed') AS last_sale_date,
            COALESCE((SELECT SUM(i.base_qty) FROM retail_sale_items i
               JOIN retail_sales s ON s.id = i.sale_id
              WHERE i.product_id = p.id AND s.status = 'completed'
                AND s.created_at >= (now() - interval '30 days')), 0) AS units_sold_30d
       FROM products p WHERE p.is_active = true ORDER BY p.name`,
  );
  const facts: ProductSalesFact[] = products.rows.map((r) => ({
    product_id: r.id as string,
    sku: r.sku as string,
    name: r.name as string,
    base_unit: r.base_unit as string,
    stock_qty: num(r.stock_qty),
    stock_value_paisa: Math.round(num(r.stock_value)),
    last_sale_date: (r.last_sale_date as string | null) ?? null,
    units_sold_30d: num(r.units_sold_30d),
  }));

  const batches = await client.query(
    `SELECT product_id, qty_on_hand, cost_paisa, received_at::date::text AS received_date
       FROM stock_batches WHERE qty_on_hand > 0`,
  );
  const batchFacts: BatchAgeFact[] = batches.rows.map((r) => ({
    product_id: r.product_id as string,
    qty_on_hand: num(r.qty_on_hand),
    cost_paisa: num(r.cost_paisa),
    received_date: r.received_date as string,
  }));

  return {
    generated_for_date: today,
    settings: {
      retail_dead_stock_days: settings.retail_dead_stock_days,
      retail_forecast_lead_days: settings.retail_forecast_lead_days,
    },
    dead_stock: findDeadStock(facts, settings.retail_dead_stock_days, today),
    // (T9 3.7) One ranked Slow / Dead list for the Top Selling
    // page's second tab — same facts, dead first.
    slow_stock: buildSlowStockRows(facts, settings.retail_dead_stock_days, today),
    movers: rankMovers(facts),
    ageing: summarizeAgeing(batchFacts, today),
    suggested_reorder: buildReorderSuggestions(facts, settings.retail_forecast_lead_days),
  };
}
