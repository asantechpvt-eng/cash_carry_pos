// DB access for Retail Audit Stock (owner Dec 8, 2026) — the audit
// session and its product-level lines, on the existing stock-count
// tables (057). All queries run inside the caller's withTenant
// transaction, so RLS confines every read/write to the tenant.
//
// An audit is a retail_stock_counts row with count_type 'audit':
// one PRODUCT-level line per product (batch_id NULL, expected =
// pooled on-hand at audit start). The physical count is typed per
// line; variance = counted - expected (loss RED, gain GREEN).
// Adjust applies the variance through the same adjustment ledger
// every other stock correction uses (reason audit_variance,
// FEFO-aware via applyStockDelta) — no second stock-write path.
//
// Per-row Adjust is idempotent: a line with adjusted_at set is
// locked — applying it again is a no-op, never a double count.
// Finalize applies every remaining counted line and closes the
// session; uncounted lines simply were not audited and stay
// uncounted (no adjustment is invented for them).
//
// Branch: an audit carries the branch it audits. Stock reads and
// writes resolve through resolveBranchStockScope, so a Branch 2
// audit can never touch Branch 1 stock. Retail is branch-scoped
// since the Dec 8 branch switcher landed; a null branch (the
// "Whole shop" choice, owner/head-office) stays pooled across
// the tenant.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import {
  branchBatchWhereClause,
  resolveBranchStockScopePure,
  type BranchStockScope,
} from "@/lib/branch-stock";
import { computeVariance, roundQty3 } from "@/lib/retail-stock-counts";
import { applyStockDelta } from "@/lib/retail-stock-counts-store";
import type { CreateAuditInput } from "@/lib/retail-audit";
import { auditVarianceValuePaisa, maskAuditLineForBlind } from "@/lib/retail-audit";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

const AUDIT_HEAD_COLS =
  "id, location_id, branch_id, count_type, blind, status, audit_date, counted_by, remarks, created_by, finalized_by, finalized_at, created_at, updated_at";

// The same columns qualified for queries that JOIN branches
// (branches carries id/created_at/updated_at too — bare names
// would 500 with "column reference is ambiguous").
const AUDIT_HEAD_COLS_Q =
  "c.id, c.location_id, c.branch_id, c.count_type, c.blind, c.status, c.audit_date, c.counted_by, c.remarks, c.created_by, c.finalized_by, c.finalized_at, c.created_at, c.updated_at";

interface AuditScope {
  scope: BranchStockScope;
  locationId: string | null;
  branchName: string | null;
}

/**
 * Resolve the stock scope for an audit: the branch's locations
 * (for the FEFO pool) and the branch's store location (where a
 * positive variance creates a batch when the product has none).
 * branchId null = the whole tenant stock (pooled retail today).
 */
async function resolveAuditScope(
  client: PoolClient,
  tenantId: string,
  branchId: string | null,
): Promise<AuditScope> {
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [tenantId],
  );
  const branches = await client.query<{ id: string; code: string; name: string }>(
    "SELECT id, code, name FROM branches ORDER BY created_at",
  );
  const locations = await client.query<{ id: string; branch_id: string | null }>(
    "SELECT id, branch_id FROM stock_locations ORDER BY created_at",
  );
  const mainBranch = branches.rows.find((b) => b.code === "MAIN") ?? branches.rows[0] ?? null;
  const scope = resolveBranchStockScopePure({
    businessType: bt.rows[0]?.business_type ?? null,
    branchId,
    mainBranchId: mainBranch ? (mainBranch.id as string) : null,
    locations: locations.rows.map((l) => ({
      id: l.id as string,
      branch_id: (l.branch_id as string | null) ?? null,
    })),
  });
  const branchName =
    branchId === null
      ? null
      : ((branches.rows.find((b) => b.id === branchId)?.name as string | undefined) ?? null);
  const locationId =
    branchId === null
      ? null
      : ((locations.rows.find((l) => l.branch_id === branchId)?.id as string | undefined) ?? null);
  return { scope, locationId, branchName };
}

/** Pooled on-hand per product inside a scope (one row per product). */
async function fetchOnHandByProduct(
  client: PoolClient,
  scope: BranchStockScope,
): Promise<Map<string, number>> {
  const clause = branchBatchWhereClause(scope, 1);
  const res = await client.query(
    `SELECT product_id, SUM(qty_on_hand)::numeric AS on_hand
       FROM stock_batches WHERE 1 = 1${clause.sql}
      GROUP BY product_id`,
    clause.params,
  );
  const map = new Map<string, number>();
  for (const r of res.rows) map.set(r.product_id as string, num(r.on_hand));
  return map;
}

export interface AuditSummary {
  id: string;
  branch_id: string | null;
  branch_name: string | null;
  audit_date: string | null;
  counted_by: string | null;
  remarks: string | null;
  status: string;
  created_at: string;
  finalized_at: string | null;
  line_count: number;
  counted_count: number;
  applied_count: number;
  /** Which count this session is (owner Dec 12, 2026 — one list
   *  for the one count-and-adjust flow): 'audit' (product-level
   *  audit), 'full' (full count, batch-level lines) or 'cycle'
   *  (cycle count, batch-level lines). */
  count_type: string;
  /** Blind count: system stock stays hidden until a line is counted. */
  blind: boolean;
}

/**
 * The ONE session list for the one count-and-adjust flow (owner
 * Dec 12, 2026): every stock-count session — audit, full count
 * and cycle count — in one list, newest first. The old Stock
 * Counts tab showed the same rows under a second label (its list
 * had no count_type filter, so audit sessions appeared there
 * mislabelled "Full"); there is one place per job now. A
 * full/cycle row opens in the embedded count detail; an audit
 * row opens in the audit detail. Drafts stay drafts — nothing
 * here ever applies a variance.
 */
export async function fetchAudits(
  client: PoolClient,
  branchId?: string | null,
): Promise<AuditSummary[]> {
  const params: unknown[] = [];
  let where = "1 = 1";
  if (branchId !== undefined && branchId !== null) {
    params.push(branchId);
    where += ` AND c.branch_id = $${params.length}`;
  }
  const res = await client.query(
    `SELECT ${AUDIT_HEAD_COLS_Q},
            b.name AS branch_name,
            (SELECT count(*)::int FROM retail_stock_count_lines l WHERE l.count_id = c.id) AS line_count,
            (SELECT count(*)::int FROM retail_stock_count_lines l WHERE l.count_id = c.id AND l.counted_qty IS NOT NULL) AS counted_count,
            (SELECT count(*)::int FROM retail_stock_count_lines l WHERE l.count_id = c.id AND l.adjusted_at IS NOT NULL) AS applied_count
       FROM retail_stock_counts c
       LEFT JOIN branches b ON b.id = c.branch_id
      WHERE ${where}
      ORDER BY c.created_at DESC
      LIMIT 100`,
    params,
  );
  return res.rows.map((r) => ({
    id: r.id as string,
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: (r.branch_name as string | null) ?? null,
    audit_date: r.audit_date ? String(r.audit_date).slice(0, 10) : null,
    counted_by: (r.counted_by as string | null) ?? null,
    remarks: (r.remarks as string | null) ?? null,
    status: r.status as string,
    created_at: String(r.created_at),
    finalized_at: r.finalized_at ? String(r.finalized_at) : null,
    line_count: Number(r.line_count),
    counted_count: Number(r.counted_count),
    applied_count: Number(r.applied_count),
    count_type: r.count_type as string,
    blind: r.blind === true,
  }));
}

export interface AuditLineView {
  id: string;
  product_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category: string | null;
  base_unit: string;
  cost_paisa: number;
  /** System stock at audit start; null while a blind line is
   *  still uncounted (the server hides it — display masking
   *  alone would leak it in the JSON). */
  expected_qty: number | null;
  counted_qty: number | null;
  variance_qty: number | null;
  value_paisa: number | null;
  adjusted_at: string | null;
  adjusted_by_name: string | null;
  live_on_hand: number;
  /** Blind draft + not counted yet: system stock, variance and
   *  variance amount stay hidden on this line. */
  blind_hidden: boolean;
}

export interface AuditDetail extends AuditSummary {
  lines: AuditLineView[];
  page: number;
  page_size: number;
  total_lines: number;
  loss_qty: number;
  gain_qty: number;
  loss_value_paisa: number;
  gain_value_paisa: number;
}

export async function fetchAuditDetail(
  client: PoolClient,
  auditId: string,
  opts: { page?: number; pageSize?: number; q?: string; category?: string } = {},
): Promise<AuditDetail | null> {
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, opts.pageSize ?? 100));
  const head = await client.query(
    `SELECT ${AUDIT_HEAD_COLS_Q}, b.name AS branch_name
       FROM retail_stock_counts c
       LEFT JOIN branches b ON b.id = c.branch_id
      WHERE c.id = $1 AND c.count_type = 'audit'`,
    [auditId],
  );
  if (head.rowCount === 0) return null;
  const h = head.rows[0];
  const scope = await resolveAuditScope(client, h.tenant_id as string, (h.branch_id as string | null) ?? null);
  const filters: string[] = ["l.count_id = $1"];
  const params: unknown[] = [auditId];
  if (opts.q && opts.q.trim() !== "") {
    params.push(`%${opts.q.trim()}%`);
    filters.push(
      `(COALESCE(p.name, l.product_name, '') ILIKE $${params.length} OR COALESCE(p.sku, l.product_sku, '') ILIKE $${params.length} OR COALESCE(p.barcode, '') ILIKE $${params.length})`,
    );
  }
  if (opts.category && opts.category !== "all") {
    params.push(opts.category);
    if (opts.category === "__none__") filters.push("p.category IS NULL OR p.category = ''");
    else filters.push(`p.category = $${params.length}`);
  }
  const where = filters.join(" AND ");
  const totalRes = await client.query(
    `SELECT count(*)::int AS n FROM retail_stock_count_lines l LEFT JOIN products p ON p.id = l.product_id WHERE ${where}`,
    params,
  );
  const total = Number(totalRes.rows[0]?.n ?? 0);
  const offset = (page - 1) * pageSize;
  const lineParams = [...params, pageSize, offset];
  const linesRes = await client.query(
    `SELECT l.id, l.product_id, l.expected_qty, l.counted_qty, l.variance_qty, l.adjusted_at,
            COALESCE(p.sku, l.product_sku) AS sku, p.barcode,
            COALESCE(p.name, l.product_name) AS name, p.category, p.base_unit,
            COALESCE(l.cost_paisa, p.cost_paisa, 0) AS cost_paisa,
            u.full_name AS adjusted_by_name
       FROM retail_stock_count_lines l
       LEFT JOIN products p ON p.id = l.product_id
       LEFT JOIN users u ON u.id = l.adjusted_by
      WHERE ${where}
      ORDER BY COALESCE(p.name, l.product_name)
      LIMIT $${lineParams.length - 1} OFFSET $${lineParams.length}`,
    lineParams,
  );
  const onHand = await fetchOnHandByProduct(client, scope.scope);
  const blind = h.blind === true;
  const lines: AuditLineView[] = linesRes.rows.map((r) => {
    const expected = num(r.expected_qty);
    const counted = r.counted_qty === null ? null : num(r.counted_qty);
    const variance = counted === null ? null : Math.round((counted - expected) * 1000) / 1000;
    const cost = num(r.cost_paisa);
    const base: AuditLineView = {
      id: r.id as string,
      product_id: r.product_id as string,
      sku: r.sku as string,
      barcode: (r.barcode as string | null) ?? null,
      name: r.name as string,
      category: (r.category as string | null) ?? null,
      base_unit: r.base_unit as string,
      cost_paisa: cost,
      expected_qty: expected,
      counted_qty: counted,
      variance_qty: variance,
      value_paisa: variance === null ? null : auditVarianceValuePaisa(variance, cost),
      adjusted_at: r.adjusted_at ? String(r.adjusted_at) : null,
      adjusted_by_name: (r.adjusted_by_name as string | null) ?? null,
      live_on_hand: onHand.get(r.product_id as string) ?? 0,
      blind_hidden: false,
    };
    const masked = maskAuditLineForBlind(base, { blind, status: h.status as string });
    // A hidden line carries NO figures in the response (same rule
    // as the stock-count flow's shapeCountLineForView).
    if (masked.blind_hidden) {
      masked.expected_qty = null;
      masked.variance_qty = null;
      masked.value_paisa = null;
    }
    return masked;
  });
  // Session totals over ALL lines (not just this page).
  const totalsRes = await client.query(
    `SELECT l.expected_qty, l.counted_qty,
            COALESCE(l.cost_paisa, p.cost_paisa, 0) AS cost_paisa
       FROM retail_stock_count_lines l
       LEFT JOIN products p ON p.id = l.product_id
      WHERE l.count_id = $1 AND l.counted_qty IS NOT NULL`,
    [auditId],
  );
  let lossQty = 0;
  let gainQty = 0;
  let lossValue = 0;
  let gainValue = 0;
  for (const r of totalsRes.rows) {
    const v = Math.round((num(r.counted_qty) - num(r.expected_qty)) * 1000) / 1000;
    if (v < 0) {
      lossQty += -v;
      lossValue += auditVarianceValuePaisa(v, num(r.cost_paisa));
    } else if (v > 0) {
      gainQty += v;
      gainValue += auditVarianceValuePaisa(v, num(r.cost_paisa));
    }
  }
  const countsRes = await client.query(
    `SELECT (SELECT count(*)::int FROM retail_stock_count_lines l WHERE l.count_id = $1) AS line_count,
            (SELECT count(*)::int FROM retail_stock_count_lines l WHERE l.count_id = $1 AND l.counted_qty IS NOT NULL) AS counted_count,
            (SELECT count(*)::int FROM retail_stock_count_lines l WHERE l.count_id = $1 AND l.adjusted_at IS NOT NULL) AS applied_count`,
    [auditId],
  );
  return {
    id: h.id as string,
    branch_id: (h.branch_id as string | null) ?? null,
    branch_name: (h.branch_name as string | null) ?? null,
    audit_date: h.audit_date ? String(h.audit_date).slice(0, 10) : null,
    counted_by: (h.counted_by as string | null) ?? null,
    remarks: (h.remarks as string | null) ?? null,
    status: h.status as string,
    created_at: String(h.created_at),
    finalized_at: h.finalized_at ? String(h.finalized_at) : null,
    line_count: Number(countsRes.rows[0]?.line_count ?? 0),
    counted_count: Number(countsRes.rows[0]?.counted_count ?? 0),
    applied_count: Number(countsRes.rows[0]?.applied_count ?? 0),
    count_type: h.count_type as string,
    blind,
    lines,
    page,
    page_size: pageSize,
    total_lines: total,
    loss_qty: Math.round(lossQty * 1000) / 1000,
    gain_qty: Math.round(gainQty * 1000) / 1000,
    loss_value_paisa: lossValue,
    gain_value_paisa: gainValue,
  };
}

/**
 * Create an audit session: one product-level line per product in
 * scope (a category, an explicit product list, or the whole active
 * catalog), expected = pooled on-hand in the branch scope at this
 * moment. counted_by defaults to the current user's name;
 * remarks may be empty.
 */
export async function createAudit(
  client: PoolClient,
  session: SessionClaims,
  input: CreateAuditInput,
): Promise<{ audit: AuditDetail } | { error: string }> {
  if (input.branch_id) {
    const b = await client.query("SELECT id FROM branches WHERE id = $1", [input.branch_id]);
    if (b.rowCount === 0) return { error: "Branch not found" };
  }
  const scope = await resolveAuditScope(client, session.tenantId, input.branch_id);
  let countedBy = input.counted_by;
  if (!countedBy) {
    const me = await client.query<{ full_name: string | null }>(
      "SELECT full_name FROM users WHERE id = $1",
      [session.userId],
    );
    countedBy = me.rows[0]?.full_name ?? null;
  }
  const head = await client.query(
    `INSERT INTO retail_stock_counts
       (tenant_id, location_id, branch_id, count_type, blind, audit_date, counted_by, remarks, created_by)
     VALUES ($1,$2,$3,'audit',$4,$5,$6,$7,$8) RETURNING id`,
    [
      session.tenantId,
      scope.locationId,
      input.branch_id,
      input.blind,
      input.audit_date,
      countedBy,
      input.remarks,
      session.userId,
    ],
  );
  const auditId = head.rows[0].id as string;
  let productRows: { id: string }[];
  if (input.product_ids) {
    const res = await client.query<{ id: string }>(
      "SELECT id FROM products WHERE id = ANY($1) AND is_active = true ORDER BY name",
      [input.product_ids],
    );
    productRows = res.rows;
  } else if (input.category) {
    const res = await client.query<{ id: string }>(
      input.category === "__none__"
        ? "SELECT id FROM products WHERE is_active = true AND (category IS NULL OR category = '') ORDER BY name"
        : "SELECT id FROM products WHERE is_active = true AND category = $1 ORDER BY name",
      input.category === "__none__" ? [] : [input.category],
    );
    productRows = res.rows;
  } else {
    const res = await client.query<{ id: string }>(
      "SELECT id FROM products WHERE is_active = true ORDER BY name",
    );
    productRows = res.rows;
  }
  const onHand = await fetchOnHandByProduct(client, scope.scope);
  for (const p of productRows) {
    await client.query(
      `INSERT INTO retail_stock_count_lines (tenant_id, count_id, product_id, batch_id, expected_qty)
       VALUES ($1,$2,$3,NULL,$4)`,
      [session.tenantId, auditId, p.id, onHand.get(p.id) ?? 0],
    );
  }
  await audit(client, session, "retail.stock_audit.create", "retail_stock_count", auditId, {
    branch_id: input.branch_id,
    audit_date: input.audit_date,
    counted_by: countedBy,
    lines: productRows.length,
  });
  const detail = await fetchAuditDetail(client, auditId, {});
  if (!detail) return { error: "Audit could not be loaded after creation" };
  return { audit: detail };
}

/** Save physical counts on audit lines (draft only; an applied
 *  line is locked and refuses a new count). */
export async function saveAuditEntries(
  client: PoolClient,
  session: SessionClaims,
  auditId: string,
  lines: { line_id: string; counted_qty: number }[],
): Promise<{ audit: AuditDetail } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${AUDIT_HEAD_COLS} FROM retail_stock_counts WHERE id = $1 AND count_type = 'audit' FOR UPDATE`,
    [auditId],
  );
  if (head.rowCount === 0) return { error: "Audit not found", missing: true };
  if (head.rows[0].status !== "draft") return { error: "This audit has already been finalized" };
  for (const line of lines) {
    const existing = await client.query(
      "SELECT id, expected_qty, adjusted_at FROM retail_stock_count_lines WHERE id = $1 AND count_id = $2",
      [line.line_id, auditId],
    );
    if (existing.rowCount === 0) return { error: "One of the audit lines was not found" };
    if (existing.rows[0].adjusted_at !== null) {
      return { error: "One of the lines has already been adjusted — its count is locked" };
    }
    const variance = computeVariance(num(existing.rows[0].expected_qty), line.counted_qty);
    await client.query(
      `UPDATE retail_stock_count_lines
          SET counted_qty = $1, variance_qty = $2, updated_at = now()
        WHERE id = $3`,
      [line.counted_qty, variance, line.line_id],
    );
  }
  await client.query("UPDATE retail_stock_counts SET updated_at = now() WHERE id = $1", [auditId]);
  const detail = await fetchAuditDetail(client, auditId, {});
  if (!detail) return { error: "Audit could not be loaded after saving" };
  return { audit: detail };
}

function auditNote(head: Record<string, unknown>, reason?: string | null): string {
  const date = head.audit_date ? String(head.audit_date).slice(0, 10) : "";
  const parts = [`Audit${date ? ` ${date}` : ""}`];
  if (head.counted_by) parts.push(`counted by ${head.counted_by}`);
  if (reason) parts.push(reason);
  if (head.remarks) parts.push(String(head.remarks));
  return parts.join(" · ").slice(0, 500);
}

/** Apply ONE line's variance to stock. Idempotent: a line with
 *  adjusted_at set returns alreadyApplied and changes nothing. */
async function applyOneLine(
  client: PoolClient,
  session: SessionClaims,
  auditId: string,
  lineId: string,
  head: Record<string, unknown>,
  scope: AuditScope,
  reason: string,
): Promise<{ applied: boolean; alreadyApplied: boolean } | { error: string }> {
  const lineRes = await client.query(
    "SELECT id, product_id, expected_qty, counted_qty, adjusted_at FROM retail_stock_count_lines WHERE id = $1 AND count_id = $2 FOR UPDATE",
    [lineId, auditId],
  );
  if (lineRes.rowCount === 0) return { error: "Audit line not found" };
  const line = lineRes.rows[0];
  if (line.adjusted_at !== null) return { applied: false, alreadyApplied: true };
  if (line.counted_qty === null) return { error: "Count this line first — no physical count yet" };
  const variance = computeVariance(num(line.expected_qty), num(line.counted_qty));
  if (variance !== 0) {
    const applied = await applyStockDelta(
      client,
      session.tenantId,
      {
        productId: line.product_id as string,
        batchId: null,
        locationId: scope.locationId,
        delta: variance,
      },
      { scope: scope.scope },
    );
    if ("error" in applied) return { error: `Stock could not be adjusted: ${applied.error}` };
    await client.query(
      `INSERT INTO retail_stock_adjustments
         (tenant_id, product_id, batch_id, location_id, count_id, qty_delta, reason_code, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'audit_variance',$7,$8)`,
      [
        session.tenantId,
        line.product_id,
        applied.appliedBatchIds[0] ?? null,
        scope.locationId,
        auditId,
        variance,
        auditNote(head, reason),
        session.userId,
      ],
    );
  }
  await client.query(
    `UPDATE retail_stock_count_lines SET adjusted_at = now(), adjusted_by = $1, updated_at = now() WHERE id = $2`,
    [session.userId, lineId],
  );
  return { applied: true, alreadyApplied: false };
}

export async function applyAuditLine(
  client: PoolClient,
  session: SessionClaims,
  auditId: string,
  lineId: string,
  opts: { reason: string },
): Promise<{ audit: AuditDetail; alreadyApplied: boolean } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${AUDIT_HEAD_COLS} FROM retail_stock_counts WHERE id = $1 AND count_type = 'audit' FOR UPDATE`,
    [auditId],
  );
  if (head.rowCount === 0) return { error: "Audit not found", missing: true };
  if (head.rows[0].status !== "draft") return { error: "This audit has already been finalized" };
  const scope = await resolveAuditScope(client, session.tenantId, (head.rows[0].branch_id as string | null) ?? null);
  const outcome = await applyOneLine(client, session, auditId, lineId, head.rows[0], scope, opts.reason);
  if ("error" in outcome) return { error: outcome.error };
  await client.query("UPDATE retail_stock_counts SET updated_at = now() WHERE id = $1", [auditId]);
  await audit(client, session, "retail.stock_audit.apply_line", "retail_stock_count", auditId, {
    line_id: lineId,
    reason: opts.reason,
    already_applied: outcome.alreadyApplied,
  });
  const detail = await fetchAuditDetail(client, auditId, {});
  if (!detail) return { error: "Audit could not be loaded after applying" };
  return { audit: detail, alreadyApplied: outcome.alreadyApplied };
}

/**
 * Apply every counted line that is still pending. Preflight
 * first: a removal the branch stock cannot cover refuses the
 * whole apply BEFORE any write, so a failed apply never leaves
 * half the lines adjusted.
 */
export async function applyAuditRemaining(
  client: PoolClient,
  session: SessionClaims,
  auditId: string,
  opts: { reason: string; lineIds?: string[] },
): Promise<{ audit: AuditDetail; applied: number } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${AUDIT_HEAD_COLS} FROM retail_stock_counts WHERE id = $1 AND count_type = 'audit' FOR UPDATE`,
    [auditId],
  );
  if (head.rowCount === 0) return { error: "Audit not found", missing: true };
  if (head.rows[0].status !== "draft") return { error: "This audit has already been finalized" };
  const scope = await resolveAuditScope(client, session.tenantId, (head.rows[0].branch_id as string | null) ?? null);
  const pendingRes = await client.query(
    opts.lineIds
      ? `SELECT id, product_id, expected_qty, counted_qty
           FROM retail_stock_count_lines
          WHERE count_id = $1 AND id = ANY($2) AND counted_qty IS NOT NULL AND adjusted_at IS NULL
          ORDER BY product_id`
      : `SELECT id, product_id, expected_qty, counted_qty
           FROM retail_stock_count_lines
          WHERE count_id = $1 AND counted_qty IS NOT NULL AND adjusted_at IS NULL
          ORDER BY product_id`,
    opts.lineIds ? [auditId, opts.lineIds] : [auditId],
  );
  const onHand = await fetchOnHandByProduct(client, scope.scope);
  for (const raw of pendingRes.rows) {
    const variance = computeVariance(num(raw.expected_qty), num(raw.counted_qty));
    if (variance < 0 && (onHand.get(raw.product_id as string) ?? 0) + variance < 0) {
      return { error: "One line removes more stock than is on hand — check the counts and try again" };
    }
  }
  let applied = 0;
  for (const raw of pendingRes.rows) {
    const outcome = await applyOneLine(client, session, auditId, raw.id as string, head.rows[0], scope, opts.reason);
    if ("error" in outcome) return { error: outcome.error };
    if (outcome.applied) applied += 1;
  }
  await client.query("UPDATE retail_stock_counts SET updated_at = now() WHERE id = $1", [auditId]);
  await audit(client, session, "retail.stock_audit.apply_all", "retail_stock_count", auditId, {
    applied,
    reason: opts.reason,
    selected: opts.lineIds ? opts.lineIds.length : null,
  });
  const detail = await fetchAuditDetail(client, auditId, {});
  if (!detail) return { error: "Audit could not be loaded after applying" };
  return { audit: detail, applied };
}

/**
 * Reverse (void) one applied line (owner Dec 12, 2026): the
 * variance is written back with the opposite sign through the
 * same adjustment ledger (reason audit_variance, FEFO-aware via
 * applyStockDelta), and the line returns to pending so it can be
 * re-counted or re-applied. Works on draft AND finalized audits —
 * a finalized audit stays closed, only this line reopens. A
 * zero-variance line wrote no adjustment, so reversing it just
 * clears the applied mark. Reversing twice is a no-op: a line
 * that is not applied has nothing to reverse.
 */
export async function reverseAuditLine(
  client: PoolClient,
  session: SessionClaims,
  auditId: string,
  lineId: string,
  opts: { reason: string },
): Promise<{ audit: AuditDetail; reversed: boolean } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${AUDIT_HEAD_COLS} FROM retail_stock_counts WHERE id = $1 AND count_type = 'audit' FOR UPDATE`,
    [auditId],
  );
  if (head.rowCount === 0) return { error: "Audit not found", missing: true };
  const lineRes = await client.query(
    "SELECT id, product_id, expected_qty, counted_qty, adjusted_at FROM retail_stock_count_lines WHERE id = $1 AND count_id = $2 FOR UPDATE",
    [lineId, auditId],
  );
  if (lineRes.rowCount === 0) return { error: "Audit line not found" };
  const line = lineRes.rows[0];
  if (line.adjusted_at === null) return { error: "This line has not been applied — nothing to reverse" };
  if (line.counted_qty === null) return { error: "This line has no physical count" };
  const variance = computeVariance(num(line.expected_qty), num(line.counted_qty));
  if (variance !== 0) {
    const scope = await resolveAuditScope(client, session.tenantId, (head.rows[0].branch_id as string | null) ?? null);
    // A surplus reversal removes stock: refuse before any write
    // when the branch stock cannot cover it.
    if (variance > 0) {
      const onHand = await fetchOnHandByProduct(client, scope.scope);
      if ((onHand.get(line.product_id as string) ?? 0) - variance < 0) {
        return { error: "Reversing this line removes more stock than is on hand — check the stock and try again" };
      }
    }
    const applied = await applyStockDelta(
      client,
      session.tenantId,
      {
        productId: line.product_id as string,
        batchId: null,
        locationId: scope.locationId,
        delta: -variance,
      },
      { scope: scope.scope },
    );
    if ("error" in applied) return { error: `Stock could not be reversed: ${applied.error}` };
    await client.query(
      `INSERT INTO retail_stock_adjustments
         (tenant_id, product_id, batch_id, location_id, count_id, qty_delta, reason_code, note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,'audit_variance',$7,$8)`,
      [
        session.tenantId,
        line.product_id,
        applied.appliedBatchIds[0] ?? null,
        scope.locationId,
        auditId,
        -variance,
        `${auditNote(head.rows[0], opts.reason)} · Reversal`,
        session.userId,
      ],
    );
  }
  await client.query(
    `UPDATE retail_stock_count_lines SET adjusted_at = NULL, adjusted_by = NULL, updated_at = now() WHERE id = $1`,
    [lineId],
  );
  await client.query("UPDATE retail_stock_counts SET updated_at = now() WHERE id = $1", [auditId]);
  await audit(client, session, "retail.stock_audit.reverse_line", "retail_stock_count", auditId, {
    line_id: lineId,
    reason: opts.reason,
    variance,
  });
  const detail = await fetchAuditDetail(client, auditId, {});
  if (!detail) return { error: "Audit could not be loaded after reversing" };
  return { audit: detail, reversed: true };
}

/** Finalize: apply every remaining counted line, then close the
 *  session. Uncounted lines stay uncounted — they were not
 *  audited, so no adjustment is invented for them. */
export async function finalizeAudit(
  client: PoolClient,
  session: SessionClaims,
  auditId: string,
  opts: { reason: string },
): Promise<{ audit: AuditDetail } | { error: string; missing?: boolean }> {
  const applied = await applyAuditRemaining(client, session, auditId, { reason: opts.reason });
  if ("error" in applied) return applied;
  await client.query(
    `UPDATE retail_stock_counts
        SET status = 'finalized', finalized_by = $1, finalized_at = now(), updated_at = now()
      WHERE id = $2`,
    [session.userId, auditId],
  );
  await audit(client, session, "retail.stock_audit.finalize", "retail_stock_count", auditId, {
    applied: applied.applied,
    reason: opts.reason,
  });
  const detail = await fetchAuditDetail(client, auditId, {});
  if (!detail) return { error: "Audit could not be loaded after finalizing" };
  return { audit: detail };
}

/**
 * Barcode scan (owner Dec 8, 2026 — barcode-scan audit, option 3):
 * scan a barcode/SKU → the item's audit line, ready for its
 * physical count. A line already in this audit is returned as-is
 * (no duplicate row); a new product gets a fresh line with the
 * expected snapshot taken now. An unknown barcode is a plain
 * "not found" — the audit list is untouched.
 */
export async function scanAuditLine(
  client: PoolClient,
  session: SessionClaims,
  auditId: string,
  barcode: string,
): Promise<{ line: AuditLineView; existed: boolean } | { error: string; missing?: boolean; notFound?: boolean }> {
  const code = barcode.trim();
  if (code === "") return { error: "Scan a barcode first" };
  const head = await client.query(
    `SELECT ${AUDIT_HEAD_COLS} FROM retail_stock_counts WHERE id = $1 AND count_type = 'audit' FOR UPDATE`,
    [auditId],
  );
  if (head.rowCount === 0) return { error: "Audit not found", missing: true };
  if (head.rows[0].status !== "draft") return { error: "This audit has already been finalized" };
  // Alternate + nested (pack-unit) barcodes scan here too (owner
  // Dec 8, 2026 — Candela barcode completion): every code that
  // resolves at the counter resolves in the audit.
  const product = await client.query(
    `SELECT id FROM products WHERE is_active = true AND (
       barcode = $1 OR sku = $1
       OR id IN (SELECT product_id FROM product_barcodes WHERE barcode = $1)
       OR id IN (SELECT product_id FROM product_units WHERE barcode = $1)
     ) LIMIT 1`,
    [code],
  );
  if (product.rowCount === 0) return { error: "Item not found — check the barcode and try again", notFound: true };
  const productId = product.rows[0].id as string;
  const existing = await client.query(
    "SELECT id FROM retail_stock_count_lines WHERE count_id = $1 AND product_id = $2 AND batch_id IS NULL",
    [auditId, productId],
  );
  const scope = await resolveAuditScope(client, session.tenantId, (head.rows[0].branch_id as string | null) ?? null);
  let lineId: string;
  let existed = false;
  if ((existing.rowCount ?? 0) > 0) {
    lineId = existing.rows[0].id as string;
    existed = true;
  } else {
    const onHand = await fetchOnHandByProduct(client, scope.scope);
    const inserted = await client.query(
      `INSERT INTO retail_stock_count_lines (tenant_id, count_id, product_id, batch_id, expected_qty)
       VALUES ($1,$2,$3,NULL,$4) RETURNING id`,
      [session.tenantId, auditId, productId, onHand.get(productId) ?? 0],
    );
    lineId = inserted.rows[0].id as string;
  }
  // Load the scanned line directly (it may sit on any page of the
  // audit — the detail list is name-ordered, 100 per page).
  const onHand = await fetchOnHandByProduct(client, scope.scope);
  const lineRes = await client.query(
    `SELECT l.id, l.product_id, l.expected_qty, l.counted_qty, l.variance_qty, l.adjusted_at,
            COALESCE(p.sku, l.product_sku) AS sku, p.barcode,
            COALESCE(p.name, l.product_name) AS name, p.category, p.base_unit,
            COALESCE(l.cost_paisa, p.cost_paisa, 0) AS cost_paisa,
            u.full_name AS adjusted_by_name
       FROM retail_stock_count_lines l
       LEFT JOIN products p ON p.id = l.product_id
       LEFT JOIN users u ON u.id = l.adjusted_by
      WHERE l.id = $1`,
    [lineId],
  );
  if (lineRes.rowCount === 0) return { error: "Audit line could not be loaded after scanning" };
  const r = lineRes.rows[0];
  const expected = num(r.expected_qty);
  const counted = r.counted_qty === null ? null : num(r.counted_qty);
  const variance = counted === null ? null : Math.round((counted - expected) * 1000) / 1000;
  const cost = num(r.cost_paisa);
  const base: AuditLineView = {
    id: r.id as string,
    product_id: r.product_id as string,
    sku: r.sku as string,
    barcode: (r.barcode as string | null) ?? null,
    name: r.name as string,
    category: (r.category as string | null) ?? null,
    base_unit: r.base_unit as string,
    cost_paisa: cost,
    expected_qty: expected,
    counted_qty: counted,
    variance_qty: variance,
    value_paisa: variance === null ? null : auditVarianceValuePaisa(variance, cost),
    adjusted_at: r.adjusted_at ? String(r.adjusted_at) : null,
    adjusted_by_name: (r.adjusted_by_name as string | null) ?? null,
    live_on_hand: onHand.get(r.product_id as string) ?? 0,
    blind_hidden: false,
  };
  const line = maskAuditLineForBlind(base, {
    blind: head.rows[0].blind === true,
    status: head.rows[0].status as string,
  });
  if (line.blind_hidden) {
    line.expected_qty = null;
    line.variance_qty = null;
    line.value_paisa = null;
  }
  return { line, existed };
}

export interface AuditReportRow {
  session_id: string;
  audit_date: string | null;
  counted_by: string | null;
  branch_name: string | null;
  sku: string;
  name: string;
  expected_qty: number;
  counted_qty: number;
  variance_qty: number;
  value_paisa: number;
  /** Which count this line belongs to: 'audit', 'full' or 'cycle'
   *  (owner Dec 12, 2026 — one report for the one flow). */
  count_type: string;
  /** True when this line's variance was applied to stock. */
  applied: boolean;
}

export interface AuditReport {
  sessions: { id: string; audit_date: string | null; counted_by: string | null; branch_name: string | null; status: string; count_type: string }[];
  rows: AuditReportRow[];
  totals: {
    lines: number;
    loss_qty: number;
    gain_qty: number;
    loss_value_paisa: number;
    gain_value_paisa: number;
    net_value_paisa: number;
  };
}

/** Audit report: every counted line in the date range (audit_date
 *  — the count's own date, falling back to its creation date),
 *  with per-line variance + value, and loss/gain totals. Covers
 *  audits AND full/cycle counts (owner Dec 12, 2026 — one report
 *  for the one count-and-adjust flow). */
export async function fetchAuditReport(
  client: PoolClient,
  args: { from: string; to: string; branchId?: string | null; q?: string | null },
): Promise<AuditReport> {
  const params: unknown[] = [args.from, args.to];
  let where = "COALESCE(c.audit_date, c.created_at::date) >= $1 AND COALESCE(c.audit_date, c.created_at::date) <= $2";
  if (args.branchId) {
    params.push(args.branchId);
    where += ` AND c.branch_id = $${params.length}`;
  }
  const sessionsRes = await client.query(
    `SELECT c.id, COALESCE(c.audit_date, c.created_at::date)::text AS audit_date,
            c.counted_by, b.name AS branch_name, c.status, c.count_type
       FROM retail_stock_counts c
       LEFT JOIN branches b ON b.id = c.branch_id
      WHERE ${where}
      ORDER BY COALESCE(c.audit_date, c.created_at::date) DESC, c.created_at DESC`,
    params,
  );
  const sessionIds = sessionsRes.rows.map((r) => r.id as string);
  let rows: AuditReportRow[] = [];
  if (sessionIds.length > 0) {
    const rowParams: unknown[] = [sessionIds];
    let rowWhere = "l.count_id = ANY($1) AND l.counted_qty IS NOT NULL";
    if (args.q && args.q.trim() !== "") {
      rowParams.push(`%${args.q.trim()}%`);
      rowWhere += ` AND (COALESCE(p.name, l.product_name, '') ILIKE $${rowParams.length} OR COALESCE(p.sku, l.product_sku, '') ILIKE $${rowParams.length} OR COALESCE(p.barcode, '') ILIKE $${rowParams.length})`;
    }
    const rowsRes = await client.query(
      `SELECT l.count_id, COALESCE(c.audit_date, c.created_at::date)::text AS audit_date,
              c.counted_by, b.name AS branch_name, c.count_type,
              COALESCE(p.sku, l.product_sku) AS sku,
              COALESCE(p.name, l.product_name) AS name,
              l.expected_qty, l.counted_qty, l.adjusted_at,
              COALESCE(l.cost_paisa, p.cost_paisa, 0) AS cost_paisa
         FROM retail_stock_count_lines l
         JOIN retail_stock_counts c ON c.id = l.count_id
         LEFT JOIN products p ON p.id = l.product_id
         LEFT JOIN branches b ON b.id = c.branch_id
        WHERE ${rowWhere}
        ORDER BY audit_date DESC, COALESCE(p.name, l.product_name)`,
      rowParams,
    );
    rows = rowsRes.rows.map((r) => {
      const variance = Math.round((num(r.counted_qty) - num(r.expected_qty)) * 1000) / 1000;
      return {
        session_id: r.count_id as string,
        audit_date: (r.audit_date as string | null) ?? null,
        counted_by: (r.counted_by as string | null) ?? null,
        branch_name: (r.branch_name as string | null) ?? null,
        sku: r.sku as string,
        name: r.name as string,
        expected_qty: num(r.expected_qty),
        counted_qty: num(r.counted_qty),
        variance_qty: variance,
        value_paisa: auditVarianceValuePaisa(variance, num(r.cost_paisa)),
        count_type: r.count_type as string,
        applied: r.adjusted_at !== null && r.adjusted_at !== undefined,
      };
    });
  }
  let lossQty = 0;
  let gainQty = 0;
  let lossValue = 0;
  let gainValue = 0;
  for (const r of rows) {
    if (r.variance_qty < 0) {
      lossQty += -r.variance_qty;
      lossValue += r.value_paisa;
    } else if (r.variance_qty > 0) {
      gainQty += r.variance_qty;
      gainValue += r.value_paisa;
    }
  }
  return {
    sessions: sessionsRes.rows.map((r) => ({
      id: r.id as string,
      audit_date: (r.audit_date as string | null) ?? null,
      counted_by: (r.counted_by as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      status: r.status as string,
      count_type: r.count_type as string,
    })),
    rows,
    totals: {
      lines: rows.length,
      loss_qty: Math.round(lossQty * 1000) / 1000,
      gain_qty: Math.round(gainQty * 1000) / 1000,
      loss_value_paisa: lossValue,
      gain_value_paisa: gainValue,
      net_value_paisa: gainValue - lossValue,
    },
  };
}
