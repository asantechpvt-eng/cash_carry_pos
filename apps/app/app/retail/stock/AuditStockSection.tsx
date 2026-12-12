"use client";

// Audit Stock — the ONE stock-count-and-adjust flow (owner Dec 12,
// 2026): Audit Stock and Stock Counts are the same function, so
// there is one tab, one session list and one report for all of
// them. An audit is a product-level count with variance + adjust;
// a Full/Cycle count is the same session with batch-level lines.
// Both live on retail_stock_counts, distinguished only by
// count_type — the list below shows every session, and opening a
// Full/Cycle count shows its own detail (embedded here) while an
// audit opens the audit detail. Old draft counts stay openable
// and completable; nothing here ever auto-applies a variance.
//
// THE EMPTY-TAB BUG (owner Dec 12, 2026): this screen used to
// gate on res.user.role_name from GET /api/me — but /api/me
// strips role_name out of user and returns it as top-level
// `role`, so the gate saw undefined for EVERYONE (owner
// included) and showed "available to the owner and supervisor"
// to the owner himself. The gate now reads the role from
// useBranchLock, which reads the top-level `role` — the same
// pattern every other screen uses.
//
// Flow: Start a count (Audit / Full / Cycle, blind on/off,
// branch, category or location) → Enter counts (scan a barcode
// and the item opens for its physical count; blind hides system
// stock until a line is counted) → Difference list (shortage
// RED, surplus GREEN, value at cost) → Review & Adjust (tick
// which differences to apply, reason required) → Apply: stock
// quantities update (branch-wise, FEFO-aware), adjustment
// records are created, and the Audit Report shows it all. An
// applied line can be reversed — the stock goes back and the
// line returns to pending.
//
// Optional fields (owner Dec 8, 2026): audit date defaults to
// today (past allowed, future refused); counted-by defaults to
// the signed-in user; remarks are optional — an empty remarks
// never blocks save or adjust. Only the item + physical count are
// required to count, and a reason is required to adjust.

import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { karachiToday } from "../components/PremiumFilterBar";
import { useBranchLock } from "../components/useBranchLock";
import { AUDIT_ADJUSTMENT_REASONS } from "@/lib/retail-audit";
import { StockWave1Sections } from "./StockWave1Sections";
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
  count_type: string;
  blind: boolean;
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
  expected_qty: number | null;
  counted_qty: number | null;
  variance_qty: number | null;
  value_paisa: number | null;
  adjusted_at: string | null;
  adjusted_by_name: string | null;
  live_on_hand: number;
  blind_hidden: boolean;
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

interface LocationRow {
  id: string;
  name: string;
  kind: string;
}

function typeLabel(countType: string): string {
  if (countType === "cycle") return "Cycle count";
  if (countType === "full") return "Full count";
  return "Audit";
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
  const lock = useBranchLock();
  const [fullName, setFullName] = useState("");
  const [audits, setAudits] = useState<AuditSummary[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AuditDetail | null>(null);
  // A Full/Cycle count opened from the unified list — its detail
  // is the embedded count section (same component the old Stock
  // Counts tab used), not the audit detail.
  const [openCountId, setOpenCountId] = useState<string | null>(null);
  const [categories, setCategories] = useState<CategoryRow[] | null>(null);
  const [branches, setBranches] = useState<{ id: string; name: string }[] | null>(null);
  const [locations, setLocations] = useState<LocationRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Create form (date defaults today, counted-by defaults to me,
  // remarks optional — empty is fine).
  const [formType, setFormType] = useState<"audit" | "full" | "cycle">("audit");
  const [formBlind, setFormBlind] = useState(false);
  const [formDate, setFormDate] = useState(karachiToday());
  const [formCountedBy, setFormCountedBy] = useState("");
  const [formRemarks, setFormRemarks] = useState("");
  const [formBranch, setFormBranch] = useState("");
  const [formCategory, setFormCategory] = useState("all");
  const [formLocation, setFormLocation] = useState("");
  // Detail filters + scan.
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("all");
  const [page, setPage] = useState(1);
  const [scan, setScan] = useState("");
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [confirmApplyAll, setConfirmApplyAll] = useState(false);
  const [confirmFinalize, setConfirmFinalize] = useState(false);
  const [confirmReverseId, setConfirmReverseId] = useState<string | null>(null);
  // Review & Adjust: which differences to apply + why (a reason
  // is required for every apply, finalize and reversal).
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [reason, setReason] = useState("");
  const [reasonOther, setReasonOther] = useState("");
  const scanRef = useRef<HTMLInputElement>(null);
  const countRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const effectiveReason = reason === "Other" ? reasonOther.trim() : reason.trim();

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
    void apiGet<{ user: { full_name: string } | null }>("/api/me").then((res) => {
      if (!("error" in res) && res.user) {
        setFullName(res.user.full_name);
        setFormCountedBy((v) => v || res.user!.full_name);
      }
    });
    void apiGet<{ categories: CategoryRow[] }>("/api/retail/categories").then((res) => {
      if (!("error" in res)) setCategories(res.categories);
    });
    void apiGet<{ branches: { id: string; name: string }[] }>("/api/branches").then((res) => {
      if (!("error" in res)) {
        setBranches(res.branches);
      }
    });
    void apiGet<{ locations: LocationRow[] }>("/api/retail/locations").then((res) => {
      if (!("error" in res)) setLocations(res.locations ?? []);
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
    // Non-owners are bound to their own branch (branch lock);
    // the server enforces the same, this only picks the value.
    const branchId = lock.canSwitch ? formBranch || undefined : lock.boundBranchId ?? undefined;
    if (formType !== "audit") {
      const res = await apiPost<{ count: { id: string } }>("/api/retail/stock/counts", {
        locationId: formLocation || undefined,
        countType: formType,
        blind: formBlind,
      });
      setBusy(false);
      if ("error" in res) {
        setError(typeof res.error === "string" ? res.error : "Could not start the count");
        return;
      }
      void loadAudits();
      setOpenCountId(res.count.id);
      return;
    }
    const res = await apiPost<{ audit: AuditDetail }>("/api/retail/stock/audit", {
      audit_date: formDate || undefined,
      counted_by: formCountedBy.trim() || undefined,
      remarks: formRemarks.trim() || undefined,
      branch_id: branchId,
      category: formCategory === "all" ? undefined : formCategory === "" ? "__none__" : formCategory,
      blind: formBlind,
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

  const requireReason = (): string | null => {
    if (effectiveReason === "") {
      setError("Choose a reason for the adjustment first");
      return null;
    }
    return effectiveReason;
  };

  const applyLine = async (line: AuditLine) => {
    const reasonText = requireReason();
    if (reasonText === null) return;
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail; alreadyApplied?: boolean }>(
      `/api/retail/stock/audit/${openId}/apply`,
      { line_id: line.id, reason: reasonText },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not adjust the stock");
      return;
    }
    setDetail(res.audit);
  };

  const applySelected = async () => {
    const reasonText = requireReason();
    if (reasonText === null) return;
    const lineIds = (detail?.lines ?? [])
      .filter((l) => selected[l.id] && l.counted_qty !== null && l.adjusted_at === null)
      .map((l) => l.id);
    if (lineIds.length === 0) {
      setError("Tick at least one counted difference to apply");
      return;
    }
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail; applied: number }>(
      `/api/retail/stock/audit/${openId}/apply`,
      { line_ids: lineIds, reason: reasonText },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not apply the adjustments");
      return;
    }
    setSelected({});
    setDetail(res.audit);
  };

  const applyAll = async () => {
    if (!confirmApplyAll) {
      setConfirmApplyAll(true);
      return;
    }
    setConfirmApplyAll(false);
    const reasonText = requireReason();
    if (reasonText === null) return;
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail; applied: number }>(
      `/api/retail/stock/audit/${openId}/apply`,
      { all: true, reason: reasonText },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not apply the adjustments");
      return;
    }
    setSelected({});
    setDetail(res.audit);
  };

  const finalize = async () => {
    if (!confirmFinalize) {
      setConfirmFinalize(true);
      return;
    }
    setConfirmFinalize(false);
    const reasonText = requireReason();
    if (reasonText === null) return;
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail }>(
      `/api/retail/stock/audit/${openId}/finalize`,
      { reason: reasonText },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not finalize the audit");
      return;
    }
    setDetail(res.audit);
    void loadAudits();
  };

  const reverseLine = async (line: AuditLine) => {
    if (confirmReverseId !== line.id) {
      setConfirmReverseId(line.id);
      return;
    }
    setConfirmReverseId(null);
    const reasonText = requireReason();
    if (reasonText === null) return;
    setBusy(true);
    setError(null);
    const res = await apiPost<{ audit: AuditDetail; reversed?: boolean }>(
      `/api/retail/stock/audit/${openId}/reverse`,
      { line_id: line.id, reason: reasonText },
    );
    setBusy(false);
    if ("error" in res) {
      setError(typeof res.error === "string" ? res.error : "Could not reverse the adjustment");
      return;
    }
    setDetail(res.audit);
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

  // Role gate — the role comes from useBranchLock (top-level `role`
  // from /api/me). The old gate read res.user.role_name, which
  // /api/me never sends, so it hid this screen from the owner too.
  if (!lock.ready) {
    return (
      <Card title="Audit stock">
        <EmptyNote>Loading…</EmptyNote>
      </Card>
    );
  }
  if (lock.role !== "owner" && lock.role !== "supervisor") {
    return (
      <Card title="Audit stock">
        <EmptyNote>Audit stock is available to the owner and supervisor.</EmptyNote>
      </Card>
    );
  }

  // A Full/Cycle count opened from the unified list.
  if (openCountId) {
    return (
      <div className="space-y-4">
        {error ? <ErrorBox error={error} /> : null}
        <Card title="Audit stock — count">
          <div className="flex flex-wrap items-center gap-2">
            <button
              className={btnGhostCls}
              onClick={() => {
                setOpenCountId(null);
                void loadAudits();
              }}
            >
              ← All counts &amp; audits
            </button>
            <span className="text-sm text-slate-500">
              Counted by {fullName || "—"} · differences apply to stock at finalization, with the
              reason recorded — see the Audit Report afterwards.
            </span>
          </div>
        </Card>
        <StockWave1Sections
          section="counts"
          products={[]}
          onStockChanged={() => void loadAudits()}
          initialCountId={openCountId}
          embeddedCount
          onCountExit={() => {
            setOpenCountId(null);
            void loadAudits();
          }}
        />
      </div>
    );
  }

  const totalPages = detail ? Math.max(1, Math.ceil(detail.total_lines / detail.page_size)) : 1;
  const allCount = (categories ?? []).reduce((s, c) => s + c.product_count, 0);
  const pendingCounted = detail
    ? detail.lines.filter((l) => l.counted_qty !== null && l.adjusted_at === null).length
    : 0;
  const selectedCount = detail
    ? detail.lines.filter((l) => selected[l.id] && l.counted_qty !== null && l.adjusted_at === null).length
    : 0;
  const selectableOnPage = detail
    ? detail.lines.filter((l) => l.counted_qty !== null && l.adjusted_at === null)
    : [];
  const allSelected =
    selectableOnPage.length > 0 && selectableOnPage.every((l) => selected[l.id]);

  return (
    <div className="space-y-4">
      {error ? <ErrorBox error={error} /> : null}

      {!detail ? (
        <Card title="Start a count">
          <p className="text-sm text-slate-500">
            Count items physically and compare with the system stock, then adjust the differences.
            Audits count by product; Full and Cycle counts count by batch. Date defaults to today and
            remarks are optional — only the item and its physical count are required.
          </p>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Count type</span>
              <select
                className={inputCls}
                value={formType}
                onChange={(e) => setFormType(e.target.value as "audit" | "full" | "cycle")}
              >
                <option value="audit">Audit — by product, adjust line by line</option>
                <option value="full">Full count — every item, by batch</option>
                <option value="cycle">Cycle count — by batch</option>
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Blind count</span>
              <select
                className={inputCls}
                value={formBlind ? "yes" : "no"}
                onChange={(e) => setFormBlind(e.target.value === "yes")}
              >
                <option value="no">No — show system stock while counting</option>
                <option value="yes">Yes — hide system stock until counted</option>
              </select>
            </label>
            {formType === "audit" ? (
              <>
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
              </>
            ) : null}
            {lock.canSwitch ? (
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Branch</span>
                <select
                  className={inputCls}
                  value={formBranch}
                  onChange={(e) => setFormBranch(e.target.value)}
                >
                  <option value="">Whole shop</option>
                  {(branches ?? []).map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="text-sm text-slate-500">
                Branch: {lock.boundBranchName ?? "your branch"} (only the owner switches branches).
              </p>
            )}
            {formType === "audit" ? (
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
            ) : (
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Location</span>
                <select
                  className={inputCls}
                  value={formLocation}
                  onChange={(e) => setFormLocation(e.target.value)}
                >
                  <option value="">All locations</option>
                  {(locations ?? []).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.kind})
                    </option>
                  ))}
                </select>
              </label>
            )}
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
              {formType === "audit" ? "Start audit" : "Start count"}
            </button>
          </div>
        </Card>
      ) : null}

      {!detail ? (
        <Card title="Counts & audits">
          {audits === null ? (
            <EmptyNote>Loading counts &amp; audits…</EmptyNote>
          ) : audits.length === 0 ? (
            <EmptyNote>No counts or audits yet. Start one above.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Date</th>
                    <th className={thCls}>Type</th>
                    <th className={thCls}>Counted by</th>
                    <th className={thCls}>Branch</th>
                    <th className={thCls}>Blind</th>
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
                      <td className={tdCls}>{typeLabel(a.count_type)}</td>
                      <td className={tdCls}>{a.counted_by ?? "—"}</td>
                      <td className={tdCls}>{a.branch_name ?? "Whole shop"}</td>
                      <td className={tdCls}>{a.blind ? "Yes" : "No"}</td>
                      <td className={tdNumCls}>{a.line_count}</td>
                      <td className={tdNumCls}>{a.counted_count}</td>
                      <td className={tdNumCls}>{a.applied_count}</td>
                      <td className={tdCls}>{a.status === "finalized" ? "Applied" : "Open"}</td>
                      <td className={tdCls}>
                        <button
                          className={btnGhostCls}
                          onClick={() => {
                            if (a.count_type === "audit") {
                              setOpenId(a.id);
                              setPage(1);
                              setQ("");
                              setCategory("all");
                            } else {
                              setOpenCountId(a.id);
                            }
                          }}
                        >
                          {a.status === "finalized" ? "View" : "Open"}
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
          <Card title={`Audit ${detail.audit_date ?? ""} · ${detail.counted_by ?? ""}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <button
                  className={btnGhostCls}
                  onClick={() => {
                    setDetail(null);
                    setOpenId(null);
                    setScanNotice(null);
                    setSelected({});
                    void loadAudits();
                  }}
                >
                  ← All counts &amp; audits
                </button>
                <p className="text-sm text-slate-500">
                  {detail.branch_name ?? "Whole shop"}
                  {detail.blind ? " · Blind count" : ""}
                  {detail.remarks ? ` · ${detail.remarks}` : ""}
                  {" · "}
                  {detail.status === "finalized" ? "Applied" : "Open"}
                  {" · "}
                  {detail.counted_count} of {detail.line_count} counted, {detail.applied_count} adjusted
                </p>
              </div>
              {detail.status === "draft" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-sm">
                    <span className="mb-1 block font-medium">Reason for adjustment (required)</span>
                    <select
                      className={inputCls}
                      style={{ minWidth: 180 }}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    >
                      <option value="">Choose a reason…</option>
                      {AUDIT_ADJUSTMENT_REASONS.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>
                  {reason === "Other" ? (
                    <label className="text-sm">
                      <span className="mb-1 block font-medium">Reason (write it)</span>
                      <input
                        type="text"
                        className={inputCls}
                        value={reasonOther}
                        onChange={(e) => setReasonOther(e.target.value)}
                        placeholder="Write the reason"
                      />
                    </label>
                  ) : null}
                  <button
                    className={btnGhostCls}
                    disabled={busy || selectedCount === 0}
                    onClick={() => void applySelected()}
                  >
                    Apply selected ({selectedCount})
                  </button>
                  <button className={btnGhostCls} disabled={busy || pendingCounted === 0} onClick={() => void applyAll()}>
                    {confirmApplyAll ? `Confirm — apply ${pendingCounted} on this page` : "Apply all adjustments"}
                  </button>
                  <button className={btnCls} disabled={busy} onClick={() => void finalize()}>
                    {confirmFinalize ? "Confirm — apply rest and close" : "Finalize audit"}
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-sm">
                    <span className="mb-1 block font-medium">Reason for a reversal (required)</span>
                    <select
                      className={inputCls}
                      style={{ minWidth: 180 }}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    >
                      <option value="">Choose a reason…</option>
                      {AUDIT_ADJUSTMENT_REASONS.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>
                  {reason === "Other" ? (
                    <label className="text-sm">
                      <span className="mb-1 block font-medium">Reason (write it)</span>
                      <input
                        type="text"
                        className={inputCls}
                        value={reasonOther}
                        onChange={(e) => setReasonOther(e.target.value)}
                        placeholder="Write the reason"
                      />
                    </label>
                  ) : null}
                </div>
              )}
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
            {detail.blind && detail.status === "draft" ? (
              <p className="mt-2 text-sm text-slate-500">
                Blind count — system stock stays hidden until each item is counted.
              </p>
            ) : null}
          </Card>

          {detail.status === "draft" ? (
            <Card title="Scan barcode">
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

          <Card title="Audit items">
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
                    {detail.status === "draft" ? (
                      <th className={thCls}>
                        <input
                          type="checkbox"
                          checked={allSelected}
                          disabled={selectableOnPage.length === 0}
                          onChange={(e) => {
                            const next = { ...selected };
                            for (const l of selectableOnPage) next[l.id] = e.target.checked;
                            setSelected(next);
                          }}
                          aria-label="Select all counted differences on this page"
                        />
                      </th>
                    ) : null}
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
                      <td className={tdCls} colSpan={detail.status === "draft" ? 10 : 9}>
                        <EmptyNote>No items in this audit for this filter.</EmptyNote>
                      </td>
                    </tr>
                  ) : (
                    detail.lines.map((line) => (
                      <tr key={line.id} className={trCls}>
                        {detail.status === "draft" ? (
                          <td className={tdCls}>
                            <input
                              type="checkbox"
                              checked={Boolean(selected[line.id])}
                              disabled={line.counted_qty === null || line.adjusted_at !== null}
                              onChange={(e) =>
                                setSelected((prev) => ({ ...prev, [line.id]: e.target.checked }))
                              }
                              aria-label={`Select ${line.name} to apply`}
                            />
                          </td>
                        ) : null}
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
                          {line.blind_hidden ? (
                            "—"
                          ) : (
                            <>
                              {fmtQty(line.expected_qty ?? 0)} {line.base_unit}
                              {line.adjusted_at ? (
                                <span className="block text-xs text-slate-500">
                                  Now {fmtQty(line.live_on_hand)} {line.base_unit}
                                </span>
                              ) : null}
                            </>
                          )}
                        </td>
                        <td className={tdNumCls}>
                          {line.blind_hidden ? "—" : formatPaisa(Math.round((line.expected_qty ?? 0) * line.cost_paisa))}
                        </td>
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
                        <td className={`${tdNumCls} ${line.blind_hidden ? "" : varianceCls(line.variance_qty)}`}>
                          {line.blind_hidden ? "—" : varianceText(line.variance_qty)}
                        </td>
                        <td className={`${tdNumCls} ${line.blind_hidden ? "" : varianceCls(line.variance_qty)}`}>
                          {line.blind_hidden ? (
                            "—"
                          ) : line.value_paisa === null ? (
                            "—"
                          ) : (
                            formatPaisa(line.value_paisa)
                          )}
                        </td>
                        <td className={tdCls}>
                          {line.adjusted_at ? (
                            <span className="text-xs text-slate-500">
                              Adjusted{line.adjusted_by_name ? ` by ${line.adjusted_by_name}` : ""}
                              <button
                                className={btnGhostCls}
                                style={{ marginLeft: 8 }}
                                disabled={busy}
                                onClick={() => void reverseLine(line)}
                              >
                                {confirmReverseId === line.id ? "Confirm reverse" : "Reverse"}
                              </button>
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
