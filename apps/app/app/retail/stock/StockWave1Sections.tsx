"use client";

// Stock screen Wave 1 sections (057/059) — stock counts with entry
// and finalization, the standalone Adjust Stock action plus the
// adjustment ledger, and purchase returns (RTV). Rendered inside
// StockApp below the product stock table. All writes go through the
// retail APIs; every figure shown comes from those responses.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
} from "@/lib/retail-branch-selection";
import {
  addReturnScan,
  returnLineOverStock,
  returnLineStockCap,
  trimQty,
  type ReturnScanLine,
  type ReturnScanProduct,
} from "@/lib/retail-purchase-return-scan";
import { formatPaisa, rupeesToPaisa } from "@/lib/money";
import {
  filterPurchaseReturns,
  filterStockAdjustments,
} from "@/lib/retail-list-search";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  Pill,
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

export interface Wave1Product {
  product_id: string;
  name: string;
  sku: string;
  base_unit: string;
  batches: { id: string; batch_no: string; qty_on_hand: string | number; bin_code?: string | null }[];
}

async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? "The request could not be completed.");
  return data;
}

// ---------------------------------------------------------------------
// Bin code editor (058) — one batch row's shelf/rack code.
// ---------------------------------------------------------------------

export function BinEditor({
  batchId,
  binCode,
  onSaved,
}: {
  batchId: string;
  binCode: string | null;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(binCode ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setValue(binCode ?? ""); }, [binCode]);
  async function save() {
    setBusy(true);
    setErr(null);
    try {
      await apiPatch("/api/retail/stock/batches", { batchId, binCode: value.trim() });
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="w-24 rounded-lg border border-line bg-inset px-2 py-1 text-xs text-ink"
        placeholder="Bin"
        aria-label="Bin code"
      />
      <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void save()}>
        {busy ? "…" : "Save"}
      </button>
      {err && (
        <span className="inline-flex items-center gap-1 text-xs text-red-300">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------
// Stock counts (057)
// ---------------------------------------------------------------------

interface CountRow {
  id: string;
  count_type: string;
  blind: boolean;
  status: string;
  line_count: number;
  created_at: string;
}
interface CountLine {
  id: string;
  product_name: string;
  product_sku: string;
  base_unit: string;
  batch_no: string | null;
  expected_qty: number | null;
  counted_qty: number | null;
  variance_qty: number | null;
}
interface CountDetail extends CountRow {
  lines: CountLine[];
}
interface LocationRow { id: string; name: string; kind: string }

function CountsSection({
  onStockChanged,
  // Embedded mode (owner Dec 12, 2026 — one count-and-adjust flow):
  // Audit Stock renders this section for a Full/Cycle count it
  // opened from the unified list. initialCountId opens that count
  // at once; the list + start form stay in Audit Stock, so an
  // embedded section never shows them — "← All counts" returns to
  // the Audit Stock list via onExit (after finalize too).
  initialCountId = null,
  embedded = false,
  onExit,
}: {
  onStockChanged: () => void;
  initialCountId?: string | null;
  embedded?: boolean;
  onExit?: () => void;
}) {
  const [counts, setCounts] = useState<CountRow[]>([]);
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [detail, setDetail] = useState<CountDetail | null>(null);
  const [entry, setEntry] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locId, setLocId] = useState("");
  const [countType, setCountType] = useState("full");
  const [entryQuery, setEntryQuery] = useState("");
  // Phone-first counting mode (Wave 2 g6): one product at a time,
  // a large counted-qty input, Next/Previous, and a scan/search jump.
  const [countingMode, setCountingMode] = useState(false);
  const [countIdx, setCountIdx] = useState(0);
  const [jumpQuery, setJumpQuery] = useState("");
  // Count variance approval (165, Phase 2): when the largest line
  // difference is worth more than the owner's limit, finalizing
  // needs a supervisor PIN. The 409 response carries the figures;
  // the PIN retry goes through the same endpoint.
  const [approvalNeeded, setApprovalNeeded] = useState<{
    maxVariancePaisa: number;
    thresholdPaisa: number;
  } | null>(null);
  const [approvalPin, setApprovalPin] = useState("");
  const [approvalErr, setApprovalErr] = useState<string | null>(null);

  const loadCounts = useCallback(async () => {
    try {
      const res = await apiGet<{ counts: CountRow[] }>("/api/retail/stock/counts");
      setCounts(res.counts ?? []);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  // Header refresh button: re-fetch the counts in place.
  useRetailRefresh(() => loadCounts());

  useEffect(() => {
    void loadCounts();
    apiGet<{ locations: LocationRow[] }>("/api/retail/locations")
      .then((r) => setLocations(r.locations ?? []))
      .catch(() => {});
  }, [loadCounts]);

  // Embedded mode: open the count Audit Stock asked for.
  useEffect(() => {
    if (embedded && initialCountId) void openCount(initialCountId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, initialCountId]);

  async function openCount(id: string) {
    setErr(null);
    try {
      const res = await apiGet<{ count: CountDetail }>(`/api/retail/stock/counts/${id}`);
      setDetail(res.count);
      setEntry(Object.fromEntries(res.count.lines.map((l) => [l.id, l.counted_qty === null ? "" : String(l.counted_qty)])));
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function create() {
    setBusy(true);
    setErr(null);
    try {
      const res = await apiPost<{ count: CountDetail }>("/api/retail/stock/counts", {
        locationId: locId || undefined,
        countType,
      });
      await loadCounts();
      setDetail(res.count);
      setEntry(Object.fromEntries(res.count.lines.map((l) => [l.id, ""])));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveEntry() {
    if (!detail) return;
    setBusy(true);
    setErr(null);
    try {
      const lines = detail.lines
        .filter((l) => (entry[l.id] ?? "") !== "")
        .map((l) => ({ lineId: l.id, countedQty: Number(entry[l.id]) }));
      if (lines.length === 0) {
        setErr("Enter a counted quantity for at least one line first.");
        return;
      }
      const res = await apiPatch<{ count: CountDetail }>(`/api/retail/stock/counts/${detail.id}`, { lines });
      setDetail(res.count);
      setEntry(Object.fromEntries(res.count.lines.map((l) => [l.id, l.counted_qty === null ? "" : String(l.counted_qty)])));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function finalize(approvalPin?: string) {
    if (!detail) return;
    if (!approvalPin && !confirm("Finalize this count? Variances will be applied to stock and recorded in the adjustment ledger.")) return;
    setBusy(true);
    setErr(null);
    setApprovalErr(null);
    try {
      // Raw fetch, not apiPost: the 409 approval response carries
      // the variance figures the PIN prompt shows, and apiPost
      // throws away everything but the error message.
      const res = await fetch(`/api/retail/stock/counts/${detail.id}/finalize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(approvalPin ? { approvalPin } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        approvalRequired?: boolean;
        maxVariancePaisa?: number;
        thresholdPaisa?: number;
      };
      if (res.status === 409 && data.approvalRequired) {
        setApprovalNeeded({
          maxVariancePaisa: data.maxVariancePaisa ?? 0,
          thresholdPaisa: data.thresholdPaisa ?? 0,
        });
        return;
      }
      if (!res.ok) throw new Error(data.error ?? "The count could not be finalized.");
      setApprovalNeeded(null);
      setApprovalPin("");
      setDetail(null);
      await loadCounts();
      onStockChanged();
      // Embedded mode: a finalized count is done — back to the
      // Audit Stock list (its own list shows the finalized row).
      if (embedded) onExit?.();
    } catch (e) {
      if (approvalPin) setApprovalErr((e as Error).message);
      else setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const visibleLines = useMemo(() => {
    if (!detail) return [];
    const q = entryQuery.trim().toLowerCase();
    if (!q) return detail.lines;
    return detail.lines.filter((l) => l.product_name.toLowerCase().includes(q) || l.product_sku.toLowerCase().includes(q));
  }, [detail, entryQuery]);

  return (
    <Card title={embedded ? "Count lines" : "Stock Counts"}>
      {err && (
        <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {!detail ? (
        embedded ? (
          <EmptyNote>Loading count…</EmptyNote>
        ) : (
        <>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              Location
              <select className={inputCls} value={locId} onChange={(e) => setLocId(e.target.value)}>
                <option value="">All locations</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name} ({l.kind})</option>
                ))}
              </select>
            </label>
            <label className="text-sm text-muted">
              Count type
              <select className={inputCls} value={countType} onChange={(e) => setCountType(e.target.value)}>
                <option value="full">Full count</option>
                <option value="cycle">Cycle count</option>
              </select>
            </label>
            <button type="button" className={btnCls} disabled={busy} onClick={() => void create()}>
              {busy ? "Starting…" : "Start count"}
            </button>
          </div>
          {counts.length === 0 ? (
            <EmptyNote>No stock counts yet. Start a count to record counted quantities against the expected stock.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Started</th>
                    <th className={thCls}>Type</th>
                    <th className={thCls}>Blind</th>
                    <th className={thCls}>Status</th>
                    <th className={thNumCls}>Lines</th>
                    <th className={thCls}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {counts.map((c) => (
                    <tr key={c.id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>{new Date(c.created_at).toLocaleString("en-PK")}</td>
                      <td className={tdCls}>{c.count_type === "cycle" ? "Cycle" : "Full"}</td>
                      <td className={tdCls}>{c.blind ? "Yes" : "No"}</td>
                      <td className={tdCls}><Pill tone={c.status === "finalized" ? "green" : "amber"}>{c.status === "finalized" ? "Finalized" : "Draft"}</Pill></td>
                      <td className={tdNumCls}>{c.line_count}</td>
                      <td className={tdCls}>
                        <button type="button" className={btnGhostCls} onClick={() => void openCount(c.id)}>
                          {c.status === "finalized" ? "View" : "Enter counts"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
        )
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={btnGhostCls}
              onClick={() => {
                // Embedded mode: back to the Audit Stock list.
                if (embedded) onExit?.();
                else setDetail(null);
              }}
            >
              {embedded ? "← All counts & audits" : "← All counts"}
            </button>
            <Pill tone={detail.status === "finalized" ? "green" : "amber"}>{detail.status === "finalized" ? "Finalized" : "Draft"}</Pill>
            {detail.blind && detail.status !== "finalized" && (
              <span className="text-xs text-muted">Blind count — expected quantities are hidden until finalization.</span>
            )}
            {detail.status !== "finalized" && (
              <button
                type="button"
                className={countingMode ? btnCls : btnGhostCls}
                aria-pressed={countingMode}
                onClick={() => setCountingMode((v) => !v)}
              >
                {countingMode ? "List Mode" : "Counting Mode"}
              </button>
            )}
            <input className={`${inputCls} ml-auto max-w-xs`} placeholder="Search lines by product or SKU" value={entryQuery} onChange={(e) => setEntryQuery(e.target.value)} aria-label="Search count lines" />
          </div>
          {countingMode && detail.status !== "finalized" ? (
            <CountingModePanel
              lines={detail.lines}
              entry={entry}
              setEntry={setEntry}
              idx={countIdx}
              setIdx={setCountIdx}
              jumpQuery={jumpQuery}
              setJumpQuery={setJumpQuery}
            />
          ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Product</th>
                  <th className={thCls}>Batch</th>
                  <th className={thNumCls}>Expected</th>
                  <th className={thNumCls}>Counted</th>
                  <th className={thNumCls}>Variance</th>
                </tr>
              </thead>
              <tbody>
                {visibleLines.map((l) => (
                  <tr key={l.id} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}><span className="font-medium text-ink">{l.product_name}</span> <span className="text-xs text-faint">{l.product_sku}</span></td>
                    <td className={tdCls}>{l.batch_no ?? "Pooled"}</td>
                    <td className={tdNumCls}>{l.expected_qty === null ? "—" : `${l.expected_qty} ${l.base_unit}`}</td>
                    <td className={tdNumCls}>
                      {detail.status === "finalized" ? (
                        l.counted_qty ?? "—"
                      ) : (
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={entry[l.id] ?? ""}
                          onChange={(e) => setEntry((cur) => ({ ...cur, [l.id]: e.target.value }))}
                          className="w-28 rounded-lg border border-line bg-inset px-2 py-1.5 text-right text-ink"
                          aria-label={`Counted quantity for ${l.product_name}`}
                        />
                      )}
                    </td>
                    <td className={tdNumCls}>{l.variance_qty === null || l.variance_qty === undefined ? "—" : l.variance_qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          )}
          {detail.status !== "finalized" && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className={btnGhostCls} disabled={busy} onClick={() => void saveEntry()}>Save counted quantities</button>
              <button type="button" className={btnCls} disabled={busy} onClick={() => void finalize()}>Finalize count</button>
            </div>
          )}
          {approvalNeeded && detail.status !== "finalized" && (
            <div className="mt-4 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-4 py-3">
              <p className="text-sm font-semibold text-amber-200">Supervisor approval needed</p>
              <p className="mt-1 text-sm text-ink2">
                The largest difference in this count is worth {formatPaisa(approvalNeeded.maxVariancePaisa)} —
                more than the {formatPaisa(approvalNeeded.thresholdPaisa)} approval limit set for this
                shop. A supervisor PIN is required before the variances can be applied.
              </p>
              <form onKeyDown={handleEnterToNextField}
                className="mt-3 flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!/^\d{4,6}$/.test(approvalPin)) {
                    setApprovalErr("Enter a 4–6 digit supervisor PIN.");
                    return;
                  }
                  void finalize(approvalPin);
                }}
              >
                <label className="text-sm text-muted">
                  Supervisor PIN
                  <input
                    className={inputCls}
                    type="password"
                    inputMode="numeric"
                    autoComplete="off"
                    value={approvalPin}
                    onChange={(e) => setApprovalPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="4–6 digit PIN"
                  />
                </label>
                <button type="submit" className={btnCls} disabled={busy}>
                  {busy ? "Finalizing…" : "Approve & finalize"}
                </button>
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={busy}
                  onClick={() => {
                    setApprovalNeeded(null);
                    setApprovalPin("");
                    setApprovalErr(null);
                  }}
                >
                  Cancel
                </button>
              </form>
              {approvalErr && (
                <p className="mt-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
                  <span className="min-w-0 flex-1">{approvalErr}</span>
                  <button type="button" onClick={() => setApprovalErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
                </p>
              )}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------
// Counting mode (Wave 2 g6) — phone-first, one product at a time.
// Works on the same entry state as the list view; blind counts stay
// blind because a blind draft's lines carry no expected quantity.
// ---------------------------------------------------------------------

function CountingModePanel({
  lines,
  entry,
  setEntry,
  idx,
  setIdx,
  jumpQuery,
  setJumpQuery,
}: {
  lines: CountLine[];
  entry: Record<string, string>;
  setEntry: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  idx: number;
  setIdx: (n: number) => void;
  jumpQuery: string;
  setJumpQuery: (v: string) => void;
}) {
  if (lines.length === 0) return <EmptyNote>This count has no lines.</EmptyNote>;
  const safeIdx = Math.min(Math.max(idx, 0), lines.length - 1);
  const line = lines[safeIdx];
  const countedCount = lines.filter((l) => (entry[l.id] ?? "") !== "").length;

  function jump() {
    const q = jumpQuery.trim().toLowerCase();
    if (!q) return;
    const found = lines.findIndex(
      (l) => l.product_name.toLowerCase().includes(q) || l.product_sku.toLowerCase().includes(q),
    );
    if (found >= 0) setIdx(found);
  }

  return (
    <div className="rounded-2xl border border-line bg-inset/40 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className={`${inputCls} max-w-xs flex-1`}
          placeholder="Scan or search to jump to a product"
          value={jumpQuery}
          onChange={(e) => setJumpQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              jump();
            }
          }}
          aria-label="Scan or search to jump to a count line"
        />
        <button type="button" className={btnGhostCls} onClick={jump}>Go to Match</button>
        <span className="ml-auto text-sm text-muted">
          Line {safeIdx + 1} of {lines.length} · {countedCount} counted
        </span>
      </div>
      <div className="mt-5 text-center">
        <p className="text-xl font-bold text-ink">{line.product_name}</p>
        <p className="mt-1 text-sm text-muted">
          {line.product_sku}
          {line.batch_no ? ` · Batch ${line.batch_no}` : " · Pooled"}
          {line.expected_qty !== null && line.expected_qty !== undefined
            ? ` · Expected ${line.expected_qty} ${line.base_unit}`
            : ""}
        </p>
        <label className="mt-4 block text-sm text-muted">
          Counted quantity ({line.base_unit})
          <input
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            value={entry[line.id] ?? ""}
            onChange={(e) => setEntry((cur) => ({ ...cur, [line.id]: e.target.value }))}
            className="mx-auto mt-2 block w-full max-w-xs rounded-2xl border border-line bg-panel px-4 py-4 text-center text-3xl font-bold text-ink"
            aria-label={`Counted quantity for ${line.product_name}`}
            autoFocus
          />
        </label>
      </div>
      <div className="mt-5 flex items-center justify-between gap-3">
        <button
          type="button"
          className={btnGhostCls}
          disabled={safeIdx <= 0}
          onClick={() => setIdx(safeIdx - 1)}
        >
          ← Previous
        </button>
        <button
          type="button"
          className={btnCls}
          disabled={safeIdx >= lines.length - 1}
          onClick={() => setIdx(safeIdx + 1)}
        >
          Next →
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------
// Adjust stock + ledger (057)
// ---------------------------------------------------------------------

interface AdjustmentRow {
  id: string;
  product_name: string;
  product_sku: string;
  base_unit: string;
  batch_no: string | null;
  qty_delta: number;
  reason_code: string;
  note: string | null;
  created_at: string;
}

const REASONS = [
  ["damage", "Damage"],
  ["expiry", "Expiry"],
  ["theft", "Theft"],
  ["correction", "Correction"],
  ["other", "Other"],
] as const;

function adjustmentReasonLabel(reasonCode: string): string {
  return (
    REASONS.find(([v]) => v === reasonCode)?.[1] ??
    (reasonCode === "count_variance" ? "Count variance" : reasonCode)
  );
}

function AdjustmentsSection({ products, onStockChanged }: { products: Wave1Product[]; onStockChanged: () => void }) {
  const [rows, setRows] = useState<AdjustmentRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [productId, setProductId] = useState("");
  const [batchId, setBatchId] = useState("");
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("correction");
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const visible = useMemo(
    () =>
      filterStockAdjustments(
        rows.map((r) => ({
          ...r,
          reason_label: adjustmentReasonLabel(r.reason_code),
        })),
        query,
      ),
    [rows, query],
  );

  const load = useCallback(async () => {
    try {
      const res = await apiGet<{ adjustments: AdjustmentRow[] }>("/api/retail/stock/adjustments");
      setRows(res.adjustments ?? []);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  const product = products.find((p) => p.product_id === productId);

  async function submit() {
    setErr(null);
    setNotice(null);
    const qtyDelta = Number(delta);
    if (!productId) { setErr("Choose a product first."); return; }
    if (!Number.isFinite(qtyDelta) || qtyDelta === 0) { setErr("Quantity change must be a non-zero number (use a negative value to remove stock)."); return; }
    setBusy(true);
    try {
      await apiPost("/api/retail/stock/adjustments", {
        productId,
        batchId: batchId || undefined,
        qtyDelta,
        reasonCode: reason,
        note: note.trim() || undefined,
      });
      setNotice("Stock adjustment recorded.");
      setDelta("");
      setNote("");
      await load();
      onStockChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const adjPaging = usePagedRows(visible);
  return (
    <Card title="Stock Adjustments">
      {err && (
        <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {notice && (
        <p className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <div className="mb-5 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <label className="text-sm text-muted">
          Product
          <select className={inputCls} value={productId} onChange={(e) => { setProductId(e.target.value); setBatchId(""); }}>
            <option value="">Select a product…</option>
            {products.map((p) => (
              <option key={p.product_id} value={p.product_id}>{p.name} ({p.sku})</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Batch (optional)
          <select className={inputCls} value={batchId} onChange={(e) => setBatchId(e.target.value)}>
            <option value="">Pooled (across batches)</option>
            {(product?.batches ?? []).map((b) => (
              <option key={b.id} value={b.id}>Batch {b.batch_no} — {String(b.qty_on_hand)} on hand</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Quantity change (base units)
          <input className={inputCls} type="number" step="any" value={delta} onChange={(e) => setDelta(e.target.value)} placeholder="-2 or 5" />
        </label>
        <label className="text-sm text-muted">
          Reason
          <select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Note (optional)
          <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What happened" />
        </label>
        <div className="flex items-end">
          <button type="button" className={btnCls} disabled={busy} onClick={() => void submit()}>
            {busy ? "Recording…" : "Adjust Stock"}
          </button>
        </div>
      </div>
      {rows.length === 0 ? (
        <EmptyNote>No adjustments recorded yet. Count variances and manual adjustments will appear here.</EmptyNote>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              Search
              <input
                type="text"
                className={inputCls}
                value={query}
                placeholder="Search by product, SKU, reason or note"
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search stock adjustments"
              />
            </label>
            <span className="text-xs text-muted">
              {visible.length} of {rows.length} adjustments shown
            </span>
          </div>
          {visible.length === 0 ? (
            <EmptyNote>No adjustments match this search.</EmptyNote>
          ) : (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Date</th>
                <th className={thCls}>Product</th>
                <th className={thCls}>Batch</th>
                <th className={thNumCls}>Change</th>
                <th className={thCls}>Reason</th>
                <th className={thCls}>Note</th>
              </tr>
            </thead>
            <tbody>
              {adjPaging.paged.map((r) => (
                <tr key={r.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{new Date(r.created_at).toLocaleString("en-PK")}</td>
                  <td className={tdCls}>{r.product_name} <span className="text-xs text-faint">{r.product_sku}</span></td>
                  <td className={tdCls}>{r.batch_no ?? "—"}</td>
                  <td className={tdNumCls}>{r.qty_delta > 0 ? `+${r.qty_delta}` : r.qty_delta} {r.base_unit}</td>
                  <td className={tdCls}>{REASONS.find(([v]) => v === r.reason_code)?.[1] ?? (r.reason_code === "count_variance" ? "Count variance" : r.reason_code)}</td>
                  <td className={tdCls}>{r.note ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        {adjPaging.pager}
        </div>
          )}
        </>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------
// Purchase returns (059)
// ---------------------------------------------------------------------

interface ReturnRow {
  id: string;
  branch_id?: string | null;
  return_no: string;
  supplier_name: string;
  status: string;
  total_claim_paisa: number;
  line_count: number;
  created_at: string;
  /** (211) Why it went back + the GRN it came from. */
  reason: string | null;
  grn_no: string | null;
}

interface ReturnDetailLine {
  product_id?: string;
  batch_id?: string | null;
  product_name: string;
  product_sku: string;
  base_unit: string;
  batch_no: string | null;
  qty: number;
  cost_paisa: number;
  claim_paisa: number;
}
interface ReturnDetail {
  id: string;
  return_no: string;
  supplier_id?: string | null;
  branch_id?: string | null;
  supplier_name: string;
  status: string;
  total_claim_paisa: number;
  reason: string | null;
  grn_no: string | null;
  sent_at: string | null;
  created_at: string;
  items: ReturnDetailLine[];
}

// (211) Print isolation for the return slip — same pattern as the
// GRN printout (LabelsApp): the scoped style removes everything
// else only when printing.
const RTV_PRINT_CSS = `
@media print {
  @page { size: A4 portrait; margin: 10mm; }
  body:has(.retail-rtv-print) *:not(:has(.retail-rtv-print)):not(.retail-rtv-print):not(.retail-rtv-print *) {
    display: none !important;
  }
  body:has(.retail-rtv-print) *:has(.retail-rtv-print) {
    position: static !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
    margin: 0 !important;
    padding: 0 !important;
    transform: none !important;
    overflow: visible !important;
    background: transparent !important;
    box-shadow: none !important;
  }
  .retail-rtv-print { display: block !important; color: #000 !important; background: #fff !important; }
  .retail-rtv-print table { width: 100%; border-collapse: collapse; font-size: 12px; }
  .retail-rtv-print th, .retail-rtv-print td { border: 1px solid #999; padding: 4px 6px; text-align: left; }
  .retail-rtv-print th.num, .retail-rtv-print td.num { text-align: right; }
}
@media screen {
  .retail-rtv-print { background: #fff; color: #111; border-radius: 12px; padding: 20px; }
  .retail-rtv-print table { width: 100%; border-collapse: collapse; font-size: 13px; }
  .retail-rtv-print th, .retail-rtv-print td { border: 1px solid #ddd; padding: 5px 8px; text-align: left; }
  .retail-rtv-print th.num, .retail-rtv-print td.num { text-align: right; }
}
`;

// (211) Purchase Returns tab — exported so the Stock page can
// render it as its own tab (owner Dec 7: "purchase return ki tab
// bnao"). The form + the list of earlier returns live here.
export function ReturnsSection({ products: _products, onStockChanged, initialProductId = null, initialBatchId = null }: { products: Wave1Product[]; onStockChanged: () => void; initialProductId?: string | null; initialBatchId?: string | null }) {
  const [rows, setRows] = useState<ReturnRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [supplier, setSupplier] = useState("");
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [reason, setReason] = useState("");
  // (Dec 13, 2026 scan return) Multi-item scan lines.
  const [lines, setLines] = useState<ReturnScanLine[]>([]);
  const [scan, setScan] = useState("");
  const [scanBusy, setScanBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<ReturnScanProduct[]>([]);
  const [branchId, setBranchId] = useState<string | null>(null);
  const [branchAll, setBranchAll] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const scanRef = useRef<HTMLInputElement | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<ReturnDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const visible = useMemo(() => filterPurchaseReturns(rows, query), [rows, query]);
  const totalClaim = lines.reduce((sum, l) => sum + Math.round(l.qty * l.cost_paisa), 0);
  const totalQty = lines.reduce((sum, l) => sum + l.qty, 0);
  const anyOverStock = lines.some((l) => returnLineOverStock(l));

  const load = useCallback(async () => {
    try {
      const res = await apiGet<{ purchaseReturns: ReturnRow[] }>("/api/retail/purchase-returns");
      setRows(res.purchaseReturns ?? []);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    void (async () => {
      try {
        const res = await apiGet<{ suppliers: { id: string; name: string }[] }>("/api/retail/suppliers");
        setSuppliers(res.suppliers ?? []);
      } catch {
        // Supplier list is a helper — free text still works.
      }
    })();
  }, []);
  // Branch selection (header switcher): scan stock is that
  // branch's stock. "All branches" cannot return stock.
  useEffect(() => {
    const apply = (value: string | null) => {
      setBranchAll(value === "all");
      setBranchId(value && value !== "all" ? value : null);
    };
    apply(readStoredRetailBranch());
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") apply(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  useEffect(() => { scanRef.current?.focus(); }, []);
  useRetailRefresh(() => load());

  const lookup = useCallback(
    async (params: Record<string, string>) => {
      const qs = new URLSearchParams(params);
      if (branchId) qs.set("branch", branchId);
      const res = await apiGet<{ branch_id: string | null; products: ReturnScanProduct[] }>(
        `/api/retail/purchase-returns/lookup?${qs.toString()}`,
      );
      if (res.branch_id && !branchId) setBranchId(res.branch_id);
      return res.products ?? [];
    },
    [branchId],
  );

  const addProduct = useCallback((product: ReturnScanProduct, batchId = "") => {
    setLines((prev) => {
      const result = addReturnScan(prev, product, batchId);
      if (result.error) setErr(result.error);
      else {
        setErr(null);
        setNotice(
          `${product.name} added${product.scan_unit ? ` (${product.scan_unit} = ${trimQty(product.scan_factor)} ${product.base_unit})` : ""}. Scan the next product.`,
        );
      }
      return result.lines;
    });
    setSearchResults([]);
    setScan("");
    requestAnimationFrame(() => scanRef.current?.focus());
  }, []);

  // (211) Batch-row RETURN pre-selection: first line, batch chosen.
  const initialLoaded = useRef(false);
  useEffect(() => {
    if (!initialProductId || initialLoaded.current) return;
    initialLoaded.current = true;
    void (async () => {
      try {
        const found = await lookup({ id: initialProductId });
        if (found[0]) addProduct(found[0], initialBatchId ?? "");
      } catch (e) {
        setErr((e as Error).message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProductId]);

  async function onScanEnter() {
    const code = scan.trim();
    if (!code || scanBusy) return;
    if (branchAll) {
      setErr("Select Branch 1 or Branch 2 first — a return comes from one branch's stock.");
      return;
    }
    setScanBusy(true);
    setErr(null);
    try {
      const found = await lookup({ code });
      if (found[0]) addProduct(found[0]);
    } catch (e) {
      // Not an exact code — manual name/code search fallback.
      try {
        const results = await lookup({ q: code });
        if (results.length === 1) {
          addProduct(results[0]);
        } else if (results.length > 1) {
          setSearchResults(results);
          setNotice("More than one product matches — pick the right one below.");
        } else {
          setErr("Product not found — check the barcode and try again.");
          setScan("");
          scanRef.current?.focus();
        }
      } catch {
        setErr((e as Error).message);
        setScan("");
        scanRef.current?.focus();
      }
    } finally {
      setScanBusy(false);
    }
  }

  function setLineQty(index: number, value: string) {
    const qty = Number(value);
    setLines((prev) =>
      prev.map((l, i) => (i === index ? { ...l, qty: Number.isFinite(qty) ? qty : 0 } : l)),
    );
  }

  function setLineBatch(index: number, batchId: string) {
    setLines((prev) =>
      prev.map((l, i) => {
        if (i !== index) return l;
        const batch = l.batches.find((b) => b.id === batchId);
        return { ...l, batch_id: batchId, cost_paisa: batch ? batch.cost_paisa : l.cost_paisa };
      }),
    );
  }

  async function create() {
    setErr(null);
    setNotice(null);
    if (!supplier.trim()) { setErr("Select the supplier first."); return; }
    if (lines.length === 0) { setErr("Scan at least one product to return."); return; }
    if (lines.some((l) => !(l.qty > 0))) { setErr("Every line needs a quantity above 0."); return; }
    if (anyOverStock) {
      const over = lines.find((l) => returnLineOverStock(l)) as ReturnScanLine;
      setErr(`Only ${trimQty(returnLineStockCap(over))} ${over.base_unit} of "${over.name}" is in stock — more than the stock cannot be returned.`);
      return;
    }
    if (!reason.trim()) { setErr("Reason is required — why is this stock going back?"); return; }
    if (branchAll) { setErr("Select Branch 1 or Branch 2 first — a return comes from one branch's stock."); return; }
    const supplierMatch = suppliers.find(
      (s) => s.name.trim().toLowerCase() === supplier.trim().toLowerCase(),
    );
    setBusy(true);
    try {
      const res = await apiPost<{ purchaseReturn: ReturnDetail }>("/api/retail/purchase-returns", {
        supplierName: supplier.trim(),
        supplierId: supplierMatch?.id,
        reason: reason.trim(),
        branchId: branchId ?? undefined,
        items: lines.map((l) => ({
          productId: l.product_id,
          batchId: l.batch_id || undefined,
          qty: l.qty,
          costPaisa: l.cost_paisa,
        })),
      });
      if (editingId) {
        await apiPost(`/api/retail/purchase-returns/${editingId}/cancel`, {}).catch(() => undefined);
        setEditingId(null);
      }
      setLines([]);
      setReason("");
      setNotice(`Draft ${res.purchaseReturn.return_no} created — check it below, then Send to supplier.`);
      await load();
      scanRef.current?.focus();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function editDraft(r: ReturnRow) {
    setErr(null);
    setDetailBusy(true);
    try {
      const res = await apiGet<{ purchaseReturn: ReturnDetail }>(`/api/retail/purchase-returns/${r.id}`);
      const d = res.purchaseReturn;
      const loaded: ReturnScanLine[] = [];
      for (const item of d.items) {
        if (!item.product_id) continue;
        const found = await lookup({ id: item.product_id });
        const product = found[0];
        if (!product) continue;
        loaded.push({
          product_id: product.product_id,
          name: product.name,
          sku: product.sku,
          barcode: product.barcode,
          base_unit: product.base_unit,
          cost_paisa: item.cost_paisa,
          stock_on_hand: product.stock_on_hand,
          batches: product.batches,
          batch_id: item.batch_id ?? "",
          qty: item.qty,
        });
      }
      setSupplier(d.supplier_name);
      setReason(d.reason ?? "");
      setLines(loaded);
      setEditingId(d.id);
      setNotice(`Editing draft ${d.return_no} — change the lines, then Save draft return.`);
      scanRef.current?.focus();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setDetailBusy(false);
    }
  }

  async function openDetail(id: string) {
    setDetailBusy(true);
    setErr(null);
    try {
      const res = await apiGet<{ purchaseReturn: ReturnDetail }>(`/api/retail/purchase-returns/${id}`);
      setDetail(res.purchaseReturn);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setDetailBusy(false);
    }
  }

  async function send(id: string) {
    if (!confirm("Send this return to the supplier? The stock will be deducted and the claim amount will stand against the supplier.")) return;
    setSendingId(id);
    setErr(null);
    try {
      const row = rows.find((r) => r.id === id);
      await apiPost(`/api/retail/purchase-returns/${id}/send`, {
        // The draft's own branch first (Dec 15 audit: sending an
        // existing draft used the create-form branch state, which
        // is empty from the list, so owner Send always failed).
        branchId: row?.branch_id ?? branchId ?? undefined,
      });
      await load();
      onStockChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSendingId(null);
    }
  }

  async function cancelReturn(r: ReturnRow) {
    const msg =
      r.status === "sent"
        ? `Cancel ${r.return_no}? The stock will come back and the supplier payable will go back up by the claim amount.`
        : `Cancel draft ${r.return_no}?`;
    if (!confirm(msg)) return;
    setCancellingId(r.id);
    setErr(null);
    try {
      await apiPost(`/api/retail/purchase-returns/${r.id}/cancel`, {});
      await load();
      onStockChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setCancellingId(null);
    }
  }

  const retPaging = usePagedRows(visible);
  return (
    <Card title="Purchase Returns">
      {err && (
        <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {notice && (
        <p className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-sm text-emerald-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {branchAll && (
        <p className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-sm text-amber-200">
          Select Branch 1 or Branch 2 first — a return comes from one branch&apos;s stock.
        </p>
      )}
      {editingId && (
        <p className="mb-3 text-sm text-muted">
          Editing a draft return.{" "}
          <button type="button" className="font-medium text-emerald-300 hover:underline" onClick={() => { setEditingId(null); setLines([]); }}>
            Stop editing
          </button>
        </p>
      )}
      <div className="mb-4 grid gap-3 md:grid-cols-2">
        <label className="text-sm text-muted">
          Supplier
          <input
            className={inputCls}
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            placeholder="Type to search supplier…"
            list="purchase-return-suppliers"
            aria-label="Supplier"
          />
          <datalist id="purchase-return-suppliers">
            {suppliers.map((s) => (
              <option key={s.id} value={s.name} />
            ))}
          </datalist>
        </label>
        <label className="text-sm text-muted">
          Reason (required)
          <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="e.g. Damaged goods, expired stock" />
        </label>
      </div>
      <label className="mb-4 block text-sm font-medium text-ink">
        Scan product
        <input
          ref={scanRef}
          className={`${inputCls} mt-1 py-3 text-base`}
          value={scan}
          onChange={(e) => setScan(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void onScanEnter();
            }
          }}
          placeholder="Scan barcode, or type product name / code and press Enter"
          aria-label="Scan product"
          autoComplete="off"
        />
        <span className="mt-1 block text-xs font-normal text-muted">
          {scanBusy ? "Finding product…" : "Every scan adds the product below. Scanning the same product again increases its quantity."}
        </span>
      </label>
      {searchResults.length > 0 && (
        <div className={`${tableWrapCls} mb-4`}>
          <table className="w-full text-sm">
            <tbody>
              {searchResults.map((r) => (
                <tr key={r.product_id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>
                    <span className="font-medium text-ink">{r.name}</span>
                    <span className="block text-xs text-muted">{r.barcode ?? r.sku} · Stock {trimQty(r.stock_on_hand)} {r.base_unit}</span>
                  </td>
                  <td className={`${tdCls} text-right`}>
                    <button type="button" className={btnGhostCls} onClick={() => addProduct(r)}>Add</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {lines.length > 0 && (
        <div className={`${tableWrapCls} mb-4`}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Product</th>
                <th className={thCls}>Batch</th>
                <th className={thNumCls}>Stock</th>
                <th className={thNumCls}>Return Qty</th>
                <th className={thNumCls}>Cost</th>
                <th className={thNumCls}>Claim</th>
                <th className={thCls}>Remove</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const over = returnLineOverStock(l);
                return (
                  <tr key={`${l.product_id}-${l.batch_id}-${i}`} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>
                      <span className="font-medium text-ink">{l.name}</span>
                      <span className="block text-xs text-muted">{l.barcode ?? l.sku}</span>
                      {over && (
                        <span className="block text-xs font-medium text-red-300">
                          Only {trimQty(returnLineStockCap(l))} {l.base_unit} in stock — reduce the quantity.
                        </span>
                      )}
                    </td>
                    <td className={tdCls}>
                      <select
                        className={inputCls}
                        value={l.batch_id}
                        onChange={(e) => setLineBatch(i, e.target.value)}
                        aria-label={`Batch for ${l.name}`}
                      >
                        <option value="">Pooled (first-expiry first)</option>
                        {l.batches.map((b) => (
                          <option key={b.id} value={b.id}>
                            Batch {b.batch_no} — {trimQty(b.qty_on_hand)} on hand{b.expiry_date ? ` · Exp ${b.expiry_date}` : ""}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={tdNumCls}>{trimQty(l.stock_on_hand)} {l.base_unit}</td>
                    <td className={tdNumCls}>
                      <input
                        className={`${inputCls} w-24 text-right ${over ? "border-red-500/60" : ""}`}
                        type="number"
                        step="any"
                        min={0}
                        value={l.qty === 0 ? "" : l.qty}
                        onChange={(e) => setLineQty(i, e.target.value)}
                        aria-label={`Return quantity for ${l.name}`}
                      />
                    </td>
                    <td className={tdNumCls}>{formatPaisa(l.cost_paisa)}</td>
                    <td className={`${tdNumCls} font-medium text-ink`}>{formatPaisa(Math.round(l.qty * l.cost_paisa))}</td>
                    <td className={tdCls}>
                      <button
                        type="button"
                        className={btnGhostCls}
                        onClick={() => setLines((prev) => prev.filter((_, x) => x !== i))}
                        aria-label={`Remove ${l.name}`}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-3 py-3">
            <span className="text-sm text-muted">
              {lines.length} product{lines.length === 1 ? "" : "s"} · {trimQty(totalQty)} units
            </span>
            <span className="text-base font-bold text-ink">
              Total claim: {formatPaisa(totalClaim)}
            </span>
          </div>
        </div>
      )}
      <div className="mb-6 flex flex-wrap gap-2">
        <button type="button" className={btnCls} disabled={busy || lines.length === 0} onClick={() => void create()}>
          {busy ? "Creating…" : editingId ? "Save draft return" : "Create draft return"}
        </button>
        {lines.length > 0 && (
          <button
            type="button"
            className={btnGhostCls}
            onClick={() => { setLines([]); setSearchResults([]); scanRef.current?.focus(); }}
          >
            Clear lines
          </button>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyNote>No purchase returns yet. Create a draft, check it, then send it to deduct the stock and record the supplier claim.</EmptyNote>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <label className="text-sm text-muted">
              Search
              <input
                type="text"
                className={inputCls}
                value={query}
                placeholder="Search by return no, supplier, GRN, reason or status"
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search purchase returns"
              />
            </label>
            <span className="text-xs text-muted">
              {visible.length} of {rows.length} returns shown
            </span>
          </div>
          {visible.length === 0 ? (
            <EmptyNote>No purchase returns match this search.</EmptyNote>
          ) : (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Return</th>
                <th className={thCls}>Supplier</th>
                <th className={thCls}>GRN</th>
                <th className={thCls}>Reason</th>
                <th className={thCls}>Status</th>
                <th className={thNumCls}>Lines</th>
                <th className={thNumCls}>Claim</th>
                <th className={thCls}>Date</th>
                <th className={thCls}>Action</th>
              </tr>
            </thead>
            <tbody>
              {retPaging.paged.map((r) => (
                <tr key={r.id} className={`border-t border-line ${trCls}`}>
                  <td className={`${tdCls} font-medium text-ink`}>
                    <button type="button" className="font-medium text-emerald-300 hover:underline" disabled={detailBusy} onClick={() => void openDetail(r.id)}>
                      {r.return_no}
                    </button>
                  </td>
                  <td className={tdCls}>{r.supplier_name}</td>
                  <td className={tdCls}>{r.grn_no ?? "—"}</td>
                  <td className={tdCls}>{r.reason || "—"}</td>
                  <td className={tdCls}><Pill tone={r.status === "sent" ? "green" : r.status === "cancelled" ? "red" : "amber"}>{r.status === "sent" ? "Sent" : r.status === "cancelled" ? "Cancelled" : "Draft"}</Pill></td>
                  <td className={tdNumCls}>{r.line_count}</td>
                  <td className={tdNumCls}>{formatPaisa(r.total_claim_paisa)}</td>
                  <td className={tdCls}>{new Date(r.created_at).toLocaleDateString("en-PK")}</td>
                  <td className={tdCls}>
                    <div className="flex flex-wrap gap-1">
                      {r.status === "draft" && (
                        <>
                          <button type="button" className={btnGhostCls} disabled={detailBusy} onClick={() => void editDraft(r)}>
                            Edit
                          </button>
                          <button type="button" className={btnGhostCls} disabled={sendingId === r.id} onClick={() => void send(r.id)}>
                            {sendingId === r.id ? "Sending…" : "Send to supplier"}
                          </button>
                        </>
                      )}
                      {r.status !== "cancelled" && (
                        <button type="button" className={btnGhostCls} disabled={cancellingId === r.id} onClick={() => void cancelReturn(r)}>
                          {cancellingId === r.id ? "Cancelling…" : "Cancel"}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        {retPaging.pager}
        </div>
          )}
        </>
      )}
      {/* (211) Return detail + printable slip. */}
      {detail && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4 am-overlay" role="dialog" aria-modal="true" aria-label={`Purchase return ${detail.return_no}`}>
          <div className="w-full max-w-2xl rounded-2xl border border-line bg-panel p-5">
            <style>{RTV_PRINT_CSS}</style>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-semibold text-ink">Purchase Return — {detail.return_no}</h2>
              <DialogCloseButton onClose={() => setDetail(null)} label="Close return detail" />
            </div>
            <div className="retail-rtv-print mt-4">
              <h3 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>Purchase Return — {detail.return_no}</h3>
              <p style={{ margin: "2px 0 12px", fontSize: 12 }}>
                Supplier: {detail.supplier_name}
                {detail.grn_no ? ` · GRN: ${detail.grn_no}` : ""}
                {` · Date: ${new Date(detail.created_at).toLocaleDateString("en-PK")}`}
                {detail.sent_at ? ` · Sent: ${new Date(detail.sent_at).toLocaleDateString("en-PK")}` : " · Draft — stock not deducted yet"}
              </p>
              <p style={{ margin: "0 0 12px", fontSize: 13 }}>Reason: {detail.reason || "—"}</p>
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Batch</th>
                    <th className="num">Qty</th>
                    <th className="num">Cost</th>
                    <th className="num">Claim</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.items.map((line, i) => (
                    <tr key={`${line.product_sku}-${i}`}>
                      <td>{line.product_name} ({line.product_sku})</td>
                      <td>{line.batch_no ?? "—"}</td>
                      <td className="num">{line.qty} {line.base_unit}</td>
                      <td className="num">{formatPaisa(line.cost_paisa)}</td>
                      <td className="num">{formatPaisa(line.claim_paisa)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p style={{ marginTop: 12, fontSize: 14, textAlign: "right", fontWeight: 700 }}>
                Total claim: {formatPaisa(detail.total_claim_paisa)}
              </p>
              <p style={{ marginTop: 14, fontSize: 11, color: "#555" }}>
                Status: {detail.status} · Printed {new Date().toLocaleDateString("en-PK")}
              </p>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className={btnCls} onClick={() => window.print()}>Print return slip</button>
              {detail.status === "draft" && (
                <button
                  type="button"
                  className={btnGhostCls}
                  disabled={sendingId === detail.id}
                  onClick={async () => { await send(detail.id); setDetail(null); }}
                >
                  {sendingId === detail.id ? "Sending…" : "Send to supplier"}
                </button>
              )}
              <button type="button" className={btnGhostCls} onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------
// Vendor scheme / benefit tracking on GRNs (061, Wave 2 b4).
// Recording only — a benefit record never moves stock. Free
// quantities enter stock as ordinary GRN lines (at zero cost) when
// the user adds them on the receive screen; this section is the
// tracking layer: what each supplier gave, and what is still due.
// ---------------------------------------------------------------------

interface GrnOption { id: string; grn_no: string; supplier_name: string }
interface BenefitRow {
  id: string;
  grn_no: string;
  supplier_name: string;
  benefit_type: string;
  description: string;
  amount_paisa: number;
  qty: number | null;
  created_at: string;
}
interface SupplierTotals {
  supplier_name: string;
  records: number;
  discount_paisa: number;
  rebate_due_paisa: number;
  free_qty: number;
}

const BENEFIT_TYPE_LABELS: Record<string, string> = {
  free_qty: "Free Quantity",
  discount: "Discount",
  rebate_due: "Rebate Due",
};

function VendorBenefitsSection() {
  const [grns, setGrns] = useState<GrnOption[]>([]);
  const [benefits, setBenefits] = useState<BenefitRow[]>([]);
  const [bySupplier, setBySupplier] = useState<SupplierTotals[]>([]);
  const [grnId, setGrnId] = useState("");
  const [benefitType, setBenefitType] = useState("rebate_due");
  const [description, setDescription] = useState("");
  const [amountRs, setAmountRs] = useState("");
  const [qty, setQty] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [g, b] = await Promise.all([
        apiGet<{ grns: GrnOption[] }>("/api/retail/grns"),
        apiGet<{ benefits: BenefitRow[]; by_supplier: SupplierTotals[] }>("/api/retail/grns/vendor-benefits"),
      ]);
      setGrns(g.grns ?? []);
      setBenefits(b.benefits ?? []);
      setBySupplier(b.by_supplier ?? []);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Header refresh button: re-fetch this section in place.
  useRetailRefresh(() => load());

  async function submit() {
    setErr(null);
    setNotice(null);
    if (!grnId) {
      setErr("Select the GRN this benefit belongs to.");
      return;
    }
    const amountPaisa = amountRs.trim() === "" ? 0 : rupeesToPaisa(amountRs);
    if (amountPaisa === null || amountPaisa < 0) {
      setErr("Enter a valid amount in rupees, or leave it empty.");
      return;
    }
    setBusy(true);
    try {
      await apiPost("/api/retail/grns/vendor-benefits", {
        grnId,
        benefitType,
        description: description.trim(),
        amountPaisa,
        qty: qty.trim() === "" ? undefined : Number(qty),
      });
      setDescription("");
      setAmountRs("");
      setQty("");
      setNotice("Supplier benefit recorded. It is tracked here for rebate follow-up; stock is not changed by this record.");
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const grnPaging = usePagedRows(grns ?? []);
  return (
    <Card title="Supplier Schemes & Benefits (on GRNs)">
      {err && (
        <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{err}</span>
          <button type="button" onClick={() => setErr(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      {notice && (
        <p className="mb-3 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-3 py-2 text-sm text-emerald-200 flex items-start justify-between gap-2">
          <span className="min-w-0 flex-1">{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss message" title="Dismiss" className="shrink-0 rounded-md px-1 text-sm leading-none opacity-70 transition hover:opacity-100">×</button>
        </p>
      )}
      <p className="max-w-3xl text-sm leading-relaxed text-muted">
        Record what a supplier gave on a goods received note — free quantity, a discount, or a
        rebate still due — so it can be followed up later. This record does not change stock:
        free quantities are added as GRN lines on the receive screen.
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-sm text-muted">
          GRN
          <select className={inputCls} value={grnId} onChange={(e) => setGrnId(e.target.value)}>
            <option value="">— Select a GRN —</option>
            {grnPaging.paged.map((g) => (
              <option key={g.id} value={g.id}>{g.grn_no} · {g.supplier_name}</option>
            ))}
          </select>
        </label>
        <label className="text-sm text-muted">
          Benefit type
          <select className={inputCls} value={benefitType} onChange={(e) => setBenefitType(e.target.value)}>
            <option value="free_qty">Free Quantity</option>
            <option value="discount">Discount</option>
            <option value="rebate_due">Rebate Due</option>
          </select>
        </label>
        <label className="text-sm text-muted">
          Description
          <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Festive offer on GRN" />
        </label>
        <label className="text-sm text-muted">
          Amount (Rs)
          <input className={inputCls} type="text" inputMode="decimal" value={amountRs} onChange={(e) => setAmountRs(e.target.value)} placeholder="0" />
        </label>
        <label className="text-sm text-muted">
          Free quantity
          <input className={inputCls} type="text" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="—" />
        </label>
        <button type="button" className={btnCls} disabled={busy} onClick={() => void submit()}>
          {busy ? "Recording…" : "Record Benefit"}
        </button>
      </div>

      {bySupplier.length > 0 && (
        <div className={`${tableWrapCls} mt-5`}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Supplier</th>
                <th className={thNumCls}>Records</th>
                <th className={thNumCls}>Discounts</th>
                <th className={thNumCls}>Rebates Due</th>
                <th className={thNumCls}>Free Quantity</th>
              </tr>
            </thead>
            <tbody>
              {bySupplier.map((s) => (
                <tr key={s.supplier_name} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}><span className="font-medium text-ink">{s.supplier_name}</span></td>
                  <td className={tdNumCls}>{s.records}</td>
                  <td className={tdNumCls}>{formatPaisa(s.discount_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(s.rebate_due_paisa)}</td>
                  <td className={tdNumCls}>{s.free_qty}</td>
                </tr>
              ))}
            </tbody>
          </table>
        {grnPaging.pager}
        </div>
      )}

      {benefits.length === 0 ? (
        <div className="mt-4"><EmptyNote>No supplier benefits recorded yet.</EmptyNote></div>
      ) : (
        <div className={`${tableWrapCls} mt-4`}>
          <table className="w-full text-sm">
            <thead className={theadCls}>
              <tr>
                <th className={thCls}>Date</th>
                <th className={thCls}>GRN</th>
                <th className={thCls}>Supplier</th>
                <th className={thCls}>Type</th>
                <th className={thCls}>Description</th>
                <th className={thNumCls}>Amount</th>
                <th className={thNumCls}>Qty</th>
              </tr>
            </thead>
            <tbody>
              {benefits.slice(0, 30).map((b) => (
                <tr key={b.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{new Date(b.created_at).toLocaleDateString("en-PK")}</td>
                  <td className={tdCls}>{b.grn_no}</td>
                  <td className={tdCls}>{b.supplier_name}</td>
                  <td className={tdCls}>{BENEFIT_TYPE_LABELS[b.benefit_type] ?? b.benefit_type}</td>
                  <td className={tdCls}>{b.description || "—"}</td>
                  <td className={tdNumCls}>{b.amount_paisa ? formatPaisa(b.amount_paisa) : "—"}</td>
                  <td className={tdNumCls}>{b.qty ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** Stock page redesign (owner Dec 7, 2026): the page is tabbed now —
 *  one section visible at a time — so a tab renders only its own
 *  section instead of all four stacked down one long scroll. */
export type StockWave1Section = "counts" | "adjustments" | "returns" | "vendor";

export function StockWave1Sections({
  products,
  onStockChanged,
  section,
  initialReturnProductId = null,
  initialReturnBatchId = null,
  // Embedded count detail (owner Dec 12, 2026): Audit Stock opens
  // one Full/Cycle count inside itself — passed through to
  // CountsSection only.
  initialCountId = null,
  embeddedCount = false,
  onCountExit,
}: {
  products: Wave1Product[];
  onStockChanged: () => void;
  /** Omit to render every section (old behaviour); a tab passes one. */
  section?: StockWave1Section;
  /** (211) Batch-row Return pre-selection for the returns tab. */
  initialReturnProductId?: string | null;
  initialReturnBatchId?: string | null;
  initialCountId?: string | null;
  embeddedCount?: boolean;
  onCountExit?: () => void;
}) {
  return (
    <>
      {(!section || section === "counts") && (
        <CountsSection
          onStockChanged={onStockChanged}
          initialCountId={initialCountId}
          embedded={embeddedCount}
          onExit={onCountExit}
        />
      )}
      {(!section || section === "adjustments") && <AdjustmentsSection products={products} onStockChanged={onStockChanged} />}
      {(!section || section === "returns") && <ReturnsSection products={products} onStockChanged={onStockChanged} initialProductId={initialReturnProductId} initialBatchId={initialReturnBatchId} />}
      {(!section || section === "vendor") && <VendorBenefitsSection />}
    </>
  );
}
