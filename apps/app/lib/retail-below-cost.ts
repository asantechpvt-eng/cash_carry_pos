// No sale below cost, any path (owner Dec 16): typed price,
// line/bill discount Rs/%, nested child, wholesale, receipt
// adjustment — net per line must stay >= cost. Discount can
// never exceed the profit. Exact cost boundary is allowed.
export interface BelowCostLine {
  name: string;
  qty: number;
  baseQty: number;
  grossPaisa: number;
  lineDiscountPaisa: number;
  schemeDiscountPaisa: number;
  costPaisa: number; // per base unit
  freeSchemeLine?: boolean;
}

export function belowCostViolation(
  lines: BelowCostLine[],
  billLevelDiscountPaisa: number,
  receiptAdjustmentPaisa: number,
): string | null {
  const nets = lines.map(
    (l) => l.grossPaisa - l.lineDiscountPaisa - l.schemeDiscountPaisa,
  );
  const extra = billLevelDiscountPaisa - Math.min(0, receiptAdjustmentPaisa);
  const base = nets.reduce((a, n, i) => a + (lines[i].freeSchemeLine ? 0 : Math.max(0, n)), 0);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.freeSchemeLine || l.qty <= 0) continue;
    const share = base > 0 ? (extra * Math.max(0, nets[i])) / base : 0;
    const net = nets[i] - share;
    const cost = l.costPaisa * l.baseQty;
    if (net < cost - 0.5) {
      return `Discount is more than the profit on "${l.name}". Sale cannot be below cost.`;
    }
  }
  return null;
}
