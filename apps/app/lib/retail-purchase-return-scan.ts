// Scan-based multi-item Purchase Return (owner Dec 13, 2026 —
// "Han scan wala purchase return bana do"). Pure line logic for
// the scan screen: scan adds a line, re-scan of the same product
// (same batch choice) grows its quantity by the scanned unit's
// factor (piece = 1, pack/carton barcode = its factor_to_base),
// and a return quantity above the stock on hand is blocked —
// Nimbus RTV sense. The sell-without-stock setting never applies
// to a purchase return.

export interface ReturnScanBatch {
  id: string;
  batch_no: string;
  qty_on_hand: number;
  cost_paisa: number;
  expiry_date: string | null;
}

export interface ReturnScanProduct {
  product_id: string;
  name: string;
  sku: string;
  barcode: string | null;
  base_unit: string;
  cost_paisa: number;
  stock_on_hand: number;
  batches: ReturnScanBatch[];
  /** How many base units one scan of the matched code means. */
  scan_factor: number;
  /** Unit name of the matched code (Carton/Pack/…), null = piece. */
  scan_unit: string | null;
}

export interface ReturnScanLine {
  product_id: string;
  name: string;
  sku: string;
  barcode: string | null;
  base_unit: string;
  cost_paisa: number;
  stock_on_hand: number;
  batches: ReturnScanBatch[];
  batch_id: string;
  qty: number;
}

/** Stock a line may draw from: the chosen batch's own stock, or
 *  the product's whole branch stock when pooled (FEFO). */
export function returnLineStockCap(line: {
  stock_on_hand: number;
  batches: ReturnScanBatch[];
  batch_id: string;
}): number {
  if (!line.batch_id) return line.stock_on_hand;
  const batch = line.batches.find((b) => b.id === line.batch_id);
  return batch ? batch.qty_on_hand : 0;
}

export function returnLineOverStock(line: ReturnScanLine): boolean {
  return line.qty > returnLineStockCap(line) + 1e-9;
}

function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Add one scan to the lines. Same product + same batch choice
 * merges (qty += scan factor, line keeps its place); a different
 * batch choice is its own line. Blocked (lines unchanged) when
 * the new quantity would pass the stock on hand.
 */
export function addReturnScan(
  lines: readonly ReturnScanLine[],
  product: ReturnScanProduct,
  batchId = "",
): { lines: ReturnScanLine[]; error: string | null } {
  const addQty = roundQty(product.scan_factor > 0 ? product.scan_factor : 1);
  const existing = lines.find(
    (l) => l.product_id === product.product_id && l.batch_id === batchId,
  );
  const cap = returnLineStockCap({
    stock_on_hand: product.stock_on_hand,
    batches: product.batches,
    batch_id: batchId,
  });
  // Other lines of the same product (another batch) also draw on
  // the pooled stock, so the block counts them too.
  const otherQty = lines
    .filter((l) => l.product_id === product.product_id && l !== existing)
    .reduce((sum, l) => sum + l.qty, 0);
  const nextQty = roundQty((existing?.qty ?? 0) + addQty);
  if (nextQty > cap + 1e-9 || nextQty + otherQty > product.stock_on_hand + 1e-9) {
    return {
      lines: [...lines],
      error: `Only ${trimQty(cap)} ${product.base_unit} of "${product.name}" is in stock — more than the stock cannot be returned.`,
    };
  }
  if (existing) {
    return {
      lines: lines.map((l) =>
        l === existing
          ? { ...l, qty: nextQty, stock_on_hand: product.stock_on_hand, batches: product.batches }
          : l,
      ),
      error: null,
    };
  }
  const batch = product.batches.find((b) => b.id === batchId);
  return {
    lines: [
      ...lines,
      {
        product_id: product.product_id,
        name: product.name,
        sku: product.sku,
        barcode: product.barcode,
        base_unit: product.base_unit,
        cost_paisa: batch ? batch.cost_paisa : product.cost_paisa,
        stock_on_hand: product.stock_on_hand,
        batches: product.batches,
        batch_id: batchId,
        qty: addQty,
      },
    ],
    error: null,
  };
}

export function trimQty(n: number): string {
  return Number.isInteger(n) ? String(n) : String(roundQty(n));
}
