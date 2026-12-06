// Retail purchase returns / RTV — pure logic (059, Wave 1 d3).
// No DB, no server imports; the DB side is lib/retail-returns-store.ts.
// Claim per line = round(qty x cost per base unit) in integer paisa,
// the same rounding as GRN line totals (lib/retail-stock.ts).

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function returnLineClaimPaisa(qty: number, costPaisa: number): number {
  return Math.round(qty * costPaisa);
}

/** One RTV line as the branch-attribution rule sees it:
 *  batch_id null = the line names no batch (FEFO at send time);
 *  batch_branch_id = the branch of the named batch's location
 *  (null when the line names no batch). */
export interface ReturnBranchLine {
  batch_id: string | null;
  batch_branch_id: string | null;
}

/**
 * The branch a purchase return belongs to, from its lines' named
 * batches (Phase B/D3, spec §3.4 — 059 stores no branch_id, so the
 * branch is derived, never stored):
 *   * every named batch sits at one branch → that branch;
 *   * no line names a batch → branchId null (the caller falls back
 *     to the creator's branch for list visibility, and to the
 *     sender's / requested branch at send time);
 *   * named batches span branches → mixed (no single branch owns
 *     the return; only head office sees it, and sending it is
 *     refused until the lines are split by branch).
 */
export function attributeReturnBranch(
  lines: readonly ReturnBranchLine[],
): { branchId: string | null; mixed: boolean } {
  const named = lines.filter(
    (l) => l.batch_id !== null && l.batch_branch_id !== null,
  );
  if (named.length === 0) return { branchId: null, mixed: false };
  const first = named[0].batch_branch_id as string;
  if (named.some((l) => l.batch_branch_id !== first)) {
    return { branchId: null, mixed: true };
  }
  return { branchId: first, mixed: false };
}

export function returnTotalClaimPaisa(
  lines: readonly { qty: number; cost_paisa: number }[],
): number {
  return lines.reduce((sum, l) => sum + returnLineClaimPaisa(l.qty, l.cost_paisa), 0);
}

export interface PurchaseReturnLineInput {
  product_id: string;
  batch_id: string | null;
  qty: number;
  /** Cost per base unit in paisa; null = resolve from the batch /
   *  product cost in the store at creation time. */
  cost_paisa: number | null;
}

export interface PurchaseReturnInput {
  supplier_name: string;
  supplier_id: string | null;
  items: PurchaseReturnLineInput[];
}

function isValidQty(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (value <= 0 || value > 1_000_000_000) return false;
  return Math.abs(value * 1000 - Math.round(value * 1000)) <= 1e-6;
}

export function parsePurchaseReturnBody(
  body: Record<string, unknown>,
): PurchaseReturnInput | { error: string } {
  const supplierRaw = body.supplierName ?? body.supplier_name;
  if (typeof supplierRaw !== "string" || supplierRaw.trim().length === 0 || supplierRaw.trim().length > 200) {
    return { error: "Supplier name is required" };
  }
  let supplier_id: string | null = null;
  const rawSupplier = body.supplierId ?? body.supplier_id;
  if (rawSupplier !== undefined && rawSupplier !== null && rawSupplier !== "") {
    if (!isUuid(rawSupplier)) return { error: "supplierId must be a valid id" };
    supplier_id = rawSupplier;
  }
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 100) {
    return { error: "items must be a non-empty array (max 100)" };
  }
  const items: PurchaseReturnLineInput[] = [];
  for (let i = 0; i < body.items.length; i++) {
    const raw = body.items[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { error: `Line ${i + 1}: each item must be an object` };
    }
    const productId = raw.productId ?? raw.product_id;
    if (!isUuid(productId)) return { error: `Line ${i + 1}: productId is required` };
    let batch_id: string | null = null;
    const rawBatch = raw.batchId ?? raw.batch_id;
    if (rawBatch !== undefined && rawBatch !== null && rawBatch !== "") {
      if (!isUuid(rawBatch)) return { error: `Line ${i + 1}: batchId must be a valid id` };
      batch_id = rawBatch;
    }
    if (!isValidQty(raw.qty)) {
      return { error: `Line ${i + 1}: quantity must be above 0 (up to 3 decimals)` };
    }
    let cost_paisa: number | null = null;
    const rawCost = raw.costPaisa ?? raw.cost_paisa;
    if (rawCost !== undefined && rawCost !== null) {
      if (typeof rawCost !== "number" || !Number.isInteger(rawCost) || rawCost < 0) {
        return { error: `Line ${i + 1}: costPaisa must be a non-negative integer amount in paisa` };
      }
      cost_paisa = rawCost;
    }
    items.push({ product_id: productId, batch_id, qty: raw.qty, cost_paisa });
  }
  return { supplier_name: supplierRaw.trim(), supplier_id, items };
}
