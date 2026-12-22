// ============================================================================
// Bakery section stock — departments-as-sections (169, Nov 2026)
// ============================================================================
// Section stock is a LEDGER, never a stored column: the balance of a
// raw material in a department is SUM(qty) over
// bakery_department_stock_movements for that department + product.
// Kinds (qty is signed by kind):
//   issue    +   karkhana hands raw stock to the department
//   return   -   unused stock comes back to karkhana
//   consume  -   the department uses stock in a production order
//   adjust   ±   a count correction (a counted quantity, not a delta)
//   wastage  -   spoiled / spilled stock written off
// A consume or a return draws from the OLDEST issue slices first
// (FEFO within the department), so the batch lineage — and therefore
// the COGS — stays exact. This file is PURE (no DB): the kind table,
// the balance math, and the FIFO slice allocation. The DB layer lives
// in lib/bakery-section-stock-store.ts.
// ============================================================================

export const BAKERY_DEPARTMENT_STOCK_KINDS = [
  "issue",
  "return",
  "consume",
  "adjust",
  "wastage",
] as const;
export type BakeryDepartmentStockKind =
  (typeof BAKERY_DEPARTMENT_STOCK_KINDS)[number];

export const BAKERY_DEPARTMENT_STOCK_KIND_LABELS: Record<
  BakeryDepartmentStockKind,
  string
> = {
  issue: "Issued to section",
  return: "Returned to Production",
  consume: "Used in production",
  adjust: "Count correction",
  wastage: "Wastage",
};

export const BAKERY_DEPARTMENT_STOCK_REF_TYPES = [
  "demand",
  "production_order",
  "manual",
  "transfer",
  "count",
] as const;
export type BakeryDepartmentStockRefType =
  (typeof BAKERY_DEPARTMENT_STOCK_REF_TYPES)[number];

/** The sign of a movement's qty by kind. issue adds, return / consume /
 * wastage subtract, and an adjust row carries a signed delta itself. */
export function signedQtyForKind(
  kind: BakeryDepartmentStockKind,
  qty: number,
): number {
  switch (kind) {
    case "issue":
      return Math.abs(qty);
    case "return":
    case "consume":
    case "wastage":
      return -Math.abs(qty);
    case "adjust":
      return qty;
  }
}

/** A movement row as stored: qty is already signed at write time.
 * pg delivers numeric columns as strings, so the type accepts both. */
export interface DepartmentStockMovementRow {
  qty: number | string;
}

/** The balance of one product in one department: SUM of signed qty. */
export function departmentBalanceFromMovements(
  movements: DepartmentStockMovementRow[],
): number {
  let total = 0;
  for (const movement of movements) total += Number(movement.qty) || 0;
  return total;
}

/** One open issue slice: an issue row minus everything already
 * consumed / returned from it. FIFO draws from the oldest first. */
export interface IssueSlice {
  movementId: string;
  batchId: string | null;
  unitCostPaisa: number | null;
  remainingQty: number;
}

export interface SliceAllocation {
  /** The issue row this allocation draws from (null only when the
   * caller already planned the slice without a source — the ledger
   * row is still written, the link is simply absent). */
  movementId: string | null;
  batchId: string | null;
  unitCostPaisa: number | null;
  qty: number;
}

export interface SliceAllocationResult {
  allocations: SliceAllocation[];
  allocatedQty: number;
  shortfallQty: number;
}

/**
 * Allocate a quantity across open issue slices, oldest first. The
 * caller orders the slices by created_at ASC (FEFO within the
 * department); a shortfall is reported, never silently covered —
 * the caller turns it into a 400 with a plain message.
 */
export function allocateFromSlices(
  slices: IssueSlice[],
  qtyNeeded: number,
): SliceAllocationResult {
  const allocations: SliceAllocation[] = [];
  let remaining = qtyNeeded;
  for (const slice of slices) {
    if (remaining <= 0) break;
    const available = Number(slice.remainingQty) || 0;
    if (available <= 0) continue;
    const take = Math.min(available, remaining);
    allocations.push({
      movementId: slice.movementId,
      batchId: slice.batchId,
      unitCostPaisa: slice.unitCostPaisa,
      qty: take,
    });
    remaining -= take;
  }
  const allocatedQty = qtyNeeded - remaining;
  return {
    allocations,
    allocatedQty,
    shortfallQty: remaining > 0 ? remaining : 0,
  };
}

// ---------------------------------------------------------------------------
// Body parsing — one raw-material movement at a time (issue / return /
// wastage take `qty`; adjust takes `countedQty`, the quantity the
// counter actually counted — the row carries the signed delta).
// ---------------------------------------------------------------------------

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SectionStockMovementInput {
  productId: string;
  qty: number;
  note?: string;
}

export function parseSectionStockMovementBody(
  body: Record<string, unknown> | null | undefined,
  kind: "issue" | "return" | "wastage" | "adjust",
): { movement: SectionStockMovementInput; error?: string } {
  const empty: SectionStockMovementInput = { productId: "", qty: 0 };
  if (!body || typeof body !== "object")
    return { movement: empty, error: "Movement details are missing" };
  const productId = body.productId ?? body.product_id;
  if (typeof productId !== "string" || !UUID_RE.test(productId))
    return { movement: empty, error: "Choose the raw material" };
  const rawQty = kind === "adjust" ? (body.countedQty ?? body.counted_qty) : (body.qty ?? body.quantity);
  if (typeof rawQty !== "number" || !Number.isFinite(rawQty))
    return { movement: empty, error: kind === "adjust" ? "Enter the counted quantity" : "Enter a quantity greater than zero" };
  if (kind === "adjust") {
    if (rawQty < 0) return { movement: empty, error: "Counted quantity must be zero or more" };
  } else if (rawQty <= 0) {
    return { movement: empty, error: "Quantity must be greater than zero" };
  }
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : undefined;
  return { movement: { productId, qty: rawQty, note: note || undefined } };
}
