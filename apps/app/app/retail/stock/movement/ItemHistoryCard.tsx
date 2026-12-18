"use client";

// Item History card (owner Dec 8, 2026 — "complete history" of
// one item, filterable and manageable from one place). Shown on
// the Movement screen whenever a product is picked, above the
// movement tabs. Contents, top to bottom:
//   Summary — current stock (POINT-IN-TIME, always today, never
//     moved by the date filter), stock value, and moved in / out /
//     net for the selected date range, with a per-kind breakdown.
//   Actions (owner/supervisor only — the server 403s the rest):
//     Adjust, Return to supplier, Add Purchase, Markdown — each
//     opens its popup right here, no page change.
//   Batches on hand — every pile with qty, cost, expiry, bin,
//     markdown and value; Edit per batch (the batch popup).
//   Received from vendors — per-vendor totals (qty, amount,
//     first/last date) plus every receipt line (date, GRN,
//     vendor, qty, cost, amount, batch).
// The date range is OPTIONAL: blank From/To means all time, and
// the totals + receipts follow the range while the current stock
// stays today's figure. After any popup saves, the parent reloads
// the movement data, so every figure updates at once.

import { useMemo, useState } from "react";
import { formatPaisa } from "@/lib/money";
import {
  MOVEMENT_KIND_LABELS,
  computeHistoryTotals,
  groupReceiptsByVendor,
  movementInRange,
  type HistoryBatch,
  type HistoryMovementLike,
  type HistoryReceipt,
} from "@/lib/retail-stock";
import {
  Card,
  EmptyNote,
  btnCls,
  btnGhostCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../../components/ui";
import BatchEditPopup, { type BatchEditBatch } from "../BatchEditPopup";
import DirectPurchasePopup from "../DirectPurchasePopup";
import HistoryAdjustPopup from "./HistoryAdjustPopup";
import HistoryMarkdownPopup from "./HistoryMarkdownPopup";
import HistoryReturnPopup from "./HistoryReturnPopup";

export interface HistoryProduct {
  id: string;
  name: string;
  sku: string;
  base_unit: string;
  current_stock: number;
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-[120px] flex-1 rounded-xl border border-line bg-inset/40 px-3 py-2">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-faint">{label}</div>
      <div className="mt-0.5 text-base font-semibold text-ink">{value}</div>
      {sub ? <div className="text-xs text-muted">{sub}</div> : null}
    </div>
  );
}

export default function ItemHistoryCard({
  product,
  batches,
  receipts,
  movements,
  range,
  canManage,
  onRefresh,
}: {
  product: HistoryProduct;
  batches: HistoryBatch[];
  receipts: HistoryReceipt[];
  movements: HistoryMovementLike[];
  range: { from: string; to: string };
  canManage: boolean;
  onRefresh: () => void;
}) {
  const [batchesOpen, setBatchesOpen] = useState(true);
  const [vendorsOpen, setVendorsOpen] = useState(true);
  const [kindsOpen, setKindsOpen] = useState(false);
  const [popup, setPopup] = useState<
    | { kind: "adjust"; batchId?: string | null }
    | { kind: "return"; batchId?: string | null }
    | { kind: "markdown"; batchId?: string | null }
    | { kind: "purchase" }
    | null
  >(null);
  const [editingBatch, setEditingBatch] = useState<BatchEditBatch | null>(null);

  const rangeLabel =
    range.from === "" && range.to === ""
      ? "All time"
      : range.from !== "" && range.from === range.to
        ? `On ${range.from}`
        : `${range.from === "" ? "Start" : range.from} → ${range.to === "" ? "today" : range.to}`;
  const totals = useMemo(
    () => computeHistoryTotals(movements, range.from, range.to),
    [movements, range],
  );
  const rangeReceipts = useMemo(
    () =>
      receipts.filter((r) =>
        movementInRange({ kind: "grn", at: r.at, qtyDelta: r.qty, batchNo: r.batch_no }, range.from, range.to),
      ),
    [receipts, range],
  );
  const vendorTotals = useMemo(() => groupReceiptsByVendor(rangeReceipts), [rangeReceipts]);
  const stockValue = useMemo(
    () => batches.reduce((sum, b) => sum + Math.round(b.qty_on_hand * b.cost_paisa), 0),
    [batches],
  );
  // Per-kind breakdown, most frequent first. Built as plain
  // objects (no indexed access — the strict index checks flag
  // `entries[i][1]` / destructured tuple values as possibly
  // undefined).
  const kindRows = useMemo(() => {
    const rows: { kind: string; inQty: number; outQty: number; count: number }[] = [];
    for (const [kind, v] of Object.entries(totals.byKind)) {
      if (!v || v.count <= 0) continue;
      rows.push({ kind, inQty: v.inQty, outQty: v.outQty, count: v.count });
    }
    rows.sort((a, b) => b.count - a.count);
    return rows;
  }, [totals]);

  return (
    <Card
      title={`Item history — ${product.name} (${product.sku})`}
      action={
        <span className="rounded-full bg-grad-primary px-3 py-1.5 text-[13px] font-semibold text-white">
          Current stock: {product.current_stock} {product.base_unit}
        </span>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Complete history for this item — stock on hand, what moved in and out {rangeLabel === "All time" ? "of all time" : `(${rangeLabel})`}, and which supplier it came from, on which date. The date filter is optional: leave it blank for the full history.
        </p>

        {/* Summary — current stock is point-in-time; the moved
            figures follow the selected date range. */}
        <div className="flex flex-wrap gap-2" aria-label="Item history summary">
          <Stat label="Current stock" value={`${product.current_stock} ${product.base_unit}`} sub="On hand right now — never changed by the date filter" />
          <Stat label="Stock value" value={formatPaisa(stockValue)} sub={`${batches.length} batch${batches.length === 1 ? "" : "es"} on hand`} />
          <Stat label="Moved in" value={`+${totals.inQty} ${product.base_unit}`} sub={rangeLabel} />
          <Stat label="Moved out" value={`−${totals.outQty} ${product.base_unit}`} sub={rangeLabel} />
          <Stat label="Net moved" value={`${totals.netQty >= 0 ? "+" : ""}${totals.netQty} ${product.base_unit}`} sub={`${totals.count} movements ${rangeLabel === "All time" ? "in total" : "in range"}`} />
        </div>

        {/* Per-kind breakdown (collapsed by default). */}
        {kindRows.length > 0 && (
          <div>
            <button type="button" onClick={() => setKindsOpen((o) => !o)} aria-expanded={kindsOpen} className="text-sm font-semibold text-ink2 hover:text-ink">
              {kindsOpen ? "▾" : "▸"} Moved by type ({rangeLabel})
            </button>
            {kindsOpen && (
              <div className={`${tableWrapCls} mt-2`}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Type</th>
                      <th className={thNumCls}>In</th>
                      <th className={thNumCls}>Out</th>
                      <th className={thNumCls}>Entries</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kindRows.map((r) => (
                      <tr key={r.kind} className={trCls}>
                        <td className={tdCls}>{MOVEMENT_KIND_LABELS[r.kind as keyof typeof MOVEMENT_KIND_LABELS] ?? r.kind}</td>
                        <td className={tdNumCls}>{r.inQty > 0 ? `+${r.inQty}` : "—"}</td>
                        <td className={tdNumCls}>{r.outQty > 0 ? `−${r.outQty}` : "—"}</td>
                        <td className={tdNumCls}>{r.count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Actions — owner/supervisor only; the popups open here. */}
        {canManage && (
          <div className="flex flex-wrap gap-2" aria-label="Manage this item">
            <button type="button" className={btnCls} onClick={() => setPopup({ kind: "adjust" })}>
              Adjust stock
            </button>
            <button type="button" className={btnCls} onClick={() => setPopup({ kind: "return" })}>
              Return to supplier
            </button>
            <button type="button" className={btnGhostCls} onClick={() => setPopup({ kind: "purchase" })}>
              Add purchase
            </button>
            <button type="button" className={btnGhostCls} onClick={() => setPopup({ kind: "markdown" })}>
              Markdown
            </button>
          </div>
        )}

        {/* Batches on hand. */}
        <div>
          <button type="button" onClick={() => setBatchesOpen((o) => !o)} aria-expanded={batchesOpen} className="text-sm font-semibold text-ink2 hover:text-ink">
            {batchesOpen ? "▾" : "▸"} Batches on hand ({batches.length})
          </button>
          {batchesOpen &&
            (batches.length === 0 ? (
              <EmptyNote>No stock on hand — nothing in any batch.</EmptyNote>
            ) : (
              <div className={`${tableWrapCls} mt-2`}>
                <table className="w-full text-sm">
                  <thead className={theadCls}>
                    <tr>
                      <th className={thCls}>Batch</th>
                      <th className={thNumCls}>Qty</th>
                      <th className={thNumCls}>Cost</th>
                      <th className={thCls}>MFG</th>
                      <th className={thCls}>Expiry</th>
                      <th className={thCls}>Bin</th>
                      <th className={thCls}>Markdown</th>
                      <th className={thNumCls}>Value</th>
                      {canManage && <th className={thCls}>Manage</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {batches.map((b) => (
                      <tr key={b.id} className={trCls}>
                        <td className={tdCls}>{b.batch_no}</td>
                        <td className={tdNumCls}>
                          {b.qty_on_hand} {product.base_unit}
                        </td>
                        <td className={tdNumCls}>{formatPaisa(b.cost_paisa)}</td>
                        <td className={tdCls}>{(b.mfg_date ?? "").slice(0, 10) || "—"}</td>
                        <td className={tdCls}>{b.expiry_date ?? "—"}</td>
                        <td className={tdCls}>{b.bin_code ?? "—"}</td>
                        <td className={tdCls}>{b.markdown_percent != null ? `${b.markdown_percent}% off` : "—"}</td>
                        <td className={tdNumCls}>{formatPaisa(Math.round(b.qty_on_hand * b.cost_paisa))}</td>
                        {canManage && (
                          <td className={tdCls}>
                            <span className="flex flex-wrap gap-1.5">
                              <button type="button" className={btnGhostCls} onClick={() => setEditingBatch(b)}>
                                Edit
                              </button>
                              <button type="button" className={btnGhostCls} onClick={() => setPopup({ kind: "adjust", batchId: b.id })}>
                                Adjust
                              </button>
                              <button type="button" className={btnGhostCls} onClick={() => setPopup({ kind: "return", batchId: b.id })}>
                                Return
                              </button>
                            </span>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
        </div>

        {/* Received from vendors. */}
        <div>
          <button type="button" onClick={() => setVendorsOpen((o) => !o)} aria-expanded={vendorsOpen} className="text-sm font-semibold text-ink2 hover:text-ink">
            {vendorsOpen ? "▾" : "▸"} Received from suppliers ({vendorTotals.length} supplier{vendorTotals.length === 1 ? "" : "s"} · {rangeReceipts.length} receipt{rangeReceipts.length === 1 ? "" : "s"} · {rangeLabel})
          </button>
          {vendorsOpen &&
            (rangeReceipts.length === 0 ? (
              <EmptyNote>No receipts {rangeLabel === "All time" ? "for this item yet" : "in this date range"} — it never came in on a GRN, or the range excludes them.</EmptyNote>
            ) : (
              <div className="mt-2 space-y-3">
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Supplier</th>
                        <th className={thNumCls}>Qty received</th>
                        <th className={thNumCls}>Amount</th>
                        <th className={thCls}>First → Last</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vendorTotals.map((v) => (
                        <tr key={v.supplierId ?? v.supplierName} className={trCls}>
                          <td className={tdCls}>{v.supplierName}</td>
                          <td className={tdNumCls}>
                            {v.qty} {product.base_unit}
                          </td>
                          <td className={tdNumCls}>{formatPaisa(v.amountPaisa)}</td>
                          <td className={tdCls}>
                            {new Date(v.firstAt).toLocaleDateString()} → {new Date(v.lastAt).toLocaleDateString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className={tableWrapCls}>
                  <table className="w-full text-sm">
                    <thead className={theadCls}>
                      <tr>
                        <th className={thCls}>Date</th>
                        <th className={thCls}>GRN</th>
                        <th className={thCls}>Supplier</th>
                        <th className={thNumCls}>Qty</th>
                        <th className={thNumCls}>Cost</th>
                        <th className={thNumCls}>Amount</th>
                        <th className={thCls}>Batch</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rangeReceipts.map((r) => (
                        <tr key={r.grn_item_id} className={trCls}>
                          <td className={tdCls}>{new Date(r.at).toLocaleDateString()}</td>
                          <td className={tdCls}>{r.grn_no}</td>
                          <td className={tdCls}>{r.supplier_name}</td>
                          <td className={tdNumCls}>
                            {r.qty} {product.base_unit}
                          </td>
                          <td className={tdNumCls}>{formatPaisa(r.cost_paisa)}</td>
                          <td className={tdNumCls}>{formatPaisa(Math.round(r.qty * r.cost_paisa))}</td>
                          <td className={tdCls}>{r.batch_no ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
        </div>
      </div>

      {popup?.kind === "adjust" && (
        <HistoryAdjustPopup
          productId={product.id}
          productName={product.name}
          baseUnit={product.base_unit}
          batches={batches}
          initialBatchId={popup.batchId}
          onClose={() => setPopup(null)}
          onSaved={onRefresh}
        />
      )}
      {popup?.kind === "return" && (
        <HistoryReturnPopup
          productId={product.id}
          productName={product.name}
          baseUnit={product.base_unit}
          batches={batches}
          receipts={receipts}
          movements={movements}
          initialBatchId={popup.batchId}
          onClose={() => setPopup(null)}
          onSaved={onRefresh}
        />
      )}
      {popup?.kind === "markdown" && (
        <HistoryMarkdownPopup
          productName={product.name}
          baseUnit={product.base_unit}
          batches={batches}
          initialBatchId={popup.batchId}
          onClose={() => setPopup(null)}
          onSaved={onRefresh}
        />
      )}
      {popup?.kind === "purchase" && (
        <DirectPurchasePopup onClose={() => setPopup(null)} onSaved={onRefresh} />
      )}
      {editingBatch && (
        <BatchEditPopup
          batch={editingBatch}
          productId={product.id}
          productName={product.name}
          baseUnit={product.base_unit}
          onClose={() => setEditingBatch(null)}
          onSaved={onRefresh}
        />
      )}
    </Card>
  );
}
