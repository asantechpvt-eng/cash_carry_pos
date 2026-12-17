// Price change history (owner Dec 8, 2026): when an item's price
// changed, who changed it, old vs new side by side.
//
// Built on the existing audit_log — no new table. The price write
// points already audit (product form, bulk prices, batch cost edit,
// markdown); this module reads those rows back and expands each one
// into one history entry per changed price field. Legacy rows written
// before the old price was logged get their old price backfilled from
// the previous price row for the same product; a row whose old price
// cannot be known is skipped, never guessed.
//
// Date rule (same as the audit trail): a row belongs to the range by
// its created_at in Asia/Karachi, never by UTC. The range filter
// applies AFTER the backfill chain: a row at the start of the range
// still needs its predecessor (outside the range) to know its old
// price.
import type { PoolClient } from "pg";

export type PriceHistoryField = "retail_price" | "wholesale_price" | "cost" | "markdown";
export type PriceHistorySource = "Product form" | "Bulk prices" | "Batch cost" | "Markdown";

export const PRICE_HISTORY_FIELD_LABELS: Record<PriceHistoryField, string> = {
  retail_price: "Retail price",
  wholesale_price: "Wholesale price",
  cost: "Cost",
  markdown: "Markdown",
};

export interface PriceHistoryRow {
  /** "<audit id>:<field>" — one entry per changed price field. */
  id: string;
  /** Numeric audit_log id, for newest-first ordering. */
  audit_id: number;
  /** ISO timestamp of the change. */
  at: string;
  product_id: string;
  sku: string;
  name: string;
  field: PriceHistoryField;
  old_paisa: number | null;
  new_paisa: number | null;
  /** Markdown only: the percent before/after. */
  old_percent: number | null;
  new_percent: number | null;
  actor_id: string | null;
  actor_name: string | null;
  source: PriceHistorySource;
  /** Batch cost / markdown only: the batch number. */
  batch_no: string | null;
  audit_action: string;
}

export const PRICE_HISTORY_ACTIONS = [
  "retail.product.create",
  "retail.product.update",
  "retail.price.bulk_update",
  "retail.stock.batch_edit",
  "retail.markdown.set",
] as const;

export const PRICE_HISTORY_SOURCES = ["product-form", "bulk", "batch-cost", "markdown"] as const;
export type PriceHistorySourceSlug = (typeof PRICE_HISTORY_SOURCES)[number];

const ACTIONS_BY_SOURCE: Record<PriceHistorySourceSlug, string[]> = {
  "product-form": ["retail.product.create", "retail.product.update"],
  bulk: ["retail.price.bulk_update"],
  "batch-cost": ["retail.stock.batch_edit"],
  markdown: ["retail.markdown.set"],
};

const SOURCE_BY_ACTION: Record<string, PriceHistorySource> = {
  "retail.product.create": "Product form",
  "retail.product.update": "Product form",
  "retail.price.bulk_update": "Bulk prices",
  "retail.stock.batch_edit": "Batch cost",
  "retail.markdown.set": "Markdown",
};

export function isPriceHistorySourceSlug(value: unknown): value is PriceHistorySourceSlug {
  return typeof value === "string" && (PRICE_HISTORY_SOURCES as readonly string[]).includes(value);
}

/** Raw audit rows fetch the lag chain over (newest 2000); the screen shows the latest 500 entries. */
export const PRICE_HISTORY_RAW_LIMIT = 2000;
export const PRICE_HISTORY_LIMIT = 500;

/** One audit_log row, normalised across the three details shapes. */
export interface NormalizedPriceAuditRow {
  id: string;
  created_at: string;
  action: string;
  details: Record<string, unknown>;
  actor_user_id: string | null;
  actor_name: string | null;
  product_id: string | null;
  sku: string | null;
  name: string | null;
  batch_no: string | null;
  /** New retail price, normalised across the details shapes (null when the row carries none). */
  new_retail: number | null;
  /** Explicit old retail price (new-format rows only). */
  old_retail_explicit: number | null;
}

function asNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asFromTo(value: unknown): { from: number | null; to: number | null } | null {
  const rec = asRecord(value);
  if (!rec || !("from" in rec) || !("to" in rec)) return null;
  return { from: asNum(rec.from), to: asNum(rec.to) };
}

const FIELD_KEYS = [
  { key: "retail_price_paisa", field: "retail_price" as const },
  { key: "wholesale_price_paisa", field: "wholesale_price" as const },
  { key: "cost_paisa", field: "cost" as const },
] as const;

/**
 * Expand normalised audit rows into one history entry per changed
 * price field, newest first. Pure — unit-tested in
 * retail-price-history.test.ts.
 *
 * Rules:
 * - create → one "Initial price" entry (old "—");
 * - update / bulk with before/after → one entry per changed field;
 * - legacy update rows (no before) → old price backfilled from the
 *   previous price row for the same product; a row with no
 *   predecessor is skipped, never guessed;
 * - batch edit → one "Batch cost" entry from changes.cost_paisa;
 * - markdown → one "Markdown" entry from marked_price_paisa (with
 *   the percent); legacy markdown rows without from/to are skipped.
 */
export function buildPriceHistoryEntries(rows: NormalizedPriceAuditRow[]): PriceHistoryRow[] {
  // Oldest first: the backfill chain needs the previous price row
  // for the same product.
  const ordered = [...rows].sort((a, b) =>
    a.created_at === b.created_at
      ? Number(a.id) - Number(b.id)
      : a.created_at < b.created_at
        ? -1
        : 1,
  );
  const prevRetail = new Map<string, number>();
  const entries: PriceHistoryRow[] = [];
  for (const row of ordered) {
    if (!row.product_id) continue;
    const source = SOURCE_BY_ACTION[row.action];
    if (!source) continue;
    const base = {
      product_id: row.product_id,
      sku: row.sku ?? "—",
      name: row.name ?? "—",
      actor_id: row.actor_user_id,
      actor_name: row.actor_name,
      source,
      batch_no: row.batch_no,
      audit_action: row.action,
      audit_id: Number(row.id),
      at: row.created_at,
    };
    if (row.action === "retail.product.create") {
      if (row.new_retail !== null) {
        entries.push({
          ...base,
          id: `${row.id}:retail_price`,
          field: "retail_price",
          old_paisa: null,
          new_paisa: row.new_retail,
          old_percent: null,
          new_percent: null,
        });
        prevRetail.set(row.product_id, row.new_retail);
      }
      continue;
    }
    if (row.action === "retail.product.update" || row.action === "retail.price.bulk_update") {
      const before = asRecord(row.details.before);
      const after = asRecord(row.details.after);
      if (before && after) {
        for (const { key, field } of FIELD_KEYS) {
          const oldV = asNum(before[key]);
          const newV = asNum(after[key]);
          if (oldV !== null && newV !== null && oldV !== newV) {
            entries.push({
              ...base,
              id: `${row.id}:${field}`,
              field,
              old_paisa: oldV,
              new_paisa: newV,
              old_percent: null,
              new_percent: null,
            });
          }
        }
      } else {
        const oldV = prevRetail.get(row.product_id) ?? null;
        if (oldV !== null && row.new_retail !== null && oldV !== row.new_retail) {
          entries.push({
            ...base,
            id: `${row.id}:retail_price`,
            field: "retail_price",
            old_paisa: oldV,
            new_paisa: row.new_retail,
            old_percent: null,
            new_percent: null,
          });
        }
      }
      if (row.new_retail !== null) prevRetail.set(row.product_id, row.new_retail);
      continue;
    }
    if (row.action === "retail.stock.batch_edit") {
      const changes = asRecord(row.details.changes);
      const cost = changes ? asFromTo(changes.cost_paisa) : null;
      if (cost && cost.from !== null && cost.to !== null && cost.from !== cost.to) {
        entries.push({
          ...base,
          id: `${row.id}:cost`,
          field: "cost",
          old_paisa: cost.from,
          new_paisa: cost.to,
          old_percent: null,
          new_percent: null,
        });
      }
      continue;
    }
    if (row.action === "retail.markdown.set") {
      const marked = asFromTo(row.details.marked_price_paisa);
      const pct = asFromTo(row.details.markdown_percent);
      if (marked && marked.from !== null && marked.to !== null && marked.from !== marked.to) {
        entries.push({
          ...base,
          id: `${row.id}:markdown`,
          field: "markdown",
          old_paisa: marked.from,
          new_paisa: marked.to,
          old_percent: pct?.from ?? null,
          new_percent: pct?.to ?? null,
        });
      }
      continue;
    }
  }
  // Newest first for the screen; same-timestamp entries keep
  // audit order (retail, then wholesale, then cost).
  const fieldOrder: Record<PriceHistoryField, number> = {
    retail_price: 0,
    wholesale_price: 1,
    cost: 2,
    markdown: 3,
  };
  entries.sort((a, b) =>
    a.at === b.at
      ? a.audit_id === b.audit_id
        ? fieldOrder[a.field] - fieldOrder[b.field]
        : b.audit_id - a.audit_id
      : a.at < b.at
        ? 1
        : -1,
  );
  return entries;
}

function isoOf(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value ?? "");
}

function pktDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

export async function fetchPriceChangeHistory(
  client: PoolClient,
  tenantId: string,
  from: string,
  to: string,
  opts?: {
    productId?: string | null;
    actorId?: string | null;
    source?: PriceHistorySourceSlug | null;
    branchId?: string | null;
  },
): Promise<{
  rows: PriceHistoryRow[];
  total: number;
  capped: boolean;
  actors: { id: string; name: string }[];
}> {
  // The audit_log RLS policy is the permissive PHASE-0 placeholder
  // (USING (true)) — tenant isolation here is the EXPLICIT
  // tenant_id filter below, never the policy. Do not remove it.
  const actions = opts?.source ? ACTIONS_BY_SOURCE[opts.source] : [...PRICE_HISTORY_ACTIONS];
  const params: unknown[] = [tenantId, actions];
  const where: string[] = [`a.tenant_id = $1`, `a.action = ANY($2)`];
  if (opts?.productId) {
    params.push(opts.productId);
    where.push(`COALESCE(p.id, pb.id) = $${params.length}`);
  }
  if (opts?.actorId) {
    params.push(opts.actorId);
    where.push(`a.actor_user_id = $${params.length}`);
  }
  // (Mix audit Dec 17, B2) Branch lock: bound staff see price
  // changes stamped/acted in their branch, plus the owner's
  // (catalog prices are chain-wide; another branch's staff
  // changes stay out).
  params.push(opts?.branchId ?? null);
  where.push(
    `($${params.length}::uuid IS NULL OR a.branch_id = $${params.length} OR EXISTS (SELECT 1 FROM users au LEFT JOIN roles ar ON ar.id = au.role_id WHERE au.id = a.actor_user_id AND (au.branch_id = $${params.length} OR lower(ar.name) = 'owner')))`,
  );
  const whereSql = where.join(" AND ");
  // No date filter here on purpose: the backfill chain needs each
  // row's predecessor, which may sit before the range. The range
  // applies to the expanded entries below.
  const res = await client.query(
    `SELECT a.id, a.created_at, a.action, a.details, a.actor_user_id,
            u.full_name AS actor_name,
            COALESCE(p.id, pb.id) AS product_id,
            COALESCE(p.sku, pb.sku) AS sku,
            COALESCE(p.name, pb.name) AS name,
            b.batch_no AS batch_no,
            CASE
              WHEN a.details ? 'after' THEN (a.details->'after'->>'retail_price_paisa')::bigint
              WHEN a.details ? 'retail_price_paisa' THEN (a.details->>'retail_price_paisa')::bigint
              ELSE NULL
            END AS new_retail,
            CASE
              WHEN a.details ? 'before' THEN (a.details->'before'->>'retail_price_paisa')::bigint
              ELSE NULL
            END AS old_retail_explicit
       FROM audit_log a
       LEFT JOIN users u ON u.id = a.actor_user_id
       LEFT JOIN products p ON p.id::text = a.entity_id AND a.entity_type = 'product'
       LEFT JOIN stock_batches b ON b.id::text = a.entity_id AND a.entity_type = 'stock_batch'
       LEFT JOIN products pb ON pb.id = b.product_id
      WHERE ${whereSql}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${PRICE_HISTORY_RAW_LIMIT}`,
    params,
  );
  const normalized: NormalizedPriceAuditRow[] = res.rows.map((r) => ({
    id: String(r.id),
    created_at: isoOf(r.created_at),
    action: r.action as string,
    details: (r.details ?? {}) as Record<string, unknown>,
    actor_user_id: (r.actor_user_id as string | null) ?? null,
    actor_name: (r.actor_name as string | null) ?? null,
    product_id: (r.product_id as string | null) ?? null,
    sku: (r.sku as string | null) ?? null,
    name: (r.name as string | null) ?? null,
    batch_no: (r.batch_no as string | null) ?? null,
    new_retail:
      r.new_retail === null || r.new_retail === undefined ? null : Number(r.new_retail),
    old_retail_explicit:
      r.old_retail_explicit === null || r.old_retail_explicit === undefined
        ? null
        : Number(r.old_retail_explicit),
  }));
  const all = buildPriceHistoryEntries(normalized);
  const inRange = all.filter((e) => {
    const d = pktDate(e.at);
    return d >= from && d <= to;
  });
  const capped = inRange.length > PRICE_HISTORY_LIMIT;
  const rows = inRange.slice(0, PRICE_HISTORY_LIMIT);
  const actorsRes = await client.query(
    `SELECT DISTINCT ON (u.id) u.id, u.full_name AS name
       FROM audit_log a
       JOIN users u ON u.id = a.actor_user_id
      WHERE a.tenant_id = $1
        AND a.action = ANY($2)
        AND (a.created_at AT TIME ZONE 'Asia/Karachi')::date >= $3::date
        AND (a.created_at AT TIME ZONE 'Asia/Karachi')::date <= $4::date
      ORDER BY u.id, u.full_name`,
    [tenantId, actions, from, to],
  );
  return {
    rows,
    total: inRange.length,
    capped,
    actors: actorsRes.rows.map((r) => ({ id: String(r.id), name: r.name as string })),
  };
}
