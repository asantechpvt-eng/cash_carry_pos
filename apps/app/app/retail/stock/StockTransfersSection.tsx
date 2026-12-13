"use client";

// Stock — Transfers tab (Dec 8, 2026, owner order: Branch 1 →
// Branch 2 transfer record with a report in Reports AND in Stock,
// category-wise). The same item-level rows as the Reports "Branch
// Transfers Report" and the export — GET /api/retail/reports/
// transfers with no from/to, i.e. all time. The category bar is
// collapsible (owner Dec 8: "Collapse b lga ho ta k view achaa ho"):
// collapsed it shows only the active category + count; expanded it
// shows All + every category with its count. Sent + received both
// show here — a draft is "sent" from nowhere yet, an in-transit
// transfer is sent but not received, a received one is on the
// destination branch.

import { useEffect, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { transferCategoryLabel, transferLocationLabel } from "@/lib/retail-transfer";
import type { TransferReportRow } from "@/lib/retail-transfer-store";
import { useBranchLock } from "../components/useBranchLock";
import {
  Card,
  EmptyNote,
  ErrorBox,
  btnGhostCls,
  inputCls,
  selectCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface TransferReportApi {
  rows: TransferReportRow[];
  categories: { value: string; label: string; rows: number }[];
  totals: { transfers: number; qty: number; value_paisa: number };
  all_branches: { id: string; name: string }[];
  branch_filter: string;
}

const STATUS_LABELS: Record<string, string> = {
  draft: "Draft",
  in_transit: "In transit",
  received: "Received",
  cancelled: "Cancelled",
};

export default function StockTransfersSection() {
  const [branch, setBranch] = useState("all");
  // Branch lock (owner Dec 8 ~14:46): staff see only their own
  // branch — no picker, no "All branches" for non-owners.
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranch(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  const [status, setStatus] = useState("all");
  const [category, setCategory] = useState("all");
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [report, setReport] = useState<TransferReportApi | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let live = true;
    const query = new URLSearchParams();
    if (branch !== "all") query.set("branch", branch);
    if (status !== "all") query.set("status", status);
    if (category !== "all") query.set("category", category);
    if (debouncedQ !== "") query.set("q", debouncedQ);
    (async () => {
      try {
        const res = await apiGet<TransferReportApi>(
          `/api/retail/reports/transfers?${query.toString()}`,
        );
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [branch, status, category, debouncedQ]);

  const totalRows = report ? report.categories.reduce((s, c) => s + c.rows, 0) : 0;
  const activeCategoryLabel =
    category === "all"
      ? `All (${totalRows})`
      : `${report?.categories.find((c) => c.value === category)?.label ?? category} (${
          report?.categories.find((c) => c.value === category)?.rows ?? 0
        })`;

  const rowsPaging = usePagedRows(report?.rows ?? []);
  return (
    <Card title="Transfers">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock moved between branches — sent, in transit and received, item by item. A transfer
        only ever moves stock between its own two locations: Branch 2 never takes Branch 1 stock
        and Branch 1 never takes Branch 2 stock.
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {report && report.all_branches.length > 1 && branchLock.canSwitch && (
          <label className="text-sm text-muted">
            Branch{" "}
            <select
              className={selectCls}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              aria-label="Branch"
            >
              <option value="all">All branches</option>
              {report.all_branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="text-sm text-muted">
          Status{" "}
          <select
            className={selectCls}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            aria-label="Status"
          >
            <option value="all">All statuses</option>
            <option value="draft">Draft</option>
            <option value="in_transit">In transit</option>
            <option value="received">Received</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </label>
        <input
          className={inputCls}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search transfer no, product or SKU"
          aria-label="Search transfers"
        />
        <a href="/retail/transfers" className="text-sm font-semibold text-accent underline underline-offset-2">
          Open Transfers
        </a>
        <a href="/retail/reports?report=branch-transfers" className="text-sm font-semibold text-accent underline underline-offset-2">
          Open Report
        </a>
      </div>
      {report && report.categories.length > 0 && (
        <div className="mb-4">
          <button
            type="button"
            className={btnGhostCls}
            onClick={() => setCategoryOpen((o) => !o)}
            aria-expanded={categoryOpen}
          >
            {categoryOpen ? "▾" : "▸"} Category: {activeCategoryLabel}
          </button>
          {categoryOpen && (
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Filter by category">
              <button
                type="button"
                aria-pressed={category === "all"}
                onClick={() => setCategory("all")}
                className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                  category === "all"
                    ? "bg-grad-primary text-white"
                    : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
                }`}
              >
                All ({totalRows})
              </button>
              {report.categories.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  aria-pressed={category === c.value}
                  onClick={() => setCategory(c.value)}
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                    category === c.value
                      ? "bg-grad-primary text-white"
                      : "border border-line bg-inset/40 text-ink2 hover:border-emerald-500/50"
                  }`}
                >
                  {c.label} ({c.rows})
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading transfers…</p>}
      {report && (
        report.rows.length === 0 ? (
          <EmptyNote>No transfers yet. Create one from the Transfers screen.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Transfer</th>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>From</th>
                  <th className={thCls}>To</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Product</th>
                  <th className={thCls}>SKU</th>
                  <th className={thCls}>Category</th>
                  <th className={thNumCls}>Qty</th>
                  <th className={thNumCls}>Unit Cost</th>
                  <th className={thNumCls}>Value</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((r) => (
                  <tr key={`${r.transfer_id}:${r.product_id}`} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>
                      <span className="font-medium text-ink">{r.transfer_no}</span>
                    </td>
                    <td className={tdCls}>{r.created_date}</td>
                    <td className={tdCls}>{transferLocationLabel(r.from_location_id, r.from_location_name, r.from_branch_name)}</td>
                    <td className={tdCls}>{transferLocationLabel(r.to_location_id, r.to_location_name, r.to_branch_name)}</td>
                    <td className={tdCls}>{STATUS_LABELS[r.status] ?? r.status}</td>
                    <td className={tdCls}>
                      <span className="font-medium text-ink">{r.product_name}</span>
                    </td>
                    <td className={tdCls}>{r.sku}</td>
                    <td className={tdCls}>{transferCategoryLabel(r.category)}</td>
                    <td className={tdNumCls}>{r.qty}</td>
                    <td className={tdNumCls}>{r.unit_cost_paisa === null ? "—" : formatPaisa(r.unit_cost_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.value_paisa)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line font-semibold">
                  <td className={tdCls} colSpan={8}>
                    Total — {report.totals.transfers} {report.totals.transfers === 1 ? "transfer" : "transfers"}
                  </td>
                  <td className={tdNumCls}>{report.totals.qty}</td>
                  <td className={tdNumCls} />
                  <td className={tdNumCls}>{formatPaisa(report.totals.value_paisa)}</td>
                </tr>
              </tfoot>
            </table>
          {rowsPaging.pager}
          </div>
        )
      )}
    </Card>
  );
}
