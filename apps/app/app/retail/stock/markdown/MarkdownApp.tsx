"use client";

// Retail Near-Expiry Markdown (167, Phase 1 stock truth) —
// /retail/stock/markdown. Batches marked down right now: a batch
// with a MANUAL percent (set here — it always wins), or a batch
// inside the owner's markdown rule window (the rule is computed at
// read time, never stored — switching it off in Stock Settings
// un-marks every rule markdown at once; the rule defaults OFF).
// The counter sells marked batches at the marked price through the
// normal per-line discount.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { formatPaisa } from "@/lib/money";
import { markdownChangeSummary, markedPricePaisa } from "@/lib/retail-price-confirm";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  Card,
  DialogCloseButton,
  EmptyNote,
  ErrorBox,
  PageHeader,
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
  useEscapeClose,
} from "../../../components/ui";

interface MarkdownBatch {
  batch_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  base_unit: string;
  batch_no: string;
  expiry_date: string | null;
  qty_on_hand: number;
  cost_paisa: number;
  retail_price_paisa: number;
  manual_percent: number | null;
  effective_percent: number | null;
  source: "manual" | "rule" | null;
  location_name: string | null;
}

interface MarkdownResponse {
  rule: { enabled: boolean; percent: number; hours_before_expiry: number };
  batches: MarkdownBatch[];
}

export default function MarkdownApp() {
  const [data, setData] = useState<MarkdownResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  // (owner Dec 7) A markdown changes the price customers pay, so
  // Set / Clear never posts silently: it first shows a
  // confirmation (old marked price → new marked price) and posts
  // only on confirm. Esc / Cancel goes back, nothing saved.
  const [confirmMd, setConfirmMd] = useState<{ batch: MarkdownBatch; percent: number | null } | null>(null);
  useEscapeClose(confirmMd !== null, () => setConfirmMd(null));

  const load = useCallback(async () => {
    try {
      const res = await apiGet<MarkdownResponse>("/api/retail/stock/markdown");
      setData(res);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch markdown batches in place.
  useRetailRefresh(() => load());

  // Ask first: show the old marked price → new marked price and
  // post only when the user confirms the change.
  function requestMarkdown(batch: MarkdownBatch, percent: number | null) {
    if (percent !== null && (!Number.isFinite(percent) || percent < 0 || percent > 100)) {
      setError("Markdown percent must be between 0 and 100.");
      return;
    }
    const { oldMarkedPaisa: oldMarked, newMarkedPaisa: newMarked } = markdownChangeSummary(
      batch.retail_price_paisa,
      batch.effective_percent,
      percent,
    );
    if (newMarked === oldMarked) {
      setError(
        `Marked price is already ${formatPaisa(oldMarked)} for ${batch.product_name} batch ${batch.batch_no}.`,
      );
      return;
    }
    setConfirmMd({ batch, percent });
  }

  async function setMarkdown(batchId: string, percent: number | null) {
    setBusy(batchId);
    setError(null);
    try {
      await apiPost("/api/retail/stock/markdown", { batchId, percent });
      await load();
      setManual((prev) => ({ ...prev, [batchId]: "" }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Near-expiry markdown"
        subtitle="Batches selling at a discount before they expire — set by hand here, or automatically by your markdown rule."
        back={{ href: "/retail/stock", label: "Stock", iconOnly: true }}
        tone="light"
        actions={
          <Link href="/retail/settings" className={btnGhostCls}>
            Markdown rule settings
          </Link>
        }
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {data === null ? (
        <p className="text-sm text-ink2">Loading…</p>
      ) : (
        <Card
          title={
            data.rule.enabled
              ? `Rule is ON — ${data.rule.percent}% off batches expiring within ${data.rule.hours_before_expiry} hours`
              : "Rule is OFF — manual markdown only"
          }
        >
          {!data.rule.enabled && (
            <p className="mb-4 text-sm text-ink2">
              The automatic rule is off. Turn it on in Stock Settings to mark down every batch near expiry at once — or set a
              percent by hand on any batch below (a manual markdown always wins over the rule).
            </p>
          )}
          {data.batches.length === 0 ? (
            <EmptyNote>No batches are marked down right now.</EmptyNote>
          ) : (
            <div
              className={tableWrapCls}
              onKeyDown={(e) => handleEnterToNextField(e, () => {})}
            >
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Product · Batch</th>
                    <th className={thCls}>Expiry</th>
                    <th className={thNumCls}>On hand</th>
                    <th className={thNumCls}>Price</th>
                    <th className={thNumCls}>Marked price</th>
                    <th className={thCls}>Why marked</th>
                    <th className={thCls}>Set manual %</th>
                  </tr>
                </thead>
                <tbody>
                  {data.batches.map((b) => {
                    const markedPrice = markedPricePaisa(b.retail_price_paisa, b.effective_percent);
                    return (
                      <tr key={b.batch_id} className={trCls}>
                        <td className={tdCls}>
                          {b.product_name} <span className="text-ink3">· {b.batch_no}</span>
                          <span className="block text-xs text-ink3">{b.location_name ?? ""}</span>
                        </td>
                        <td className={tdCls}>{b.expiry_date ?? "—"}</td>
                        <td className={tdNumCls}>{b.qty_on_hand} {b.base_unit}</td>
                        <td className={tdNumCls}>{formatPaisa(b.retail_price_paisa)}</td>
                        <td className={tdNumCls}>
                          <strong>{formatPaisa(markedPrice)}</strong>{" "}
                          <span className="text-ink3">−{b.effective_percent}%</span>
                        </td>
                        <td className={tdCls}>
                          <Pill tone={b.source === "manual" ? "amber" : "green"}>
                            {b.source === "manual" ? "By hand" : "Rule"}
                          </Pill>
                        </td>
                        <td className={tdCls}>
                          <span className="flex items-center gap-2">
                            <input
                              value={manual[b.batch_id] ?? ""}
                              onChange={(e) => setManual((prev) => ({ ...prev, [b.batch_id]: e.target.value }))}
                              className={`${inputCls} w-16 text-right`}
                              inputMode="numeric"
                              placeholder={b.manual_percent === null ? "—" : String(b.manual_percent)}
                              aria-label={`Manual markdown percent for ${b.product_name} batch ${b.batch_no}`}
                            />
                            <button
                              type="button"
                              className={btnGhostCls}
                              disabled={busy === b.batch_id || manual[b.batch_id] === undefined || manual[b.batch_id] === ""}
                              onClick={() => requestMarkdown(b, Number(manual[b.batch_id]))}
                            >
                              Set
                            </button>
                            {b.manual_percent !== null && (
                              <button
                                type="button"
                                className={btnGhostCls}
                                disabled={busy === b.batch_id}
                                onClick={() => requestMarkdown(b, null)}
                              >
                                Clear
                              </button>
                            )}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
      </div>
      {confirmMd !== null && (
        <MarkdownConfirm
          batch={confirmMd.batch}
          percent={confirmMd.percent}
          busy={busy !== null}
          onConfirm={() => {
            const c = confirmMd;
            setConfirmMd(null);
            void setMarkdown(c.batch.batch_id, c.percent);
          }}
          onCancel={() => setConfirmMd(null)}
        />
      )}
    </div>
  );
}

// (owner Dec 7) Markdown confirmation: the marked price customers
// pay, old → new, with the percent that produces it — nothing posts
// until "Confirm price change" is pressed.
function MarkdownConfirm({
  batch,
  percent,
  busy,
  onConfirm,
  onCancel,
}: {
  batch: MarkdownBatch;
  percent: number | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { oldMarkedPaisa: oldMarked, newMarkedPaisa: newMarked, deltaPaisa: delta } =
    markdownChangeSummary(batch.retail_price_paisa, batch.effective_percent, percent);
  const signed =
    delta > 0 ? `+${formatPaisa(delta)}` : delta < 0 ? `−${formatPaisa(-delta)}` : formatPaisa(0);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4 am-overlay" role="dialog" aria-modal="true" aria-label="Confirm marked price change">
      <div className="w-full max-w-md rounded-xl bg-panel p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold tracking-tight text-ink">Confirm price change</h3>
            <p className="mt-0.5 text-sm text-muted">
              {batch.product_name} · batch {batch.batch_no}
            </p>
          </div>
          <DialogCloseButton onClose={onCancel} label="Close price confirmation" />
        </div>
        <div className="mt-4 space-y-4">
          <p className="text-sm">
            The marked price customers pay is {delta < 0 ? "going down" : "going up"} — please confirm before it changes.
          </p>
          <dl className="space-y-2 rounded-lg border border-line bg-inset/50 p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">Marked price</dt>
              <dd className="tnum">
                {formatPaisa(oldMarked)} → <strong>{formatPaisa(newMarked)}</strong>
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">Change</dt>
              <dd className={`tnum font-semibold ${delta < 0 ? "text-emerald-600" : "text-rose-600"}`}>{signed}</dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">Markdown</dt>
              <dd className="tnum">
                {percent === null ? "Cleared (full price)" : `${percent}% off`}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-muted">On hand</dt>
              <dd className="tnum">
                {batch.qty_on_hand} {batch.base_unit}
              </dd>
            </div>
          </dl>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={onConfirm} className={`${btnCls} min-h-11 flex-1`}>
              {busy ? "Saving…" : "Confirm price change"}
            </button>
            <button type="button" onClick={onCancel} className={`${btnGhostCls} min-h-11`}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
