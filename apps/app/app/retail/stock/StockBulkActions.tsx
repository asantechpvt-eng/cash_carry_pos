"use client";

// Stock bulk select (owner order Dec 9, 2026 ~08:33 PKT: "Stock
// mn product k sath check lge hui ho tick … sort wise b select
// krny ka option ho ta k ak time zyada b select kr k del ya koi
// b action kr skyn"). The selected-count action bar + confirm
// dialogs for the Stock screen tick boxes: Delete selected
// (permanent, same history-safe engine as the single delete),
// Change category, Deactivate / Activate, Clear. "Select all N
// matching" selects the whole current filter/sort set, not just
// the visible page. Large selections run in chunks with
// progress so the screen never freezes. Owner/supervisor only —
// the bar hides for other roles and the server 403s regardless.
import { useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { chunkIds } from "@/lib/retail-product-bulk";
import {
  DialogCloseButton,
  btnCls,
  btnDangerCls,
  btnGhostCls,
  inputCls,
  useEscapeClose,
} from "../../components/ui";

interface BulkDeletePreview {
  count: number;
  missing: number;
  sample: { id: string; name: string; sku: string }[];
  stock_qty: number;
  stock_value_paisa: number;
  batch_count: number;
  blocked: { id: string; name: string }[];
}

type ConfirmKind = "delete" | "category" | "deactivate" | "activate";

const CHUNK = 100;

export default function StockBulkActions({
  selected,
  setSelected,
  total,
  stockUrl,
  categoryNames,
  onChanged,
}: {
  /** product id -> name ("" when selected via select-all-matching) */
  selected: Map<string, string>;
  setSelected: (next: Map<string, string>) => void;
  /** Filtered total on the Stock screen (the matching set size). */
  total: number;
  /** Current stock fetch URL — its filters define "matching". */
  stockUrl: string;
  categoryNames: string[];
  onChanged: () => void;
}) {
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const [preview, setPreview] = useState<BulkDeletePreview | null>(null);
  const [categoryInput, setCategoryInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);

  const count = selected.size;
  useEscapeClose(confirm !== null && !busy, () => setConfirm(null));

  async function selectAllMatching() {
    setSelectingAll(true);
    setError(null);
    try {
      const params = new URLSearchParams(stockUrl.split("?")[1] ?? "");
      params.delete("limit");
      params.delete("offset");
      params.set("ids", "1");
      const data = await apiGet<{ ids: string[] }>(
        `/api/retail/stock?${params.toString()}`,
      );
      const next = new Map(selected);
      for (const id of data.ids) {
        if (!next.has(id)) next.set(id, "");
      }
      setSelected(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not select all matching products.");
    } finally {
      setSelectingAll(false);
    }
  }

  async function openDeleteConfirm() {
    setConfirm("delete");
    setPreview(null);
    setError(null);
    setBusy(true);
    try {
      const ids = [...selected.keys()];
      const merged: BulkDeletePreview = {
        count: 0,
        missing: 0,
        sample: [],
        stock_qty: 0,
        stock_value_paisa: 0,
        batch_count: 0,
        blocked: [],
      };
      for (const chunk of chunkIds(ids, CHUNK)) {
        const data = await apiPost<{ preview: BulkDeletePreview }>(
          "/api/retail/products/bulk",
          { action: "preview-delete", ids: chunk },
        );
        merged.count += data.preview.count;
        merged.missing += data.preview.missing;
        merged.stock_qty += data.preview.stock_qty;
        merged.stock_value_paisa += data.preview.stock_value_paisa;
        merged.batch_count += data.preview.batch_count;
        merged.blocked.push(...data.preview.blocked);
        for (const s of data.preview.sample) {
          if (merged.sample.length < 8) merged.sample.push(s);
        }
      }
      setPreview(merged);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the selected products.");
    } finally {
      setBusy(false);
    }
  }

  async function runBulk(kind: ConfirmKind) {
    const ids = [...selected.keys()];
    setBusy(true);
    setError(null);
    setNotice(null);
    setProgress({ done: 0, total: ids.length });
    let deleted = 0;
    let updated = 0;
    const blockedNames: string[] = [];
    let missing = 0;
    try {
      for (const chunk of chunkIds(ids, CHUNK)) {
        if (kind === "delete") {
          const data = await apiPost<{
            deleted: { id: string; name: string }[];
            blocked: { id: string; name: string }[];
            missing: string[];
          }>("/api/retail/products/bulk", { action: "delete", ids: chunk });
          deleted += data.deleted.length;
          blockedNames.push(...data.blocked.map((b) => b.name));
          missing += data.missing.length;
        } else {
          const body =
            kind === "category"
              ? {
                  action: "set-category",
                  ids: chunk,
                  category: categoryInput.trim() === "" ? null : categoryInput.trim(),
                }
              : { action: kind, ids: chunk };
          const data = await apiPost<{ updated: string[] }>(
            "/api/retail/products/bulk",
            body,
          );
          updated += data.updated.length;
          missing += chunk.length - data.updated.length;
        }
        setProgress((p) =>
          p ? { done: Math.min(p.done + chunk.length, p.total), total: p.total } : p,
        );
      }
      const parts: string[] = [];
      if (kind === "delete") {
        parts.push(
          `${deleted} product${deleted === 1 ? "" : "s"} deleted permanently.`,
        );
        if (blockedNames.length > 0) {
          parts.push(
            `${blockedNames.length} could not be deleted (used in production): ${blockedNames.slice(0, 5).join(", ")}${blockedNames.length > 5 ? "…" : ""}`,
          );
        }
      } else if (kind === "category") {
        parts.push(
          categoryInput.trim() === ""
            ? `Category cleared on ${updated} product${updated === 1 ? "" : "s"}.`
            : `${updated} product${updated === 1 ? "" : "s"} moved to category "${categoryInput.trim()}".`,
        );
      } else {
        parts.push(
          `${updated} product${updated === 1 ? "" : "s"} ${kind === "deactivate" ? "deactivated (inactive)" : "activated"}.`,
        );
      }
      if (missing > 0) parts.push(`${missing} already gone.`);
      setNotice(parts.join(" "));
      setSelected(new Map());
      setConfirm(null);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Bulk action failed.");
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  if (count === 0 && !notice && !error) {
    return total > 0 ? (
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-muted">
        <span>Tick products to select them, or</span>
        <button
          type="button"
          className={btnGhostCls}
          disabled={selectingAll}
          onClick={() => void selectAllMatching()}
        >
          {selectingAll ? "Selecting…" : `Select all ${total} matching`}
        </button>
      </div>
    ) : null;
  }

  return (
    <div className="mb-3">
      {count > 0 && (
        <div
          className="am-card-in sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-emerald-500/40 bg-panel/95 px-4 py-3 shadow-xl backdrop-blur"
          role="region"
          aria-label="Bulk actions for selected products"
        >
          <span className="inline-flex items-center gap-2 rounded-full bg-grad-primary px-3.5 py-1.5 text-sm font-bold text-white shadow-[0_2px_10px_var(--brand-bar-glow)]">
            <span key={count} className="am-value-pop tabular-nums">{count}</span>
            selected
          </span>
          {total > count && (
            <button
              type="button"
              className={btnGhostCls}
              disabled={selectingAll || busy}
              onClick={() => void selectAllMatching()}
            >
              {selectingAll ? "Selecting…" : `Select all ${total} matching`}
            </button>
          )}
          <span className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden />
          <button
            type="button"
            className={btnDangerCls}
            disabled={busy}
            onClick={() => void openDeleteConfirm()}
          >
            Delete selected
          </button>
          <button
            type="button"
            className={btnGhostCls}
            disabled={busy}
            onClick={() => {
              setCategoryInput("");
              setError(null);
              setConfirm("category");
            }}
          >
            Change category
          </button>
          <button
            type="button"
            className={btnGhostCls}
            disabled={busy}
            onClick={() => {
              setError(null);
              setConfirm("deactivate");
            }}
          >
            Deactivate
          </button>
          <button
            type="button"
            className={btnGhostCls}
            disabled={busy}
            onClick={() => {
              setError(null);
              setConfirm("activate");
            }}
          >
            Activate
          </button>
          <button
            type="button"
            className={btnGhostCls}
            disabled={busy}
            onClick={() => setSelected(new Map())}
          >
            Clear selection
          </button>
          {progress && (
            <span className="flex min-w-44 flex-1 items-center gap-2" role="status">
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-inset">
                <span
                  className="block h-full rounded-full bg-grad-primary transition-all duration-300"
                  style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
                />
              </span>
              <span className="text-sm tabular-nums text-muted">
                {progress.done} of {progress.total}
              </span>
            </span>
          )}
        </div>
      )}
      {notice && (
        <p className="am-card-in mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] px-4 py-2.5 text-sm font-medium text-ink" role="status">
          {notice}{" "}
          <button type="button" className="ml-2 text-muted underline" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      )}
      {error && confirm === null && (
        <p className="mt-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-4 py-2.5 text-sm font-medium text-red-300" role="alert">
          {error}
        </p>
      )}

      {confirm !== null && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 am-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={
            confirm === "delete"
              ? `Delete ${count} selected products`
              : confirm === "category"
                ? `Change category for ${count} selected products`
                : `${confirm === "deactivate" ? "Deactivate" : "Activate"} ${count} selected products`
          }
        >
          <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-5 shadow-xl">
            <div className="flex items-center justify-between gap-2">
              <p className="text-base font-semibold text-ink">
                {confirm === "delete"
                  ? `Delete ${count} product${count === 1 ? "" : "s"}`
                  : confirm === "category"
                    ? "Change category"
                    : confirm === "deactivate"
                      ? `Deactivate ${count} product${count === 1 ? "" : "s"}`
                      : `Activate ${count} product${count === 1 ? "" : "s"}`}
              </p>
              <DialogCloseButton
                onClose={() => {
                  if (!busy) setConfirm(null);
                }}
                label="Close bulk action"
              />
            </div>

            {confirm === "delete" && (
              <div className="mt-4 space-y-3 text-sm text-ink2">
                {preview === null && !error && (
                  <p className="text-muted">Loading selected products…</p>
                )}
                {preview && (
                  <>
                    <ul className="max-h-40 space-y-1 overflow-y-auto rounded-xl border border-line bg-inset/40 p-3">
                      {preview.sample.map((s) => (
                        <li key={s.id} className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 truncate font-medium text-ink">{s.name}</span>
                          <span className="shrink-0 text-xs text-muted">Code {s.sku}</span>
                        </li>
                      ))}
                      {preview.count > preview.sample.length && (
                        <li className="text-muted">
                          …and {preview.count - preview.sample.length} more
                        </li>
                      )}
                    </ul>
                    {preview.stock_qty > 0 ? (
                      <div className="rounded-xl border border-red-500/30 bg-red-500/[0.04] p-3">
                        <p className="font-medium text-red-300">
                          Stock being removed: {preview.stock_qty} units (
                          {formatPaisa(preview.stock_value_paisa)} at cost,{" "}
                          {preview.batch_count}{" "}
                          {preview.batch_count === 1 ? "batch" : "batches"}, every
                          branch)
                        </p>
                      </div>
                    ) : (
                      <p className="text-muted">These products have no stock.</p>
                    )}
                    {preview.blocked.length > 0 && (
                      <p className="font-medium text-red-300">
                        {preview.blocked.length} product
                        {preview.blocked.length === 1 ? " is" : "s are"} used in
                        production and will not be deleted:{" "}
                        {preview.blocked.slice(0, 5).map((b) => b.name).join(", ")}
                        {preview.blocked.length > 5 ? "…" : ""}
                      </p>
                    )}
                    <p className="text-muted">
                      Old bills and purchases stay exactly as they are — only the
                      products and their stock are removed.
                    </p>
                    <p className="font-medium text-ink">
                      This is permanent. This cannot be undone.
                    </p>
                  </>
                )}
              </div>
            )}

            {confirm === "category" && (
              <div className="mt-4 space-y-3 text-sm text-ink2">
                <p>
                  Move {count} selected product{count === 1 ? "" : "s"} to this
                  category. Leave empty to clear the category.
                </p>
                <input
                  className={inputCls}
                  placeholder="Category name"
                  value={categoryInput}
                  onChange={(e) => setCategoryInput(e.target.value)}
                  list="stock-bulk-categories"
                  aria-label="New category name"
                  autoFocus
                />
                <datalist id="stock-bulk-categories">
                  {categoryNames.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </div>
            )}

            {(confirm === "deactivate" || confirm === "activate") && (
              <p className="mt-4 text-sm text-ink2">
                {confirm === "deactivate"
                  ? `${count} selected product${count === 1 ? "" : "s"} will become inactive — hidden from the counter, stock and history kept. You can activate them again anytime.`
                  : `${count} selected product${count === 1 ? "" : "s"} will become active again.`}
              </p>
            )}

            {error && (
              <p className="mt-3 text-sm font-medium text-red-300">{error}</p>
            )}
            {progress && (
              <div className="mt-3" role="status">
                <div className="h-2 overflow-hidden rounded-full bg-inset">
                  <div
                    className="h-full rounded-full bg-grad-primary transition-all duration-300"
                    style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }}
                  />
                </div>
                <p className="mt-1.5 text-sm tabular-nums text-muted">
                  Working… {progress.done} of {progress.total}
                </p>
              </div>
            )}
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                className={btnGhostCls}
                disabled={busy}
                onClick={() => setConfirm(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={confirm === "delete" ? btnDangerCls : btnCls}
                disabled={busy || (confirm === "delete" && preview === null)}
                onClick={() => void runBulk(confirm)}
              >
                {busy
                  ? "Working…"
                  : confirm === "delete"
                    ? `Delete ${count} permanently`
                    : confirm === "category"
                      ? "Apply category"
                      : confirm === "deactivate"
                        ? "Deactivate"
                        : "Activate"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
