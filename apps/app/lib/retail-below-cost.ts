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
  /** Bill-level discounts never touch this line, so it must not
   *  dilute their allocation across the discountable lines. */
  notForDiscount?: boolean;
}

export function belowCostViolation(
  lines: BelowCostLine[],
  billLevelDiscountPaisa: number,
  receiptAdjustmentPaisa: number,
): string | null {
  const nets = lines.map(
    (l) => l.grossPaisa - l.lineDiscountPaisa - l.schemeDiscountPaisa,
  );
  // A signed adjustment moves the payable the same way it moves
  // the net: a positive adjustment offsets bill-level discount,
  // a negative one adds to it.
  const extra = billLevelDiscountPaisa - receiptAdjustmentPaisa;
  const eligible = lines.map(
    (l) => !l.freeSchemeLine && l.qty > 0 && l.notForDiscount !== true,
  );
  // A whole-bill redemption on an all-fixed-price bill still needs
  // an allocation base; only then do fixed-price lines share it.
  const anyEligible = eligible.some(Boolean);
  const base = nets.reduce(
    (a, n, i) =>
      a +
      (lines[i].freeSchemeLine || (anyEligible && !eligible[i])
        ? 0
        : Math.max(0, n)),
    0,
  );
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.freeSchemeLine || l.qty <= 0) continue;
    const share =
      base > 0 && (!anyEligible || eligible[i])
        ? (extra * Math.max(0, nets[i])) / base
        : 0;
    const net = nets[i] - share;
    const cost = l.costPaisa * l.baseQty;
    if (net < cost - 0.5) {
      return `Discount is more than the profit on "${l.name}". Sale cannot be below cost.`;
    }
  }
  return null;
}
