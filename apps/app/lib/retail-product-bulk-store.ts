// Bulk product actions store (owner order Dec 9, 2026 ~08:33
// PKT — Stock screen tick boxes + select-all + bulk delete /
// any bulk action). Bulk delete reuses the exact single-product
// permanent-delete engine (deleteProductPermanently, migration
// 208 history snapshot/detach) once per product inside the
// caller's transaction — never a weaker bulk path. A product
// that cannot be deleted (bakery production) or is already gone
// is reported per product; the rest still delete, and the
// caller sees exactly what happened. Category / deactivate /
// activate are single set-based updates. All queries run inside
// the caller's withTenant transaction (RLS tenant-confined).
import type { PoolClient } from "pg";
import {
  BAKERY_BLOCKERS,
  deleteProductPermanently,
  type ProductDeletePreview,
} from "./retail-product-delete-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface BulkDeletePreview {
  /** Products found (ids that no longer exist are excluded). */
  count: number;
  missing: number;
  /** First names for the confirm dialog sample. */
  sample: { id: string; name: string; sku: string }[];
  stock_qty: number;
  stock_value_paisa: number;
  batch_count: number;
  /** Products bakery production blocks from permanent delete. */
  blocked: { id: string; name: string }[];
}

/** Aggregate preview for the bulk-delete confirm: how many
 *  products, a name sample, total stock qty/value being removed
 *  (every branch — permanent delete is tenant-wide, exactly like
 *  the single delete), and any blocked products by name. */
export async function fetchBulkDeletePreview(
  client: PoolClient,
  ids: string[],
): Promise<BulkDeletePreview> {
  const products = await client.query(
    `SELECT p.id, p.name, p.sku,
            COALESCE(SUM(b.qty_on_hand), 0) AS qty,
            COALESCE(SUM(ROUND(b.qty_on_hand * b.cost_paisa)), 0) AS value_paisa,
            COUNT(b.id)::int AS batches
       FROM products p
       LEFT JOIN stock_batches b ON b.product_id = p.id
      WHERE p.id = ANY($1)
      GROUP BY p.id, p.name, p.sku
      ORDER BY p.name`,
    [ids],
  );
  const found = products.rows as {
    id: string;
    name: string;
    sku: string;
    qty: unknown;
    value_paisa: unknown;
    batches: number;
  }[];

  // Bakery blockers for the whole set in one query per table
  // (retail tenants have none of these rows).
  const blockedIds = new Set<string>();
  if (found.length > 0) {
    const existing = await client.query(
      `SELECT c.relname AS table_name
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND c.relname = ANY($1)`,
      [BAKERY_BLOCKERS.map((b) => b.table)],
    );
    const present = new Set(existing.rows.map((r) => r.table_name as string));
    const foundIds = found.map((r) => r.id);
    for (const blocker of BAKERY_BLOCKERS) {
      if (!present.has(blocker.table)) continue;
      const res = await client.query(
        `SELECT DISTINCT ${blocker.column} AS pid FROM ${blocker.table}
          WHERE ${blocker.column} = ANY($1)`,
        [foundIds],
      );
      for (const row of res.rows) blockedIds.add(row.pid as string);
    }
    const batchBlockers = [
      "bakery_production_consumption",
      "bakery_leftover_writeoffs",
      "bakery_department_stock_movements",
    ].filter((t) => present.has(t));
    for (const table of batchBlockers) {
      const res = await client.query(
        `SELECT DISTINCT b.product_id AS pid FROM ${table} t
           JOIN stock_batches b ON b.id = t.batch_id
          WHERE b.product_id = ANY($1)`,
        [foundIds],
      );
      for (const row of res.rows) blockedIds.add(row.pid as string);
    }
  }

  return {
    count: found.length,
    missing: ids.length - found.length,
    sample: found.slice(0, 8).map((r) => ({ id: r.id, name: r.name, sku: r.sku })),
    stock_qty: found.reduce((sum, r) => sum + num(r.qty), 0),
    stock_value_paisa: found.reduce((sum, r) => sum + num(r.value_paisa), 0),
    batch_count: found.reduce((sum, r) => sum + Number(r.batches), 0),
    blocked: found
      .filter((r) => blockedIds.has(r.id))
      .map((r) => ({ id: r.id, name: r.name })),
  };
}

export interface BulkDeleteResult {
  deleted: { id: string; name: string; sku: string }[];
  blocked: { id: string; name: string }[];
  missing: string[];
  /** Per-product previews of the deleted rows (for audit rows). */
  previews: Map<string, ProductDeletePreview>;
  schemesRemoved: number;
}

/**
 * Permanently delete many products, one engine call each, inside
 * the caller's transaction. Blocked/missing products are
 * collected, never thrown — the rest still delete.
 */
export async function deleteProductsPermanently(
  client: PoolClient,
  ids: string[],
): Promise<BulkDeleteResult> {
  const result: BulkDeleteResult = {
    deleted: [],
    blocked: [],
    missing: [],
    previews: new Map(),
    schemesRemoved: 0,
  };
  for (const id of ids) {
    const outcome = await deleteProductPermanently(client, id);
    if (outcome.status === "deleted") {
      result.deleted.push({
        id,
        name: outcome.preview.name,
        sku: outcome.preview.sku,
      });
      result.previews.set(id, outcome.preview);
      result.schemesRemoved += outcome.schemesRemoved;
    } else if (outcome.status === "blocked") {
      result.blocked.push({ id, name: outcome.preview.name });
    } else {
      result.missing.push(id);
    }
  }
  return result;
}

/** Set (or clear, with null) the category on many products. */
export async function bulkSetCategory(
  client: PoolClient,
  ids: string[],
  category: string | null,
): Promise<string[]> {
  const res = await client.query(
    `UPDATE products SET category = $2, updated_at = now()
      WHERE id = ANY($1) RETURNING id`,
    [ids, category],
  );
  return res.rows.map((r) => r.id as string);
}

/** Deactivate or re-activate many products (Inactive option). */
export async function bulkSetActive(
  client: PoolClient,
  ids: string[],
  isActive: boolean,
): Promise<string[]> {
  const res = await client.query(
    `UPDATE products SET is_active = $2, updated_at = now()
      WHERE id = ANY($1) RETURNING id`,
    [ids, isActive],
  );
  return res.rows.map((r) => r.id as string);
}
