"use client";

// Audit Stock (owner Dec 8, 2026) — a physical stock audit inside
// Stock: count items physically, see the variance against the
// system stock (loss RED, gain GREEN), and adjust stock by the
// physical count. Separate from Stock Counts (count records): an
// audit is a count + variance + adjust session.
//
// Barcode-scan audit (owner Dec 8, 2026, option 3): scan a
// barcode and the item's row comes up with its physical-count
// field focused — count, Enter, and the scan field is focused
// again for the next item. No manual typing or searching. A scan
// of an item already in the audit focuses its row (no duplicate);
// an unknown barcode shows "Item not found" and leaves the list
// untouched.
//
// Optional fields (owner Dec 8, 2026): audit date defaults to
// today (past allowed, future refused); counted-by defaults to
// the signed-in user; remarks are optional — an empty remarks
// never blocks save or adjust. Only the item + physical count are
// required.

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { karachiToday, type PickerOption } from "../components/PremiumFilterBar";
import {
  Card,
  EmptyNote,
  ErrorBox,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface AuditSummary {
  id: string;
  branch_id: string | null;
  branch_name: string | null;
  audit_date: string | null;
  counted_by: string | null;
  remarks: string | null;
  status: string;
  created_at: string;
  finalized_at: string | null;
  line_count: number;
  counted_count: number;
  applied_count: number;
}

interface AuditLine {
  id: string;
  product_id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category: string | null;
  base_unit: string;
  cost_paisa: number;
  expected_qty: number;
  counted_qty: number | null;
  variance_qty: number | null;
  value_paisa: number | null;
  adjusted_at: string | null;
  adjusted_by_name: string | null;
  live_on_hand: number;
}

interface AuditDetail extends AuditSummary {
  lines: AuditLine[];
  page: number;
  page_size: number;
  total_lines: number;
  loss_qty: number;
  gain_qty: number;
  loss_value_paisa: number;
  gain_value_paisa: number;
}

interface CategoryRow {
  category: string;
  label: string;
  product_count: number;
}

function fmtQty(qty: number | string): string {
  const n = Number(qty);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

function varianceCls(variance: number | null): string {
  if (variance === null || variance === 0) return "";
  return variance < 0 ? "text-red-600 font-semibold" : "text-green-600 font-semibold";
}

function varianceText(variance: number | null): string {
  if (variance === null) return "—";
  return variance > 0 ? `+${fmtQty(variance)}` : fmtQty(variance);
}

export default function AuditStockSection() {
  const [me, setMe] = useState<{ full_name: string; role_name: string } | null>(null);
  const [audits, setAudits] = useState<AuditSummary[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AuditDetail | null>(null);
  const [categories, setCategories] = useState<CategoryRow[] | null>(null);
  const [branches, setBranches] = useState<PickerOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Create form (date defaults today, counted-by defaults to me,
  // remarks optional — empty is fine).
  const [formDate, setFormDate] = useState(karachiToday());
  const [formCountedBy, setFormCountedBy] = useState("");
  const [formRemarks, setFormRemarks] = useState("");
  const [formBranch, setFormBranch] = useState("");
  const [formCategory, setFormCategory] = useState("all");
  // Detail filters + scan.
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("all");
  const [page, setPage] = useState(1);
  const [scan, setScan] = useState("");
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [confirmApplyAll, setConfirmApplyAll] = useState(false);
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);
  const countRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const loadAudits = useCallback(async () => {
    const res = await apiGet<{ audits: AuditSummary[] }>("/api/retail/stock/audit");
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not load audits");
      return;
    }
    setAudits(res.audits);
  }, []);

  const loadDetail = useCallback(async (id: string, pageNo: number, qText: string, cat: string) => {
    const params = new URLSearchParams({
      page: String(pageNo),
      page_size: "100",
    });
    if (qText.trim() !== "") params.set("q", qText.trim());
    if (cat !== "all") params.set("category", cat === "" ? "__none__" : cat);
    const res = await apiGet<{ audit: AuditDetail }>(`/api/retail/stock/audit/${id}?${params}`);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not load the audit");
      return;
    }
    setDetail(res.audit);
    setCounts((prev) => {
      const next = { ...prev };
      for (const line of res.audit.lines) {
        if (next[line.id] === undefined) {
          next[line.id] = line.counted_qty === null ? "" : String(line.counted_qty);
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    void apiGet<{ user: { full_name: string; role_name: string } | null }>("/api/me").then((res) => {
      if (!("error" in res) && res.user) {
        setMe({ full_name: res.user.full_name, role_name: res.user.role_name });
        setFormCountedBy((v) => v || res.user!.full_name);
      }
    });
    void apiGet<{ categories: CategoryRow[] }>("/api/retail/categories").then((res) => {
      if (!("error" in res)) setCategories(res.categories);
    });
    void apiGet<{ branches: { id: string; name: string }[] }>("/api/branches").then((res) => {
      if (!("error" in res)) {
        setBranches(res.branches.map((b) => ({ value: b.id, label: b.name })));
      }
    });
    void loadAudits();
  }, [loadAudits]);

  useEffect(() => {
    if (openId) void loadDetail(openId, page, q, category);
  }, [openId, page, q, category, loadDetail]);

  const focusScan = () => {
    scanRef.current?.focus();
    scanRef.current?.select();
  };

  const createAudit = async () => {
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail }>("/api/retail/stock/audit", {
      audit_date: formDate || undefined,
      counted_by: formCountedBy.trim() || undefined,
      remarks: formRemarks.trim() || undefined,
      branch_id: formBranch || undefined,
      category: formCategory === "all" ? undefined : formCategory === "" ? "__none__" : formCategory,
    });
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not create the audit");
      return;
    }
    setAudits((prev) => (prev ? [res.audit, ...prev] : [res.audit]));
    setFormRemarks("");
    setOpenId(res.audit.id);
    setPage(1);
    setQ("");
    setCategory("all");
    setDetail(res.audit);
  };

  const saveCount = async (line: AuditLine) => {
    const raw = counts[line.id] ?? "";
    if (raw.trim() === "") return;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
      setError("Physical count must be a number of 0 or more");
      return;
    }
    if (line.counted_qty !== null && value === line.counted_qty) return;
    setBusy(true);
    const res = await apiPost<{ audit: AuditDetail }>(
      `/api/retail/stock/audit/${openId}/entries`,
      { lines: [{ line_id: line.id, counted_qty: value }] },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not save the count");
      return;
    }
    setDetail(res.audit);
    focusScan();
  };

  const applyLine = async (line: AuditLine) => {
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail; alreadyApplied?: boolean }>(
      `/api/retail/stock/audit/${openId}/apply`,
      { line_id: line.id },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not adjust the stock");
      return;
    }
    setDetail(res.audit);
  };

  const applyAll = async () => {
    if (!confirmApplyAll) {
      setConfirmApplyAll(true);
      return;
    }
    setConfirmApplyAll(false);
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail; applied: number }>(
      `/api/retail/stock/audit/${openId}/apply`,
      { all: true },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not apply the adjustments");
      return;
    }
    setDetail(res.audit);
  };

  const finalize = async () => {
    if (!confirmFinalize) {
      setConfirmFinalize(true);
      return;
    }
    setConfirmFinalize(false);
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail }>(
      `/api/retail/stock/audit/${openId}/finalize`,
      {},
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not finalize the audit");
      return;
    }
    setDetail(res.audit);
    void loadAudits();
  };

  const doScan = async () => {
    const code = scan.trim();
    if (code === "" || !openId) return;
    setScanNotice(null);
    setError(null);
    const res = await apiPost<{ line: AuditLine; existed: boolean }>(
      `/api/retail/stock/audit/${openId}/scan`,
      { barcode: code },
    );
    if ("error" in res) {
      setScanNotice(typeof res.error === "string" ? res.error : "Item not found");
      focusScan();
      return;
    }
    // Show the scanned row (filter to its barcode) and focus its
    // physical-count field — count, Enter, scan the next item.
    setQ(code);
    setCategory("all");
    setPage(1);
    setCounts((prev) => ({
      ...prev,
      [res.line.id]: res.line.counted_qty === null ? "" : String(res.line.counted_qty),
    }));
    setScan("");
    // The list reloads from the q effect; focus the row once it is
    // rendered (a short wait covers the fetch).
    window.setTimeout(() => {
      const input = countRefs.current[res.line.id];
      if (input) {
        input.scrollIntoView({ block: "center" });
        input.focus();
        input.select();
      } else {
        focusScan();
      }
    }, 350);
  };

  if (me && me.role_name !== "owner" && me.role_name !== "supervisor") {
    return (
      <Card>
        <EmptyNote>Audit stock is available to the owner and supervisor.</EmptyNote>
      </Card>
    );
  }

  const totalPages = detail ? Math.max(1, Math.ceil(detail.total_lines / detail.page_size)) : 1;
  const allCount = (categories ?? []).reduce((s, c) => s + c.product_count, 0);
  const pendingCounted = detail
    ? detail.lines.filter((l) => l.counted_qty !== null && l.adjusted_at === null).length
    : 0;

  return (
    <div className="space-y-4">
      {error ? <ErrorBox>{error}</ErrorBox> : null}

      {!detail ? (
        <Card>
          <h3 className="text-base font-semibold">New audit</h3>
          <p className="text-sm text-slate-500">
            Count items physically and compare with the system stock. Date defaults to today and
            remarks are optional — only the item and its physical count are required.
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Audit date</span>
              <input
                type="date"
                className={inputCls}
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Counted by</span>
              <input
                type="text"
                className={inputCls}
                value={formCountedBy}
                onChange={(e) => setFormCountedBy(e.target.value)}
                placeholder="Your name"
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Branch</span>
              <select
                className={inputCls}
                value={formBranch}
                onChange={(e) => setFormBranch(e.target.value)}
              >
                <option value="">Whole shop</option>
                {(branches ?? []).map((b) => (
                  <option key={b.value} value={b.value}>
                    {b.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Category</span>
              <select
                className={inputCls}
                value={formCategory}
                onChange={(e) => setFormCategory(e.target.value)}
              >
                <option value="all">All categories</option>
                {(categories ?? []).map((c) => (
                  <option key={c.category} value={c.category}>
                    {c.label} ({c.product_count})
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm md:col-span-2">
              <span className="mb-1 block font-medium">Remarks (optional)</span>
              <input
                type="text"
                className={inputCls}
                value={formRemarks}
                onChange={(e) => setFormRemarks(e.target.value)}
                placeholder="Optional — leave empty if not needed"
              />
            </label>
          </div>
          <div className="mt-3">
            <button className={btnCls} disabled={busy} onClick={() => void createAudit()}>
              Start audit
            </button>
          </div>
        </Card>
      ) : null}

      {!detail ? (
        <Card>
          <h3 className="text-base font-semibold">Past audits</h3>
          {audits === null ? (
            <EmptyNote>Loading audits…</EmptyNote>
          ) : audits.length === 0 ? (
            <EmptyNote>No audits yet. Start one above.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Date</th>
                    <th className={thCls}>Counted by</th>
                    <th className={thCls}>Branch</th>
                    <th className={thNumCls}>Lines</th>
                    <th className={thNumCls}>Counted</th>
                    <th className={thNumCls}>Adjusted</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls} />
                  </tr>
                </thead>
                <tbody>
                  {audits.map((a) => (
                    <tr key={a.id} className={trCls}>
                      <td className={tdCls}>{a.audit_date ?? "—"}</td>
                      <td className={tdCls}>{a.counted_by ?? "—"}</td>
                      <td className={tdCls}>{a.branch_name ?? "Whole shop"}</td>
                      <td className={tdNumCls}>{a.line_count}</td>
                      <td className={tdNumCls}>{a.counted_count}</td>
                      <td className={tdNumCls}>{a.applied_count}</td>
                      <td className={tdCls}>{a.status === "finalized" ? "Applied" : "Open"}</td>
                      <td className={tdCls}>
                        <button
                          className={btnGhostCls}
                          onClick={() => {
                            setOpenId(a.id);
                            setPage(1);
                            setQ("");
                            setCategory("all");
                          }}
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {detail ? (
        <div className="space-y-4">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <button
                  className={btnGhostCls}
                  onClick={() => {
                    setDetail(null);
                    setOpenId(null);
                    setScanNotice(null);
                    void loadAudits();
                  }}
                >
                  ← All audits
                </button>
                <h3 className="mt-1 text-base font-semibold">
                  Audit {detail.audit_date ?? ""} · {detail.counted_by ?? ""}
                </h3>
                <p className="text-sm text-slate-500">
                  {detail.branch_name ?? "Whole shop"}
                  {detail.remarks ? ` · ${detail.remarks}` : ""}
                  {" · "}
                  {detail.status === "finalized" ? "Applied" : "Open"}
                  {" · "}
                  {detail.counted_count} of {detail.line_count} counted, {detail.applied_count} adjusted
                </p>
              </div>
              {detail.status === "draft" ? (
                <div className="flex gap-2">
                  <button className={btnGhostCls} disabled={busy || pendingCounted === 0} onClick={() => void applyAll()}>
                    {confirmApplyAll ? `Confirm — apply ${pendingCounted} on this page` : "Apply all adjustments"}
                  </button>
                  <button className={btnCls} disabled={busy} onClick={() => void finalize()}>
                    {confirmFinalize ? "Confirm — apply rest and close" : "Finalize audit"}
                  </button>
                </div>
              ) : null}
            </div>
            <div className="mt-3 flex flex-wrap gap-4 text-sm">
              <span>
                Loss: <span className="font-semibold text-red-600">{fmtQty(detail.loss_qty)} items</span>
                {" · "}
                <span className="font-semibold text-red-600">{formatPaisa(detail.loss_value_paisa)}</span>
              </span>
              <span>
                Gain: <span className="font-semibold text-green-600">{fmtQty(detail.gain_qty)} items</span>
                {" · "}
                <span className="font-semibold text-green-600">{formatPaisa(detail.gain_value_paisa)}</span>
              </span>
              <span>
                Net:{" "}
                <span
                  className={
                    detail.gain_value_paisa - detail.loss_value_paisa < 0
                      ? "font-semibold text-red-600"
                      : detail.gain_value_paisa - detail.loss_value_paisa > 0
                        ? "font-semibold text-green-600"
                        : "font-semibold"
                  }
                >
                  {formatPaisa(detail.gain_value_paisa - detail.loss_value_paisa)}
                </span>
              </span>
            </div>
          </Card>

          {detail.status === "draft" ? (
            <Card>
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Scan barcode</span>
                <input
                  ref={scanRef}
                  type="text"
                  className={inputCls}
                  value={scan}
                  autoFocus
                  onChange={(e) => setScan(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void doScan();
                    }
                  }}
                  placeholder="Scan a barcode — the item opens for its physical count"
                  inputMode="text"
                  autoComplete="off"
                />
              </label>
              {scanNotice ? (
                <p className="mt-2 text-sm font-medium text-red-600">{scanNotice}</p>
              ) : (
                <p className="mt-2 text-sm text-slate-500">
                  Scan → type the physical count → Enter → scan the next item. Scanning an item
                  already in the audit opens its row again (no duplicate row).
                </p>
              )}
            </Card>
          ) : null}

          <Card>
            <div className="flex flex-wrap items-center gap-2">
              <button
                className={category === "all" ? btnCls : btnGhostCls}
                onClick={() => {
                  setCategory("all");
                  setPage(1);
                }}
              >
                All ({allCount})
              </button>
              {(categories ?? []).map((c) => (
                <button
                  key={c.category}
                  className={category === c.category ? btnCls : btnGhostCls}
                  onClick={() => {
                    setCategory(c.category);
                    setPage(1);
                  }}
                >
                  {c.label} ({c.product_count})
                </button>
              ))}
              <input
                type="search"
                className={inputCls}
                style={{ maxWidth: 260 }}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setPage(1);
                }}
                placeholder="Search item, barcode or SKU"
              />
            </div>
            <div className={`${tableWrapCls} mt-3`}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Barcode</th>
                    <th className={thCls}>Item</th>
                    <th className={thNumCls}>Cost</th>
                    <th className={thNumCls}>Current stock</th>
                    <th className={thNumCls}>Stock amount</th>
                    <th className={thNumCls}>Physical count</th>
                    <th className={thNumCls}>Variance</th>
                    <th className={thNumCls}>Variance amount</th>
                    <th className={thCls} />
                  </tr>
                </thead>
                <tbody>
                  {detail.lines.length === 0 ? (
                    <tr>
                      <td className={tdCls} colSpan={9}>
                        <EmptyNote>No items in this audit for this filter.</EmptyNote>
                      </td>
                    </tr>
                  ) : (
                    detail.lines.map((line) => (
                      <tr key={line.id} className={trCls}>
                        <td className={tdCls}>{line.barcode ?? line.sku}</td>
                        <td className={tdCls}>
                          {line.name}
                          <span className="block text-xs text-slate-500">
                            {line.sku}
                            {line.category ? ` · ${line.category}` : ""}
                          </span>
                        </td>
                        <td className={tdNumCls}>{formatPaisa(line.cost_paisa)}</td>
                        <td className={tdNumCls}>
                          {fmtQty(line.expected_qty)} {line.base_unit}
                          {line.adjusted_at ? (
                            <span className="block text-xs text-slate-500">
                              Now {fmtQty(line.live_on_hand)} {line.base_unit}
                            </span>
                          ) : null}
                        </td>
                        <td className={tdNumCls}>{formatPaisa(Math.round(line.expected_qty * line.cost_paisa))}</td>
                        <td className={tdNumCls}>
                          {line.adjusted_at ? (
                            <span>{line.counted_qty === null ? "—" : fmtQty(line.counted_qty)}</span>
                          ) : (
                            <input
                              ref={(el) => {
                                countRefs.current[line.id] = el;
                              }}
                              type="number"
                              min={0}
                              step="any"
                              className={inputCls}
                              style={{ width: 110, textAlign: "right" }}
                              value={counts[line.id] ?? ""}
                              disabled={detail.status !== "draft" || busy}
                              onChange={(e) =>
                                setCounts((prev) => ({ ...prev, [line.id]: e.target.value }))
                              }
                              onBlur={() => void saveCount(line)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void saveCount(line);
                                }
                              }}
                              aria-label={`Physical count for ${line.name}`}
                            />
                          )}
                        </td>
                        <td className={`${tdNumCls} ${varianceCls(line.variance_qty)}`}>
                          {varianceText(line.variance_qty)}
                        </td>
                        <td className={`${tdNumCls} ${varianceCls(line.variance_qty)}`}>
                          {line.value_paisa === null ? "—" : formatPaisa(line.value_paisa)}
                        </td>
                        <td className={tdCls}>
                          {line.adjusted_at ? (
                            <span className="text-xs text-slate-500">
                              Adjusted{line.adjusted_by_name ? ` by ${line.adjusted_by_name}` : ""}
                            </span>
                          ) : detail.status === "draft" ? (
                            <button
                              className={btnGhostCls}
                              disabled={busy || line.counted_qty === null}
                              onClick={() => void applyLine(line)}
                              title={
                                line.counted_qty === null
                                  ? "Count this item first"
                                  : line.variance_qty === 0
                                    ? "No variance — marks the line as checked"
                                    : "Adjust stock by the variance"
                              }
                            >
                              Adjust
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex items-center justify-between text-sm">
              <span>
                Page {detail.page} of {totalPages} · {detail.total_lines} lines
              </span>
              <span className="flex gap-2">
                <button
                  className={btnGhostCls}
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  ← Previous
                </button>
                <button
                  className={btnGhostCls}
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next →
                </button>
              </span>
            </div>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
