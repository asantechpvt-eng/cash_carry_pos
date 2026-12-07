// Return Items Report (owner complaint Dec 3, 2026: "reports mn
// mjy clearly kahi b pta ni lg raha return items ki report ka" —
// no report in the hub showed returned items): the pure core.
//
// One row per returned item line, from EVERY return source the
// counter can produce:
//   bill       — a return against an original bill
//                (retail_sale_returns.sale_id set, 173)
//   mixed      — a return carried on a new bill (exchange /
//                replacement, 189: new_sale_id set)
//   manual     — a bill-less manual return (192: sale_id NULL)
//   bill-line  — a negative-qty line stored on a bill itself
//                (the counter's minus-qty return line; the store
//                reads retail_sale_items with qty < 0 — empty
//                until that counter feature stores such lines)
// The DB reader (lib/retail-return-items-store.ts) feeds this;
// money is the stored line figures, never recomputed.

export type ReturnItemType = "bill" | "mixed" | "manual" | "bill-line";

export const RETURN_TYPE_LABELS: Record<ReturnItemType, string> = {
  bill: "Bill return",
  mixed: "Return on new bill (exchange)",
  manual: "Manual return (no bill)",
  "bill-line": "Return line on bill",
};

export interface ReturnItemLineInput {
  return_date: string; // YYYY-MM-DD (Asia/Karachi)
  return_no: string | null; // RET-… for return records; null for bill lines
  product_name: string;
  unit_name: string | null;
  qty: number; // qty returned (positive)
  rate_paisa: number; // per-unit rate the return was valued at
  amount_paisa: number; // amount returned for this line
  customer_name: string | null; // null = Walking Customer
  return_type: ReturnItemType;
  reason: string | null;
  // Premium filters (owner Dec 7, 2026): the product's department,
  // null when the line carries no product (manual returns). Only
  // the store sets it; the pure summariser ignores it.
  department_id?: string | null;
}

export interface ReturnItemRow {
  return_date: string;
  return_no: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  rate_paisa: number;
  amount_paisa: number;
  customer_name: string;
  return_type: ReturnItemType;
  return_type_label: string;
  reason: string;
}

export interface ReturnItemsReport {
  rows: ReturnItemRow[];
  totals: {
    lines: number;
    returns: number; // distinct return records (bill lines count per bill)
    qty: number;
    amount_paisa: number;
  };
  by_type: Record<ReturnItemType, { lines: number; qty: number; amount_paisa: number }>;
}

export function summarizeReturnItems(
  lines: ReturnItemLineInput[],
): ReturnItemsReport {
  const rows: ReturnItemRow[] = lines.map((l) => ({
    return_date: l.return_date,
    return_no: l.return_no ?? "—",
    product_name: l.product_name,
    unit_name: l.unit_name,
    qty: l.qty,
    rate_paisa: l.rate_paisa,
    amount_paisa: l.amount_paisa,
    customer_name: l.customer_name ?? "Walking Customer",
    return_type: l.return_type,
    return_type_label: RETURN_TYPE_LABELS[l.return_type],
    reason: l.reason ?? "—",
  }));

  const byType: ReturnItemsReport["by_type"] = {
    bill: { lines: 0, qty: 0, amount_paisa: 0 },
    mixed: { lines: 0, qty: 0, amount_paisa: 0 },
    manual: { lines: 0, qty: 0, amount_paisa: 0 },
    "bill-line": { lines: 0, qty: 0, amount_paisa: 0 },
  };
  const returnNos = new Set<string>();
  let qty = 0;
  let amount = 0;
  for (const r of rows) {
    qty += r.qty;
    amount += r.amount_paisa;
    const bucket = byType[r.return_type];
    bucket.lines += 1;
    bucket.qty += r.qty;
    bucket.amount_paisa += r.amount_paisa;
    if (r.return_no !== "—") returnNos.add(r.return_no);
  }

  return {
    rows,
    totals: {
      lines: rows.length,
      returns: returnNos.size,
      qty: Math.round(qty * 1000) / 1000,
      amount_paisa: amount,
    },
    by_type: byType,
  };
}
