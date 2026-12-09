// Discounted-items detail (190, Candela completion T7 —
// Candela J23): the pure core. Every completed sale line in
// the range whose stored per-line discount is above zero —
// product, qty, rate (before the line discount), the discount
// and the net line total, with the bill's cashier. Money is
// line-level stored figures: gross = line total + discount;
// bill-level discount/tax/adjustment are not spread. The DB
// reader (lib/retail-discounted-items-store.ts) feeds this.

export interface DiscountedItemLineInput {
  sale_id: string;
  sale_date: string;
  cashier_name: string | null;
  product_name: string;
  unit_name: string | null;
  qty: number;
  unit_price_paisa: number;
  discount_paisa: number;
  line_total_paisa: number;
  /** (Dec 9) The scheme behind this line's saving, when one
   *  applied (stored per line since migration 214). */
  scheme_name?: string | null;
}

export interface DiscountedItemRow {
  sale_id: string;
  sale_date: string;
  cashier_name: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  unit_price_paisa: number;
  gross_paisa: number;
  discount_paisa: number;
  line_total_paisa: number;
  scheme_name: string | null;
}

export interface DiscountedItemsReport {
  rows: DiscountedItemRow[];
  totals: {
    lines: number;
    bills: number;
    qty: number;
    gross_paisa: number;
    discount_paisa: number;
    net_paisa: number;
  };
}

export function summarizeDiscountedItems(
  lines: DiscountedItemLineInput[],
): DiscountedItemsReport {
  const rows: DiscountedItemRow[] = lines.map((l) => ({
    sale_id: l.sale_id,
    sale_date: l.sale_date,
    cashier_name: l.cashier_name ?? "—",
    product_name: l.product_name,
    unit_name: l.unit_name,
    qty: l.qty,
    unit_price_paisa: l.unit_price_paisa,
    gross_paisa: l.line_total_paisa + l.discount_paisa,
    discount_paisa: l.discount_paisa,
    line_total_paisa: l.line_total_paisa,
    scheme_name: l.scheme_name ?? null,
  }));
  const bills = new Set(rows.map((r) => r.sale_id));
  return {
    rows,
    totals: {
      lines: rows.length,
      bills: bills.size,
      qty: rows.reduce((a, r) => a + r.qty, 0),
      gross_paisa: rows.reduce((a, r) => a + r.gross_paisa, 0),
      discount_paisa: rows.reduce((a, r) => a + r.discount_paisa, 0),
      net_paisa: rows.reduce((a, r) => a + r.line_total_paisa, 0),
    },
  };
}
