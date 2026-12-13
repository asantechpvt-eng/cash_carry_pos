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
  /** (211) The GRN line this return line comes from; null for the
   *  old free-form returns. The store caps qty at
   *  received-minus-already-returned for this line. */
  grn_item_id: string | null;
}

export interface PurchaseReturnInput {
  supplier_name: string;
  supplier_id: string | null;
  /** (211) Why the goods go back — required, 1–200 chars. */
  reason: string;
  /** (211) The GRN being returned against; null for free-form. */
  grn_id: string | null;
  /** (Dec 13, 2026 scan return) The branch whose stock the
   *  return draws from; null = old free-form/GRN paths. When
   *  named, creation blocks any line above that branch's stock. */
  branch_id: string | null;
  items: PurchaseReturnLineInput[];
}

/** (211) How much of a GRN line is still returnable: what was
 *  received minus what sent returns already took back. Drafts do
 *  not count — they deduct nothing until sent. Never negative. */
export function grnLineRemainingQty(
  receivedQty: number,
  alreadyReturnedQty: number,
): number {
  return Math.max(0, receivedQty - alreadyReturnedQty);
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
  // (211) Reason is required — a return without a reason is not
  // recorded. 1–200 chars, trimmed.
  const reasonRaw = body.reason;
  if (typeof reasonRaw !== "string" || reasonRaw.trim().length === 0) {
    return { error: "Reason is required" };
  }
  if (reasonRaw.trim().length > 200) {
    return { error: "Reason must be 200 characters or less" };
  }
  const reason = reasonRaw.trim();
  // (211) Optional GRN link — validated against the DB in the store
  // (exists, received, same supplier, qty caps per line).
  let grn_id: string | null = null;
  const rawGrn = body.grnId ?? body.grn_id;
  if (rawGrn !== undefined && rawGrn !== null && rawGrn !== "") {
    if (!isUuid(rawGrn)) return { error: "grnId must be a valid id" };
    grn_id = rawGrn;
  }
  let branch_id: string | null = null;
  const rawBranch = body.branchId ?? body.branch_id;
  if (rawBranch !== undefined && rawBranch !== null && rawBranch !== "") {
    if (!isUuid(rawBranch)) return { error: "branchId must be a valid id" };
    branch_id = rawBranch;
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
    // (211) Optional GRN-line link; the store verifies it belongs
    // to the return's GRN and caps the qty.
    let grn_item_id: string | null = null;
    const rawGrnItem = raw.grnItemId ?? raw.grn_item_id;
    if (rawGrnItem !== undefined && rawGrnItem !== null && rawGrnItem !== "") {
      if (!isUuid(rawGrnItem)) return { error: `Line ${i + 1}: grnItemId must be a valid id` };
      grn_item_id = rawGrnItem;
    }
    if (grn_item_id !== null && grn_id === null) {
      return { error: `Line ${i + 1}: a GRN line needs its GRN (grnId)` };
    }
    items.push({ product_id: productId, batch_id, qty: raw.qty, cost_paisa, grn_item_id });
  }
  return { supplier_name: supplierRaw.trim(), supplier_id, reason, grn_id, branch_id, items };
}
