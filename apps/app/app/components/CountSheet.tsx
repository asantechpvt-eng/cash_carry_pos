"use client";

/* Printable stock count sheet (Train 43 / G12).
 *
 * The design's paper flow: staff count ON PAPER in the store room,
 * then type the results into the app. The sheet lists the count's
 * items with a blank "Counted" column to write in, in the same
 * print style as the Purchase List / supplier order (a print-only
 * block + the shared visibility CSS: only this block reaches the
 * printer). System quantities can be hidden for a blind count —
 * the column then prints empty, so the counter cannot anchor on
 * the book figure.
 *
 * Quantities only, NEVER values: a count sheet is a floor document
 * that any staff member may carry, so no money appears on it for
 * any role (the count screens themselves keep the role-gated
 * variance values). */

import { formatStockQtyText } from "@/lib/stock-format";

export interface CountSheetLine {
  ingredient_name: string;
  unit: string;
  base_unit: string;
  expected_qty: number | null;
}

export default function CountSheet({
  branchName,
  sectionName,
  openedAt,
  lines,
  showSystemQty,
  onClose,
}: {
  branchName: string;
  /** null = an all-sections count. */
  sectionName: string | null;
  openedAt: string | null;
  lines: CountSheetLine[];
  showSystemQty: boolean;
  onClose: () => void;
}) {
  const openedLabel = openedAt
    ? new Date(openedAt).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : null;
  return (
    <div className="rounded-md border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-zinc-600 dark:text-zinc-300">
          Count on paper in the store, then type the results into the count.
          {showSystemQty
            ? ""
            : " System quantities are hidden on this sheet (blind count)."}
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
          >
            Print count sheet
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm dark:border-zinc-700"
          >
            Close
          </button>
        </div>
      </div>

      <div id="count-sheet-print" className="bg-white p-2 text-black">
        <div style={{ fontFamily: "Arial, sans-serif", maxWidth: 760, margin: "0 auto" }}>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: "0 0 2px" }}>
            Stock Count Sheet
          </h1>
          <p style={{ fontSize: 13, margin: "0 0 2px" }}>
            {branchName} · {sectionName ?? "All sections"}
            {openedLabel ? ` · Opened ${openedLabel}` : ""}
          </p>
          <p style={{ fontSize: 12, color: "#444", margin: "0 0 14px" }}>
            Count each item on the shelf and write the quantity you find in
            the Counted column.
          </p>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", borderBottom: "2px solid #000", padding: "6px 8px", width: 36 }}>#</th>
                <th style={{ textAlign: "left", borderBottom: "2px solid #000", padding: "6px 8px" }}>Item</th>
                <th style={{ textAlign: "left", borderBottom: "2px solid #000", padding: "6px 8px", width: 170 }}>System qty</th>
                <th style={{ textAlign: "left", borderBottom: "2px solid #000", padding: "6px 8px", width: 170 }}>Counted</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={`${l.ingredient_name}-${i}`}>
                  <td style={{ borderBottom: "1px solid #bbb", padding: "10px 8px", verticalAlign: "top" }}>{i + 1}</td>
                  <td style={{ borderBottom: "1px solid #bbb", padding: "10px 8px", verticalAlign: "top" }}>{l.ingredient_name}</td>
                  <td style={{ borderBottom: "1px solid #bbb", padding: "10px 8px", verticalAlign: "top" }}>
                    {showSystemQty && l.expected_qty !== null
                      ? formatStockQtyText(l.expected_qty, l.base_unit)
                      : ""}
                  </td>
                  <td style={{ borderBottom: "1px solid #bbb", padding: "10px 8px" }}>&nbsp;</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ fontSize: 12, marginTop: 22 }}>
            Counted by: ______________________ &nbsp;&nbsp;&nbsp; Date:
            ______________________
          </p>
        </div>
      </div>

      <style>{`@media print { body * { visibility: hidden !important; } #count-sheet-print, #count-sheet-print * { visibility: visible !important; } #count-sheet-print { position: absolute; inset: 0 auto auto 0; width: 100%; color: #000; background: #fff; } }`}</style>
    </div>
  );
}
