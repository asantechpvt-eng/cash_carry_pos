// DB access for Phase 1 stock truth (167): per-product movement
// history, lot recall, stock-by-location matrix, near-expiry
// markdown, and the purchase-suggestion facts. All queries run
// inside the caller's withTenant transaction, so RLS confines every
// read to the caller's tenant. These are READ queries plus one
// small write (setBatchMarkdown) — no stock path is invented here:
// every movement row is a view over a record another flow already
// wrote (GRN receive, counter sale, void, adjustment, transfer,
// purchase return, production).
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import {
  effectiveMarkdownPercent,
  type MarkdownRule,
} from "@/lib/retail-markdown";
import {
  MOVEMENT_KIND_LABELS,
  type MovementKind,
} from "@/lib/retail-stock";
import type { SuggestionFact } from "@/lib/retail-purchase-suggestions";

export { MOVEMENT_KIND_LABELS };
export type { MovementKind };

export interface MovementRow {
  kind: MovementKind;
  ref: string;
  /** ISO timestamp of the movement. */
  at: string;
  /** Signed quantity in base units: + in, − out. */
  qtyDelta: number;
  batchNo: string | null;
  locationName: string | null;
  note: string | null;
  linkId: string | null;
  linkKind: "grn" | "sale" | "transfer" | "production" | null;
}

/**
 * Every stock movement for one product, newest first. A voided
 * sale appears TWICE by design: the sale (−qty at sale time) and
 * the void (+qty at the time the sale row was last updated — the
 * void is the last write to that row in practice). The two rows
 * cancel exactly, so the list is the true stock story, not a
 * filtered one.
 */
export async function fetchProductMovement(
  client: PoolClient,
  productId: string,
  limit = 100,
  /** Branch filter (Dec 8, 2026 — branch-wise stock): when set,
   *  only movements belonging to that branch show. Each leg
   *  derives its branch its own way — the sale/GRN/RTV header's
   *  branch_id, the restored batch's location branch for sale
   *  returns, the location branch for adjustments/transfers. A
   *  NULL branch/location counts as the Main Branch
   *  (`mainBranchId` — legacy rows predate branches, and the NULL
   *  pool belongs to Branch 1). Null branchId = all branches,
   *  exactly as before. */
  opts?: { branchId?: string | null; mainBranchId?: string | null },
): Promise<MovementRow[]> {
  const branchId = opts?.branchId ?? null;
  const mainBranchId = opts?.mainBranchId ?? null;
  const res = await client.query(
    `
    SELECT kind, ref, at, qty_delta, batch_no, location_name, note, link_id, link_kind FROM (
      -- GRN receipts (a PO receipt is a GRN with po_id — same row,
      -- labelled with the PO number so the order is traceable).
      SELECT 'grn'::text AS kind,
             g.grn_no AS ref,
             COALESCE(g.posted_at, g.received_at, g.created_at) AS at,
             i.qty AS qty_delta,
             i.batch_no AS batch_no,
             COALESCE(bl.name, 'Main Store') AS location_name,
             CASE WHEN g.po_id IS NOT NULL THEN 'Purchase order ' || po.po_no
                  ELSE 'Purchase from ' || g.supplier_name END AS note,
             g.id AS link_id, 'grn'::text AS link_kind
        FROM retail_grn_items i
        JOIN retail_grns g ON g.id = i.grn_id
        LEFT JOIN retail_purchase_orders po ON po.id = g.po_id
        LEFT JOIN LATERAL (
          SELECT b.location_id FROM stock_batches b
           WHERE b.product_id = i.product_id
             AND b.batch_no IS NOT DISTINCT FROM i.batch_no
             AND b.expiry_date IS NOT DISTINCT FROM i.expiry_date
           ORDER BY b.created_at DESC LIMIT 1
        ) lb ON true
        LEFT JOIN stock_locations bl ON bl.id = lb.location_id
       WHERE g.status = 'posted' AND i.product_id = $1
         AND ($2::uuid IS NULL OR g.branch_id = $2 OR (g.branch_id IS NULL AND $2 = $3))
      UNION ALL
      -- Completed sales (stock out, base units). A negative-qty
      -- line is NOT a sale — it rides the sale_return branch
      -- below, so it never shows here as a positive "Sale".
      SELECT 'sale'::text,
             'Sale · Counter ' || s.counter_no,
             s.created_at, -i.base_qty, NULL, NULL,
             CASE WHEN s.customer_id IS NULL THEN s.payment_method || ' sale'
                  ELSE s.payment_method || ' sale · ' || COALESCE(c.name, 'customer') END,
             s.id, 'sale'::text
        FROM retail_sale_items i
        JOIN retail_sales s ON s.id = i.sale_id
        LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.status = 'completed' AND i.product_id = $1 AND i.base_qty >= 0
         AND ($2::uuid IS NULL OR s.branch_id = $2)
      UNION ALL
      -- Sale returns, from every return source (owner Dec 7, 2026 —
      -- sold AND return movements must both show, with the date
      -- filter): (a) return records — bill returns, returns
      -- carried on a new bill and bill-less manual returns — whose
      -- restock is recorded per batch in base units in
      -- retail_sale_return_batches (the counter's minus-qty line
      -- becomes exactly such a record, so it lands here too);
      -- (b) any negative-qty line still stored on a completed bill
      -- itself, unless that bill already has a return record
      -- carrying it (new_sale_id) — never count one physical
      -- return twice.
      SELECT 'sale_return'::text,
             'Return ' || r.return_no,
             r.created_at, rb.qty, b.batch_no,
             COALESCE(loc.name, 'Main Store'),
             CASE WHEN r.sale_id IS NULL THEN 'Manual return — stock returned'
                  ELSE 'Return of sale — stock returned' END,
             r.id, 'sale_return'::text
        FROM retail_sale_return_batches rb
        JOIN retail_sale_return_items ri ON ri.id = rb.return_item_id
        JOIN retail_sale_returns r ON r.id = ri.return_id
        LEFT JOIN retail_sale_items i ON i.id = ri.sale_item_id
        LEFT JOIN stock_batches b ON b.id = rb.batch_id
        LEFT JOIN stock_locations loc ON loc.id = b.location_id
       WHERE COALESCE(i.product_id, ri.product_id) = $1
         AND ($2::uuid IS NULL OR loc.branch_id = $2 OR (loc.branch_id IS NULL AND $2 = $3))
      UNION ALL
      SELECT 'sale_return'::text,
             'Sale · Counter ' || s.counter_no,
             s.created_at, -i.base_qty, NULL, NULL,
             'Return line on bill — stock returned',
             s.id, 'sale_return'::text
        FROM retail_sale_items i
        JOIN retail_sales s ON s.id = i.sale_id
       WHERE s.status = 'completed' AND i.product_id = $1 AND i.base_qty < 0
         AND NOT EXISTS (
           SELECT 1 FROM retail_sale_returns r2 WHERE r2.new_sale_id = s.id
         )
         AND ($2::uuid IS NULL OR s.branch_id = $2)
      UNION ALL
      -- Voided sales: the stock came back (see voidRetailSale —
      -- every batch quantity returns to its original batch).
      SELECT 'sale_void'::text,
             'Sale voided · Counter ' || s.counter_no,
             s.updated_at, i.base_qty, NULL, NULL,
             'Voided sale — stock returned to its batches',
             s.id, 'sale'::text
        FROM retail_sale_items i
        JOIN retail_sales s ON s.id = i.sale_id
       WHERE s.status = 'void' AND i.product_id = $1
         AND ($2::uuid IS NULL OR s.branch_id = $2)
      UNION ALL
      -- Manual adjustments (signed qty_delta already). Audit
      -- variances (audit_variance / count_variance) ride the
      -- 'audit' branch below, so one physical adjustment never
      -- shows twice.
      SELECT 'adjustment'::text,
             a.reason_code,
             a.created_at, a.qty_delta, b.batch_no,
             COALESCE(l.name, 'Main Store'),
             a.note, NULL, NULL
        FROM retail_stock_adjustments a
        LEFT JOIN stock_batches b ON b.id = a.batch_id
        LEFT JOIN stock_locations l ON l.id = a.location_id
       WHERE a.product_id = $1
         AND ($2::uuid IS NULL OR l.branch_id = $2 OR (l.branch_id IS NULL AND $2 = $3))
         AND a.reason_code NOT IN ('audit_variance', 'count_variance')
      UNION ALL
      -- Audit adjustments (owner Dec 8, 2026 — Audit Stock): the
      -- variance a physical audit applied to this product. The
      -- note names the audit session, so the count is traceable
      -- back to it.
      SELECT 'audit'::text,
             'Audit adjustment',
             a.created_at, a.qty_delta, b.batch_no,
             COALESCE(l.name, 'Main Store'),
             a.note, NULL, NULL
        FROM retail_stock_adjustments a
        LEFT JOIN stock_batches b ON b.id = a.batch_id
        LEFT JOIN stock_locations l ON l.id = a.location_id
       WHERE a.product_id = $1
         AND ($2::uuid IS NULL OR l.branch_id = $2 OR (l.branch_id IS NULL AND $2 = $3))
         AND a.reason_code IN ('audit_variance', 'count_variance')
      UNION ALL
      -- Transfers out (dispatched) — stock leaves the source.
      SELECT 'transfer_out'::text,
             t.transfer_no, t.dispatched_at, -tb.qty, tb.batch_no,
             COALESCE(fl.name, 'Main Store'),
             'To ' || COALESCE(tl.name, 'Main Store'),
             t.id, 'transfer'::text
        FROM stock_transfer_batches tb
        JOIN stock_transfer_items ti ON ti.id = tb.transfer_item_id
        JOIN stock_transfers t ON t.id = ti.transfer_id
        LEFT JOIN stock_locations fl ON fl.id = t.from_location_id
        LEFT JOIN stock_locations tl ON tl.id = t.to_location_id
       WHERE ti.product_id = $1 AND t.status IN ('in_transit', 'received')
         AND t.dispatched_at IS NOT NULL
         AND ($2::uuid IS NULL OR fl.branch_id = $2 OR (fl.branch_id IS NULL AND $2 = $3))
      UNION ALL
      -- Transfers in (received) — stock arrives at the destination.
      SELECT 'transfer_in'::text,
             t.transfer_no, t.received_at, tb.qty, tb.batch_no,
             COALESCE(tl.name, 'Main Store'),
             'From ' || COALESCE(fl.name, 'Main Store'),
             t.id, 'transfer'::text
        FROM stock_transfer_batches tb
        JOIN stock_transfer_items ti ON ti.id = tb.transfer_item_id
        JOIN stock_transfers t ON t.id = ti.transfer_id
        LEFT JOIN stock_locations fl ON fl.id = t.from_location_id
        LEFT JOIN stock_locations tl ON tl.id = t.to_location_id
       WHERE ti.product_id = $1 AND t.status = 'received'
         AND ($2::uuid IS NULL OR tl.branch_id = $2 OR (tl.branch_id IS NULL AND $2 = $3))
      UNION ALL
      -- Purchase returns sent back to the supplier.
      SELECT 'purchase_return'::text,
             r.return_no, COALESCE(r.sent_at, r.created_at), -l.qty,
             b.batch_no, COALESCE(loc.name, 'Main Store'),
             'Returned to ' || r.supplier_name,
             r.id, NULL
        FROM retail_purchase_return_lines l
        JOIN retail_purchase_returns r ON r.id = l.return_id
        LEFT JOIN stock_batches b ON b.id = l.batch_id
        LEFT JOIN stock_locations loc ON loc.id = b.location_id
       WHERE l.product_id = $1 AND r.status = 'sent'
         AND ($2::uuid IS NULL OR r.branch_id = $2 OR (r.branch_id IS NULL AND $2 = $3))
      UNION ALL
      -- Karkhana: raw material consumed by a production order.
      SELECT 'production_use'::text,
             o.order_no, c.created_at, -c.qty, b.batch_no,
             COALESCE(loc.name, 'Production'),
             'Used in production ' || o.order_no,
             o.id, 'production'::text
        FROM bakery_production_consumption c
        JOIN bakery_production_orders o ON o.id = c.production_order_id
        LEFT JOIN stock_batches b ON b.id = c.batch_id
        LEFT JOIN stock_locations loc ON loc.id = b.location_id
       WHERE c.ingredient_product_id = $1
         AND ($2::uuid IS NULL OR loc.branch_id = $2 OR (loc.branch_id IS NULL AND $2 = $3))
      UNION ALL
      -- Karkhana: finished goods produced (the finished batch itself
      -- carries no order link, so this row has no batch number — the
      -- batch is visible in the matrix and in lot recall). No
      -- location to attribute a branch to, so a branch filter
      -- cannot narrow this leg — bakery-only, and a retail tenant
      -- never has production rows.
      SELECT 'production'::text,
             o.order_no, o.completed_at, o.actual_yield_qty, NULL,
             'Production',
             'Finished goods from production ' || o.order_no,
             o.id, 'production'::text
        FROM bakery_production_orders o
        JOIN bakery_recipes r ON r.id = o.recipe_id
       WHERE o.status = 'completed' AND o.completed_at IS NOT NULL
         AND r.finished_product_id = $1 AND o.actual_yield_qty IS NOT NULL
    ) m
    ORDER BY at DESC, kind, ref
    LIMIT $4
    `,
    [productId, branchId, mainBranchId, Math.min(Math.max(limit, 1), 200)],
  );
  return res.rows.map((r) => ({
    kind: r.kind as MovementKind,
    ref: r.ref as string,
    at: r.at as string,
    qtyDelta: Number(r.qty_delta),
    batchNo: (r.batch_no as string | null) ?? null,
    locationName: (r.location_name as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    linkId: (r.link_id as string | null) ?? null,
    linkKind: (r.link_kind as MovementRow["linkKind"]) ?? null,
  }));
}

// ---------------------------------------------------------------------------
// Lot recall — every sale / usage of one batch.
// ---------------------------------------------------------------------------

export interface LotRecallUsage {
  kind: "sale" | "production_use" | "transfer_out" | "purchase_return" | "adjustment";
  ref: string;
  at: string;
  qty: number;
  note: string | null;
  linkId: string | null;
}

export interface LotRecall {
  batch: {
    id: string;
    product_id: string;
    product_name: string;
    sku: string;
    base_unit: string;
    batch_no: string;
    expiry_date: string | null;
    qty_on_hand: number;
    cost_paisa: number;
    location_name: string | null;
    markdown_percent: number | null;
  } | null;
  usages: LotRecallUsage[];
  total_used: number;
}

export async function fetchLotRecall(
  client: PoolClient,
  batchId: string,
): Promise<LotRecall> {
  const batchRes = await client.query(
    `SELECT b.id, b.product_id, p.name AS product_name, p.sku, p.base_unit,
            b.batch_no, b.expiry_date::text AS expiry_date,
            b.qty_on_hand, b.cost_paisa, b.markdown_percent,
            COALESCE(l.name, 'Main Store') AS location_name
       FROM stock_batches b
       JOIN products p ON p.id = b.product_id
       LEFT JOIN stock_locations l ON l.id = b.location_id
      WHERE b.id = $1`,
    [batchId],
  );
  if (batchRes.rowCount === 0) return { batch: null, usages: [], total_used: 0 };
  const b = batchRes.rows[0];
  const batch = {
    id: b.id as string,
    product_id: b.product_id as string,
    product_name: b.product_name as string,
    sku: b.sku as string,
    base_unit: b.base_unit as string,
    batch_no: b.batch_no as string,
    expiry_date: (b.expiry_date as string | null) ?? null,
    qty_on_hand: Number(b.qty_on_hand),
    cost_paisa: Number(b.cost_paisa),
    location_name: (b.location_name as string | null) ?? null,
    markdown_percent: (b.markdown_percent as number | null) ?? null,
  };
  const res = await client.query(
    `
    SELECT kind, ref, at, qty, note, link_id FROM (
      SELECT 'sale'::text AS kind,
             'Sale · Counter ' || s.counter_no AS ref,
             s.created_at AS at, sb.qty,
             CASE WHEN s.status = 'void' THEN 'Voided sale — stock was returned'
                  ELSE s.payment_method || ' sale' END AS note,
             s.id AS link_id
        FROM retail_sale_batches sb
        JOIN retail_sale_items i ON i.id = sb.sale_item_id
        JOIN retail_sales s ON s.id = i.sale_id
       WHERE sb.batch_id = $1
      UNION ALL
      SELECT 'production_use'::text, o.order_no, c.created_at, c.qty,
             'Used in production ' || o.order_no, o.id
        FROM bakery_production_consumption c
        JOIN bakery_production_orders o ON o.id = c.production_order_id
       WHERE c.batch_id = $1
      UNION ALL
      SELECT 'transfer_out'::text, t.transfer_no, t.dispatched_at, tb.qty,
             'To ' || COALESCE(tl.name, 'Main Store'), t.id
        FROM stock_transfer_batches tb
        JOIN stock_transfer_items ti ON ti.id = tb.transfer_item_id
        JOIN stock_transfers t ON t.id = ti.transfer_id
        LEFT JOIN stock_locations tl ON tl.id = t.to_location_id
       WHERE tb.batch_id = $1 AND t.status IN ('in_transit', 'received')
         AND t.dispatched_at IS NOT NULL
      UNION ALL
      SELECT 'purchase_return'::text, r.return_no,
             COALESCE(r.sent_at, r.created_at), l.qty,
             'Returned to ' || r.supplier_name, r.id
        FROM retail_purchase_return_lines l
        JOIN retail_purchase_returns r ON r.id = l.return_id
       WHERE l.batch_id = $1 AND r.status = 'sent'
      UNION ALL
      SELECT 'adjustment'::text, a.reason_code, a.created_at,
             ABS(a.qty_delta), a.note, NULL
        FROM retail_stock_adjustments a
       WHERE a.batch_id = $1
    ) u ORDER BY at DESC, kind, ref
    `,
    [batchId],
  );
  const usages: LotRecallUsage[] = res.rows.map((r) => ({
    kind: r.kind as LotRecallUsage["kind"],
    ref: r.ref as string,
    at: r.at as string,
    qty: Number(r.qty),
    note: (r.note as string | null) ?? null,
    linkId: (r.link_id as string | null) ?? null,
  }));
  // A voided sale's stock came back, so its quantity is not "used".
  // The sale row's note says so; the total counts only real usage.
  const totalUsed = usages
    .filter((u) => !(u.kind === "sale" && u.note?.startsWith("Voided sale")))
    .reduce((s, u) => s + u.qty, 0);
  return { batch, usages, total_used: totalUsed };
}

// ---------------------------------------------------------------------------
// Stock-by-location matrix.
// ---------------------------------------------------------------------------

export interface MatrixLocation {
  id: string | null;
  name: string;
}

export interface MatrixRow {
  product_id: string;
  name: string;
  sku: string;
  base_unit: string;
  /** qty per location id; null id = Main Store. */
  by_location: Record<string, number>;
  total_qty: number;
  batch_count: number;
  nearest_expiry: string | null;
}

export async function fetchStockMatrix(client: PoolClient): Promise<{
  locations: MatrixLocation[];
  rows: MatrixRow[];
}> {
  const locRes = await client.query(
    `SELECT id, name FROM stock_locations WHERE is_active = true ORDER BY name`,
  );
  const locations: MatrixLocation[] = [
    { id: null, name: "Main Store" },
    ...locRes.rows.map((r) => ({ id: r.id as string, name: r.name as string })),
  ];
  const res = await client.query(
    `SELECT p.id AS product_id, p.name, p.sku, p.base_unit,
            b.location_id,
            SUM(b.qty_on_hand) AS qty,
            COUNT(*) AS batch_count,
            MIN(b.expiry_date)::text AS nearest_expiry
       FROM stock_batches b
       JOIN products p ON p.id = b.product_id
      WHERE p.is_active = true
      GROUP BY p.id, p.name, p.sku, p.base_unit, b.location_id
      ORDER BY p.name, b.location_id NULLS FIRST`,
  );
  const byProduct = new Map<string, MatrixRow>();
  for (const r of res.rows) {
    const id = r.product_id as string;
    const row =
      byProduct.get(id) ??
      ({
        product_id: id,
        name: r.name as string,
        sku: r.sku as string,
        base_unit: r.base_unit as string,
        by_location: {},
        total_qty: 0,
        batch_count: 0,
        nearest_expiry: null,
      } as MatrixRow);
    const key = (r.location_id as string | null) ?? "main";
    row.by_location[key] = Number(r.qty);
    row.total_qty += Number(r.qty);
    row.batch_count += Number(r.batch_count);
    const exp = (r.nearest_expiry as string | null) ?? null;
    if (exp && (row.nearest_expiry === null || exp < row.nearest_expiry)) {
      row.nearest_expiry = exp;
    }
    byProduct.set(id, row);
  }
  return { locations, rows: [...byProduct.values()] };
}

// ---------------------------------------------------------------------------
// Near-expiry markdown.
// ---------------------------------------------------------------------------

export interface MarkdownBatch {
  batch_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  base_unit: string;
  batch_no: string;
  expiry_date: string | null;
  qty_on_hand: number;
  cost_paisa: number;
  retail_price_paisa: number;
  manual_percent: number | null;
  /** The percent that actually applies (manual wins, else the rule).
   *  fetchMarkdownBatches only returns batches where this is set —
   *  an unmarked batch never appears in the list. */
  effective_percent: number;
  /** 'manual' | 'rule' — why the batch is marked. */
  source: "manual" | "rule";
  location_name: string | null;
}

export async function fetchMarkdownBatches(
  client: PoolClient,
  rule: MarkdownRule,
  opts?: { productIds?: string[] },
): Promise<MarkdownBatch[]> {
  // (speed audit Dec 14) SQL superset filter: a batch can only be
  // marked when it carries a manual percent, or the rule is on and
  // its expiry is inside the rule window (generous day bounds —
  // effectiveMarkdownPercent below stays the exact truth). This
  // ran on EVERY counter load/search and scanned every batch with
  // stock joined to products. productIds scopes it to the counter
  // slice actually being returned.
  const values: unknown[] = [];
  let scopeSql = "";
  if (opts?.productIds !== undefined) {
    if (opts.productIds.length === 0) return [];
    values.push(opts.productIds);
    scopeSql = ` AND b.product_id = ANY($${values.length})`;
  }
  let ruleSql = "";
  if (rule.enabled) {
    const windowDays = Math.ceil(Math.max(rule.hoursBeforeExpiry, 0) / 24) + 1;
    values.push(windowDays);
    ruleSql = ` OR (b.expiry_date IS NOT NULL
              AND b.expiry_date >= (now() AT TIME ZONE 'Asia/Karachi')::date - 1
              AND b.expiry_date <= (now() AT TIME ZONE 'Asia/Karachi')::date + $${values.length}::int)`;
  }
  const res = await client.query(
    `SELECT b.id AS batch_id, b.product_id, p.name AS product_name, p.sku,
            p.base_unit, b.batch_no, b.expiry_date::text AS expiry_date,
            b.qty_on_hand, b.cost_paisa, p.retail_price_paisa,
            b.markdown_percent AS manual_percent,
            COALESCE(l.name, 'Main Store') AS location_name
       FROM stock_batches b
       JOIN products p ON p.id = b.product_id
       LEFT JOIN stock_locations l ON l.id = b.location_id
      WHERE b.qty_on_hand > 0 AND p.is_active = true${scopeSql}
        AND (b.markdown_percent IS NOT NULL${ruleSql})
      ORDER BY b.expiry_date NULLS LAST, p.name, b.batch_no`,
    values,
  );
  const now = new Date();
  const out: MarkdownBatch[] = [];
  for (const r of res.rows) {
    const manual = (r.manual_percent as number | null) ?? null;
    const eff = effectiveMarkdownPercent(
      {
        manualPercent: manual,
        expiryDate: (r.expiry_date as string | null) ?? null,
        qtyOnHand: Number(r.qty_on_hand),
      },
      rule,
      now,
    );
    if (eff === null) continue;
    out.push({
      batch_id: r.batch_id as string,
      product_id: r.product_id as string,
      product_name: r.product_name as string,
      sku: r.sku as string,
      base_unit: r.base_unit as string,
      batch_no: r.batch_no as string,
      expiry_date: (r.expiry_date as string | null) ?? null,
      qty_on_hand: Number(r.qty_on_hand),
      cost_paisa: Number(r.cost_paisa),
      retail_price_paisa: Number(r.retail_price_paisa),
      manual_percent: manual,
      effective_percent: eff,
      source: manual !== null && manual > 0 ? "manual" : "rule",
      location_name: (r.location_name as string | null) ?? null,
    });
  }
  return out;
}

/** Set (or clear with null) a batch's MANUAL markdown percent.
 *  The rule never writes — it is computed at read time — so this
 *  is the only markdown write, and clearing it returns the batch
 *  to the rule. */
export async function setBatchMarkdown(
  client: PoolClient,
  session: SessionClaims,
  batchId: string,
  percent: number | null,
): Promise<{ batch_id: string; markdown_percent: number | null } | { error: string; missing?: boolean }> {
  if (percent !== null && (!Number.isInteger(percent) || percent < 0 || percent > 100)) {
    return { error: "Markdown must be a whole percent between 0 and 100" };
  }
  const before = await client.query(
    `SELECT b.markdown_percent, b.product_id, p.retail_price_paisa
       FROM stock_batches b
       JOIN products p ON p.id = b.product_id
      WHERE b.id = $1 FOR UPDATE`,
    [batchId],
  );
  if (before.rowCount === 0) return { error: "Batch not found", missing: true };
  const oldPercent = before.rows[0].markdown_percent as number | null;
  const retailPaisa = Number(before.rows[0].retail_price_paisa);
  // (Price change history, owner Dec 8, 2026) The marked price is the
  // retail price less the markdown percent, computed at write time so
  // the history view can show old vs new marked price side by side.
  // Clearing the markdown returns the marked price to the full retail.
  const markedPaisa = (pct: number | null): number =>
    pct === null ? retailPaisa : Math.round((retailPaisa * (100 - pct)) / 100);
  const res = await client.query(
    `UPDATE stock_batches SET markdown_percent = $1, updated_at = now()
      WHERE id = $2 RETURNING id`,
    [percent, batchId],
  );
  if (res.rowCount === 0) return { error: "Batch not found", missing: true };
  await audit(client, session, "retail.markdown.set", "stock_batch", batchId, {
    product_id: before.rows[0].product_id as string,
    markdown_percent: { from: oldPercent, to: percent },
    retail_price_paisa: retailPaisa,
    marked_price_paisa: { from: markedPaisa(oldPercent), to: markedPaisa(percent) },
  });
  return { batch_id: batchId, markdown_percent: percent };
}

// ---------------------------------------------------------------------------
// Purchase-suggestion facts — one row per active product.
// ---------------------------------------------------------------------------

export async function fetchSuggestionFacts(
  client: PoolClient,
): Promise<SuggestionFact[]> {
  // (speed round 2) Candidates only: a product can be suggested
  // only with recent sales (velocity) or a reorder point it has
  // fallen to/below. The old shape ran a LATERAL last-supplier
  // probe for every one of 46,817 products; now it runs only for
  // candidates. Same suggestions out (buildPurchaseSuggestions
  // re-applies its exact rules to these facts).
  const res = await client.query(
    `WITH stock AS (
       SELECT product_id, SUM(qty_on_hand) AS stock_qty,
              SUM(qty_on_hand * cost_paisa) AS stock_value_paisa
         FROM stock_batches GROUP BY product_id
     ), sales AS (
       SELECT i.product_id, SUM(i.base_qty) AS units_sold_30d,
              MAX(s.created_at) AS last_sale_date
         FROM retail_sale_items i
         JOIN retail_sales s ON s.id = i.sale_id
        WHERE s.status = 'completed'
          AND s.created_at >= now() - interval '30 days'
        GROUP BY i.product_id
     ), candidates AS (
       SELECT p.id AS product_id, p.sku, p.name, p.base_unit,
              p.low_stock_alert, p.shelf_life_days,
              COALESCE(st.stock_qty, 0) AS stock_qty,
              COALESCE(st.stock_value_paisa, 0) AS stock_value_paisa,
              COALESCE(sa.units_sold_30d, 0) AS units_sold_30d,
              sa.last_sale_date
         FROM products p
         LEFT JOIN stock st ON st.product_id = p.id
         LEFT JOIN sales sa ON sa.product_id = p.id
        WHERE p.is_active = true
          AND (
            COALESCE(sa.units_sold_30d, 0) > 0
            OR (
              p.low_stock_alert IS NOT NULL AND p.low_stock_alert > 0
              AND COALESCE(st.stock_qty, 0) <= p.low_stock_alert
            )
          )
     )
     SELECT c.*, g.supplier_id AS last_supplier_id,
            g.supplier_name AS last_supplier_name,
            g.cost_paisa AS last_cost_paisa
       FROM candidates c
       LEFT JOIN LATERAL (
         SELECT i.supplier_id, i.supplier_name, gi.cost_paisa
           FROM retail_grn_items gi
           JOIN retail_grns i ON i.id = gi.grn_id
          WHERE gi.product_id = c.product_id AND i.status = 'posted'
          ORDER BY COALESCE(i.posted_at, i.created_at) DESC, gi.created_at DESC
          LIMIT 1
       ) g ON true
      ORDER BY c.name`,
  );
  return res.rows.map((r) => ({
    product_id: r.product_id as string,
    sku: r.sku as string,
    name: r.name as string,
    base_unit: r.base_unit as string,
    stock_qty: Number(r.stock_qty),
    stock_value_paisa: Number(r.stock_value_paisa),
    last_sale_date: (r.last_sale_date as string | null) ?? null,
    units_sold_30d: Number(r.units_sold_30d),
    lowStockAlert: (r.low_stock_alert as number | null) ?? null,
    shelfLifeDays: (r.shelf_life_days as number | null) ?? null,
    lastSupplierId: (r.last_supplier_id as string | null) ?? null,
    lastSupplierName: (r.last_supplier_name as string | null) ?? null,
    lastCostPaisa: r.last_cost_paisa === null ? null : Number(r.last_cost_paisa),
  }));
}
