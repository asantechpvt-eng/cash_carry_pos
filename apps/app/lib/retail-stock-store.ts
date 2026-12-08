// DB access for retail GRNs and stock reads (038) — shared by the
// /api/retail/grns and /api/retail/stock routes. Every query runs
// inside the caller's withTenant transaction, so RLS confines all
// reads/writes to the caller's tenant. Posting is atomic (180,
// Candela final Goods Receipts Posting): the GRN status flip +
// every stock_batches merge commit or none do. Receiving is
// record-only since 180 — it flips draft -> received and touches
// NO stock and NO ledger; stock lands and the payable moves only
// at post (postGrn).
import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { audit } from "@/lib/api";
import {
  branchBatchWhereClause,
  branchOfLocation,
  effectiveActorBranchId,
  fetchMainBranchId,
  isBranchScopedBusinessType,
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
import { todayInKarachi } from "@/lib/customers";
import { assertRetailMonthOpen } from "@/lib/retail-month-close-store";
import {
  resolveRetailWave1Settings,
  type RetailWave1SettingsRow,
} from "@/lib/retail-wave1-settings";
import { fetchActiveSchemes } from "@/lib/retail-schemes-store";
import { fetchRetailWave2Settings } from "@/lib/retail-wave2-settings-store";
import { resolveDefaultDiscountByProduct } from "@/lib/retail-schemes";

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
  "grand_total_paisa, created_by, created_at, updated_at";
const ITEM_COLS =
  "id, grn_id, product_id, qty, cost_paisa, batch_no, expiry_date::text AS expiry_date, " +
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
): Promise<GrnPoHistory | null> {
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
          ORDER BY created_at DESC LIMIT 5`
      : `SELECT id, grn_no, status, total_cost_paisa, grand_total_paisa,
                created_at::text AS created_at
           FROM retail_grns
          WHERE supplier_id IS NULL AND supplier_name = $1 AND id <> $2
          ORDER BY created_at DESC LIMIT 5`,
    supplier_id ? [supplier_id, grnId] : [supplier_name, grnId],
  );
  const products = await client.query<{ product_id: string }>(
    `SELECT DISTINCT product_id FROM retail_grn_items WHERE grn_id = $1`,
    [grnId],
  );
  const productIds = products.rows.map((r) => r.product_id);
  const last_costs = await fetchGrnLastCosts(client, productIds, grnId);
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
): Promise<GrnLastCost[]> {
  if (productIds.length === 0) return [];
  const last = await client.query(
    `SELECT DISTINCT ON (i.product_id)
            i.product_id, i.cost_paisa, g.grn_no,
            g.posted_at::text AS received_at
       FROM retail_grn_items i
       JOIN retail_grns g ON g.id = i.grn_id
      WHERE i.product_id = ANY($1) AND g.status = 'posted'
        ${excludeGrnId ? "AND g.id <> $2" : ""}
      ORDER BY i.product_id, g.posted_at DESC NULLS LAST, g.created_at DESC`,
    excludeGrnId ? [productIds, excludeGrnId] : [productIds],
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
  /** Current on-hand quantity across all batches. */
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
): Promise<Map<string, GrnLineProductInfo>> {
  const out = new Map<string, GrnLineProductInfo>();
  if (productIds.length === 0) return out;
  const products = await client.query(
    `SELECT p.id, p.name, p.sku, p.base_unit, p.retail_price_paisa,
            p.not_for_discount,
            COALESCE((SELECT SUM(qty_on_hand) FROM stock_batches b WHERE b.product_id = p.id), 0) AS on_hand_qty,
            (SELECT CASE WHEN SUM(qty_on_hand) > 0
                    THEN ROUND(SUM(qty_on_hand * cost_paisa) / SUM(qty_on_hand))
                    ELSE NULL END
               FROM stock_batches b WHERE b.product_id = p.id AND qty_on_hand > 0) AS avg_cost_paisa
       FROM products p WHERE p.id = ANY($1)`,
    [productIds],
  );
  // (owner Dec 6) Standing Default Discounts from the SAME active
  // schemes the sale evaluates (only while schemes are enabled).
  const wave2 = await fetchRetailWave2Settings(client);
  const defaultDiscountByProduct = wave2.retail_schemes_enabled
    ? resolveDefaultDiscountByProduct(
        await fetchActiveSchemes(client, new Date()),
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
 * Update a DRAFT GRN's header (and per-line comments). A received
 * GRN is immutable — its recorded receipt must match what posts,
 * so editing it after receive would change what lands in stock;
 * a draft may be corrected freely. Changing any landed-cost
 * expense re-allocates the landed shares across the stored lines
 * (same rule as createGrn) and the grand total is recomputed, so the
 * draft's numbers always reconcile. One transaction.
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
  // Advance tax: the Rs value is the authority when the patch sets it;
  // when only the % changes, recompute it from the net goods value.
  let advanceTaxPaisa = next.advanceTaxPaisa;
  if (
    patch.advance_tax_paisa === undefined &&
    patch.advance_tax_percent !== undefined &&
    next.advanceTaxPercent !== null
  ) {
    advanceTaxPaisa = Math.round(
      ((cur.goodsTotal - cur.discountTotal) * next.advanceTaxPercent) / 100,
    );
  }
  const landedTotal = next.loading + next.freight + next.other;
  const grandTotal = grnGrandTotalPaisa({
    goods_paisa: cur.goodsTotal,
    discount_paisa: cur.discountTotal,
    landed_paisa: landedTotal,
    purchase_tax_paisa: cur.purchaseTaxTotal,
    advance_tax_paisa: advanceTaxPaisa,
    adj_paisa: next.adj,
  });
  // Re-allocate the landed shares across the stored lines when any
  // expense changed, so each line's landed_cost_paisa stays exact.
  const expensesChanged =
    patch.loading_expense_paisa !== undefined ||
    patch.freight_expense_paisa !== undefined ||
    patch.other_expense_paisa !== undefined;
  if (expensesChanged) {
    const lines = await client.query(
      `SELECT id, qty, cost_paisa FROM retail_grn_items WHERE grn_id = $1 ORDER BY created_at, id`,
      [grnId],
    );
    const shares = allocateLandedCost(
      lines.rows.map((l) => ({
        gross_paisa: grnLineTotalPaisa({ qty: Number(l.qty), cost_paisa: Number(l.cost_paisa) }),
        qty: Number(l.qty),
      })),
      landedTotal,
    );
    for (let i = 0; i < lines.rows.length; i++) {
      await client.query(`UPDATE retail_grn_items SET landed_cost_paisa = $1 WHERE id = $2`, [
        shares[i],
        lines.rows[i].id,
      ]);
    }
  }
  if (patch.items) {
    for (const item of patch.items) {
      const updated = await client.query(
        `UPDATE retail_grn_items SET comment = $1 WHERE id = $2 AND grn_id = $3`,
        [item.comment, item.id, grnId],
      );
      if (updated.rowCount === 0) return { error: "One of the edited lines no longer exists on this GRN" };
    }
  }
  await client.query(
    `UPDATE retail_grns
        SET invoice_no = $1, invoice_amount_paisa = $2, bill_no = $3, bill_date = $4,
            due_date = $5, payment_mode = $6, comments = $7,
            loading_expense_paisa = $8, freight_expense_paisa = $9, other_expense_paisa = $10,
            advance_tax_percent = $11, advance_tax_paisa = $12, adj_amount_paisa = $13,
            grand_total_paisa = $14, updated_at = now()
      WHERE id = $15`,
    [
      next.invoice_no, next.invoice_amount_paisa, next.bill_no, next.bill_date,
      next.due_date, next.payment_mode, next.comments,
      next.loading, next.freight, next.other,
      next.advanceTaxPercent, advanceTaxPaisa, next.adj,
      grandTotal, grnId,
    ],
  );
  await audit(client, session, "retail.grn.update", "retail_grn", grnId, {
    grn_no: row.grn_no as string,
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
         (tenant_id, grn_id, product_id, qty, cost_paisa, batch_no, expiry_date,
          discount_percent, discount_paisa, purchase_tax_percent, purchase_tax_paisa, landed_cost_paisa, comment)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        session.tenantId, grnId, item.product_id, item.qty, item.cost_paisa, item.batch_no, item.expiry_date,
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
 * stock_batches (same product + batch_no + expiry, NULL-safe, sums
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
    const locationBranchId = await branchOfLocation(client, session.tenantId, locationId);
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
  const items = itemsRes.rows.map((r) => ({
    product_id: r.product_id as string,
    qty: Number(r.qty),
    cost_paisa: Number(r.cost_paisa),
    batch_no: (r.batch_no as string | null) ?? null,
    expiry_date: (r.expiry_date as string | null) ?? null,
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
  // product/batch/expiry sitting at another branch is a different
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
              AND location_id = $4
            FOR UPDATE`,
          [plan.product_id, plan.batch_no, plan.expiry_date, locationId],
        )
      : await client.query(
          `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
            WHERE product_id = $1 AND batch_no = $2 AND expiry_date IS NOT DISTINCT FROM $3::date
              AND location_id IS NULL
            FOR UPDATE`,
          [plan.product_id, plan.batch_no, plan.expiry_date],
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
           (tenant_id, product_id, batch_no, expiry_date, qty_on_hand, cost_paisa, location_id)
         VALUES ($1,$2,$3,$4::date,$5,$6,$7)`,
        [session.tenantId, plan.product_id, plan.batch_no, plan.expiry_date, plan.qty, plan.cost_paisa, locationId],
      );
    }
  }

  await client.query(
    `UPDATE retail_grns
        SET status = 'posted', posted_by = $1, posted_at = now(), updated_at = now()
      WHERE id = $2`,
    [session.userId, grnId],
  );
  await audit(client, session, "retail.grn.post", "retail_grn", grnId, {
    grn_no: head.rows[0].grn_no,
    total_cost_paisa: Number(head.rows[0].total_cost_paisa),
    items: items.length,
  });
  return { grn: await fetchGrnDetail(client, grnId) };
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
  const products = await client.query(
    `SELECT p.id, p.sku, p.barcode, p.name, p.base_unit, p.retail_price_paisa, p.is_active,
            p.low_stock_alert, p.department_id, d.name AS department_name, p.category
       FROM products p
       LEFT JOIN departments d ON d.id = p.department_id
      ORDER BY p.name`,
  );
  const clause =
    scope && scope.scoped ? branchBatchWhereClause(scope, 1) : null;
  const batches = await client.query(
    `SELECT id, product_id, batch_no,
            expiry_date::text AS expiry_date,
            qty_on_hand, cost_paisa, received_at, location_id, bin_code
       FROM stock_batches ${clause ? `WHERE 1 = 1 ${clause.sql}` : ""}
      ORDER BY expiry_date NULLS LAST, received_at`,
    clause ? clause.params : [],
  );
  const byProduct = new Map<string, Record<string, unknown>[]>();
  for (const b of batches.rows) {
    const list = byProduct.get(b.product_id) ?? [];
    list.push(moneyRow(b));
    byProduct.set(b.product_id, list);
  }
  return products.rows.map((p) => {
    const list = byProduct.get(p.id) ?? [];
    let total = 0;
    let value = 0;
    let nearest: string | null = null;
    let hasExpired = false;
    let expiredBatchCount = 0;
    for (const b of list) {
      const qty = Number(b.qty_on_hand);
      total += qty;
      value += Math.round(qty * Number(b.cost_paisa));
      const exp = (b.expiry_date as string | null) ?? null;
      if (exp) {
        if (exp < today && qty > 0) {
          hasExpired = true;
          expiredBatchCount += 1;
        }
        if (qty > 0 && (nearest === null || exp < nearest)) nearest = exp;
      }
    }
    total = Math.round(total * 1000) / 1000;
    const facts = { total_qty: total, nearest_expiry: nearest, has_expired: hasExpired };
    // Effective level (Xona clone, migration 144): the product's own
    // alert when set, else the tenant default passed in.
    const effectiveThreshold = effectiveLowStockThreshold(
      (p.low_stock_alert as number | null) ?? null,
      threshold,
    );
    return {
      product_id: p.id,
      sku: p.sku,
      name: p.name,
      barcode: p.barcode,
      base_unit: p.base_unit,
      retail_price_paisa: Number(p.retail_price_paisa),
      is_active: p.is_active,
      low_stock_alert: (p.low_stock_alert as number | null) ?? null,
      department_id: (p.department_id as string | null) ?? null,
      department_name: (p.department_name as string | null) ?? null,
      category: (p.category as string | null) ?? null,
      total_qty: total,
      batch_count: list.length,
      nearest_expiry: nearest,
      has_expired: hasExpired,
      expired_batch_count: expiredBatchCount,
      stock_value_paisa: value,
      stock_retail_value_paisa: Math.round(total * Number(p.retail_price_paisa)),
      low_stock: isLowStock(total, effectiveThreshold),
      expiring_soon: isExpiringSoon(nearest, today),
      status: stockStatus(facts, today, effectiveThreshold),
      batches: list,
    };
  });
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
    `SELECT i.base_qty, p.cost_paisa
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       JOIN products p ON p.id = i.product_id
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
  const stock = await fetchStock(client, today, threshold, scope);
  // Batch-level expiry lists need the batch rows, not just summaries.
  const clause =
    scope && scope.scoped ? branchBatchWhereClause(scope, 1) : null;
  const batches = await client.query(
    `SELECT b.id, b.product_id, p.name AS product_name, b.batch_no,
            b.expiry_date::text AS expiry_date, b.qty_on_hand, b.cost_paisa
       FROM stock_batches b JOIN products p ON p.id = b.product_id
      WHERE b.qty_on_hand > 0 AND b.expiry_date IS NOT NULL
        ${clause ? clause.sql.replaceAll("location_id", "b.location_id") : ""}
      ORDER BY b.expiry_date`,
    clause ? clause.params : [],
  );
  const expiring: Record<string, unknown>[] = [];
  const expired: Record<string, unknown>[] = [];
  for (const b of batches.rows) {
    const row = moneyRow(b);
    const exp = b.expiry_date as string;
    if (exp < today) expired.push(row);
    else if (isExpiringSoon(exp, today, expiringWithinDays)) expiring.push(row);
  }
  const lowStock = stock
    .filter((s) => s.low_stock)
    .map((s) => ({
      product_id: s.product_id,
      sku: s.sku,
      name: s.name,
      base_unit: s.base_unit,
      total_qty: s.total_qty,
      threshold,
    }));
  return {
    low_stock: lowStock,
    expiring_soon: expiring,
    expired,
    threshold,
    expiring_within_days: expiringWithinDays,
  };
}
