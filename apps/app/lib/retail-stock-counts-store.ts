// DB access for retail stock counts + the adjustment ledger
// (057, Wave 1 c4). All queries run inside the caller's withTenant
// transaction, so RLS confines every read/write to the tenant.
//
// Finalize rule: each counted line's variance (counted - expected)
// is applied to stock — the line's own batch when it names one,
// otherwise the product's batches FEFO-style via planFefoDelta
// (removals earliest-expiry first; additions onto the latest batch,
// or a fresh NO-BATCH batch when the product has none) — and one
// retail_stock_adjustments row per non-zero variance is written
// with reason count_variance. A variance that would drive a batch
// negative refuses the whole finalize.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import {
  branchBatchWhereClause,
  branchOfLocation,
  effectiveActorBranchId,
  fetchMainBranchId,
  filterBatchesToBranch,
  isBranchScopedBusinessType,
  resolveBranchStockScope,
  type BranchStockScope,
} from "@/lib/branch-stock";
import { NO_BATCH } from "@/lib/retail-stock";
import {
  computeVariance,
  planFefoDelta,
  roundQty3,
  shapeCountLineForView,
  type AdjustmentInput,
  type BatchEditInput,
  type CreateCountInput,
} from "@/lib/retail-stock-counts";
import { resolveRetailWave1Settings } from "@/lib/retail-wave1-settings";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/**
 * (Mix4 A) The branch this actor is bound to, or null for the
 * owner / a non-branch-scoped tenant. Stock edits (adjustment,
 * batch edit, count) had no branch lock at all: a Branch 1
 * counter's pooled adjustment drained Branch 2's earlier-expiry
 * batch, and a named Branch 2 batch could be adjusted or
 * repriced from Branch 1.
 */
export async function actorBoundBranchId(
  client: PoolClient,
  session: SessionClaims,
): Promise<string | null> {
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  if (!isBranchScopedBusinessType(bt.rows[0]?.business_type ?? null)) {
    return null;
  }
  const actor = await client.query<{
    branch_id: string | null;
    role_name: string | null;
  }>(
    `SELECT u.branch_id, lower(r.name) AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1`,
    [session.userId],
  );
  return effectiveActorBranchId(
    actor.rows[0]?.role_name ?? null,
    actor.rows[0]?.branch_id ?? null,
    await fetchMainBranchId(client, session.tenantId),
  );
}

function qtyRow<T extends Record<string, unknown>>(row: T): T {
  const rec = row as Record<string, unknown>;
  for (const key of ["expected_qty", "counted_qty", "variance_qty", "qty_on_hand", "qty_delta"]) {
    if (typeof rec[key] === "string") rec[key] = num(rec[key]);
  }
  return row;
}

const COUNT_COLS =
  "id, location_id, count_type, blind, status, created_by, finalized_by, finalized_at, created_at, updated_at";
const LINE_COLS =
  "id, count_id, product_id, batch_id, expected_qty, counted_qty, variance_qty, adjusted_at, adjusted_by, created_at, updated_at";
const ADJ_COLS =
  "id, product_id, batch_id, location_id, count_id, qty_delta, reason_code, note, created_by, approved_by, created_at";
// JOINed reads must qualify every column: products and stock_batches
// both carry id/created_at, so the bare ADJ_COLS list 500s with 42702
// "column reference is ambiguous" (live Stock Adjustments section,
// Nov 9 2026 — the section had never loaded since 057). ADJ_COLS
// itself stays bare: the INSERT ... RETURNING below is single-table.
const ADJ_SELECT_COLS =
  "a.id, a.product_id, a.batch_id, a.location_id, a.count_id, a.qty_delta, a.reason_code, a.note, a.created_by, a.approved_by, a.created_at";
// Same rule for count lines (fetchCountDetail joins the same tables).
const LINE_SELECT_COLS =
  "l.id, l.count_id, l.product_id, l.batch_id, l.expected_qty, l.counted_qty, l.variance_qty, l.created_at, l.updated_at";

/**
 * Apply a signed delta to stock inside the caller's transaction.
 * batchId set → that batch only. batchId null → FEFO pooled via
 * planFefoDelta (a positive delta with no batches creates a
 * NO-BATCH batch at the product's cost). Returns an error string
 * when the stock cannot cover a removal.
 *
 * (Phase B/D3) opts.scope narrows the deduction to one branch's
 * stock (resolveBranchStockScope): a named batch outside the scope
 * is refused, and the FEFO pool is filtered to the scope's
 * locations (the NULL pool counts only for the Main Branch).
 * Callers that pass no scope keep the pooled behaviour exactly —
 * stock counts and standalone adjustments are unchanged.
 */
export async function applyStockDelta(
  client: PoolClient,
  tenantId: string,
  args: {
    productId: string;
    batchId: string | null;
    locationId: string | null;
    delta: number;
  },
  opts?: { scope?: BranchStockScope },
): Promise<{ appliedBatchIds: string[] } | { error: string }> {
  const delta = roundQty3(args.delta);
  if (delta === 0) return { appliedBatchIds: [] };
  const scope = opts?.scope;
  if (args.batchId) {
    const batch = await client.query(
      "SELECT id, qty_on_hand, location_id FROM stock_batches WHERE id = $1 AND product_id = $2 FOR UPDATE",
      [args.batchId, args.productId],
    );
    if (batch.rowCount === 0) return { error: "The selected batch was not found for this product" };
    if (
      scope?.scoped &&
      filterBatchesToBranch(
        [
          {
            id: args.batchId,
            qty_on_hand: num(batch.rows[0].qty_on_hand),
            location_id: (batch.rows[0].location_id as string | null) ?? null,
          },
        ],
        scope,
      ).length === 0
    ) {
      return { error: "The selected batch is not in this branch's stock" };
    }
    const next = roundQty3(num(batch.rows[0].qty_on_hand) + delta);
    if (next < 0) return { error: "Insufficient stock in the selected batch for this adjustment" };
    await client.query(
      "UPDATE stock_batches SET qty_on_hand = $2, updated_at = now() WHERE id = $1",
      [args.batchId, next],
    );
    return { appliedBatchIds: [args.batchId] };
  }
  const clause =
    scope !== undefined ? branchBatchWhereClause(scope, 2) : { sql: "", params: [] as unknown[] };
  const batches = await client.query(
    `SELECT id, qty_on_hand FROM stock_batches
      WHERE product_id = $1${clause.sql}
      ORDER BY expiry_date NULLS LAST, received_at, id FOR UPDATE`,
    [args.productId, ...clause.params],
  );
  const batchRows = batches.rows.map((b) => ({ id: b.id as string, qty_on_hand: num(b.qty_on_hand) }));
  const plan = planFefoDelta(batchRows, delta);
  if (plan === null) return { error: "Insufficient stock for this adjustment" };
  if (plan.length === 0) {
    // Positive delta and no batches in scope — create a NO-BATCH
    // batch at the product's catalog cost so the stock has
    // somewhere to sit. (Mix4 A) A branch-scoped addition must
    // land in that branch: with no location named it takes the
    // branch's first location, never the NULL pool (which is the
    // Main Branch's — a Branch 2 surplus would have landed in
    // Branch 1). A scoped branch with no location at all refuses.
    let locationId = args.locationId;
    if (scope?.scoped && !locationId) {
      locationId = scope.locationIds[0] ?? null;
      if (!locationId && !scope.includeNullPool) {
        return { error: "This branch has no stock location yet — add one before adjusting stock" };
      }
    }
    const product = await client.query("SELECT cost_paisa FROM products WHERE id = $1", [args.productId]);
    if (product.rowCount === 0) return { error: "Product not found" };
    const inserted = await client.query(
      `INSERT INTO stock_batches (tenant_id, product_id, batch_no, qty_on_hand, cost_paisa, location_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [tenantId, args.productId, NO_BATCH, delta, num(product.rows[0].cost_paisa), locationId],
    );
    return { appliedBatchIds: [inserted.rows[0].id as string] };
  }
  const applied: string[] = [];
  for (const step of plan) {
    await client.query(
      "UPDATE stock_batches SET qty_on_hand = qty_on_hand + $2, updated_at = now() WHERE id = $1",
      [step.batch_id, step.delta],
    );
    applied.push(step.batch_id);
  }
  return { appliedBatchIds: applied };
}

export async function fetchCounts(client: PoolClient) {
  const res = await client.query(
    `SELECT ${COUNT_COLS},
            (SELECT count(*)::int FROM retail_stock_count_lines l WHERE l.count_id = c.id) AS line_count
       FROM retail_stock_counts c ORDER BY created_at DESC LIMIT 100`,
  );
  return res.rows;
}

export async function fetchCountDetail(client: PoolClient, countId: string) {
  const head = await client.query(`SELECT ${COUNT_COLS} FROM retail_stock_counts WHERE id = $1`, [countId]);
  if (head.rowCount === 0) return null;
  const count = head.rows[0];
  const lines = await client.query(
    `SELECT ${LINE_SELECT_COLS}, COALESCE(p.name, l.product_name) AS product_name,
            COALESCE(p.sku, l.product_sku) AS product_sku, p.base_unit,
            b.batch_no AS batch_no
       FROM retail_stock_count_lines l
       LEFT JOIN products p ON p.id = l.product_id
       LEFT JOIN stock_batches b ON b.id = l.batch_id
      WHERE l.count_id = $1 ORDER BY COALESCE(p.name, l.product_name), b.expiry_date NULLS LAST, b.received_at`,
    [countId],
  );
  const shaped = lines.rows.map((r) =>
    shapeCountLineForView(qtyRow(r), { blind: count.blind === true, status: count.status as string }),
  );
  return { ...count, lines: shaped };
}

/**
 * Create a draft count: snapshot expected quantities from the
 * batches at the chosen location (all batches when no location is
 * given; a location matches batches whose location_id is that
 * location, with the main-store pool being location_id NULL when
 * the caller passes no location). One line per batch, plus one
 * pooled line (expected 0) per product with no batches in scope,
 * so a full count can record stock found for a product the system
 * thinks is empty.
 */
export async function createCount(
  client: PoolClient,
  session: SessionClaims,
  input: CreateCountInput,
): Promise<{ count: Awaited<ReturnType<typeof fetchCountDetail>> } | { error: string }> {
  if (input.location_id) {
    const loc = await client.query("SELECT id FROM stock_locations WHERE id = $1", [input.location_id]);
    if (loc.rowCount === 0) return { error: "Location not found" };
  }
  // (Mix4 A) Branch lock: bound staff count only their own
  // branch — a named location must be theirs, and a location-less
  // count snapshots only their branch's batches (it used to
  // snapshot every branch, so finalizing moved the other
  // branch's stock too).
  const boundBranchId = await actorBoundBranchId(client, session);
  if (boundBranchId !== null && input.location_id) {
    const locBranch = await branchOfLocation(client, session.tenantId, input.location_id);
    if (locBranch !== boundBranchId) {
      return { error: "The count location belongs to another branch — staff can only count their own branch" };
    }
  }
  const settingsRes = await client.query(
    "SELECT retail_blind_counts_enabled FROM tenant_settings LIMIT 1",
  );
  const settings = resolveRetailWave1Settings(settingsRes.rows[0] ?? null);
  const blind = input.blind ?? settings.retail_blind_counts_enabled;

  const head = await client.query(
    `INSERT INTO retail_stock_counts (tenant_id, location_id, count_type, blind, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [session.tenantId, input.location_id, input.count_type, blind, session.userId],
  );
  const countId = head.rows[0].id as string;

  const boundScope =
    boundBranchId !== null && !input.location_id
      ? await resolveBranchStockScope(client, session.tenantId, boundBranchId)
      : null;
  const boundClause = boundScope
    ? branchBatchWhereClause(boundScope, 1)
    : { sql: "", params: [] as unknown[] };
  const batches = input.location_id
    ? await client.query(
        `SELECT id, product_id, qty_on_hand FROM stock_batches
          WHERE location_id = $1 ORDER BY product_id, expiry_date NULLS LAST, received_at`,
        [input.location_id],
      )
    : await client.query(
        `SELECT id, product_id, qty_on_hand FROM stock_batches
          WHERE 1 = 1${boundClause.sql}
          ORDER BY product_id, expiry_date NULLS LAST, received_at`,
        boundClause.params,
      );
  const productsWithBatches = new Set<string>();
  for (const batch of batches.rows) {
    productsWithBatches.add(batch.product_id as string);
    await client.query(
      `INSERT INTO retail_stock_count_lines (tenant_id, count_id, product_id, batch_id, expected_qty)
       VALUES ($1,$2,$3,$4,$5)`,
      [session.tenantId, countId, batch.product_id, batch.id, num(batch.qty_on_hand)],
    );
  }
  if (input.count_type === "full") {
    const products = await client.query("SELECT id FROM products WHERE is_active = true ORDER BY name");
    for (const product of products.rows) {
      if (productsWithBatches.has(product.id as string)) continue;
      await client.query(
        `INSERT INTO retail_stock_count_lines (tenant_id, count_id, product_id, batch_id, expected_qty)
         VALUES ($1,$2,$3,NULL,0)`,
        [session.tenantId, countId, product.id],
      );
    }
  }
  await audit(client, session, "retail.stock_count.create", "retail_stock_count", countId, {
    count_type: input.count_type,
    blind,
    location_id: input.location_id,
    lines: batches.rows.length,
  });
  return { count: await fetchCountDetail(client, countId) };
}

export async function saveCountEntry(
  client: PoolClient,
  session: SessionClaims,
  countId: string,
  lines: { line_id: string; counted_qty: number }[],
): Promise<{ count: Awaited<ReturnType<typeof fetchCountDetail>> } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${COUNT_COLS} FROM retail_stock_counts WHERE id = $1 FOR UPDATE`,
    [countId],
  );
  if (head.rowCount === 0) return { error: "Stock count not found", missing: true };
  if (head.rows[0].status !== "draft") return { error: "This count has already been finalized" };
  // (Mix4 A) Validate every line before writing any: withTenant
  // commits a returned error, so updating line 1 then failing on
  // line 2 would commit a half-saved count.
  const validated: { line_id: string; counted_qty: number; variance: number }[] = [];
  for (const line of lines) {
    const existing = await client.query(
      "SELECT id, expected_qty FROM retail_stock_count_lines WHERE id = $1 AND count_id = $2",
      [line.line_id, countId],
    );
    if (existing.rowCount === 0) return { error: "One of the count lines was not found" };
    validated.push({
      line_id: line.line_id,
      counted_qty: line.counted_qty,
      variance: computeVariance(num(existing.rows[0].expected_qty), line.counted_qty),
    });
  }
  for (const line of validated) {
    await client.query(
      `UPDATE retail_stock_count_lines
          SET counted_qty = $1, variance_qty = $2, updated_at = now()
        WHERE id = $3`,
      [line.counted_qty, line.variance, line.line_id],
    );
  }
  await client.query("UPDATE retail_stock_counts SET updated_at = now() WHERE id = $1", [countId]);
  return { count: await fetchCountDetail(client, countId) };
}

export async function finalizeCount(
  client: PoolClient,
  session: SessionClaims,
  countId: string,
  opts?: { approvedBy?: string | null },
): Promise<{ count: Awaited<ReturnType<typeof fetchCountDetail>> } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${COUNT_COLS} FROM retail_stock_counts WHERE id = $1 FOR UPDATE`,
    [countId],
  );
  if (head.rowCount === 0) return { error: "Stock count not found", missing: true };
  if (head.rows[0].status !== "draft") return { error: "This count has already been finalized" };
  const linesRes = await client.query(
    `SELECT ${LINE_COLS} FROM retail_stock_count_lines WHERE count_id = $1`,
    [countId],
  );
  const uncounted = linesRes.rows.filter((l) => l.counted_qty === null);
  if (uncounted.length > 0) {
    return { error: `${uncounted.length} line(s) have not been counted yet` };
  }
  // (Mix4 A) Branch scope + preflight. The count's location (or
  // the bound actor's branch) scopes every pooled variance, so a
  // Branch 1 count never draws Branch 2 stock. Every removal is
  // checked against current stock BEFORE any write: withTenant
  // commits a returned error, so applying line 1 then failing
  // line 2 used to commit line 1's variance with the count still
  // draft — a retry applied it again.
  const countLocationId = (head.rows[0].location_id as string | null) ?? null;
  const boundBranchId = await actorBoundBranchId(client, session);
  const countBranchId = countLocationId
    ? await branchOfLocation(client, session.tenantId, countLocationId)
    : boundBranchId;
  if (
    boundBranchId !== null &&
    countBranchId !== null &&
    countBranchId !== boundBranchId
  ) {
    return { error: "This count belongs to another branch — staff can only finalize their own branch's count" };
  }
  const scope = countBranchId
    ? await resolveBranchStockScope(client, session.tenantId, countBranchId)
    : undefined;
  const pending = linesRes.rows
    .map((raw) => qtyRow(raw))
    .filter((line) => (line as Record<string, unknown>).adjusted_at == null)
    .map((line) => ({
      line,
      variance: computeVariance(num(line.expected_qty), num(line.counted_qty)),
    }))
    .filter(({ variance }) => variance !== 0);
  const batchDemand = new Map<string, { productId: string; qty: number }>();
  const poolDemand = new Map<string, number>();
  for (const { line, variance } of pending) {
    if (variance >= 0) continue;
    const batchId = (line.batch_id as string | null) ?? null;
    if (batchId) {
      const cur = batchDemand.get(batchId) ?? {
        productId: line.product_id as string,
        qty: 0,
      };
      cur.qty = roundQty3(cur.qty - variance);
      batchDemand.set(batchId, cur);
    } else {
      poolDemand.set(
        line.product_id as string,
        roundQty3((poolDemand.get(line.product_id as string) ?? 0) - variance),
      );
    }
  }
  for (const [batchId, demand] of batchDemand) {
    const batch = await client.query(
      "SELECT id, qty_on_hand, location_id FROM stock_batches WHERE id = $1 AND product_id = $2 FOR UPDATE",
      [batchId, demand.productId],
    );
    if (batch.rowCount === 0) {
      return { error: "Count variance could not be applied: The selected batch was not found for this product" };
    }
    if (
      scope?.scoped &&
      filterBatchesToBranch(
        [{
          id: batchId,
          qty_on_hand: num(batch.rows[0].qty_on_hand),
          location_id: (batch.rows[0].location_id as string | null) ?? null,
        }],
        scope,
      ).length === 0
    ) {
      return { error: "Count variance could not be applied: The selected batch is not in this branch's stock" };
    }
    if (num(batch.rows[0].qty_on_hand) < demand.qty - 1e-9) {
      return { error: "Count variance could not be applied: Insufficient stock in the selected batch for this adjustment" };
    }
  }
  for (const [productId, qty] of poolDemand) {
    const clause = scope
      ? branchBatchWhereClause(scope, 2)
      : { sql: "", params: [] as unknown[] };
    const batches = await client.query(
      `SELECT id, qty_on_hand FROM stock_batches
        WHERE product_id = $1${clause.sql}
        ORDER BY expiry_date NULLS LAST, received_at, id FOR UPDATE`,
      [productId, ...clause.params],
    );
    const available = batches.rows.reduce(
      (sum, b) => sum + Math.max(0, num(b.qty_on_hand)),
      0,
    );
    const namedQty = [...batchDemand.values()]
      .filter((d) => d.productId === productId)
      .reduce((sum, d) => sum + d.qty, 0);
    if (available - namedQty < qty - 1e-9) {
      return { error: "Count variance could not be applied: Insufficient stock for this adjustment" };
    }
  }
  let adjustments = 0;
  const applyOrder = [...pending].sort(
    (a, b) => Number(b.line.batch_id != null) - Number(a.line.batch_id != null),
  );
  for (const { line, variance } of applyOrder) {
    const applied = await applyStockDelta(client, session.tenantId, {
      productId: line.product_id as string,
      batchId: (line.batch_id as string | null) ?? null,
      locationId: countLocationId,
      delta: variance,
    }, { scope });
    if ("error" in applied) {
      return { error: `Count variance could not be applied: ${applied.error}` };
    }
    await client.query(
      `INSERT INTO retail_stock_adjustments
         (tenant_id, product_id, batch_id, location_id, count_id, qty_delta, reason_code, note, created_by, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,'count_variance',$7,$8,$9)`,
      [
        session.tenantId,
        line.product_id,
        line.batch_id ?? applied.appliedBatchIds[0] ?? null,
        head.rows[0].location_id ?? null,
        countId,
        variance,
        "Recorded at stock count finalization",
        session.userId,
        opts?.approvedBy ?? null,
      ],
    );
    // Mark the line applied in the same commit, so any retry
    // after a later failure can never apply this variance twice.
    await client.query(
      "UPDATE retail_stock_count_lines SET adjusted_at = now(), adjusted_by = $1, updated_at = now() WHERE id = $2",
      [session.userId, line.id],
    );
    adjustments += 1;
  }
  await client.query(
    `UPDATE retail_stock_counts
        SET status = 'finalized', finalized_by = $1, finalized_at = now(), updated_at = now()
      WHERE id = $2`,
    [session.userId, countId],
  );
  await audit(client, session, "retail.stock_count.finalize", "retail_stock_count", countId, {
    lines: linesRes.rows.length,
    adjustments,
    ...(opts?.approvedBy ? { approved_by: opts.approvedBy } : {}),
  });
  return { count: await fetchCountDetail(client, countId) };
}

export interface CountVarianceLine {
  line_id: string;
  product_id: string;
  variance_qty: number;
  cost_paisa: number;
  /** |variance_qty| × batch cost, in paisa — the money at stake on
   *  this line. */
  value_paisa: number;
}

/**
 * Value every counted line's variance at its batch cost (165,
 * Phase 2 — count variance approval). A line with its own batch
 * uses that batch's cost; a batch-less line uses the product's
 * earliest-expiry batch (the batch a removal would draw from
 * first). A line whose product has no batch at all values at 0 —
 * there is no stock to be wrong about. The caller compares the
 * largest value against the tenant's variance threshold; the
 * valuation is an approval trigger, not an accounting posting.
 */
export async function fetchCountVarianceValue(
  client: PoolClient,
  countId: string,
): Promise<{ maxVariancePaisa: number; lines: CountVarianceLine[] }> {
  const res = await client.query(
    `SELECT l.id AS line_id, l.product_id, l.variance_qty,
            COALESCE(b.cost_paisa, pb.cost_paisa, 0) AS cost_paisa
       FROM retail_stock_count_lines l
       LEFT JOIN stock_batches b ON b.id = l.batch_id
       LEFT JOIN LATERAL (
         SELECT cost_paisa FROM stock_batches
          WHERE product_id = l.product_id
          ORDER BY expiry_date NULLS LAST, created_at ASC
          LIMIT 1
       ) pb ON true
      WHERE l.count_id = $1 AND l.counted_qty IS NOT NULL`,
    [countId],
  );
  const lines: CountVarianceLine[] = res.rows.map((r) => {
    const varianceQty = num(r.variance_qty);
    const costPaisa = num(r.cost_paisa);
    return {
      line_id: r.line_id as string,
      product_id: r.product_id as string,
      variance_qty: varianceQty,
      cost_paisa: costPaisa,
      value_paisa: Math.round(Math.abs(varianceQty) * costPaisa),
    };
  });
  const maxVariancePaisa = lines.reduce((m, l) => Math.max(m, l.value_paisa), 0);
  return { maxVariancePaisa, lines };
}

// ---------------------------------------------------------------------------
// Standalone adjustments
// ---------------------------------------------------------------------------

export async function fetchAdjustments(client: PoolClient) {
  const res = await client.query(
    `SELECT ${ADJ_SELECT_COLS}, COALESCE(p.name, a.product_name) AS product_name,
            COALESCE(p.sku, a.product_sku) AS product_sku, p.base_unit,
            b.batch_no AS batch_no
       FROM retail_stock_adjustments a
       LEFT JOIN products p ON p.id = a.product_id
       LEFT JOIN stock_batches b ON b.id = a.batch_id
      ORDER BY a.created_at DESC LIMIT 200`,
  );
  return res.rows.map((r) => qtyRow(r));
}

export async function createAdjustment(
  client: PoolClient,
  session: SessionClaims,
  input: AdjustmentInput,
): Promise<{ adjustment: Record<string, unknown> } | { error: string }> {
  const product = await client.query("SELECT id FROM products WHERE id = $1", [input.product_id]);
  if (product.rowCount === 0) return { error: "Product not found" };
  if (input.location_id) {
    const loc = await client.query("SELECT id FROM stock_locations WHERE id = $1", [input.location_id]);
    if (loc.rowCount === 0) return { error: "Location not found" };
  }
  // (Mix4 A) Branch lock: bound staff adjust only their own
  // branch's stock — pooled FEFO is scoped to it and a named
  // batch/location outside it is refused. The owner naming a
  // location scopes the pool to that location's branch; the
  // owner naming neither keeps the pooled whole-shop adjustment.
  const boundBranchId = await actorBoundBranchId(client, session);
  let scopeBranchId = boundBranchId;
  if (input.location_id) {
    const locBranch = await branchOfLocation(client, session.tenantId, input.location_id);
    if (boundBranchId !== null && locBranch !== boundBranchId) {
      return { error: "The adjustment location belongs to another branch — staff can only adjust their own branch's stock" };
    }
    scopeBranchId = scopeBranchId ?? locBranch;
  }
  const scope = scopeBranchId
    ? await resolveBranchStockScope(client, session.tenantId, scopeBranchId)
    : undefined;
  const applied = await applyStockDelta(client, session.tenantId, {
    productId: input.product_id,
    batchId: input.batch_id,
    locationId: input.location_id,
    delta: input.qty_delta,
  }, { scope });
  if ("error" in applied) return { error: applied.error };
  const res = await client.query(
    `INSERT INTO retail_stock_adjustments
       (tenant_id, product_id, batch_id, location_id, qty_delta, reason_code, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${ADJ_COLS}`,
    [
      session.tenantId,
      input.product_id,
      input.batch_id ?? applied.appliedBatchIds[0] ?? null,
      input.location_id,
      input.qty_delta,
      input.reason_code,
      input.note,
      session.userId,
    ],
  );
  const adjustment = qtyRow(res.rows[0]);
  await audit(client, session, "retail.stock.adjust", "product", input.product_id, {
    qty_delta: input.qty_delta,
    reason_code: input.reason_code,
    batch_id: adjustment.batch_id,
  });
  return { adjustment };
}

/** (Mix4 A) Bound staff may only touch their own branch's
 *  batches. Returns the refusal, or null when allowed/missing
 *  (the caller's own not-found handling stays). */
async function batchBranchRefusal(
  client: PoolClient,
  session: SessionClaims,
  batchLocationId: string | null,
): Promise<string | null> {
  const boundBranchId = await actorBoundBranchId(client, session);
  if (boundBranchId === null) return null;
  const batchBranch = await branchOfLocation(
    client,
    session.tenantId,
    batchLocationId,
  );
  return batchBranch !== boundBranchId
    ? "This batch belongs to another branch — staff can only edit their own branch's stock"
    : null;
}

/** Update one batch's bin code (058). */
export async function updateBatchBinCode(
  client: PoolClient,
  session: SessionClaims,
  batchId: string,
  binCode: string | null,
): Promise<{ batch: Record<string, unknown> } | { error: string; missing?: boolean }> {
  const existing = await client.query(
    "SELECT id, location_id FROM stock_batches WHERE id = $1 FOR UPDATE",
    [batchId],
  );
  if (existing.rowCount === 0) return { error: "Batch not found", missing: true };
  const refused = await batchBranchRefusal(
    client,
    session,
    (existing.rows[0].location_id as string | null) ?? null,
  );
  if (refused) return { error: refused };
  const res = await client.query(
    `UPDATE stock_batches SET bin_code = $1, updated_at = now()
      WHERE id = $2
      RETURNING id, product_id, batch_no, bin_code, qty_on_hand`,
    [binCode, batchId],
  );
  if (res.rowCount === 0) return { error: "Batch not found", missing: true };
  await audit(client, session, "retail.stock.batch_bin", "stock_batch", batchId, { bin_code: binCode });
  return { batch: qtyRow(res.rows[0]) };
}

const BATCH_EDIT_COLS =
  "id, product_id, batch_no, bin_code, qty_on_hand, cost_paisa, expiry_date::text AS expiry_date, mfg_date::text AS mfg_date, location_id";

/**
 * Edit one batch's cost / expiry / MFG / bin (Stock direct purchase,
 * owner Dec 7, 2026; MFG owner Dec 12, 2026) — the Stock screen's per-batch Edit. Only
 * the fields present in `input` change; the quantity on hand is
 * NEVER touched here (that is a stock movement, recorded through
 * the adjustment ledger with a reason). Repricing revalues the
 * whole pile on hand at the new cost, and a changed expiry moves
 * the batch in the FEFO order — both are audited with before /
 * after values, so the edit is traceable like any other write.
 */
export async function updateBatchDetails(
  client: PoolClient,
  session: SessionClaims,
  batchId: string,
  input: BatchEditInput,
): Promise<{ batch: Record<string, unknown> } | { error: string; missing?: boolean }> {
  const before = await client.query(
    `SELECT ${BATCH_EDIT_COLS} FROM stock_batches WHERE id = $1 FOR UPDATE`,
    [batchId],
  );
  if (before.rowCount === 0) return { error: "Batch not found", missing: true };
  const refused = await batchBranchRefusal(
    client,
    session,
    (before.rows[0].location_id as string | null) ?? null,
  );
  if (refused) return { error: refused };
  const sets: string[] = [];
  const values: unknown[] = [];
  const changes: Record<string, unknown> = {};
  if (input.bin_code !== undefined) {
    sets.push(`bin_code = $${sets.length + 1}`);
    values.push(input.bin_code);
    changes.bin_code = { from: before.rows[0].bin_code ?? null, to: input.bin_code };
  }
  if (input.cost_paisa !== undefined) {
    sets.push(`cost_paisa = $${sets.length + 1}`);
    values.push(input.cost_paisa);
    changes.cost_paisa = { from: Number(before.rows[0].cost_paisa), to: input.cost_paisa };
  }
  if (input.expiry_date !== undefined) {
    sets.push(`expiry_date = $${sets.length + 1}::date`);
    values.push(input.expiry_date);
    changes.expiry_date = { from: before.rows[0].expiry_date ?? null, to: input.expiry_date };
  }
  if (input.mfg_date !== undefined) {
    sets.push(`mfg_date = $${sets.length + 1}::date`);
    values.push(input.mfg_date);
    changes.mfg_date = { from: before.rows[0].mfg_date ?? null, to: input.mfg_date };
  }
  if (sets.length === 0) return { error: "Nothing to change" };
  sets.push("updated_at = now()");
  values.push(batchId);
  const res = await client.query(
    `UPDATE stock_batches SET ${sets.join(", ")} WHERE id = $${values.length}
      RETURNING ${BATCH_EDIT_COLS}`,
    values,
  );
  await audit(client, session, "retail.stock.batch_edit", "stock_batch", batchId, changes);
  return { batch: qtyRow(res.rows[0]) };
}
