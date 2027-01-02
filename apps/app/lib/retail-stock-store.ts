// DB access for retail GRNs and stock reads (038) — shared by the
// /api/retail/grns and /api/retail/stock routes. Every query runs
// inside the caller's withTenant transaction, so RLS confines all
// reads/writes to the caller's tenant. Posting is atomic (180,
// Candela final Goods Receipts Posting): the GRN status flip +
// every stock_batches merge commit or none do. Receiving is
// record-only since 180 — it flips draft -> received and touches
// NO stock and NO ledger; stock lands and the payable moves only
// at post (postGrn). The standalone Receive action runs
// receiveAndPostGrn (audit Dec 15): receive + post in ONE flow,
// location defaulting to the branch main store.
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import {
  branchBatchWhereClause,
  branchOfLocation,
  effectiveActorBranchId,
  fetchMainBranchId,
  isBranchScopedBusinessType,
  resolveBranchStockScope,
  type BranchStockScope,
} from "@/lib/branch-stock";
import {
  EXPIRING_SOON_DAYS,
  LOW_STOCK_THRESHOLD,
  allocateLandedCost,
  effectiveLowStockThreshold,
  grnEffectiveUnitCostPaisa,
  grnGrandTotalPaisa,
  grnLineDiscountPaisa,
  grnLinePurchaseTaxPaisa,
  grnLineTotalPaisa,
  grnTotalPaisa,
  isExpiringSoon,
  isLowStock,
  planBatchMerges,
  stockStatus,
  weightedAverageCostPaisa,
  type GrnDraftPatchInput,
  type GrnInput,
} from "@/lib/retail-stock";
import { grossProfitEstimatePaisa } from "@/lib/retail-dashboard";
import { retailProductSearchPatterns } from "@/lib/retail-product-search";
import { todayInKarachi } from "@/lib/customers";
import { assertRetailMonthOpen } from "@/lib/retail-month-close-store";
import {
  resolveRetailWave1Settings,
  type RetailWave1SettingsRow,
} from "@/lib/retail-wave1-settings";
import { fetchActiveSchemesForSlice } from "@/lib/retail-schemes-store";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import { resolveDefaultDiscountByProduct } from "@/lib/retail-schemes";
import {
  MoneyJournalError,
  isFailure,
  journalGrnPost,
} from "@/lib/retail-money-movement-store";

/**
 * The tenant's low-stock alert level (migration 140). Falls back to
 * the documented default (5) when the tenant never set one — so
 * tenants that never open the setting classify exactly as before.
 */
export async function fetchLowStockThreshold(
  client: PoolClient,
  tenantId: string,
): Promise<number> {
  const res = await client.query(
    `SELECT retail_low_stock_threshold FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  return resolveRetailWave1Settings(
    (res.rows[0] ?? null) as RetailWave1SettingsRow | null,
  ).retail_low_stock_threshold;
}

/** pg stores bigint as string; present money as numbers (036 convention). */
function moneyRow<T extends Record<string, unknown>>(row: T): T {
  const out = row as Record<string, unknown>;
  for (const key of [
    "total_cost_paisa",
    "grand_total_paisa",
    "invoice_amount_paisa",
    "loading_expense_paisa",
    "freight_expense_paisa",
    "other_expense_paisa",
    "discount_total_paisa",
    "purchase_tax_total_paisa",
    "advance_tax_paisa",
    "adj_amount_paisa",
    "cost_paisa",
    "discount_paisa",
    "purchase_tax_paisa",
    "landed_cost_paisa",
    "retail_price_paisa",
    // numeric(6,3) percents also arrive as strings from pg.
    "advance_tax_percent",
    "discount_percent",
    "purchase_tax_percent",
  ]) {
    if (typeof out[key] === "string") out[key] = Number(out[key]);
  }
  return row;
}

const GRN_COLS =
  "id, branch_id, supplier_id, supplier_name, grn_no, status, received_by, received_at, posted_by, posted_at, total_cost_paisa, " +
  "invoice_no, invoice_amount_paisa, bill_no, bill_date::text AS bill_date, due_date::text AS due_date, " +
  "payment_mode, comments, po_id, loading_expense_paisa, freight_expense_paisa, other_expense_paisa, " +
  "discount_total_paisa, purchase_tax_total_paisa, advance_tax_percent, advance_tax_paisa, adj_amount_paisa, " +
  "grand_total_paisa, journal_entry_id, created_by, created_at, updated_at";
const ITEM_COLS =
  "id, grn_id, product_id, product_name, qty, cost_paisa, batch_no, expiry_date::text AS expiry_date, " +
  "mfg_date::text AS mfg_date, " +
  "discount_percent, discount_paisa, purchase_tax_percent, purchase_tax_paisa, landed_cost_paisa, comment, " +
  "created_at, updated_at";

export async function fetchGrnDetail(client: PoolClient, grnId: string) {
  const head = await client.query(`SELECT ${GRN_COLS} FROM retail_grns WHERE id = $1`, [grnId]);
  if (head.rowCount === 0) return null;
  const items = await client.query(
    `SELECT ${ITEM_COLS} FROM retail_grn_items WHERE grn_id = $1 ORDER BY created_at, id`,
    [grnId],
  );
  return {
    ...moneyRow(head.rows[0]),
    items: items.rows.map((r) => moneyRow(r)),
  };
}

export async function fetchGrnList(
  client: PoolClient,
  opts?: { branchId?: string | null },
) {
  const branchId = opts?.branchId ?? null;
  const res = await client.query(
    `SELECT ${GRN_COLS},
            (SELECT count(*)::int FROM retail_grn_items i WHERE i.grn_id = g.id) AS item_count
       FROM retail_grns g
      WHERE ($1::uuid IS NULL OR g.branch_id = $1
         OR (g.branch_id IS NULL
             AND $1 = (SELECT id FROM branches ORDER BY created_at, name LIMIT 1)))
      ORDER BY created_at DESC LIMIT 100`,
    [branchId],
  );
  return res.rows.map((r) => moneyRow(r));
}

// ---------------------------------------------------------------------------
// Candela C4 (172) — PO history, line product info, draft update.
// ---------------------------------------------------------------------------

export interface GrnPoHistory {
  /** The purchase order this GRN was raised from, if any. */
  linked_po: {
    id: string;
    po_no: string;
    status: string;
    supplier_name: string;
    total_cost_paisa: number;
  } | null;
  /** Prior GRNs from the same supplier (last 5, excluding this one). */
  prior_supplier_grns: {
    id: string;
    grn_no: string;
    status: string;
    total_cost_paisa: number;
    grand_total_paisa: number;
    created_at: string;
  }[];
  /** Last received cost per product on this GRN (from an earlier GRN). */
  last_costs: GrnLastCost[];
}

/**
 * PO history for the GRN detail page (audit #22): the linked PO when
 * the GRN came from one, the supplier's prior GRNs, and — per product
 * on this GRN — the cost on the most recent earlier received GRN, so
 * the buyer can see at a glance whether the price moved.
 */
export async function fetchGrnPoHistory(
  client: PoolClient,
  grnId: string,
  opts?: { branchId?: string | null },
): Promise<GrnPoHistory | null> {
  // (Mix4 A) A branch-bound reader's history stays in their
  // branch: prior supplier GRNs and last costs from the other
  // branch never leak into this GRN's detail.
  const branchId = opts?.branchId ?? null;
  const head = await client.query(
    `SELECT id, supplier_id, supplier_name, po_id FROM retail_grns WHERE id = $1`,
    [grnId],
  );
  if (head.rowCount === 0) return null;
  const { supplier_id, supplier_name, po_id } = head.rows[0] as {
    supplier_id: string | null;
    supplier_name: string;
    po_id: string | null;
  };
  let linked_po: GrnPoHistory["linked_po"] = null;
  if (po_id) {
    const po = await client.query(
      `SELECT id, po_no, status, supplier_name, total_cost_paisa
         FROM retail_purchase_orders WHERE id = $1`,
      [po_id],
    );
    if (po.rowCount) {
      linked_po = {
        id: po.rows[0].id,
        po_no: po.rows[0].po_no,
        status: po.rows[0].status,
        supplier_name: po.rows[0].supplier_name,
        total_cost_paisa: Number(po.rows[0].total_cost_paisa),
      };
    }
  }
  const prior = await client.query(
    supplier_id
      ? `SELECT id, grn_no, status, total_cost_paisa, grand_total_paisa,
                created_at::text AS created_at
           FROM retail_grns
          WHERE supplier_id = $1 AND id <> $2
            AND ($3::uuid IS NULL OR branch_id = $3
              OR (branch_id IS NULL
                  AND $3 = (SELECT id FROM branches ORDER BY created_at, name LIMIT 1)))
          ORDER BY created_at DESC LIMIT 5`
      : `SELECT id, grn_no, status, total_cost_paisa, grand_total_paisa,
                created_at::text AS created_at
           FROM retail_grns
          WHERE supplier_id IS NULL AND supplier_name = $1 AND id <> $2
            AND ($3::uuid IS NULL OR branch_id = $3
              OR (branch_id IS NULL
                  AND $3 = (SELECT id FROM branches ORDER BY created_at, name LIMIT 1)))
          ORDER BY created_at DESC LIMIT 5`,
    supplier_id ? [supplier_id, grnId, branchId] : [supplier_name, grnId, branchId],
  );
  const products = await client.query<{ product_id: string }>(
    `SELECT DISTINCT product_id FROM retail_grn_items WHERE grn_id = $1`,
    [grnId],
  );
  const productIds = products.rows.map((r) => r.product_id);
  const last_costs = await fetchGrnLastCosts(client, productIds, grnId, { branchId });
  return {
    linked_po,
    prior_supplier_grns: prior.rows.map((r) => moneyRow(r)),
    last_costs,
  };
}

export interface GrnLastCost {
  product_id: string;
  cost_paisa: number;
  grn_no: string;
  received_at: string | null;
}

/**
 * Last POSTED cost per product (DOE audit sweep, Nov 24 2026 —
 * GRN #21 product detail; 180 Candela final: the cost counts from
 * when the stock LANDED, i.e. the most recently POSTED GRN line —
 * a merely received GRN has added no stock yet, so its cost is not
 * a "last received cost" any more). `excludeGrnId` skips one GRN
 * (the detail page excludes itself, so "last cost" means the
 * previous delivery); without it the latest post overall is
 * returned. Extracted from fetchGrnPoHistory so the receive
 * wizard's product-info endpoint uses the exact same query.
 */
export async function fetchGrnLastCosts(
  client: PoolClient,
  productIds: string[],
  excludeGrnId?: string,
  opts?: { branchId?: string | null },
): Promise<GrnLastCost[]> {
  if (productIds.length === 0) return [];
  const branchId = opts?.branchId ?? null;
  const last = await client.query(
    `SELECT DISTINCT ON (i.product_id)
            i.product_id, i.cost_paisa, g.grn_no,
            g.posted_at::text AS received_at
       FROM retail_grn_items i
       JOIN retail_grns g ON g.id = i.grn_id
      WHERE i.product_id = ANY($1) AND g.status = 'posted'
        AND ($2::uuid IS NULL OR g.id <> $2)
        AND ($3::uuid IS NULL OR g.branch_id = $3
          OR (g.branch_id IS NULL
              AND $3 = (SELECT id FROM branches ORDER BY created_at, name LIMIT 1)))
      ORDER BY i.product_id, g.posted_at DESC NULLS LAST, g.created_at DESC`,
    [productIds, excludeGrnId ?? null, branchId],
  );
  return last.rows.map((r) => ({
    product_id: r.product_id as string,
    cost_paisa: Number(r.cost_paisa),
    grn_no: r.grn_no as string,
    received_at: (r.received_at as string | null) ?? null,
  }));
}

export interface GrnLineProductInfo {
  product_id: string;
  name: string;
  sku: string;
  base_unit: string;
  retail_price_paisa: number;
  /** (owner Dec 6) The product's standing Default Discount —
   *  the GRN screens show the retail price net of it (what the
   *  customer pays). Null = none (or schemes off / Not For
   *  Discount, mirroring sale time). */
  default_discount:
    | { type: "flat_off"; amount_paisa: number }
    | { type: "percent_off"; percent: number }
    | null;
  /** Current on-hand quantity (the reader's branch when scoped). */
  on_hand_qty: number;
  /** Weighted average batch cost, or null when nothing is on hand. */
  avg_cost_paisa: number | null;
  /** Sellable packs above the base unit (e.g. Carton × 12). */
  packs: { unit_name: string; factor_to_base: number }[];
}

/**
 * Per-line product facts for the GRN detail grid (audit #21 product
 * detail, #36 R Price, #40 pack): the current retail price (what
 * margins measure against), on-hand stock, weighted average cost,
 * and the product's pack sizes.
 */
export async function fetchGrnLineProductInfo(
  client: PoolClient,
  productIds: string[],
  opts?: { branchId?: string | null; tenantId?: string },
): Promise<Map<string, GrnLineProductInfo>> {
  const out = new Map<string, GrnLineProductInfo>();
  if (productIds.length === 0) return out;
  // (Mix4 A) On-hand / average cost for a branch-bound reader
  // count only their branch's batches — the pooled figure told
  // Branch 1 staff Branch 2's stock and cost.
  let clauseSql = "";
  let clauseParams: unknown[] = [];
  if (opts?.branchId && opts.tenantId) {
    const scope = await resolveBranchStockScope(client, opts.tenantId, opts.branchId);
    if (scope.scoped) {
      const clause = branchBatchWhereClause(scope, 2);
      clauseSql = clause.sql.replaceAll("location_id", "b.location_id");
      clauseParams = clause.params;
    }
  }
  const products = await client.query(
    `SELECT p.id, p.name, p.sku, p.base_unit, p.retail_price_paisa,
            p.not_for_discount,
            COALESCE((SELECT SUM(qty_on_hand) FROM stock_batches b WHERE b.product_id = p.id${clauseSql}), 0) AS on_hand_qty,
            (SELECT CASE WHEN SUM(qty_on_hand) > 0
                    THEN ROUND(SUM(qty_on_hand * cost_paisa) / SUM(qty_on_hand))
                    ELSE NULL END
               FROM stock_batches b WHERE b.product_id = p.id AND qty_on_hand > 0${clauseSql}) AS avg_cost_paisa
       FROM products p WHERE p.id = ANY($1)`,
    [productIds, ...clauseParams],
  );
  // (owner Dec 6) Standing Default Discounts from the SAME active
  // schemes the sale evaluates (only while schemes are enabled).
  const wave2 = await fetchRetailWave2Settings(client);
  const defaultDiscountByProduct = wave2.retail_schemes_enabled
    ? resolveDefaultDiscountByProduct(
        await fetchActiveSchemesForSlice(client, new Date(), productIds, []),
      )
    : new Map();
  for (const p of products.rows) {
    const dd =
      p.not_for_discount === true
        ? undefined
        : defaultDiscountByProduct.get(p.id as string);
    out.set(p.id as string, {
      product_id: p.id as string,
      name: p.name as string,
      sku: p.sku as string,
      base_unit: p.base_unit as string,
      retail_price_paisa: Number(p.retail_price_paisa),
      default_discount:
        dd === undefined
          ? null
          : dd.type === "flat_off"
            ? { type: "flat_off" as const, amount_paisa: dd.amountPaisa }
            : { type: "percent_off" as const, percent: dd.percent },
      on_hand_qty: Math.round(Number(p.on_hand_qty) * 1000) / 1000,
      avg_cost_paisa: p.avg_cost_paisa === null ? null : Number(p.avg_cost_paisa),
      packs: [],
    });
  }
  const units = await client.query(
    `SELECT product_id, unit_name, factor_to_base
       FROM product_units WHERE product_id = ANY($1) ORDER BY factor_to_base`,
    [productIds],
  );
  for (const u of units.rows) {
    const info = out.get(u.product_id as string);
    if (info) {
      info.packs.push({
        unit_name: u.unit_name as string,
        factor_to_base: Number(u.factor_to_base),
      });
    }
  }
  return out;
}

export interface GrnDraftPatchResult {
  grn: Awaited<ReturnType<typeof fetchGrnDetail>>;
}

/**
 * Update a DRAFT GRN's header and lines (qty / cost / percents /
 * comments). A received GRN is immutable — its recorded receipt
 * must match what posts, so editing it after receive would change
 * what lands in stock; a draft may be corrected freely. Every
 * line edit is validated BEFORE any write, then line discount /
 * purchase tax / landed shares and the header goods, discount,
 * purchase-tax and grand totals are recomputed with the exact
 * createGrn rules, so the draft's numbers always reconcile to the
 * paisa (audit Dec 15: a qty PATCH was silently ignored and the
 * totals never moved). One transaction.
 */
export async function updateGrnDraft(
  client: PoolClient,
  session: SessionClaims,
  grnId: string,
  patch: GrnDraftPatchInput,
): Promise<GrnDraftPatchResult | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${GRN_COLS} FROM retail_grns WHERE id = $1 FOR UPDATE`,
    [grnId],
  );
  if (head.rowCount === 0) return { error: "GRN not found", missing: true };
  const row = head.rows[0] as Record<string, unknown>;
  if (row.status !== "draft") {
    return { error: `GRN ${row.grn_no} has already been received and cannot be changed` };
  }
  // (Mix4 A) Branch lock: bound staff edit only their own
  // branch's draft (a NULL-branch draft is the Main Branch's).
  // Create/post already locked; the draft edit did not, so
  // Branch 1 staff could rewrite Branch 2's quantities/costs.
  const btDraft = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  if (isBranchScopedBusinessType(btDraft.rows[0]?.business_type ?? null)) {
    const actor = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    const mainBranchId = await fetchMainBranchId(client, session.tenantId);
    const actorBranchId = effectiveActorBranchId(
      actor.rows[0]?.role_name ?? null,
      actor.rows[0]?.branch_id ?? null,
      mainBranchId,
    );
    const grnBranchId = (row.branch_id as string | null) ?? mainBranchId;
    if (actorBranchId !== null && grnBranchId !== actorBranchId) {
      return { error: "This GRN belongs to another branch — branch staff can only edit their own branch's GRNs" };
    }
  }
  // Current stored values, so absent fields keep their value and a
  // recompute always starts from the full stored picture.
  const cur = {
    loading: Number(row.loading_expense_paisa ?? 0),
    freight: Number(row.freight_expense_paisa ?? 0),
    other: Number(row.other_expense_paisa ?? 0),
    discountTotal: Number(row.discount_total_paisa ?? 0),
    purchaseTaxTotal: Number(row.purchase_tax_total_paisa ?? 0),
    advanceTaxPercent:
      row.advance_tax_percent === null ? null : Number(row.advance_tax_percent),
    advanceTaxPaisa: Number(row.advance_tax_paisa ?? 0),
    adj: Number(row.adj_amount_paisa ?? 0),
    goodsTotal: Number(row.total_cost_paisa ?? 0),
  };
  const next = {
    invoice_no: patch.invoice_no !== undefined ? patch.invoice_no : (row.invoice_no as string | null),
    invoice_amount_paisa:
      patch.invoice_amount_paisa !== undefined
        ? patch.invoice_amount_paisa
        : (row.invoice_amount_paisa as number | null),
    bill_no: patch.bill_no !== undefined ? patch.bill_no : (row.bill_no as string | null),
    bill_date: patch.bill_date !== undefined ? patch.bill_date : (row.bill_date as string | null),
    due_date: patch.due_date !== undefined ? patch.due_date : (row.due_date as string | null),
    payment_mode: patch.payment_mode !== undefined ? patch.payment_mode : (row.payment_mode as string | null),
    comments: patch.comments !== undefined ? patch.comments : (row.comments as string | null),
    loading: patch.loading_expense_paisa !== undefined ? (patch.loading_expense_paisa ?? 0) : cur.loading,
    freight: patch.freight_expense_paisa !== undefined ? (patch.freight_expense_paisa ?? 0) : cur.freight,
    other: patch.other_expense_paisa !== undefined ? (patch.other_expense_paisa ?? 0) : cur.other,
    advanceTaxPercent:
      patch.advance_tax_percent !== undefined ? patch.advance_tax_percent : cur.advanceTaxPercent,
    advanceTaxPaisa:
      patch.advance_tax_paisa !== undefined ? (patch.advance_tax_paisa ?? 0) : cur.advanceTaxPaisa,
    adj: patch.adj_amount_paisa !== undefined ? (patch.adj_amount_paisa ?? 0) : cur.adj,
  };
  // Load every stored line (with the product facts the purchase-tax
  // math needs) and validate the line edits BEFORE any write, so a
  // bad line id can never leave a half-edited draft behind.
  const storedLines = await client.query(
    `SELECT i.id, i.product_id, i.qty, i.cost_paisa, i.discount_percent,
            i.purchase_tax_percent, i.comment,
            p.retail_price_paisa, p.purchase_tax_percent AS product_purchase_tax_percent,
            p.purchase_tax_basis
       FROM retail_grn_items i
       LEFT JOIN products p ON p.id = i.product_id
      WHERE i.grn_id = $1 ORDER BY i.created_at, i.id`,
    [grnId],
  );
  const patchByLineId = new Map((patch.items ?? []).map((item) => [item.id, item]));
  for (const item of patch.items ?? []) {
    if (!storedLines.rows.some((l) => l.id === item.id)) {
      return { error: "One of the edited lines no longer exists on this GRN" };
    }
  }
  const landedTotal = next.loading + next.freight + next.other;
  const editedLines = storedLines.rows.map((l) => {
    const edit = patchByLineId.get(l.id as string);
    const qty = edit?.qty !== undefined ? edit.qty : Number(l.qty);
    const costPaisa = edit?.cost_paisa !== undefined ? edit.cost_paisa : Number(l.cost_paisa);
    const discountPercent =
      edit?.discount_percent !== undefined
        ? edit.discount_percent
        : l.discount_percent === null
          ? null
          : Number(l.discount_percent);
    // Clearing the line purchase-tax % reverts to the product's
    // default % — the same resolution createGrn applies.
    const purchaseTaxPercent =
      edit?.purchase_tax_percent !== undefined
        ? (edit.purchase_tax_percent ??
          (l.product_purchase_tax_percent === null
            ? null
            : Number(l.product_purchase_tax_percent)))
        : l.purchase_tax_percent === null
          ? null
          : Number(l.purchase_tax_percent);
    const gross = grnLineTotalPaisa({ qty, cost_paisa: costPaisa });
    return {
      id: l.id as string,
      qty,
      cost_paisa: costPaisa,
      discount_percent: discountPercent,
      discount_paisa: grnLineDiscountPaisa(gross, discountPercent),
      purchase_tax_percent: purchaseTaxPercent,
      purchase_tax_paisa: grnLinePurchaseTaxPaisa({
        qty,
        cost_paisa: costPaisa,
        retail_price_paisa: Number(l.retail_price_paisa ?? 0),
        purchase_tax_percent: purchaseTaxPercent,
        purchase_tax_basis:
          (l.purchase_tax_basis as "retail" | "purchase" | null) ?? null,
      }),
      comment:
        edit?.comment !== undefined ? edit.comment : (l.comment as string | null),
      gross_paisa: gross,
    };
  });
  const goodsTotal = editedLines.reduce((sum, l) => sum + l.gross_paisa, 0);
  const discountTotal = editedLines.reduce((sum, l) => sum + l.discount_paisa, 0);
  const purchaseTaxTotal = editedLines.reduce(
    (sum, l) => sum + l.purchase_tax_paisa,
    0,
  );
  const landedShares = allocateLandedCost(
    editedLines.map((l) => ({ gross_paisa: l.gross_paisa, qty: l.qty })),
    landedTotal,
  );
  // Advance tax: the Rs value is the authority when the patch sets
  // it; otherwise a stored/given % is recomputed from the (possibly
  // edited) net goods value, so a qty edit moves it exactly.
  let advanceTaxPaisa = next.advanceTaxPaisa;
  if (
    patch.advance_tax_paisa === undefined &&
    next.advanceTaxPercent !== null &&
    (patch.advance_tax_percent !== undefined ||
      goodsTotal !== cur.goodsTotal ||
      discountTotal !== cur.discountTotal)
  ) {
    advanceTaxPaisa = Math.round(
      ((goodsTotal - discountTotal) * next.advanceTaxPercent) / 100,
    );
  }
  const grandTotal = grnGrandTotalPaisa({
    goods_paisa: goodsTotal,
    discount_paisa: discountTotal,
    landed_paisa: landedTotal,
    purchase_tax_paisa: purchaseTaxTotal,
    advance_tax_paisa: advanceTaxPaisa,
    adj_paisa: next.adj,
  });
  for (let i = 0; i < editedLines.length; i++) {
    const l = editedLines[i];
    await client.query(
      `UPDATE retail_grn_items
          SET qty = $1, cost_paisa = $2, discount_percent = $3,
              discount_paisa = $4, purchase_tax_percent = $5,
              purchase_tax_paisa = $6, landed_cost_paisa = $7,
              comment = $8, updated_at = now()
        WHERE id = $9 AND grn_id = $10`,
      [
        l.qty, l.cost_paisa, l.discount_percent, l.discount_paisa,
        l.purchase_tax_percent, l.purchase_tax_paisa, landedShares[i],
        l.comment, l.id, grnId,
      ],
    );
  }
  await client.query(
    `UPDATE retail_grns
        SET invoice_no = $1, invoice_amount_paisa = $2, bill_no = $3, bill_date = $4,
            due_date = $5, payment_mode = $6, comments = $7,
            loading_expense_paisa = $8, freight_expense_paisa = $9, other_expense_paisa = $10,
            advance_tax_percent = $11, advance_tax_paisa = $12, adj_amount_paisa = $13,
            total_cost_paisa = $14, discount_total_paisa = $15,
            purchase_tax_total_paisa = $16, grand_total_paisa = $17,
            updated_at = now()
      WHERE id = $18`,
    [
      next.invoice_no, next.invoice_amount_paisa, next.bill_no, next.bill_date,
      next.due_date, next.payment_mode, next.comments,
      next.loading, next.freight, next.other,
      next.advanceTaxPercent, advanceTaxPaisa, next.adj,
      goodsTotal, discountTotal, purchaseTaxTotal, grandTotal, grnId,
    ],
  );
  await audit(client, session, "retail.grn.update", "retail_grn", grnId, {
    grn_no: row.grn_no as string,
    total_cost_paisa: goodsTotal,
    grand_total_paisa: grandTotal,
  });
  return { grn: await fetchGrnDetail(client, grnId) };
}

/**
 * Create a draft GRN. grn_no is per-tenant sequential ('GRN-<n>'):
 * locking the tenant's own row serialises numbering inside this
 * transaction, so concurrent drafts can never take the same number
 * (the UNIQUE (tenant_id, grn_no) in 038 is the backstop).
 * Returns an error string when a referenced product / supplier /
 * branch does not exist in this tenant (RLS makes other tenants'
 * rows invisible, so "not found" is also the cross-tenant answer).
 */
export async function createGrn(
  client: PoolClient,
  session: SessionClaims,
  input: GrnInput,
): Promise<{ grn: Awaited<ReturnType<typeof fetchGrnDetail>> } | { error: string }> {
  // Month closing (183): a GRN is dated today — creating one in a
  // closed month is refused.
  const monthClosed = await assertRetailMonthOpen(client, todayInKarachi());
  if (monthClosed) return { error: monthClosed };
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [session.tenantId]);

  if (input.supplier_id) {
    const s = await client.query("SELECT id FROM suppliers WHERE id = $1", [input.supplier_id]);
    if (s.rowCount === 0) return { error: "Supplier not found" };
  }
  if (input.branch_id) {
    const b = await client.query("SELECT id FROM branches WHERE id = $1", [input.branch_id]);
    if (b.rowCount === 0) return { error: "Branch not found" };
  }
  // (D3) A branch-bound creator may only raise a GRN for their own
  // branch. Head-office staff (owner/supervisor — the role, not the
  // user row) may raise for any branch, even when their user row
  // carries a branch_id (the live owner row does). Retail is
  // branch-scoped since Dec 8, 2026 (owner order: two branches),
  // so the check runs there too.
  const btCreate = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  if (isBranchScopedBusinessType(btCreate.rows[0]?.business_type ?? null)) {
    const creator = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    const creatorBranchId = effectiveActorBranchId(
      creator.rows[0]?.role_name ?? null,
      creator.rows[0]?.branch_id ?? null,
      await fetchMainBranchId(client, session.tenantId),
    );
    if (
      creatorBranchId !== null &&
      input.branch_id !== null &&
      input.branch_id !== creatorBranchId
    ) {
      return { error: "GRNs are raised for your own branch only" };
    }
  }
  if (input.po_id) {
    const po = await client.query("SELECT id FROM retail_purchase_orders WHERE id = $1", [input.po_id]);
    if (po.rowCount === 0) return { error: "Purchase order not found" };
  }
  // Per-line product data for the C4 math: the retail price and the
  // C2 purchase-tax %/basis drive the purchase-tax total; the retail
  // price is also what margins measure against.
  const productRows = new Map<string, {
    retail_price_paisa: number;
    purchase_tax_percent: number | null;
    purchase_tax_basis: "retail" | "purchase" | null;
  }>();
  for (const item of input.items) {
    const p = await client.query(
      `SELECT id, retail_price_paisa, purchase_tax_percent, purchase_tax_basis
         FROM products WHERE id = $1`,
      [item.product_id],
    );
    if (p.rowCount === 0) return { error: "One of the selected products no longer exists" };
    productRows.set(item.product_id, {
      retail_price_paisa: Number(p.rows[0].retail_price_paisa),
      purchase_tax_percent:
        p.rows[0].purchase_tax_percent === null ? null : Number(p.rows[0].purchase_tax_percent),
      purchase_tax_basis: (p.rows[0].purchase_tax_basis as "retail" | "purchase" | null) ?? null,
    });
  }

  // (172, Candela C4) Per-line discount / purchase tax / landed share,
  // then the header totals. Landed cost is allocated pro-rata by line
  // gross total; the batch lands at the effective unit cost at post
  // time (see postGrn), so average cost reflects the true cost.
  const goodsTotal = grnTotalPaisa(input.items);
  const landedTotal =
    (input.loading_expense_paisa ?? 0) + (input.freight_expense_paisa ?? 0) + (input.other_expense_paisa ?? 0);
  const landedShares = allocateLandedCost(
    input.items.map((item) => ({ gross_paisa: grnLineTotalPaisa(item), qty: item.qty })),
    landedTotal,
  );
  let discountTotal = 0;
  let purchaseTaxTotal = 0;
  const enriched = input.items.map((item, i) => {
    const gross = grnLineTotalPaisa(item);
    const discountPaisa = grnLineDiscountPaisa(gross, item.discount_percent ?? null);
    const product = productRows.get(item.product_id)!;
    const taxPercent = item.purchase_tax_percent ?? product.purchase_tax_percent ?? null;
    const purchaseTaxPaisa = grnLinePurchaseTaxPaisa({
      qty: item.qty,
      cost_paisa: item.cost_paisa,
      retail_price_paisa: product.retail_price_paisa,
      purchase_tax_percent: taxPercent,
      purchase_tax_basis: product.purchase_tax_basis,
    });
    discountTotal += discountPaisa;
    purchaseTaxTotal += purchaseTaxPaisa;
    return { ...item, discount_paisa: discountPaisa, purchase_tax_percent: taxPercent, purchase_tax_paisa: purchaseTaxPaisa, landed_cost_paisa: landedShares[i] };
  });
  // Advance tax: the Rs value is the authority when given; when only
  // a % is given it is computed on the net goods value (gross minus
  // discounts) — the withholding base.
  const advanceTaxPaisa =
    input.advance_tax_paisa && input.advance_tax_paisa > 0
      ? input.advance_tax_paisa
      : input.advance_tax_percent
        ? Math.round(((goodsTotal - discountTotal) * input.advance_tax_percent) / 100)
        : 0;
  const grandTotal = grnGrandTotalPaisa({
    goods_paisa: goodsTotal,
    discount_paisa: discountTotal,
    landed_paisa: landedTotal,
    purchase_tax_paisa: purchaseTaxTotal,
    advance_tax_paisa: advanceTaxPaisa,
    adj_paisa: input.adj_amount_paisa ?? 0,
  });

  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(grn_no FROM 5))::bigint), 0) + 1 AS n
       FROM retail_grns WHERE grn_no ~ '^GRN-[0-9]+$'`,
  );
  const grnNo = `GRN-${seq.rows[0].n}`;
  const total = goodsTotal;

  const head = await client.query(
    `INSERT INTO retail_grns
       (tenant_id, branch_id, supplier_id, supplier_name, grn_no, status, total_cost_paisa,
        invoice_no, invoice_amount_paisa, bill_no, bill_date, due_date, payment_mode, comments, po_id,
        loading_expense_paisa, freight_expense_paisa, other_expense_paisa,
        discount_total_paisa, purchase_tax_total_paisa, advance_tax_percent, advance_tax_paisa,
        adj_amount_paisa, grand_total_paisa, created_by)
     VALUES ($1,$2,$3,$4,$5,'draft',$6,
        $7,$8,$9,$10,$11,$12,$13,$14,
        $15,$16,$17,
        $18,$19,$20,$21,
        $22,$23,$24) RETURNING id`,
    [
      session.tenantId, input.branch_id, input.supplier_id, input.supplier_name, grnNo, total,
      input.invoice_no ?? null, input.invoice_amount_paisa ?? null, input.bill_no ?? null,
      input.bill_date ?? null, input.due_date ?? null, input.payment_mode ?? null,
      input.comments ?? null, input.po_id ?? null,
      input.loading_expense_paisa ?? 0, input.freight_expense_paisa ?? 0, input.other_expense_paisa ?? 0,
      discountTotal, purchaseTaxTotal, input.advance_tax_percent ?? null, advanceTaxPaisa,
      input.adj_amount_paisa ?? 0, grandTotal, session.userId,
    ],
  );
  const grnId = head.rows[0].id as string;
  for (const item of enriched) {
    await client.query(
      `INSERT INTO retail_grn_items
         (tenant_id, grn_id, product_id, qty, cost_paisa, batch_no, expiry_date, mfg_date,
          discount_percent, discount_paisa, purchase_tax_percent, purchase_tax_paisa, landed_cost_paisa, comment)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        session.tenantId, grnId, item.product_id, item.qty, item.cost_paisa, item.batch_no, item.expiry_date,
        item.mfg_date,
        item.discount_percent ?? null, item.discount_paisa, item.purchase_tax_percent ?? null,
        item.purchase_tax_paisa, item.landed_cost_paisa, item.comment ?? null,
      ],
    );
  }
  await audit(client, session, "retail.grn.create", "retail_grn", grnId, {
    grn_no: grnNo,
    supplier_name: input.supplier_name,
    total_cost_paisa: total,
    grand_total_paisa: grandTotal,
    items: input.items.length,
  });
  return { grn: await fetchGrnDetail(client, grnId) };
}

/**
 * Receive a draft GRN — RECORD ONLY (180, Candela final Goods
 * Receipts Posting). In this one transaction: lock the GRN, refuse
 * a non-draft, validate the stored lines (every product still
 * exists, every quantity valid), then flip the GRN to received
 * (received_by / received_at set). It touches NO stock_batches and
 * NO ledger: the stock lands and the supplier payable moves only
 * when the received GRN is POSTED (postGrn, from the Goods
 * Receipts Posting screen). Receiving an already-received or
 * already-posted GRN is a 400 and changes nothing.
 *
 * The receiving-location rule used to live here; it moved to post
 * (location is where stock lands, so it is decided at posting).
 */
export async function receiveGrn(
  client: PoolClient,
  session: SessionClaims,
  grnId: string,
): Promise<{ grn: Awaited<ReturnType<typeof fetchGrnDetail>> } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${GRN_COLS} FROM retail_grns WHERE id = $1 FOR UPDATE`,
    [grnId],
  );
  if (head.rowCount === 0) return { error: "GRN not found", missing: true };
  if (head.rows[0].status !== "draft") {
    return { error: `GRN ${head.rows[0].grn_no} is ${head.rows[0].status} and cannot be received again` };
  }
  // Validate the stored lines before recording the receipt, so a
  // draft whose product was deleted (or whose quantities were
  // corrupted) is refused here instead of failing at posting time.
  const lines = await client.query(
    `SELECT product_id, qty, cost_paisa FROM retail_grn_items WHERE grn_id = $1`,
    [grnId],
  );
  if (lines.rowCount === 0) {
    return { error: `GRN ${head.rows[0].grn_no} has no lines to receive` };
  }
  for (const line of lines.rows) {
    if (Number(line.qty) <= 0 || Number(line.cost_paisa) < 0) {
      return { error: `GRN ${head.rows[0].grn_no} has an invalid line (quantity or cost)` };
    }
    const p = await client.query(`SELECT id FROM products WHERE id = $1`, [line.product_id]);
    if (p.rowCount === 0) return { error: "One of the selected products no longer exists" };
  }
  await client.query(
    `UPDATE retail_grns
        SET status = 'received', received_by = $1, received_at = now(), updated_at = now()
      WHERE id = $2`,
    [session.userId, grnId],
  );
  await audit(client, session, "retail.grn.receive", "retail_grn", grnId, {
    grn_no: head.rows[0].grn_no,
    total_cost_paisa: Number(head.rows[0].total_cost_paisa),
    items: lines.rowCount,
  });
  return { grn: await fetchGrnDetail(client, grnId) };
}

/**
 * Post a received GRN — the ONLY way stock enters stock_batches
 * from a GRN (180, Candela final Goods Receipts Posting). In this
 * one transaction: lock the GRN, require status 'received' (a draft
 * must be received first; a posted GRN is refused, so a retry can
 * never double the stock), merge each planned batch into
 * stock_batches (same product + batch_no + expiry + MFG, NULL-safe, sums
 * quantities and takes the WEIGHTED-AVERAGE cost — DoE money train
 * A; the old rule repriced the whole pile to the newest receive —
 * otherwise insert), then flip the GRN to posted (posted_by /
 * posted_at set). The supplier ledger reads 'posted' GRNs, so the
 * payable moves here, not at receive.
 *
 * (147, Phase B/D1) For bakery / department_store tenants the
 * receiving location is REQUIRED: opts.locationId must be a location
 * of the GRN's branch, and batches merge only within that location
 * — a post into Branch B never tops up Branch A's batches.
 * Retail is unchanged: no location, batches land in the main store
 * (NULL) and merge only with the main-store pile — a same
 * product/batch/expiry sitting at another location is a different
 * pile (DoE combined fix (e)).
 */
export async function postGrn(
  client: PoolClient,
  session: SessionClaims,
  grnId: string,
  opts?: { locationId?: string | null },
): Promise<{ grn: Awaited<ReturnType<typeof fetchGrnDetail>> } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${GRN_COLS} FROM retail_grns WHERE id = $1 FOR UPDATE`,
    [grnId],
  );
  if (head.rowCount === 0) return { error: "GRN not found", missing: true };
  if (head.rows[0].status === "draft") {
    return { error: `GRN ${head.rows[0].grn_no} is still a draft — receive it first, then post it from Goods Receipts Posting` };
  }
  if (head.rows[0].status !== "received") {
    return { error: `GRN ${head.rows[0].grn_no} has already been posted` };
  }
  // Month closing (183): posting lands stock + payable dated
  // today — refused inside a closed month.
  const monthClosed = await assertRetailMonthOpen(client, todayInKarachi());
  if (monthClosed) return { error: monthClosed };
  // Branch-scoped posting (157): the location is mandatory and must
  // belong to the GRN's branch (a GRN with no branch takes the
  // location's branch — the location carries the branch either way).
  let locationId: string | null = null;
  let locationBranchId: string | null = null;
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  const businessType = bt.rows[0]?.business_type ?? null;
  if (isBranchScopedBusinessType(businessType)) {
    locationId = opts?.locationId ?? null;
    if (!locationId) {
      return {
        error: "Choose the receiving location for this branch before posting the GRN",
      };
    }
    const loc = await client.query<{ branch_id: string | null; is_active: boolean }>(
      "SELECT branch_id, is_active FROM stock_locations WHERE id = $1",
      [locationId],
    );
    if (loc.rowCount === 0 || loc.rows[0].is_active !== true) {
      return { error: "Receiving location not found", missing: true };
    }
    locationBranchId = await branchOfLocation(client, session.tenantId, locationId);
    const grnBranchId = (head.rows[0].branch_id as string | null) ?? null;
    if (locationBranchId === null) {
      return { error: "Receiving location has no branch", missing: true };
    }
    if (grnBranchId !== null && grnBranchId !== locationBranchId) {
      return {
        error: "The receiving location belongs to another branch — post this GRN into its own branch",
      };
    }
    // (D3) A branch-bound poster may only post a GRN of their
    // own branch, into a location of their own branch. Head-office
    // staff (owner/supervisor — the role, not the user row) may post
    // any GRN, even when their user row carries a branch_id. A
    // NULL-branch GRN is the legacy / unassigned case: the
    // location's branch decides, so it must still be the poster's
    // branch.
    const receiver = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    const receiverBranchId = effectiveActorBranchId(
      receiver.rows[0]?.role_name ?? null,
      receiver.rows[0]?.branch_id ?? null,
      await fetchMainBranchId(client, session.tenantId),
    );
    if (receiverBranchId !== null) {
      if (grnBranchId !== null && grnBranchId !== receiverBranchId) {
        return {
          error: "This GRN belongs to another branch — branch staff can only post GRNs for their own branch",
        };
      }
      if (locationBranchId !== receiverBranchId) {
        return {
          error: "The receiving location belongs to another branch — post this GRN into your own branch",
        };
      }
    }
  }
  const itemsRes = await client.query(
    `SELECT ${ITEM_COLS} FROM retail_grn_items WHERE grn_id = $1 ORDER BY created_at, id`,
    [grnId],
  );
  // expiry_date is selected ::text above, so it is a YYYY-MM-DD string
  // (or null) — exactly what the NULL-safe expiry match below compares.
  // mfg_date likewise (::text, owner Dec 12 sticker MFG).
  const items = itemsRes.rows.map((r) => ({
    product_id: r.product_id as string,
    qty: Number(r.qty),
    cost_paisa: Number(r.cost_paisa),
    batch_no: (r.batch_no as string | null) ?? null,
    expiry_date: (r.expiry_date as string | null) ?? null,
    mfg_date: (r.mfg_date as string | null) ?? null,
    discount_paisa: Number(r.discount_paisa ?? 0),
    landed_cost_paisa: Number(r.landed_cost_paisa ?? 0),
  }));
  // (172, Candela C4) The batch lands at the EFFECTIVE unit cost —
  // gross cost minus the line discount plus the line's landed-cost
  // share — so the batch cost (and therefore average cost and
  // margins) reflects the true cost of the goods. The stored line
  // cost_paisa stays the gross cost (audit trail); only the batch
  // carries the effective cost. Purchase/advance tax never enter it.
  const effectiveItems = items.map((item) => ({
    ...item,
    cost_paisa: grnEffectiveUnitCostPaisa({
      qty: item.qty,
      cost_paisa: item.cost_paisa,
      discount_paisa: item.discount_paisa,
      landed_paisa: item.landed_cost_paisa,
    }),
  }));

  // Merge each planned batch. (157) When a receiving location is
  // set, the merge matches within that location only — the same
  // product/batch/expiry/MFG sitting at another branch is a different
  // pile of stock. (DoE combined (e)) A retail post lands in
  // the main store (NULL location) and merges only with the
  // main-store pile — the same batch at another location is a
  // different pile and is left alone.
  //
  // (DoE money train A) The merged cost is the WEIGHTED AVERAGE of
  // the pile on hand and the incoming quantity — a post at a new
  // cost never reprices the units already on the shelf.
  for (const plan of planBatchMerges(effectiveItems)) {
    const existing = locationId
      ? await client.query(
          `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
            WHERE product_id = $1 AND batch_no = $2 AND expiry_date IS NOT DISTINCT FROM $3::date
              AND mfg_date IS NOT DISTINCT FROM $4::date
              AND location_id = $5
            FOR UPDATE`,
          [plan.product_id, plan.batch_no, plan.expiry_date, plan.mfg_date, locationId],
        )
      : await client.query(
          `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
            WHERE product_id = $1 AND batch_no = $2 AND expiry_date IS NOT DISTINCT FROM $3::date
              AND mfg_date IS NOT DISTINCT FROM $4::date
              AND location_id IS NULL
            FOR UPDATE`,
          [plan.product_id, plan.batch_no, plan.expiry_date, plan.mfg_date],
        );
    if (existing.rowCount) {
      const oldQty = Number(existing.rows[0].qty_on_hand);
      const oldCost = Number(existing.rows[0].cost_paisa);
      const mergedCost = weightedAverageCostPaisa(
        oldQty,
        oldCost,
        plan.qty,
        plan.cost_paisa,
      );
      await client.query(
        `UPDATE stock_batches
            SET qty_on_hand = qty_on_hand + $1, cost_paisa = $2, updated_at = now()
          WHERE id = $3`,
        [plan.qty, mergedCost, existing.rows[0].id],
      );
    } else {
      await client.query(
        `INSERT INTO stock_batches
           (tenant_id, product_id, batch_no, expiry_date, mfg_date, qty_on_hand, cost_paisa, location_id)
         VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8)`,
        [session.tenantId, plan.product_id, plan.batch_no, plan.expiry_date, plan.mfg_date, plan.qty, plan.cost_paisa, locationId],
      );
    }
  }

  // (228, owner Dec 10 full-sweep) Branch stamp lazmi: a GRN with
  // no branch posted into a Branch 2 location must carry Branch 2,
  // warna payable Branch 1 mein jata tha aur return Branch 2 se
  // kat kar dono branch ka hisaab ulta kar deta tha.
  const effectiveBranchId =
    ((head.rows[0].branch_id as string | null) ?? null) ?? locationBranchId;
  await client.query(
    `UPDATE retail_grns
        SET status = 'posted', posted_by = $1, posted_at = now(), updated_at = now(),
            branch_id = COALESCE(branch_id, $3)
      WHERE id = $2`,
    [session.userId, grnId, locationBranchId],
  );
  // (228) Journal: Dr Inventory / Cr Supplier Payable — Account
  // Transactions ab supplier payable se tie karta hai. Journal
  // fail = poora post rollback (stock bina books ke nahi).
  const journal = await journalGrnPost(client, session, {
    grnId,
    grnNo: head.rows[0].grn_no as string,
    supplierName: head.rows[0].supplier_name as string,
    amountPaisa: Number(head.rows[0].total_cost_paisa),
    entryDate: todayInKarachi(),
    branchId: effectiveBranchId,
  });
  if (isFailure(journal)) throw new MoneyJournalError(journal);
  if (journal.journalEntryId) {
    await client.query(
      "UPDATE retail_grns SET journal_entry_id = $2 WHERE id = $1",
      [grnId, journal.journalEntryId],
    );
  }
  await audit(client, session, "retail.grn.post", "retail_grn", grnId, {
    grn_no: head.rows[0].grn_no,
    total_cost_paisa: Number(head.rows[0].total_cost_paisa),
    items: items.length,
    branch_id: effectiveBranchId,
    journal_entry_id: journal.journalEntryId,
  });
  return { grn: await fetchGrnDetail(client, grnId) };
}

/** A receive+post failure AFTER the receive flip — thrown so the
 *  caller's withTenant transaction rolls the whole flow back and
 *  the GRN stays a draft (never received-but-unposted by accident). */
export class GrnFlowError extends Error {
  missing?: boolean;
  constructor(message: string, missing?: boolean) {
    super(message);
    this.name = "GrnFlowError";
    this.missing = missing;
  }
}

/**
 * The default receiving location for a GRN: its own branch's main
 * store (kind=store, "Main Store…" name preferred), editable by
 * passing an explicit locationId to receiveAndPostGrn. A GRN with
 * no branch takes the actor's bound branch, else the main branch.
 * Null for non-branch-scoped tenants (stock lands in the main
 * store pool) and when the branch has no active location at all.
 */
export async function resolveDefaultGrnLocationId(
  client: PoolClient,
  session: SessionClaims,
  grnBranchId: string | null,
): Promise<{ locationId: string | null; branchScoped: boolean }> {
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  if (!isBranchScopedBusinessType(bt.rows[0]?.business_type ?? null)) {
    return { locationId: null, branchScoped: false };
  }
  const mainBranchId = await fetchMainBranchId(client, session.tenantId);
  let branchId = grnBranchId;
  if (!branchId) {
    const actor = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    branchId =
      effectiveActorBranchId(
        actor.rows[0]?.role_name ?? null,
        actor.rows[0]?.branch_id ?? null,
        mainBranchId,
      ) ?? mainBranchId;
  }
  if (!branchId) return { locationId: null, branchScoped: true };
  const loc = await client.query<{ id: string }>(
    `SELECT id FROM stock_locations
      WHERE branch_id = $1 AND is_active = true
      ORDER BY (kind = 'store') DESC, (name ILIKE 'Main Store%') DESC,
               created_at, name
      LIMIT 1`,
    [branchId],
  );
  return { locationId: loc.rows[0]?.id ?? null, branchScoped: true };
}

/**
 * Receive a GRN in ONE flow (audit Dec 15): a draft is received
 * AND posted in the same transaction — stock lands and the
 * supplier payable moves at Receive, with no separate confusing
 * Post step. The receiving location defaults to the GRN branch's
 * main store and may be overridden with opts.locationId. A legacy
 * received-but-unposted GRN is posted by the same call, so old
 * notes finish through the same button. A draft stays a draft
 * until this is called, and any post failure throws GrnFlowError
 * so the transaction rolls back to draft. postGrn remains the
 * internal/legacy posting path (PO receive, direct purchase).
 */
export async function receiveAndPostGrn(
  client: PoolClient,
  session: SessionClaims,
  grnId: string,
  opts?: { locationId?: string | null },
): Promise<{ grn: Awaited<ReturnType<typeof fetchGrnDetail>> } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT status, branch_id, grn_no FROM retail_grns WHERE id = $1 FOR UPDATE`,
    [grnId],
  );
  if (head.rowCount === 0) return { error: "GRN not found", missing: true };
  const status = head.rows[0].status as string;
  if (status === "posted") {
    return { error: `GRN ${head.rows[0].grn_no} has already been posted` };
  }
  if (status !== "draft" && status !== "received") {
    return { error: `GRN ${head.rows[0].grn_no} is ${status} and cannot be received` };
  }
  let locationId = opts?.locationId ?? null;
  if (!locationId) {
    const resolved = await resolveDefaultGrnLocationId(
      client,
      session,
      (head.rows[0].branch_id as string | null) ?? null,
    );
    locationId = resolved.locationId;
    if (resolved.branchScoped && !locationId) {
      return {
        error:
          "No main store location found for this branch — choose a receiving location before receiving",
      };
    }
  }
  if (status === "draft") {
    const received = await receiveGrn(client, session, grnId);
    if ("error" in received) return received;
  }
  const posted = await postGrn(client, session, grnId, { locationId });
  if ("error" in posted) throw new GrnFlowError(posted.error, posted.missing);
  return posted;
}

// ---------------------------------------------------------------------------
// Stock summary + alerts.
// ---------------------------------------------------------------------------

export interface StockRow {
  product_id: string;
  sku: string;
  name: string;
  barcode: string | null;
  base_unit: string;
  retail_price_paisa: number;
  is_active: boolean;
  /** Per-product low-stock alert level (migration 144); null = the
   *  tenant default applies to this product. */
  low_stock_alert: number | null;
  /** Premium filters (owner Dec 7, 2026): the product's department
   *  (category) — null when the product has none. */
  department_id: string | null;
  department_name: string | null;
  /** Category filter (owner Dec 8, 2026): the product's free-text
   *  category — null/blank = uncategorised. Carried on the row so
   *  the Stock screen, the stock API and the stock export all
   *  filter on the same value. */
  category: string | null;
  total_qty: number;
  batch_count: number;
  nearest_expiry: string | null;
  has_expired: boolean;
  /** Batches with qty on hand past their expiry date. */
  expired_batch_count: number;
  stock_value_paisa: number;
  /** Same stock valued at the product's CURRENT retail price
   *  (round(total_qty × retail_price_paisa)) — the Xona "Stock
   *  Value" card, distinct from the batch-cost value above. */
  stock_retail_value_paisa: number;
  low_stock: boolean;
  expiring_soon: boolean;
  status: "ok" | "attention" | "alert";
  batches: Record<string, unknown>[];
}

/** Today as YYYY-MM-DD in UTC — expiry dates are calendar dates; the
 *  classification helpers compare calendar dates only. */
export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}


// (speed round 2, owner Dec 8 "Hr ak ak tab foran khulni chaye")
// Per-product stock aggregate in SQL. The old fetchStock read every
// product + every batch and aggregated in JS — at 46,817 products
// that made Stock / Dashboard / Daily Summary / Alerts wait on a
// full-catalog transfer. Same figures, computed where the data is:
// total qty (3dp, as before), batch count, nearest expiry (qty > 0),
// expired flags, stock value (per-batch ROUND(qty x cost) summed,
// as before). Params are appended to `params`; returns the subquery.
function stockAggSql(
  params: unknown[],
  today: string,
  scope?: BranchStockScope | null,
): string {
  params.push(today);
  const todayParam = `$${params.length}`;
  let clauseSql = "";
  if (scope && scope.scoped) {
    const clause = branchBatchWhereClause(scope, params.length + 1);
    clauseSql = clause.sql.replaceAll("location_id", "b.location_id");
    params.push(...clause.params);
  }
  return `SELECT p.id AS product_id, p.sku, p.name, p.barcode, p.base_unit,
            p.retail_price_paisa, p.wholesale_price_paisa, p.is_active,
            p.low_stock_alert, p.department_id, d.name AS department_name,
            p.category,
            ROUND(COALESCE(SUM(b.qty_on_hand), 0) * 1000) / 1000 AS total_qty,
            COUNT(b.id)::int AS batch_count,
            MIN(b.expiry_date) FILTER (WHERE b.qty_on_hand > 0 AND b.expiry_date IS NOT NULL)::text AS nearest_expiry,
            COALESCE(BOOL_OR(b.qty_on_hand > 0 AND b.expiry_date < ${todayParam}::date), false) AS has_expired,
            COUNT(*) FILTER (WHERE b.qty_on_hand > 0 AND b.expiry_date < ${todayParam}::date)::int AS expired_batch_count,
            COALESCE(SUM(ROUND(b.qty_on_hand * b.cost_paisa)), 0) AS stock_value_paisa
       FROM products p
       LEFT JOIN departments d ON d.id = p.department_id
       LEFT JOIN stock_batches b ON b.product_id = p.id${clauseSql}
      GROUP BY p.id, d.name`;
}

function toStockRow(
  p: Record<string, unknown>,
  today: string,
  threshold: number,
  batches: Record<string, unknown>[],
): StockRow {
  const total = Number(p.total_qty);
  const nearest = (p.nearest_expiry as string | null) ?? null;
  const hasExpired = p.has_expired === true;
  const effectiveThreshold = effectiveLowStockThreshold(
    (p.low_stock_alert as number | null) ?? null,
    threshold,
  );
  const facts = { total_qty: total, nearest_expiry: nearest, has_expired: hasExpired };
  return {
    product_id: p.product_id as string,
    sku: p.sku as string,
    name: p.name as string,
    barcode: (p.barcode as string | null) ?? null,
    base_unit: p.base_unit as string,
    retail_price_paisa: Number(p.retail_price_paisa),
    is_active: p.is_active as boolean,
    low_stock_alert: (p.low_stock_alert as number | null) ?? null,
    department_id: (p.department_id as string | null) ?? null,
    department_name: (p.department_name as string | null) ?? null,
    category: (p.category as string | null) ?? null,
    total_qty: total,
    batch_count: Number(p.batch_count),
    nearest_expiry: nearest,
    has_expired: hasExpired,
    expired_batch_count: Number(p.expired_batch_count),
    stock_value_paisa: Number(p.stock_value_paisa),
    stock_retail_value_paisa: Math.round(total * Number(p.retail_price_paisa)),
    low_stock: isLowStock(total, effectiveThreshold),
    expiring_soon: isExpiringSoon(nearest, today),
    status: stockStatus(facts, today, effectiveThreshold),
    batches,
  };
}

async function fetchBatchesByProduct(
  client: PoolClient,
  scope?: BranchStockScope | null,
  productIds?: readonly string[],
): Promise<Map<string, Record<string, unknown>[]>> {
  const params: unknown[] = [];
  let where = "WHERE 1 = 1";
  if (productIds) {
    params.push(productIds);
    where += ` AND product_id = ANY($${params.length})`;
  }
  if (scope && scope.scoped) {
    const clause = branchBatchWhereClause(scope, params.length + 1);
    where += clause.sql;
    params.push(...clause.params);
  }
  const batches = await client.query(
    `SELECT id, product_id, batch_no,
            expiry_date::text AS expiry_date, mfg_date::text AS mfg_date,
            qty_on_hand, cost_paisa, received_at, location_id, bin_code
       FROM stock_batches ${where}
      ORDER BY expiry_date NULLS LAST, received_at`,
    params,
  );
  const byProduct = new Map<string, Record<string, unknown>[]>();
  for (const b of batches.rows) {
    const list = byProduct.get(b.product_id) ?? [];
    list.push(moneyRow(b));
    byProduct.set(b.product_id, list);
  }
  return byProduct;
}

export async function fetchStock(
  client: PoolClient,
  today = todayIso(),
  threshold = LOW_STOCK_THRESHOLD,
  /** Branch scope (Dec 8, 2026 — branch-wise stock): when scoped,
   *  only that branch's locations (+ the legacy NULL pool for the
   *  Main Branch) count toward on-hand / value / alerts. Absent =
   *  pooled, exactly as before. */
  scope?: BranchStockScope | null,
): Promise<StockRow[]> {
  const params: unknown[] = [];
  const agg = stockAggSql(params, today, scope);
  const products = await client.query(
    `SELECT * FROM (${agg}) s ORDER BY s.name`,
    params,
  );
  const byProduct = await fetchBatchesByProduct(client, scope);
  return products.rows.map((p) =>
    toStockRow(p, today, threshold, byProduct.get(p.product_id as string) ?? []),
  );
}


/** (speed round 2) Dashboard / Daily Summary stock figures in SQL —
 *  counts, values and the worst-five lists, without transferring
 *  the whole catalog to JS. Same classification as fetchStock rows:
 *  low = total <= effective threshold (per-product alert, else the
 *  tenant level passed in); expiring = nearest expiry within
 *  EXPIRING_SOON_DAYS; values rounded per product as before. */
export async function fetchStockSummary(
  client: PoolClient,
  today = todayIso(),
  threshold = LOW_STOCK_THRESHOLD,
  // (Mix audit Dec 17, B6) Branch-scoped dashboard: stock value /
  // low / expiring counts for the bound branch only (null pool =
  // main branch, same rule as every stock read).
  scope?: BranchStockScope | null,
) {
  const params: unknown[] = [];
  const agg = stockAggSql(params, today, scope ?? null);
  // Params the agg subquery itself binds (today, plus the branch
  // clause's location-id array when scoped). The low-items query
  // below binds exactly these + the threshold — never a hardcoded
  // count: branch-scoped, the threshold is $3, and slice(0, 2)
  // 500'd the branch-picked dashboard ("bind message supplies 2
  // parameters, but prepared statement requires 3", Dec 18).
  params.push(threshold, today, EXPIRING_SOON_DAYS);
  const tParam = `$${params.length - 2}`;
  const todayParam = `$${params.length - 1}`;
  const daysParam = `$${params.length}`;
  const lowCond = `total_qty <= COALESCE(low_stock_alert, ${tParam}::numeric)`;
  const expCond = `nearest_expiry IS NOT NULL AND nearest_expiry::date >= ${todayParam}::date AND nearest_expiry::date <= ${todayParam}::date + ${daysParam}::int`;
  // One materialized aggregate (owner Dec 23): pehle yehi
  // 46k-product aggregate teen dafa chalta tha (totals/low/
  // expiring) — Dashboard slow + mouse circle. Ab ek query,
  // figures exact wahi.
  const totals = await client.query(
    `WITH s AS MATERIALIZED (${agg})
     SELECT COUNT(*)::int AS total_products,
            COALESCE(SUM(stock_value_paisa), 0) AS stock_value_paisa,
            COALESCE(SUM(ROUND(total_qty * retail_price_paisa)), 0) AS retail_value_paisa,
            COALESCE(SUM(ROUND(total_qty * COALESCE(wholesale_price_paisa, 0))), 0) AS wholesale_value_paisa,
            COUNT(*) FILTER (WHERE ${lowCond})::int AS low_stock_count,
            COUNT(*) FILTER (WHERE ${expCond})::int AS expiring_soon_count,
            COUNT(*) FILTER (WHERE has_expired)::int AS expired_count,
            COALESCE((SELECT json_agg(x) FROM (SELECT name, total_qty, base_unit FROM s WHERE ${lowCond} ORDER BY total_qty, name LIMIT 5) x), '[]'::json) AS low_items,
            COALESCE((SELECT json_agg(x) FROM (SELECT name, nearest_expiry, total_qty, base_unit FROM s WHERE ${expCond} ORDER BY nearest_expiry, name LIMIT 5) x), '[]'::json) AS expiring_items
       FROM s`,
    params,
  );
  const lowItems = { rows: (totals.rows[0].low_items ?? []) as Record<string, unknown>[] };
  const expiringItems = { rows: (totals.rows[0].expiring_items ?? []) as Record<string, unknown>[] };
  const t = totals.rows[0];
  return {
    total_products: Number(t.total_products),
    stock_value_paisa: Number(t.stock_value_paisa),
    retail_value_paisa: Number(t.retail_value_paisa),
    wholesale_value_paisa: Number(t.wholesale_value_paisa),
    low_stock_count: Number(t.low_stock_count),
    expiring_soon_count: Number(t.expiring_soon_count),
    expired_count: Number(t.expired_count),
    low_stock_items: lowItems.rows.map((r) => ({
      name: r.name as string,
      total_qty: Number(r.total_qty),
      base_unit: r.base_unit as string,
    })),
    expiring_items: expiringItems.rows.map((r) => ({
      name: r.name as string,
      nearest_expiry: r.nearest_expiry as string,
      total_qty: Number(r.total_qty),
      base_unit: r.base_unit as string,
    })),
  };
}

export interface StockPageArgs {
  tenantId?: string;
  today?: string;
  threshold: number;
  scope?: BranchStockScope | null;
  productId?: string | null;
  supplierProductIds?: ReadonlySet<string> | null;
  category?: string | null;
  filter: "all" | "in_stock" | "low" | "out" | "expired";
  department?: string | null;
  q?: string;
  limit: number;
  offset: number;
}

/** (speed round 2) The Stock screen's paged read in SQL: KPI cards
 *  + tab counts over the item/supplier/category-filtered set, the
 *  page over the fully filtered set — exactly the sets the route
 *  computed in JS over the full catalog before. Status-tab rules
 *  use the tenant threshold (filterStockRows' rule); the KPI low
 *  count uses the per-product effective level (computeStockKpis'
 *  rule via each row's low_stock flag). */
export async function fetchStockPage(client: PoolClient, args: StockPageArgs) {
  const today = args.today ?? todayIso();
  const params: unknown[] = [];
  const agg = stockAggSql(params, today, args.scope);
  const baseConds: string[] = [];
  if (args.productId) {
    params.push(args.productId);
    baseConds.push(`product_id = $${params.length}`);
  }
  if (args.supplierProductIds) {
    params.push([...args.supplierProductIds]);
    baseConds.push(`product_id = ANY($${params.length})`);
  }
  if (args.category !== null && args.category !== undefined) {
    params.push(args.category.trim());
    baseConds.push(`TRIM(COALESCE(category, '')) = $${params.length}`);
  }
  const baseWhere = baseConds.length ? `WHERE ${baseConds.join(" AND ")}` : "";
  params.push(args.threshold);
  const tParam = `$${params.length}`;
  const kpi = await client.query(
    `SELECT COUNT(*)::int AS total_products,
            COUNT(*) FILTER (WHERE total_qty <= COALESCE(low_stock_alert, ${tParam}))::int AS low_stock_count,
            COUNT(*) FILTER (WHERE total_qty <= 0)::int AS out_of_stock_count,
            COUNT(*) FILTER (WHERE has_expired)::int AS expired_count,
            COALESCE(SUM(expired_batch_count), 0)::int AS expired_batch_count,
            COALESCE(SUM(stock_value_paisa), 0) AS purchase_price_paisa,
            COALESCE(SUM(ROUND(total_qty * retail_price_paisa)), 0) AS stock_retail_value_paisa,
            COUNT(*)::int AS fc_all,
            COUNT(*) FILTER (WHERE total_qty > ${tParam})::int AS fc_in_stock,
            COUNT(*) FILTER (WHERE total_qty > 0 AND total_qty <= ${tParam})::int AS fc_low,
            COUNT(*) FILTER (WHERE total_qty <= 0)::int AS fc_out,
            COUNT(*) FILTER (WHERE has_expired)::int AS fc_expired
       FROM (${agg}) s ${baseWhere}`,
    params,
  );
  const listConds = [...baseConds, `(${tParam}::numeric IS NOT NULL)`];
  if (args.filter === "in_stock") listConds.push(`total_qty > ${tParam}`);
  else if (args.filter === "low") listConds.push(`total_qty > 0 AND total_qty <= ${tParam}`);
  else if (args.filter === "out") listConds.push(`total_qty <= 0`);
  else if (args.filter === "expired") listConds.push(`has_expired`);
  if (args.department && args.department !== "all") {
    if (args.department === "general") listConds.push(`department_id IS NULL`);
    else {
      params.push(args.department);
      listConds.push(`department_id = $${params.length}`);
    }
  }
  const q = (args.q ?? "").trim();
  if (q) {
    const patterns = retailProductSearchPatterns(q);
    if (args.tenantId) {
      // (speed Dec 26, migration 264) Same match set ('picker'
      // scope: name substring, sku/barcode prefix, exact-code-only
      // for digits, multi-word name match) via
      // retail_product_search_ids() — the inline ILIKE form could
      // not use the pg_trgm indexes under RLS and scanned the
      // whole catalog on every Stock search.
      params.push(
        args.tenantId,
        patterns.numeric ? null : patterns.contains,
        patterns.numeric ? null : patterns.codePrefix,
        patterns.numeric || patterns.prefixedCode
          ? patterns.codeExact
          : null,
        patterns.nameWords,
        patterns.codeExactAlt,
      );
      const b = params.length - 6;
      listConds.push(`product_id = ANY(ARRAY(SELECT retail_product_search_ids($${b + 1}, 'picker', $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})))`);
    } else if (patterns.numeric || patterns.prefixedCode) {
      params.push(patterns.codePrefix);
      const p = `$${params.length}`;
      params.push(patterns.codeExact);
      const e = `$${params.length}`;
      params.push(patterns.codeExactAlt);
      const a = `$${params.length}`;
      listConds.push(`((sku = ${e} OR barcode = ${e}) OR (${a} IS NOT NULL AND (sku = ${a} OR barcode = ${a}) AND NOT EXISTS (SELECT 1 FROM products ex WHERE ex.sku = ${e} OR ex.barcode = ${e})) OR ((sku ILIKE ${p} ESCAPE '\\' OR barcode ILIKE ${p} ESCAPE '\\') AND NOT EXISTS (SELECT 1 FROM products ex WHERE ex.sku = ${e} OR ex.barcode = ${e})))`);
    } else {
      params.push(patterns.contains);
      const containsParam = `$${params.length}`;
      params.push(patterns.codePrefix);
      const prefixParam = `$${params.length}`;
      // Multi-word name query: every word in the name, any order
      // ("sultan ghee") — name search is never exact.
      let nameWordsSql = "";
      if (patterns.nameWords.length > 0) {
        const groups = patterns.nameWords.map((w) => {
          params.push(w);
          return `(name ILIKE $${params.length} ESCAPE '\\')`;
        });
        nameWordsSql = ` OR (${groups.join(" AND ")})`;
      }
      listConds.push(`(name ILIKE ${containsParam} ESCAPE '\\' OR sku ILIKE ${prefixParam} ESCAPE '\\' OR barcode ILIKE ${prefixParam} ESCAPE '\\'${nameWordsSql})`);
    }
  }
  const listWhere = listConds.length ? `WHERE ${listConds.join(" AND ")}` : "";
  const totalRes = await client.query(
    `SELECT COUNT(*)::int AS n FROM (${agg}) s ${listWhere}`,
    params,
  );
  params.push(args.limit, args.offset);
  const page = await client.query(
    `SELECT * FROM (${agg}) s ${listWhere} ORDER BY s.name
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const byProduct = await fetchBatchesByProduct(
    client,
    args.scope,
    page.rows.map((r) => r.product_id as string),
  );
  const k = kpi.rows[0];
  return {
    stock: page.rows.map((p) =>
      toStockRow(p, today, args.threshold, byProduct.get(p.product_id as string) ?? []),
    ),
    total: Number(totalRes.rows[0].n),
    kpis: {
      total_products: Number(k.total_products),
      low_stock_count: Number(k.low_stock_count),
      out_of_stock_count: Number(k.out_of_stock_count),
      expired_count: Number(k.expired_count),
      expired_batch_count: Number(k.expired_batch_count),
      purchase_price_paisa: Number(k.purchase_price_paisa),
      stock_retail_value_paisa: Number(k.stock_retail_value_paisa),
    },
    filterCounts: {
      all: Number(k.fc_all),
      in_stock: Number(k.fc_in_stock),
      low: Number(k.fc_low),
      out: Number(k.fc_out),
      expired: Number(k.fc_expired),
    },
  };
}


/** (bulk select, owner Dec 9, 2026) Every product id matching the
 *  Stock screen's current filter/sort set — the "Select all N
 *  matching" tick. Same aggregate + same conditions as
 *  fetchStockPage's list, ids only, name order (the screen's
 *  sort), so the selected set is exactly the filtered list. */
export async function fetchStockMatchingIds(
  client: PoolClient,
  args: Omit<StockPageArgs, "limit" | "offset">,
): Promise<string[]> {
  const today = args.today ?? todayIso();
  const params: unknown[] = [];
  const agg = stockAggSql(params, today, args.scope);
  const conds: string[] = [];
  if (args.productId) {
    params.push(args.productId);
    conds.push(`product_id = $${params.length}`);
  }
  if (args.supplierProductIds) {
    params.push([...args.supplierProductIds]);
    conds.push(`product_id = ANY($${params.length})`);
  }
  if (args.category !== null && args.category !== undefined) {
    params.push(args.category.trim());
    conds.push(`TRIM(COALESCE(category, '')) = $${params.length}`);
  }
  params.push(args.threshold);
  const tParam = `$${params.length}`;
  conds.push(`(${tParam}::numeric IS NOT NULL)`);
  if (args.filter === "in_stock") conds.push(`total_qty > ${tParam}`);
  else if (args.filter === "low") conds.push(`total_qty > 0 AND total_qty <= ${tParam}`);
  else if (args.filter === "out") conds.push(`total_qty <= 0`);
  else if (args.filter === "expired") conds.push(`has_expired`);
  if (args.department && args.department !== "all") {
    if (args.department === "general") conds.push(`department_id IS NULL`);
    else {
      params.push(args.department);
      conds.push(`department_id = $${params.length}`);
    }
  }
  const q = (args.q ?? "").trim();
  if (q) {
    const patterns = retailProductSearchPatterns(q);
    if (args.tenantId) {
      // (speed Dec 26, migration 264) Same match set via
      // retail_product_search_ids() ('picker' scope) — see
      // fetchStockPage above.
      params.push(
        args.tenantId,
        patterns.numeric ? null : patterns.contains,
        patterns.numeric ? null : patterns.codePrefix,
        patterns.numeric || patterns.prefixedCode
          ? patterns.codeExact
          : null,
        patterns.nameWords,
        patterns.codeExactAlt,
      );
      const b = params.length - 6;
      conds.push(`product_id = ANY(ARRAY(SELECT retail_product_search_ids($${b + 1}, 'picker', $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6})))`);
    } else if (patterns.numeric || patterns.prefixedCode) {
      params.push(patterns.codePrefix);
      const p = `$${params.length}`;
      params.push(patterns.codeExact);
      const e = `$${params.length}`;
      params.push(patterns.codeExactAlt);
      const a = `$${params.length}`;
      conds.push(`((sku = ${e} OR barcode = ${e}) OR (${a} IS NOT NULL AND (sku = ${a} OR barcode = ${a}) AND NOT EXISTS (SELECT 1 FROM products ex WHERE ex.sku = ${e} OR ex.barcode = ${e})) OR ((sku ILIKE ${p} ESCAPE '\\' OR barcode ILIKE ${p} ESCAPE '\\') AND NOT EXISTS (SELECT 1 FROM products ex WHERE ex.sku = ${e} OR ex.barcode = ${e})))`);
    } else {
      params.push(patterns.contains);
      const containsParam = `$${params.length}`;
      params.push(patterns.codePrefix);
      const prefixParam = `$${params.length}`;
      // Multi-word name query: every word in the name, any order
      // ("sultan ghee") — name search is never exact.
      let nameWordsSql = "";
      if (patterns.nameWords.length > 0) {
        const groups = patterns.nameWords.map((w) => {
          params.push(w);
          return `(name ILIKE $${params.length} ESCAPE '\\')`;
        });
        nameWordsSql = ` OR (${groups.join(" AND ")})`;
      }
      conds.push(`(name ILIKE ${containsParam} ESCAPE '\\' OR sku ILIKE ${prefixParam} ESCAPE '\\' OR barcode ILIKE ${prefixParam} ESCAPE '\\'${nameWordsSql})`);
    }
  }
  const res = await client.query(
    `SELECT product_id FROM (${agg}) s WHERE ${conds.join(" AND ")}
      ORDER BY s.name`,
    params,
  );
  return res.rows.map((r) => r.product_id as string);
}

/** (speed round 2) Quantities only — for screens that need on-hand
 *  per product across the catalog (Reports cut-size) without the
 *  full stock row shape. */
export async function fetchStockQuantities(
  client: PoolClient,
  scope?: BranchStockScope | null,
): Promise<{ product_id: string; total_qty: number }[]> {
  const params: unknown[] = [];
  let clauseSql = "";
  if (scope && scope.scoped) {
    const clause = branchBatchWhereClause(scope, 1);
    clauseSql = clause.sql.replaceAll("location_id", "b.location_id");
    params.push(...clause.params);
  }
  const res = await client.query(
    `SELECT p.id AS product_id,
            ROUND(COALESCE(SUM(b.qty_on_hand), 0) * 1000) / 1000 AS total_qty
       FROM products p
       LEFT JOIN stock_batches b ON b.product_id = p.id${clauseSql}
      GROUP BY p.id`,
    params,
  );
  return res.rows.map((r) => ({
    product_id: r.product_id as string,
    total_qty: Number(r.total_qty),
  }));
}

/**
 * Stock Nimbus filter (owner Dec 7, 2026) — product ids that have
 * >=1 on-hand batch received from this supplier.
 *
 * stock_batches carries no supplier: the link is product + batch_no
 * to a posted GRN line (retail_grn_items -> retail_grns.supplier_id).
 * A batch merged across receipts from two suppliers matches either
 * supplier — the filter means "stock here came from this supplier",
 * not "this batch belongs only to this supplier". Draft/received
 * (unposted) GRNs add no stock, so only posted GRNs count.
 */
export async function fetchSupplierProductIds(
  client: PoolClient,
  supplierId: string,
): Promise<Set<string>> {
  const res = await client.query<{ product_id: string }>(
    `SELECT DISTINCT b.product_id
       FROM stock_batches b
       JOIN retail_grn_items i
         ON i.product_id = b.product_id AND i.batch_no = b.batch_no
       JOIN retail_grns g
         ON g.id = i.grn_id AND g.supplier_id = $1 AND g.status = 'posted'
      WHERE b.qty_on_hand > 0`,
    [supplierId],
  );
  return new Set(res.rows.map((r) => r.product_id));
}

/**
 * All-time sales profit for the Stock Management KPIs (Xona's
 * "Total Sales Profit"): completed retail_sales only (voids
 * contribute nothing — the day-close rule), profit via
 * lib/retail-dashboard.grossProfitEstimatePaisa — the SAME estimate
 * the owner dashboard reports, so the two screens never disagree:
 *   total_paisa of completed sales − Σ(sale item base_qty × the
 *   product's CURRENT cost_paisa).
 * An ESTIMATE by definition (037 stores no sale-time cost snapshot);
 * the API field and the screen label say so.
 */
export async function fetchStockSalesProfit(
  client: PoolClient,
  /** Branch filter (Dec 8, 2026 — branch-wise stock): when set,
   *  the sales + profit KPI count only that branch's completed
   *  sales, so a single-branch view never shows chain-wide profit.
   *  Null = all branches, exactly as before. */
  branchId?: string | null,
): Promise<{
  total_sales_paisa: number;
  gross_profit_estimate_paisa: number;
  completed_bills: number;
}> {
  const totals = await client.query(
    `SELECT COALESCE(SUM(total_paisa), 0) AS total_paisa,
            COUNT(*)::int AS bills
       FROM retail_sales WHERE status = 'completed'
         AND ($1::uuid IS NULL OR branch_id = $1)`,
    [branchId ?? null],
  );
  const itemsRes = await client.query(
    `SELECT i.base_qty, COALESCE(i.cost_paisa, p.cost_paisa, 0) AS cost_paisa
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN products p ON p.id = i.product_id
      WHERE s.status = 'completed'
        AND ($1::uuid IS NULL OR s.branch_id = $1)`,
    [branchId ?? null],
  );
  const total = Number(totals.rows[0].total_paisa);
  return {
    total_sales_paisa: total,
    gross_profit_estimate_paisa: grossProfitEstimatePaisa(
      total,
      itemsRes.rows.map((r) => ({
        base_qty: Number(r.base_qty),
        cost_paisa: Number(r.cost_paisa),
      })),
    ),
    completed_bills: Number(totals.rows[0].bills),
  };
}

export async function fetchStockAlerts(
  client: PoolClient,
  today = todayIso(),
  threshold = LOW_STOCK_THRESHOLD,
  /** Branch scope (Dec 8, 2026 — branch-wise stock): when scoped,
   *  the low-stock / expiring / expired lists count only that
   *  branch's batches, so the alerts always agree with the Stock
   *  screen's per-branch table. Absent = pooled, as before. */
  scope?: BranchStockScope | null,
  /** Expiry window (days) — the tenant's retail_expiry_warning_days
   *  setting (202, default 30 = EXPIRING_SOON_DAYS). The stock
   *  screen's per-product "attention" status keeps the 30-day
   *  constant; the alert LISTS follow the setting. */
  expiringWithinDays = EXPIRING_SOON_DAYS,
) {
  // (speed round 2) SQL lists — the old shape ran fetchStock over
  // the whole catalog and filtered in JS. Same rows, same order
  // (low by name; batches by expiry), same effective threshold.
  const params: unknown[] = [];
  const agg = stockAggSql(params, today, scope);
  params.push(threshold);
  // (speed round 2) First 50 + true count: at 46,817 products the
  // low list is ~46k rows (7 MB) and the Stock screen rendered
  // every one as a list item on open. The banner shows the first
  // 50 and the exact total; the Low tab lists them all paged.
  const low = await client.query(
    `SELECT product_id, sku, name, base_unit, total_qty,
            COUNT(*) OVER ()::int AS total_count
       FROM (${agg}) s
      WHERE total_qty <= COALESCE(low_stock_alert, $${params.length})
      ORDER BY name LIMIT 50`,
    params,
  );
  const clause =
    scope && scope.scoped ? branchBatchWhereClause(scope, 3) : null;
  const batches = await client.query(
    `SELECT b.id, b.product_id, p.name AS product_name, b.batch_no,
            b.expiry_date::text AS expiry_date, b.qty_on_hand, b.cost_paisa
       FROM stock_batches b JOIN products p ON p.id = b.product_id
      WHERE b.qty_on_hand > 0 AND b.expiry_date IS NOT NULL
        AND b.expiry_date <= $1::date + $2::int
        ${clause ? clause.sql.replaceAll("location_id", "b.location_id") : ""}
      ORDER BY b.expiry_date`,
    [today, expiringWithinDays, ...(clause ? clause.params : [])],
  );
  const expiring: Record<string, unknown>[] = [];
  const expired: Record<string, unknown>[] = [];
  for (const b of batches.rows) {
    const row = moneyRow(b);
    const exp = b.expiry_date as string;
    if (exp < today) expired.push(row);
    else if (isExpiringSoon(exp, today, expiringWithinDays)) expiring.push(row);
  }
  return {
    low_stock_count: low.rows.length ? Number(low.rows[0].total_count) : 0,
    expiring_soon_count: expiring.length,
    expired_count: expired.length,
    low_stock: low.rows.map((r) => ({
      product_id: r.product_id as string,
      sku: r.sku as string,
      name: r.name as string,
      base_unit: r.base_unit as string,
      total_qty: Number(r.total_qty),
      threshold,
    })),
    expiring_soon: expiring.slice(0, 50),
    expired: expired.slice(0, 50),
    threshold,
    expiring_within_days: expiringWithinDays,
  };
}
