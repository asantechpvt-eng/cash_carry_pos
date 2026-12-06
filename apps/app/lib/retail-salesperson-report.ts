// Sales by Salesperson (188, Candela completion T5 — Candela
// D3/I3/I4, the C-11/C-12 equivalent). Pure core: one input row
// per completed sale line in the range; the store
// (lib/retail-salesperson-report-store.ts) feeds it.
//
// THE COMBINED RULE (plan §1.9, documented here and on the
// screen): a line belongs to its OWN salesperson when the SP
// Code column gave it one (retail_sale_items.salesperson_id);
// otherwise it belongs to the bill's salesperson
// (retail_sales.salesperson_id); a line with neither belongs to
// the single "No salesperson" row. So the report reads the same
// whether item-wise salesperson is on or off — with it off every
// line follows the bill, exactly the pre-188 attribution.
//
// Money is line-level stored figures only: gross = line_total +
// line discount (the stored line_total_paisa is already net of
// the line's Dis%); net = line_total_paisa. Bill-level discount,
// tax and receipt adjustment stay bill-level figures and are NOT
// spread across salespersons — the columns are labelled so. The
// qty/gross/discount/net totals therefore tie exactly to the
// completed sale lines in the range. Bills counts DISTINCT bills
// per salesperson (a bill split across two salespersons counts
// once in each row); the totals row counts distinct bills in the
// range, so the per-row Bills column can sum to more than the
// total — the split is the point of the report.

export interface SalespersonSaleLineInput {
  sale_id: string;
  /** The line's own salesperson (SP Code), null = bill-level. */
  line_salesperson_id: string | null;
  line_salesperson_name: string | null;
  line_salesperson_code: string | null;
  /** The bill's salesperson, null = none on the bill. */
  bill_salesperson_id: string | null;
  bill_salesperson_name: string | null;
  bill_salesperson_code: string | null;
  qty: number;
  /** Stored line total — net of the line's own discount. */
  line_total_paisa: number;
  /** The line's own discount (Dis% / U.Dist), paisa. */
  discount_paisa: number;
}

export interface SalespersonSalesRow {
  salesperson_id: string | null;
  salesperson_name: string;
  salesperson_code: string | null;
  /** True for the single aggregate row of lines with no
   *  salesperson anywhere — "No salesperson". It sorts last. */
  is_none: boolean;
  /** Distinct completed bills this salesperson sold on. */
  bills: number;
  lines: number;
  qty: number;
  gross_paisa: number;
  discount_paisa: number;
  net_paisa: number;
}

export interface SalespersonSalesSummary {
  salespersons: SalespersonSalesRow[];
  totals: {
    /** Rows in the table, including the No salesperson row. */
    salespersons: number;
    /** Distinct completed bills in the range. */
    bills: number;
    lines: number;
    qty: number;
    gross_paisa: number;
    discount_paisa: number;
    net_paisa: number;
  };
}

/**
 * Sales by salesperson over the completed sale lines of a range,
 * under the combined rule above. Top net sellers first; the
 * No salesperson row always last.
 */
export function summarizeSalespersonSales(
  lines: readonly SalespersonSaleLineInput[],
): SalespersonSalesSummary {
  interface Acc extends SalespersonSalesRow {
    billIds: Set<string>;
  }
  const bySalesperson = new Map<string, Acc>();
  const allBills = new Set<string>();
  for (const l of lines) {
    allBills.add(l.sale_id);
    const id = l.line_salesperson_id ?? l.bill_salesperson_id;
    const key = id ?? "__none__";
    const row =
      bySalesperson.get(key) ??
      ({
        salesperson_id: id,
        salesperson_name: id
          ? (l.line_salesperson_id
              ? (l.line_salesperson_name ?? "Unknown salesperson")
              : (l.bill_salesperson_name ?? "Unknown salesperson"))
          : "No salesperson",
        salesperson_code: id
          ? (l.line_salesperson_id ? l.line_salesperson_code : l.bill_salesperson_code)
          : null,
        is_none: id === null,
        bills: 0,
        lines: 0,
        qty: 0,
        gross_paisa: 0,
        discount_paisa: 0,
        net_paisa: 0,
        billIds: new Set<string>(),
      } satisfies Acc);
    row.billIds.add(l.sale_id);
    row.lines += 1;
    row.qty += Number(l.qty);
    row.gross_paisa += Number(l.line_total_paisa) + Number(l.discount_paisa);
    row.discount_paisa += Number(l.discount_paisa);
    row.net_paisa += Number(l.line_total_paisa);
    bySalesperson.set(key, row);
  }
  const salespersons: SalespersonSalesRow[] = [...bySalesperson.values()].map(
    ({ billIds, ...row }) => ({ ...row, bills: billIds.size }),
  );
  salespersons.sort(
    (a, b) =>
      Number(a.is_none) - Number(b.is_none) ||
      b.net_paisa - a.net_paisa ||
      b.bills - a.bills ||
      a.salesperson_name.localeCompare(b.salesperson_name),
  );
  const sum = (f: (r: SalespersonSalesRow) => number) =>
    salespersons.reduce((s, r) => s + f(r), 0);
  return {
    salespersons,
    totals: {
      salespersons: salespersons.length,
      bills: allBills.size,
      lines: sum((r) => r.lines),
      qty: sum((r) => r.qty),
      gross_paisa: sum((r) => r.gross_paisa),
      discount_paisa: sum((r) => r.discount_paisa),
      net_paisa: sum((r) => r.net_paisa),
    },
  };
}
