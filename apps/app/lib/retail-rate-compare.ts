// Supplier rate compare (owner Dec 8, 2026) — one item's purchase
// rates from every supplier it was bought from, side by side, so the
// cheapest is visible at once.
//
// Data is POSTED GRNs only: a merely received or draft note has not
// landed stock and its cost is not a real purchase rate. Per
// supplier the LAST posted rate is shown (most recent posted
// receipt), plus the lowest rate ever paid to that supplier, the
// last purchase date/qty/GRN, and how many posted purchases came
// from them. The product's standing cost (products.cost_paisa) is
// returned too, so the screen can show each rate against it.
// Suppliers the item was never bought from do not appear.
import type { PoolClient } from "pg";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface RateCompareSupplierRow {
  supplier_id: string;
  supplier_name: string;
  /** Cost per base unit on the most recent posted receipt. */
  last_cost_paisa: number;
  /** Lowest per-unit cost ever paid to this supplier for this item. */
  lowest_cost_paisa: number;
  /** PKT date of the most recent posted receipt. */
  last_date: string;
  /** Qty on that most recent posted receipt line. */
  last_qty: number;
  last_grn_no: string;
  /** Posted purchases of this item from this supplier, all time. */
  purchases: number;
  /** True on every row tied for the lowest last cost. */
  cheapest: boolean;
}

export interface RateCompareProduct {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  cost_paisa: number;
  retail_price_paisa: number;
}

export interface RateCompareResult {
  product: RateCompareProduct;
  /** Cheapest first (by last cost); ties keep supplier-name order. */
  rates: RateCompareSupplierRow[];
}

export async function fetchRateCompare(
  client: PoolClient,
  productId: string,
): Promise<RateCompareResult | null> {
  const prod = await client.query(
    `SELECT id, name, sku, barcode, cost_paisa, retail_price_paisa
       FROM products WHERE id = $1`,
    [productId],
  );
  if (prod.rowCount === 0) return null;
  const p = prod.rows[0];
  const res = await client.query(
    `SELECT DISTINCT ON (g.supplier_id)
            g.supplier_id,
            g.supplier_name,
            i.cost_paisa AS last_cost_paisa,
            (COALESCE(g.posted_at, g.received_at, g.created_at) AT TIME ZONE 'Asia/Karachi')::date::text AS last_date,
            i.qty AS last_qty,
            g.grn_no AS last_grn_no,
            (SELECT count(*)::int FROM retail_grn_items i2
              JOIN retail_grns g2 ON g2.id = i2.grn_id
             WHERE i2.product_id = $1 AND g2.supplier_id = g.supplier_id
               AND g2.status = 'posted') AS purchases,
            (SELECT MIN(i3.cost_paisa) FROM retail_grn_items i3
              JOIN retail_grns g3 ON g3.id = i3.grn_id
             WHERE i3.product_id = $1 AND g3.supplier_id = g.supplier_id
               AND g3.status = 'posted') AS lowest_cost_paisa
       FROM retail_grn_items i
       JOIN retail_grns g ON g.id = i.grn_id AND g.status = 'posted'
      WHERE i.product_id = $1
        AND g.supplier_id IS NOT NULL
        AND i.cost_paisa IS NOT NULL
      ORDER BY g.supplier_id,
               COALESCE(g.posted_at, g.received_at, g.created_at) DESC,
               i.created_at DESC, i.id DESC`,
    [productId],
  );
  const rates: RateCompareSupplierRow[] = res.rows.map((r) => ({
    supplier_id: r.supplier_id as string,
    supplier_name: r.supplier_name as string,
    last_cost_paisa: num(r.last_cost_paisa),
    lowest_cost_paisa: num(r.lowest_cost_paisa),
    last_date: r.last_date as string,
    last_qty: num(r.last_qty),
    last_grn_no: r.last_grn_no as string,
    purchases: num(r.purchases),
    cheapest: false,
  }));
  // Cheapest first; ties keep supplier-name order so the list is
  // stable. Every row tied for the lowest last cost is cheapest.
  rates.sort(
    (a, b) =>
      a.last_cost_paisa - b.last_cost_paisa ||
      a.supplier_name.localeCompare(b.supplier_name),
  );
  const cheapestCost = rates.length > 0 ? rates[0].last_cost_paisa : null;
  for (const r of rates) r.cheapest = r.last_cost_paisa === cheapestCost;
  return {
    product: {
      id: p.id as string,
      name: p.name as string,
      sku: p.sku as string,
      barcode: (p.barcode as string | null) ?? null,
      cost_paisa: num(p.cost_paisa),
      retail_price_paisa: num(p.retail_price_paisa),
    },
    rates,
  };
}
