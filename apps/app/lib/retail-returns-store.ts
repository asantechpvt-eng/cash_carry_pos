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
  branchOfLocation,
  effectiveActorBranchId,
  fetchMainBranchId,
  isBranchScopedBusinessType,
  resolveBranchStockScope,
  type BranchStockScope,
} from "@/lib/branch-stock";
import {
  attributeReturnBranch,
  returnLineClaimPaisa,
  returnTotalClaimPaisa,
  type PurchaseReturnInput,
  type ReturnBranchLine,
} from "@/lib/retail-returns";
import { applyStockDelta } from "@/lib/retail-stock-counts-store";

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
  "id, supplier_id, supplier_name, return_no, status, total_claim_paisa, created_by, sent_by, sent_at, created_at, updated_at";
const LINE_COLS = "id, return_id, product_id, batch_id, qty, cost_paisa, claim_paisa, created_at, updated_at";
// JOINed reads must qualify every column: products, stock_batches and
// stock_locations all carry id/created_at/updated_at, so the bare
// LINE_COLS list 500s with 42702 "column reference is ambiguous"
// (same root cause as the Stock Adjustments 500, Nov 9 2026).
// LINE_COLS itself stays bare for the single-table reads below.
const LINE_SELECT_COLS =
  "l.id, l.return_id, l.product_id, l.batch_id, l.qty, l.cost_paisa, l.claim_paisa, l.created_at, l.updated_at";

export async function fetchReturnDetail(client: PoolClient, returnId: string) {
  const head = await client.query(`SELECT ${HEAD_COLS} FROM retail_purchase_returns WHERE id = $1`, [returnId]);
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
    `SELECT ${HEAD_COLS},
            (SELECT count(*)::int FROM retail_purchase_return_lines l WHERE l.return_id = r.id) AS line_count
       FROM retail_purchase_returns r ORDER BY created_at DESC LIMIT 100`,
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
      attributed.branchId ??
      creatorBranch.get((r.created_by as string | null) ?? "") ??
      null;
    return derived === branchId;
  });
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
    const creator = await client.query<{ branch_id: string | null }>(
      "SELECT branch_id FROM users WHERE id = $1",
      [session.userId],
    );
    creatorBranchId = creator.rows[0]?.branch_id ?? null;
  }
  const resolved: { product_id: string; batch_id: string | null; qty: number; cost_paisa: number }[] = [];
  for (const item of input.items) {
    const product = await client.query("SELECT id, name, cost_paisa FROM products WHERE id = $1", [item.product_id]);
    if (product.rowCount === 0) return { error: "One of the selected products no longer exists" };
    let cost = item.cost_paisa ?? num(product.rows[0].cost_paisa);
    if (item.batch_id) {
      const batch = await client.query(
        "SELECT id, cost_paisa, location_id FROM stock_batches WHERE id = $1 AND product_id = $2",
        [item.batch_id, item.product_id],
      );
      if (batch.rowCount === 0) return { error: "One of the selected batches was not found for its product" };
      if (item.cost_paisa === null) cost = num(batch.rows[0].cost_paisa);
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
    resolved.push({ product_id: item.product_id, batch_id: item.batch_id, qty: item.qty, cost_paisa: cost });
  }
  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(return_no FROM 5))::bigint), 0) + 1 AS n
       FROM retail_purchase_returns WHERE return_no ~ '^RTV-[0-9]+$'`,
  );
  const returnNo = `RTV-${seq.rows[0].n}`;
  const total = returnTotalClaimPaisa(resolved);
  const head = await client.query(
    `INSERT INTO retail_purchase_returns
       (tenant_id, supplier_id, supplier_name, return_no, status, total_claim_paisa, created_by)
     VALUES ($1,$2,$3,$4,'draft',$5,$6) RETURNING id`,
    [session.tenantId, input.supplier_id, input.supplier_name, returnNo, total, session.userId],
  );
  const returnId = head.rows[0].id as string;
  for (const line of resolved) {
    await client.query(
      `INSERT INTO retail_purchase_return_lines
         (tenant_id, return_id, product_id, batch_id, qty, cost_paisa, claim_paisa)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [session.tenantId, returnId, line.product_id, line.batch_id, line.qty, line.cost_paisa, returnLineClaimPaisa(line.qty, line.cost_paisa)],
    );
  }
  await audit(client, session, "retail.purchase_return.create", "retail_purchase_return", returnId, {
    return_no: returnNo,
    supplier_name: input.supplier_name,
    total_claim_paisa: total,
    lines: resolved.length,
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
    const requested = opts?.branchId ?? null;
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
  for (const raw of lines.rows) {
    const line = moneyRow(raw);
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
    [session.userId, returnId, scope?.branchId ?? null],
  );
  await audit(client, session, "retail.purchase_return.send", "retail_purchase_return", returnId, {
    return_no: head.rows[0].return_no,
    total_claim_paisa: num(head.rows[0].total_claim_paisa),
    lines: lines.rows.length,
    branch_id: scope?.branchId ?? null,
  });
  return { purchaseReturn: await fetchReturnDetail(client, returnId) };
}
