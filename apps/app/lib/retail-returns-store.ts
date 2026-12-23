// DB access for retail purchase returns / RTV (059, Wave 1 d3).
// Sending a return deducts the stock in the same transaction — the
// chosen batch when a line names one, FEFO pooled otherwise — and
// refuses the whole send when stock is insufficient.
//
// (Phase B/D3, spec §3.4) Branch scoping for the two chain types:
// 059 stores no branch_id (no migration in D3), so a return's
// branch is DERIVED — from its lines' named batches (see
// attributeReturnBranch in lib/retail-returns.ts), falling back to
// the creator's branch when no line names a batch. The list and the
// detail expose that derived branch; sending a return deducts ONLY
// from the return's branch (named batches must all sit there, and
// unnamed lines draw FEFO from that branch's locations via the
// scoped applyStockDelta). Retail is branch-scoped since Dec 8,
// 2026 (owner order: Cash & Carry runs two branches), so the
// scoped send runs there too.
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
import {
  attributeReturnBranch,
  grnLineRemainingQty,
  returnLineClaimPaisa,
  returnTotalClaimPaisa,
  type PurchaseReturnInput,
  type ReturnBranchLine,
} from "@/lib/retail-returns";
import { applyStockDelta } from "@/lib/retail-stock-counts-store";
import {
  MoneyJournalError,
  isFailure,
  journalPurchaseReturn,
  journalPurchaseReturnReversal,
} from "@/lib/retail-money-movement-store";
import { todayInKarachi } from "@/lib/customers";
import { retailProductSearchPatterns } from "@/lib/retail-product-search";
import { assertRetailMonthOpen } from "@/lib/retail-month-close-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function moneyRow<T extends Record<string, unknown>>(row: T): T {
  const rec = row as Record<string, unknown>;
  for (const key of ["total_claim_paisa", "cost_paisa", "claim_paisa"]) {
    if (typeof rec[key] === "string") rec[key] = num(rec[key]);
  }
  if (typeof rec.qty === "string") rec.qty = num(rec.qty);
  return row;
}

const HEAD_COLS =
  "id, supplier_id, supplier_name, return_no, status, total_claim_paisa, created_by, sent_by, sent_at, created_at, updated_at, reason, grn_id, branch_id, journal_entry_id, cancelled_by, cancelled_at, cancel_reason";
const LINE_COLS = "id, return_id, product_id, batch_id, qty, cost_paisa, claim_paisa, created_at, updated_at, grn_item_id";
// JOINed reads must qualify every column: products, stock_batches and
// stock_locations all carry id/created_at/updated_at, so the bare
// LINE_COLS list 500s with 42702 "column reference is ambiguous"
// (same root cause as the Stock Adjustments 500, Nov 9 2026).
// LINE_COLS itself stays bare for the single-table reads below.
const LINE_SELECT_COLS =
  "l.id, l.return_id, l.product_id, l.batch_id, l.qty, l.cost_paisa, l.claim_paisa, l.created_at, l.updated_at, l.grn_item_id";

export async function fetchReturnDetail(client: PoolClient, returnId: string) {
  const head = await client.query(
    // HEAD_COLS is bare — qualify it here: the grn join makes
    // bare id/created_at/updated_at ambiguous (42702).
    `SELECT ${HEAD_COLS.split(", ").map((c) => `r.${c}`).join(", ")}, g.grn_no AS grn_no
       FROM retail_purchase_returns r
       LEFT JOIN retail_grns g ON g.id = r.grn_id WHERE r.id = $1`,
    [returnId],
  );
  if (head.rowCount === 0) return null;
  const lines = await client.query(
    `SELECT ${LINE_SELECT_COLS}, COALESCE(p.name, l.product_name) AS product_name,
            COALESCE(p.sku, l.product_sku) AS product_sku, p.base_unit, b.batch_no AS batch_no,
            b.location_id AS batch_location_id, loc.branch_id AS batch_branch_id
       FROM retail_purchase_return_lines l
       LEFT JOIN products p ON p.id = l.product_id
       LEFT JOIN stock_batches b ON b.id = l.batch_id
       LEFT JOIN stock_locations loc ON loc.id = b.location_id
      WHERE l.return_id = $1 ORDER BY l.created_at, l.id`,
    [returnId],
  );
  const branchId = await deriveReturnBranch(client, returnId, head.rows[0], lines.rows);
  return {
    ...moneyRow(head.rows[0]),
    branch_id: branchId,
    items: lines.rows.map((r) => moneyRow(r)),
  };
}

/**
 * The derived branch of one return (D3): its lines' named batches'
 * branch when they agree (a batch in the NULL-location pool counts
 * as the Main Branch's), else the creator's branch when no line
 * names a batch, else null (mixed branches — head office only).
 * The caller passes the already-fetched head + line rows so the
 * detail and the list share this one rule.
 */
async function deriveReturnBranch(
  client: PoolClient,
  returnId: string,
  head: Record<string, unknown>,
  lineRows: Record<string, unknown>[],
): Promise<string | null> {
  // (228) Stored branch (GRN branch at create, send branch at
  // send) is the truth — derivation is only the legacy fallback.
  const stored = (head.branch_id as string | null) ?? null;
  if (stored !== null) return stored;
  const main = await client.query<{ id: string }>(
    "SELECT id FROM branches ORDER BY created_at, name LIMIT 1",
  );
  const mainBranchId = main.rows[0]?.id ?? null;
  const mapped: ReturnBranchLine[] = lineRows.map((l) => ({
    batch_id: (l.batch_id as string | null) ?? null,
    batch_branch_id:
      (l.batch_id as string | null) === null
        ? null
        : ((l.batch_branch_id as string | null) ?? mainBranchId),
  }));
  const attributed = attributeReturnBranch(mapped);
  if (attributed.mixed) return null;
  if (attributed.branchId !== null) return attributed.branchId;
  const creator = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [(head.created_by as string | null) ?? null],
  );
  return creator.rows[0]?.branch_id ?? null;
}

export async function fetchReturns(
  client: PoolClient,
  opts?: { branchId?: string | null },
) {
  const res = await client.query(
    `SELECT ${HEAD_COLS.split(", ").map((c) => `r.${c}`).join(", ")}, g.grn_no AS grn_no,
            (SELECT count(*)::int FROM retail_purchase_return_lines l WHERE l.return_id = r.id) AS line_count
       FROM retail_purchase_returns r
       LEFT JOIN retail_grns g ON g.id = r.grn_id
      ORDER BY r.created_at DESC LIMIT 100`,
  );
  const rows = res.rows.map((r) => moneyRow(r));
  const branchId = opts?.branchId ?? null;
  if (branchId === null) return rows;
  // Branch view (D3): a return is visible to a branch when its
  // derived branch is that branch (named batches agree there, or
  // no line names a batch and the creator belongs to the branch).
  // Mixed-branch returns are head-office only.
  const lines = await client.query(
    `SELECT l.return_id, l.batch_id,
            CASE WHEN l.batch_id IS NULL THEN NULL
                 ELSE COALESCE(loc.branch_id, (SELECT id FROM branches ORDER BY created_at, name LIMIT 1))
            END AS batch_branch_id
       FROM retail_purchase_return_lines l
       LEFT JOIN stock_batches b ON b.id = l.batch_id
       LEFT JOIN stock_locations loc ON loc.id = b.location_id`,
  );
  const users = await client.query<{ id: string; branch_id: string | null }>(
    "SELECT id, branch_id FROM users",
  );
  const creatorBranch = new Map(
    users.rows.map((u) => [u.id, u.branch_id]),
  );
  const linesByReturn = new Map<string, ReturnBranchLine[]>();
  for (const l of lines.rows) {
    const list = linesByReturn.get(l.return_id as string) ?? [];
    list.push({
      batch_id: (l.batch_id as string | null) ?? null,
      batch_branch_id: (l.batch_branch_id as string | null) ?? null,
    });
    linesByReturn.set(l.return_id as string, list);
  }
  return rows.filter((r) => {
    const attributed = attributeReturnBranch(
      linesByReturn.get(r.id as string) ?? [],
    );
    if (attributed.mixed) return false;
    const derived =
      ((r.branch_id as string | null) ?? null) ??
      attributed.branchId ??
      creatorBranch.get((r.created_by as string | null) ?? "") ??
      null;
    return derived === branchId;
  });
}

/**
 * (211) Already-returned qty for one GRN line: the sum of its
 * lines on SENT returns only. Drafts deduct nothing, so they do
 * not count — the send-time re-check below is what stops two
 * drafts from both going through on the same remaining stock.
 */
async function sentReturnedQtyForGrnItem(
  client: PoolClient,
  grnItemId: string,
): Promise<number> {
  const res = await client.query(
    `SELECT COALESCE(SUM(l.qty), 0) AS returned
       FROM retail_purchase_return_lines l
       JOIN retail_purchase_returns r ON r.id = l.return_id
      WHERE l.grn_item_id = $1 AND r.status = 'sent'`,
    [grnItemId],
  );
  return num(res.rows[0].returned);
}

/**
 * (211) Refuse a GRN-linked line whose qty exceeds what its GRN
 * line still has returnable. Returns the error string, or null.
 */
async function grnLineCapError(
  client: PoolClient,
  grnItem: { id: string; qty: number; product_id: string; product_name: string },
  qty: number,
): Promise<string | null> {
  const already = await sentReturnedQtyForGrnItem(client, grnItem.id);
  const remaining = grnLineRemainingQty(num(grnItem.qty), already);
  if (qty > remaining) {
    return `Only ${remaining} of "${grnItem.product_name}" is still returnable from this GRN (received ${num(grnItem.qty)}, already returned ${already})`;
  }
  return null;
}

/**
 * (211) What can still be returned from one GRN: its received
 * lines with already-returned (sent) and in-draft qtys, so the
 * GRN-detail popup can show remaining per line and refuse
 * over-returns before they reach the server.
 */
export async function fetchGrnReturnable(client: PoolClient, grnId: string) {
  const grn = await client.query(
    `SELECT id, grn_no, supplier_id, supplier_name, status, total_cost_paisa
       FROM retail_grns WHERE id = $1`,
    [grnId],
  );
  if (grn.rowCount === 0) return null;
  const items = await client.query(
    `SELECT i.id, i.product_id, i.qty, i.cost_paisa, i.batch_no, i.expiry_date,
            p.name AS product_name, p.sku AS product_sku, p.base_unit,
            COALESCE((SELECT SUM(l.qty) FROM retail_purchase_return_lines l
                       JOIN retail_purchase_returns r ON r.id = l.return_id
                      WHERE l.grn_item_id = i.id AND r.status = 'sent'), 0) AS returned_qty,
            COALESCE((SELECT SUM(l.qty) FROM retail_purchase_return_lines l
                       JOIN retail_purchase_returns r ON r.id = l.return_id
                      WHERE l.grn_item_id = i.id AND r.status = 'draft'), 0) AS draft_qty
       FROM retail_grn_items i
       JOIN products p ON p.id = i.product_id
      WHERE i.grn_id = $1 ORDER BY i.created_at, i.id`,
    [grnId],
  );
  return {
    grn: grn.rows[0],
    items: items.rows.map((r) => ({
      ...r,
      qty: num(r.qty),
      returned_qty: num(r.returned_qty),
      draft_qty: num(r.draft_qty),
      remaining_qty: grnLineRemainingQty(num(r.qty), num(r.returned_qty)),
    })),
  };
}

export async function createPurchaseReturn(
  client: PoolClient,
  session: SessionClaims,
  input: PurchaseReturnInput,
): Promise<{ purchaseReturn: Awaited<ReturnType<typeof fetchReturnDetail>> } | { error: string }> {
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [session.tenantId]);
  if (input.supplier_id) {
    const s = await client.query("SELECT id FROM suppliers WHERE id = $1", [input.supplier_id]);
    if (s.rowCount === 0) return { error: "Supplier not found" };
  }
  // (211) A GRN-linked return must name a real, POSTED GRN of
  // this tenant, from the same supplier — only a posted GRN has
  // stock to return (receive is record-only; posting lands the
  // stock and the payable), and another supplier's GRN is never
  // returnable under this supplier's name.
  let grnNo: string | null = null;
  let grnBranchId: string | null = null;
  if (input.grn_id) {
    const g = await client.query(
      `SELECT id, grn_no, supplier_id, supplier_name, status, branch_id
         FROM retail_grns WHERE id = $1 AND tenant_id = $2`,
      [input.grn_id, session.tenantId],
    );
    if (g.rowCount === 0) return { error: "GRN not found" };
    if (g.rows[0].status !== "posted") {
      return { error: "Only a posted GRN can be returned against — post it first so the stock and payable exist" };
    }
    if (
      input.supplier_id !== null &&
      (g.rows[0].supplier_id as string | null) !== null &&
      (g.rows[0].supplier_id as string) !== input.supplier_id
    ) {
      return { error: "This GRN belongs to a different supplier" };
    }
    if (
      input.supplier_id === null &&
      (g.rows[0].supplier_name as string).trim() !== input.supplier_name.trim()
    ) {
      return { error: "This GRN belongs to a different supplier" };
    }
    grnNo = g.rows[0].grn_no as string;
    grnBranchId = (g.rows[0].branch_id as string | null) ?? null;
  }
  // Resolve each line's cost: explicit cost wins, else the chosen
  // batch's cost, else the product's catalog cost.
  // (D3) For branch-scoped tenants, a branch-bound creator may
  // only name batches sitting at their own branch — a return
  // raised against another branch's stock is refused at creation,
  // not discovered at send time.
  const btCreate = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  const scopedCreate = isBranchScopedBusinessType(
    btCreate.rows[0]?.business_type ?? null,
  );
  let creatorBranchId: string | null = null;
  if (scopedCreate) {
    // (Mix4 A) Effective binding, not the raw row: the owner row
    // carries a branch_id yet may return any branch's batch, and
    // a non-owner with no row branch is bound to Branch 1.
    const creator = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    creatorBranchId = effectiveActorBranchId(
      creator.rows[0]?.role_name ?? null,
      creator.rows[0]?.branch_id ?? null,
      await fetchMainBranchId(client, session.tenantId),
    );
  }
  // (211) Branch lock: a branch-bound creator may only return
  // against their own branch's GRN — another branch's GRN is
  // refused at creation (owner/head office may return any).
  if (scopedCreate && grnBranchId !== null) {
    const actor = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    const actorBranchId = effectiveActorBranchId(
      actor.rows[0]?.role_name ?? null,
      actor.rows[0]?.branch_id ?? null,
      await fetchMainBranchId(client, session.tenantId),
    );
    if (actorBranchId !== null && actorBranchId !== grnBranchId) {
      return { error: "This GRN belongs to another branch — branch staff can only return their own branch's GRNs" };
    }
  }
  const resolved: { product_id: string; batch_id: string | null; qty: number; cost_paisa: number; grn_item_id: string | null }[] = [];
  for (const item of input.items) {
    const product = await client.query("SELECT id, name, cost_paisa FROM products WHERE id = $1", [item.product_id]);
    if (product.rowCount === 0) return { error: "One of the selected products no longer exists" };
    let cost = item.cost_paisa ?? num(product.rows[0].cost_paisa);
    let batchId = item.batch_id;
    // (211) GRN-line link: the line must belong to this GRN and
    // name the same product, and the qty must fit what is still
    // returnable (received − already sent back). When the GRN
    // line names a batch, the return deducts from that batch —
    // resolved here from the batch_no the stock landed in — so a
    // return follows the GRN's own batches instead of FEFO
    // pooling across other GRNs.
    if (item.grn_item_id) {
      if (!input.grn_id) return { error: "A GRN line needs its GRN" };
      const gi = await client.query(
        `SELECT i.id, i.qty, i.product_id, i.batch_no, i.cost_paisa, p.name AS product_name
           FROM retail_grn_items i JOIN products p ON p.id = i.product_id
          WHERE i.id = $1 AND i.grn_id = $2 AND i.tenant_id = $3`,
        [item.grn_item_id, input.grn_id, session.tenantId],
      );
      if (gi.rowCount === 0) return { error: "One of the selected GRN lines was not found on this GRN" };
      if ((gi.rows[0].product_id as string) !== item.product_id) {
        return { error: "One of the selected GRN lines is for a different product" };
      }
      const capError = await grnLineCapError(client, {
        id: gi.rows[0].id as string,
        qty: num(gi.rows[0].qty),
        product_id: gi.rows[0].product_id as string,
        product_name: gi.rows[0].product_name as string,
      }, item.qty);
      if (capError) return { error: capError };
      if (item.cost_paisa === null) cost = num(gi.rows[0].cost_paisa);
      if (!batchId && (gi.rows[0].batch_no as string | null)) {
        const b = await client.query(
          `SELECT id FROM stock_batches
            WHERE tenant_id = $1 AND product_id = $2 AND batch_no = $3`,
          [session.tenantId, item.product_id, gi.rows[0].batch_no as string],
        );
        if (b.rowCount === 1) batchId = b.rows[0].id as string;
      }
    }
    if (batchId) {
      const batch = await client.query(
        "SELECT id, cost_paisa, location_id FROM stock_batches WHERE id = $1 AND product_id = $2",
        [batchId, item.product_id],
      );
      if (batch.rowCount === 0) return { error: "One of the selected batches was not found for its product" };
      if (item.cost_paisa === null && !item.grn_item_id) cost = num(batch.rows[0].cost_paisa);
      if (scopedCreate && creatorBranchId !== null) {
        const batchBranch = await branchOfLocation(
          client,
          session.tenantId,
          (batch.rows[0].location_id as string | null) ?? null,
        );
        if (batchBranch !== creatorBranchId) {
          return {
            error: `The selected batch for "${product.rows[0].name as string}" is not at your branch`,
          };
        }
      }
    }
    resolved.push({ product_id: item.product_id, batch_id: batchId, qty: item.qty, cost_paisa: cost, grn_item_id: item.grn_item_id });
  }
  // (Dec 13, 2026 scan return) A branch-named return is blocked
  // at creation when any product's total return qty passes that
  // branch's stock on hand (Nimbus RTV sense; sell-without-stock
  // never applies here). Branch staff may only name their own
  // branch. The send-time deduction re-checks regardless.
  if (input.branch_id) {
    const br = await client.query("SELECT id FROM branches WHERE id = $1", [input.branch_id]);
    if (br.rowCount === 0) return { error: "Branch not found" };
    if (grnBranchId !== null && grnBranchId !== input.branch_id) {
      return { error: "This return belongs to the GRN's branch" };
    }
    if (scopedCreate) {
      const actor = await client.query<{ branch_id: string | null; role_name: string | null }>(
        `SELECT u.branch_id, lower(r.name) AS role_name
           FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
        [session.userId],
      );
      const actorBranchId = effectiveActorBranchId(
        actor.rows[0]?.role_name ?? null,
        actor.rows[0]?.branch_id ?? null,
        await fetchMainBranchId(client, session.tenantId),
      );
      if (actorBranchId !== null && actorBranchId !== input.branch_id) {
        return { error: "Branch staff can only return their own branch's stock" };
      }
    }
    const scope = await resolveBranchStockScope(client, session.tenantId, input.branch_id);
    const clause = branchBatchWhereClause(scope, 2);
    const wanted = new Map<string, number>();
    for (const line of resolved) {
      wanted.set(line.product_id, (wanted.get(line.product_id) ?? 0) + line.qty);
    }
    for (const [productId, qty] of wanted) {
      const onHand = await client.query(
        `SELECT COALESCE(SUM(qty_on_hand), 0) AS qty FROM stock_batches
          WHERE product_id = $1${clause.sql}`,
        [productId, ...clause.params],
      );
      const available = num(onHand.rows[0].qty);
      if (qty > available + 1e-9) {
        const p = await client.query("SELECT name, base_unit FROM products WHERE id = $1", [productId]);
        return {
          error: `Only ${available} ${p.rows[0]?.base_unit ?? ""} of "${p.rows[0]?.name ?? "this product"}" is in stock at this branch — more than the stock cannot be returned.`,
        };
      }
    }
    // A named batch also caps at its own stock.
    const wantedBatch = new Map<string, number>();
    for (const line of resolved) {
      if (line.batch_id) wantedBatch.set(line.batch_id, (wantedBatch.get(line.batch_id) ?? 0) + line.qty);
    }
    for (const [batchId, qty] of wantedBatch) {
      const b = await client.query(
        `SELECT b.qty_on_hand, b.batch_no, p.name, p.base_unit FROM stock_batches b
           JOIN products p ON p.id = b.product_id WHERE b.id = $1`,
        [batchId],
      );
      const available = num(b.rows[0]?.qty_on_hand ?? 0);
      if (qty > available + 1e-9) {
        return {
          error: `Only ${available} ${b.rows[0]?.base_unit ?? ""} of "${b.rows[0]?.name ?? "this product"}" is in batch ${b.rows[0]?.batch_no ?? ""} — more than the batch stock cannot be returned.`,
        };
      }
    }
  }
  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(return_no FROM 5))::bigint), 0) + 1 AS n
       FROM retail_purchase_returns WHERE return_no ~ '^RTV-[0-9]+$'`,
  );
  const returnNo = `RTV-${seq.rows[0].n}`;
  const total = returnTotalClaimPaisa(resolved);
  const head = await client.query(
    `INSERT INTO retail_purchase_returns
       (tenant_id, supplier_id, supplier_name, return_no, status, total_claim_paisa, created_by, reason, grn_id, branch_id)
     VALUES ($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9) RETURNING id`,
    [session.tenantId, input.supplier_id, input.supplier_name, returnNo, total, session.userId, input.reason, input.grn_id, input.branch_id ?? grnBranchId],
  );
  const returnId = head.rows[0].id as string;
  for (const line of resolved) {
    await client.query(
      `INSERT INTO retail_purchase_return_lines
         (tenant_id, return_id, product_id, batch_id, qty, cost_paisa, claim_paisa, grn_item_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [session.tenantId, returnId, line.product_id, line.batch_id, line.qty, line.cost_paisa, returnLineClaimPaisa(line.qty, line.cost_paisa), line.grn_item_id],
    );
  }
  await audit(client, session, "retail.purchase_return.create", "retail_purchase_return", returnId, {
    return_no: returnNo,
    supplier_name: input.supplier_name,
    total_claim_paisa: total,
    lines: resolved.length,
    reason: input.reason,
    grn_no: grnNo,
  });
  return { purchaseReturn: await fetchReturnDetail(client, returnId) };
}

export async function sendPurchaseReturn(
  client: PoolClient,
  session: SessionClaims,
  returnId: string,
  opts?: { branchId?: string | null },
): Promise<{ purchaseReturn: Awaited<ReturnType<typeof fetchReturnDetail>> } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${HEAD_COLS} FROM retail_purchase_returns WHERE id = $1 FOR UPDATE`,
    [returnId],
  );
  if (head.rowCount === 0) return { error: "Purchase return not found", missing: true };
  if (head.rows[0].status !== "draft") return { error: "This purchase return has already been sent" };
  const lines = await client.query(
    `SELECT ${LINE_COLS} FROM retail_purchase_return_lines WHERE return_id = $1 ORDER BY created_at, id`,
    [returnId],
  );
  // (D3) Branch-scoped send: resolve the return's ONE branch first
  // — its named batches must all sit at one branch (mixed lines
  // are refused until split by branch); otherwise the requested
  // branch, else the sender's own branch. Head-office staff with
  // no branch and no named batches must name the branch explicitly.
  // The deduction then runs inside that branch's stock only (the
  // scoped applyStockDelta): a named batch outside the branch is
  // refused, and unnamed lines draw FEFO from the branch's
  // locations — never from another branch's batches. Retail is
  // branch-scoped since Dec 8, 2026, so the scoped send runs there
  // too.
  let scope: BranchStockScope | undefined;
  const btSend = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [session.tenantId],
  );
  if (isBranchScopedBusinessType(btSend.rows[0]?.business_type ?? null)) {
    const namedBranches = new Set<string>();
    for (const raw of lines.rows) {
      const line = moneyRow(raw);
      const batchId = (line.batch_id as string | null) ?? null;
      if (batchId === null) continue;
      const b = await client.query(
        "SELECT location_id FROM stock_batches WHERE id = $1",
        [batchId],
      );
      if (b.rowCount === 0) {
        return { error: "One of the selected batches was not found for its product" };
      }
      const batchBranch = await branchOfLocation(
        client,
        session.tenantId,
        (b.rows[0].location_id as string | null) ?? null,
      );
      if (batchBranch !== null) namedBranches.add(batchBranch);
    }
    if (namedBranches.size > 1) {
      return {
        error: "This return spans more than one branch — split it by branch before sending",
      };
    }
    let effective: string | null =
      namedBranches.size === 1 ? [...namedBranches][0] : null;
    // (Dec 15 audit) The branch chosen at create time is stored on
    // the draft — honour it at send when the caller names none
    // (the owner UI Send passed no branch and always failed with
    // "Choose the branch..."). An explicit send branch still wins
    // and is checked against the batches/GRN below.
    const requested =
      opts?.branchId ?? ((head.rows[0].branch_id as string | null) ?? null);
    if (requested !== null) {
      const br = await client.query("SELECT id FROM branches WHERE id = $1", [requested]);
      if (br.rowCount === 0) return { error: "Branch not found" };
      if (effective !== null && effective !== requested) {
        return { error: "The return's batches belong to another branch" };
      }
      effective = requested;
    }
    if (effective === null) {
      const sender = await client.query<{ branch_id: string | null }>(
        "SELECT branch_id FROM users WHERE id = $1",
        [session.userId],
      );
      effective = sender.rows[0]?.branch_id ?? null;
    }
    if (effective === null) {
      return {
        error: "Choose the branch this return is for — branch staff returns come from one branch",
      };
    }
    // A branch-bound sender may only send a return of their own
    // branch — a Branch 2 supervisor cannot send a Main Branch
    // return even when its batches name that branch. Head-office
    // staff (owner/supervisor — the role, not the user row) may send
    // any branch's return, even when their user row carries a
    // branch_id.
    const senderBranch = await client.query<{
      branch_id: string | null;
      role_name: string | null;
    }>(
      `SELECT u.branch_id, lower(r.name) AS role_name
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id = $1`,
      [session.userId],
    );
    const senderBranchId = effectiveActorBranchId(
      senderBranch.rows[0]?.role_name ?? null,
      senderBranch.rows[0]?.branch_id ?? null,
      await fetchMainBranchId(client, session.tenantId),
    );
    if (senderBranchId !== null && senderBranchId !== effective) {
      return {
        error: "This return belongs to another branch — branch staff can only send returns for their own branch",
      };
    }
    scope = await resolveBranchStockScope(client, session.tenantId, effective);
  }
  // (228, owner Dec 10 full-sweep) Return payable usi branch mein
  // katega jis branch ki GRN thi — send branch GRN branch se alag
  // ho to refuse, warna B2 payable negative / B1 positive ho jata tha.
  let grnBranchId: string | null = null;
  if (head.rows[0].grn_id) {
    const g = await client.query(
      "SELECT branch_id FROM retail_grns WHERE id = $1",
      [head.rows[0].grn_id],
    );
    grnBranchId = (g.rows[0]?.branch_id as string | null) ?? null;
  }
  if (grnBranchId !== null && scope?.branchId && scope.branchId !== grnBranchId) {
    return {
      error: "This return belongs to the GRN's branch — send it from that branch so the supplier payable stays in the same branch",
    };
  }
  const effectiveBranchId =
    scope?.branchId ?? grnBranchId ?? ((head.rows[0].branch_id as string | null) ?? null);
  // (Mix4 A) Preflight EVERY line before deducting any.
  // withTenant commits a returned error, so deducting line 1
  // then failing line 2 used to commit line 1's deduction with
  // the return still draft — a retry deducted line 1 again and
  // the claim still moved only once. Demand is aggregated, so
  // duplicate lines (same batch, same product, same GRN line)
  // cannot each pass a cap their sum breaks.
  const parsedLines = lines.rows.map((raw) => moneyRow(raw));
  const grnDemand = new Map<string, { productId: string; qty: number }>();
  const batchDemand = new Map<string, { productId: string; qty: number }>();
  const poolDemand = new Map<string, number>();
  for (const line of parsedLines) {
    const qty = num(line.qty);
    const grnItemId = (line.grn_item_id as string | null) ?? null;
    if (grnItemId !== null) {
      const cur = grnDemand.get(grnItemId) ?? {
        productId: line.product_id as string,
        qty: 0,
      };
      cur.qty = Math.round((cur.qty + qty) * 1000) / 1000;
      grnDemand.set(grnItemId, cur);
    }
    const batchId = (line.batch_id as string | null) ?? null;
    if (batchId) {
      const cur = batchDemand.get(batchId) ?? {
        productId: line.product_id as string,
        qty: 0,
      };
      cur.qty = Math.round((cur.qty + qty) * 1000) / 1000;
      batchDemand.set(batchId, cur);
    } else {
      poolDemand.set(
        line.product_id as string,
        Math.round(((poolDemand.get(line.product_id as string) ?? 0) + qty) * 1000) / 1000,
      );
    }
  }
  // (211) GRN-linked lines are re-capped at send time: another
  // return may have been sent since this draft was created, and
  // the draft must not push the GRN past what it received. The
  // GRN line row is locked so a concurrent send cannot slip
  // past the same cap.
  for (const [grnItemId, demand] of grnDemand) {
    const gi = await client.query(
      `SELECT i.qty, p.name AS product_name
         FROM retail_grn_items i JOIN products p ON p.id = i.product_id
        WHERE i.id = $1 FOR UPDATE OF i`,
      [grnItemId],
    );
    if (gi.rowCount === 0) return { error: "One of the returned GRN lines no longer exists" };
    const capError = await grnLineCapError(client, {
      id: grnItemId,
      qty: num(gi.rows[0].qty),
      product_id: demand.productId,
      product_name: gi.rows[0].product_name as string,
    }, demand.qty);
    if (capError) return { error: capError };
  }
  for (const [batchId, demand] of batchDemand) {
    const batch = await client.query(
      "SELECT id, qty_on_hand, location_id FROM stock_batches WHERE id = $1 AND product_id = $2 FOR UPDATE",
      [batchId, demand.productId],
    );
    if (batch.rowCount === 0) {
      return { error: "Stock could not be deducted for this return: The selected batch was not found for this product" };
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
      return { error: "Stock could not be deducted for this return: The selected batch is not in this branch's stock" };
    }
    if (num(batch.rows[0].qty_on_hand) < demand.qty - 1e-9) {
      return { error: "Stock could not be deducted for this return: Insufficient stock in the selected batch for this adjustment" };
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
    // Named lines of the same product draw first (apply order
    // below), so the pool only has what they leave behind.
    const namedQty = [...batchDemand.values()]
      .filter((d) => d.productId === productId)
      .reduce((sum, d) => sum + d.qty, 0);
    if (available - namedQty < qty - 1e-9) {
      return { error: "Stock could not be deducted for this return: Insufficient stock for this adjustment" };
    }
  }
  const applyOrder = [...parsedLines].sort(
    (a, b) => Number(b.batch_id != null) - Number(a.batch_id != null),
  );
  for (const line of applyOrder) {
    const applied = await applyStockDelta(client, session.tenantId, {
      productId: line.product_id as string,
      batchId: (line.batch_id as string | null) ?? null,
      locationId: null,
      delta: -num(line.qty),
    }, { scope });
    if ("error" in applied) {
      return { error: `Stock could not be deducted for this return: ${applied.error}` };
    }
  }
  await client.query(
    `UPDATE retail_purchase_returns
        SET status = 'sent', sent_by = $1, sent_at = now(), updated_at = now(),
            -- (177, DoE Train B) Stamp the send-time branch so the
            -- per-branch supplier payable reads the stored branch
            -- instead of re-deriving it from batches. (Dec 8, 2026:
            -- retail is branch-scoped too, so its sends stamp the
            -- branch as well.)
            branch_id = $3
      WHERE id = $2`,
    [session.userId, returnId, effectiveBranchId],
  );
  // (228) Journal: Dr Supplier Payable / Cr Inventory — Account
  // Transactions mein Purchase Return entry, claim exact.
  const journal = await journalPurchaseReturn(client, session, {
    returnId,
    returnNo: head.rows[0].return_no as string,
    supplierName: head.rows[0].supplier_name as string,
    amountPaisa: num(head.rows[0].total_claim_paisa),
    entryDate: todayInKarachi(),
    branchId: effectiveBranchId,
  });
  if (isFailure(journal)) throw new MoneyJournalError(journal);
  if (journal.journalEntryId) {
    await client.query(
      "UPDATE retail_purchase_returns SET journal_entry_id = $2 WHERE id = $1",
      [returnId, journal.journalEntryId],
    );
  }
  await audit(client, session, "retail.purchase_return.send", "retail_purchase_return", returnId, {
    return_no: head.rows[0].return_no,
    total_claim_paisa: num(head.rows[0].total_claim_paisa),
    lines: lines.rows.length,
    branch_id: effectiveBranchId,
    journal_entry_id: journal.journalEntryId,
    reason: head.rows[0].reason,
    grn_id: head.rows[0].grn_id,
  });
  return { purchaseReturn: await fetchReturnDetail(client, returnId) };
}

/**
 * (228, owner Dec 10 full-sweep) Cancel a purchase return —
 * owner/supervisor audit reversal (route enforces the role).
 * Draft: nothing moved yet, the row is marked cancelled. Sent:
 * stock comes back into the same branch, the claim stops
 * reducing the supplier payable (status is no longer 'sent'),
 * and the journal reverses exact. The row stays — who/when/why
 * on it — instead of a silent delete.
 */
export async function cancelPurchaseReturn(
  client: PoolClient,
  session: SessionClaims,
  returnId: string,
  opts?: { reason?: string | null },
): Promise<{ purchaseReturn: Awaited<ReturnType<typeof fetchReturnDetail>> } | { error: string; missing?: boolean }> {
  const head = await client.query(
    `SELECT ${HEAD_COLS} FROM retail_purchase_returns WHERE id = $1 FOR UPDATE`,
    [returnId],
  );
  if (head.rowCount === 0) return { error: "Purchase return not found", missing: true };
  const row = head.rows[0];
  if (row.status === "cancelled") {
    return { error: "This purchase return is already cancelled" };
  }
  const wasSent = row.status === "sent";
  const detail = await fetchReturnDetail(client, returnId);
  const branchId = (detail?.branch_id as string | null) ?? null;
  // Branch lock: branch-bound staff may only cancel their own
  // branch's return (owner/head office any).
  const actor = await client.query<{
    branch_id: string | null;
    role_name: string | null;
  }>(
    `SELECT u.branch_id, lower(r.name) AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.id = $1`,
    [session.userId],
  );
  const actorBranchId = effectiveActorBranchId(
    actor.rows[0]?.role_name ?? null,
    actor.rows[0]?.branch_id ?? null,
    await fetchMainBranchId(client, session.tenantId),
  );
  if (actorBranchId !== null && branchId !== null && actorBranchId !== branchId) {
    return {
      error: "This return belongs to another branch — branch staff can only cancel their own branch's returns",
    };
  }
  if (wasSent) {
    const monthClosed = await assertRetailMonthOpen(client, todayInKarachi());
    if (monthClosed) return { error: monthClosed };
    const lines = await client.query(
      `SELECT ${LINE_COLS} FROM retail_purchase_return_lines WHERE return_id = $1 ORDER BY created_at, id`,
      [returnId],
    );
    const scope = branchId
      ? await resolveBranchStockScope(client, session.tenantId, branchId)
      : undefined;
    // (Mix4 A) Preflight named batches before restoring any
    // line — a missing batch on line 2 must not commit line 1's
    // restoration with the return still sent (retry would
    // restore line 1 again).
    for (const raw of lines.rows) {
      const line = moneyRow(raw);
      const batchId = (line.batch_id as string | null) ?? null;
      if (!batchId) continue;
      const batch = await client.query(
        "SELECT id, qty_on_hand, location_id FROM stock_batches WHERE id = $1 AND product_id = $2 FOR UPDATE",
        [batchId, line.product_id],
      );
      if (batch.rowCount === 0) {
        return { error: "Stock could not be restored for this return: The selected batch was not found for this product" };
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
        return { error: "Stock could not be restored for this return: The selected batch is not in this branch's stock" };
      }
    }
    for (const raw of lines.rows) {
      const line = moneyRow(raw);
      const applied = await applyStockDelta(client, session.tenantId, {
        productId: line.product_id as string,
        batchId: (line.batch_id as string | null) ?? null,
        locationId: scope?.locationIds[0] ?? null,
        delta: num(line.qty),
      }, { scope });
      if ("error" in applied) {
        return { error: `Stock could not be restored for this return: ${applied.error}` };
      }
    }
    // Journal reversal only when the send journalled (pre-228
    // sends have no journal to mirror; payable still restores
    // via the status flip below).
    if (row.journal_entry_id) {
      const journal = await journalPurchaseReturnReversal(client, session, {
        returnId,
        returnNo: row.return_no as string,
        supplierName: row.supplier_name as string,
        amountPaisa: num(row.total_claim_paisa),
        entryDate: todayInKarachi(),
        branchId,
      });
      if (isFailure(journal)) throw new MoneyJournalError(journal);
    }
  }
  const reason = opts?.reason?.trim() ? opts.reason.trim().slice(0, 200) : null;
  await client.query(
    `UPDATE retail_purchase_returns
        SET status = 'cancelled', cancelled_by = $1, cancelled_at = now(),
            cancel_reason = $2, updated_at = now()
      WHERE id = $3`,
    [session.userId, reason, returnId],
  );
  await audit(client, session, "retail.purchase_return.cancel", "retail_purchase_return", returnId, {
    return_no: row.return_no,
    total_claim_paisa: num(row.total_claim_paisa),
    was_sent: wasSent,
    branch_id: branchId,
    cancel_reason: reason,
    grn_id: row.grn_id,
  });
  return { purchaseReturn: await fetchReturnDetail(client, returnId) };
}

/**
 * (Dec 13, 2026 scan return) Resolve a scanned/typed code — or a
 * manual name/code search — to returnable products with the
 * branch's stock, batches (FEFO order) and cost. Every code that
 * resolves at the counter resolves here: primary barcode, SKU,
 * alternate barcodes and nested carton/pack unit barcodes (the
 * matched unit's factor says how many base units one scan is).
 * Branch: the requested branch, else the actor's own, else the
 * main branch; branch staff are refused another branch.
 */
export async function lookupReturnProducts(
  client: PoolClient,
  session: SessionClaims,
  args: { code?: string | null; q?: string | null; id?: string | null; branchId?: string | null },
): Promise<
  | { branch_id: string | null; products: Record<string, unknown>[] }
  | { error: string; notFound?: boolean }
> {
  const actor = await client.query<{ branch_id: string | null; role_name: string | null }>(
    `SELECT u.branch_id, lower(r.name) AS role_name
       FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
    [session.userId],
  );
  const mainBranchId = await fetchMainBranchId(client, session.tenantId);
  const actorBranchId = effectiveActorBranchId(
    actor.rows[0]?.role_name ?? null,
    actor.rows[0]?.branch_id ?? null,
    mainBranchId,
  );
  let branchId = args.branchId ?? actorBranchId ?? mainBranchId;
  if (actorBranchId !== null) {
    if (args.branchId && args.branchId !== actorBranchId) {
      return { error: "Branch staff can only return their own branch's stock" };
    }
    branchId = actorBranchId;
  }
  if (branchId) {
    const br = await client.query("SELECT id FROM branches WHERE id = $1", [branchId]);
    if (br.rowCount === 0) return { error: "Branch not found" };
  }
  const scope = await resolveBranchStockScope(client, session.tenantId, branchId);

  const code = (args.code ?? "").trim();
  const q = (args.q ?? "").trim();
  let rows: Record<string, unknown>[];
  if (args.id) {
    const res = await client.query(
      `SELECT id, name, sku, barcode, base_unit, cost_paisa FROM products
        WHERE id = $1 AND is_active = true`,
      [args.id],
    );
    rows = res.rows;
  } else if (code) {
    // Exact code first — primary, SKU, alternate, unit barcode.
    const res = await client.query(
      `SELECT p.id, p.name, p.sku, p.barcode, p.base_unit, p.cost_paisa,
              u.unit_name AS scan_unit, u.factor_to_base AS scan_factor
         FROM products p
         LEFT JOIN product_units u ON u.product_id = p.id AND u.barcode = $1
        WHERE p.is_active = true AND (
          p.barcode = $1 OR p.sku = $1
          OR p.id IN (SELECT product_id FROM product_barcodes WHERE barcode = $1)
          OR u.id IS NOT NULL
        )
        ORDER BY (u.id IS NOT NULL) DESC
        LIMIT 1`,
      [code],
    );
    rows = res.rows;
    if (rows.length === 0) return { error: "Product not found — check the barcode and try again.", notFound: true };
  } else if (q) {
    const patterns = retailProductSearchPatterns(q);
    const res = patterns.numeric
      ? await client.query(
          `SELECT id, name, sku, barcode, base_unit, cost_paisa FROM products
            WHERE is_active = true AND (
              (sku = $2 OR barcode = $2
                OR id IN (SELECT product_id FROM product_barcodes WHERE barcode = $2)
                OR id IN (SELECT product_id FROM product_units WHERE barcode = $2))
              OR ((sku ILIKE $1 ESCAPE '\\' OR barcode ILIKE $1 ESCAPE '\\'
                OR id IN (SELECT product_id FROM product_barcodes WHERE barcode ILIKE $1 ESCAPE '\\')
                OR id IN (SELECT product_id FROM product_units WHERE barcode ILIKE $1 ESCAPE '\\'))
              AND NOT EXISTS (SELECT 1 FROM products e WHERE e.is_active = true AND (e.sku = $2 OR e.barcode = $2
                OR e.id IN (SELECT product_id FROM product_barcodes WHERE barcode = $2)
                OR e.id IN (SELECT product_id FROM product_units WHERE barcode = $2))))
            )
            ORDER BY name LIMIT 20`,
          [patterns.codePrefix, patterns.codeExact],
        )
      : await client.query(
          `SELECT id, name, sku, barcode, base_unit, cost_paisa FROM products
            WHERE is_active = true AND (
              name ILIKE $1 ESCAPE '\\' OR sku ILIKE $2 ESCAPE '\\' OR barcode ILIKE $2 ESCAPE '\\'
              OR id IN (SELECT product_id FROM product_barcodes WHERE barcode ILIKE $2 ESCAPE '\\')
              OR id IN (SELECT product_id FROM product_units WHERE barcode ILIKE $2 ESCAPE '\\' OR unit_name ILIKE $1 ESCAPE '\\')
              ${patterns.nameWords.length > 0 ? `OR (${patterns.nameWords.map((_, i) => `(name ILIKE $${3 + i} ESCAPE '\\' OR id IN (SELECT product_id FROM product_units WHERE unit_name ILIKE $${3 + i} ESCAPE '\\'))`).join(" AND ")})` : ""}
            )
            ORDER BY name LIMIT 20`,
          [patterns.contains, patterns.codePrefix, ...patterns.nameWords],
        );
    rows = res.rows;
  } else {
    return { error: "Scan a product first" };
  }

  const products: Record<string, unknown>[] = [];
  for (const r of rows) {
    const clause = branchBatchWhereClause(scope, 2);
    const batches = await client.query(
      `SELECT id, batch_no, qty_on_hand, cost_paisa, expiry_date FROM stock_batches
        WHERE product_id = $1 AND qty_on_hand > 0${clause.sql}
        ORDER BY expiry_date NULLS LAST, received_at, id`,
      [r.id as string, ...clause.params],
    );
    const batchRows = batches.rows.map((b) => ({
      id: b.id as string,
      batch_no: b.batch_no as string,
      qty_on_hand: num(b.qty_on_hand),
      cost_paisa: num(b.cost_paisa),
      expiry_date: b.expiry_date ? String(b.expiry_date).slice(0, 10) : null,
    }));
    const stock = batchRows.reduce((sum, b) => sum + b.qty_on_hand, 0);
    products.push({
      product_id: r.id as string,
      name: r.name as string,
      sku: r.sku as string,
      barcode: (r.barcode as string | null) ?? null,
      base_unit: r.base_unit as string,
      // Pooled claim cost = first-expiry batch cost when stock
      // exists (that is what FEFO deducts), else catalog cost.
      cost_paisa: batchRows[0]?.cost_paisa ?? num(r.cost_paisa),
      stock_on_hand: Math.round(stock * 1000) / 1000,
      batches: batchRows,
      scan_factor: r.scan_factor != null ? num(r.scan_factor) : 1,
      scan_unit: (r.scan_unit as string | null) ?? null,
    });
  }
  return { branch_id: branchId, products };
}
