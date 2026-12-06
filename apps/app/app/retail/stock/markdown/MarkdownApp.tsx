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
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  Pill,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  thCls,
  thNumCls,
  theadCls,
  trCls,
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
        back={{ href: "/retail/stock", label: "Stock" }}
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
                    const markedPrice = Math.round(
                      b.retail_price_paisa * (100 - (b.effective_percent ?? 0)) / 100,
                    );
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
                              onClick={() => void setMarkdown(b.batch_id, Number(manual[b.batch_id]))}
                            >
                              Set
                            </button>
                            {b.manual_percent !== null && (
                              <button
                                type="button"
                                className={btnGhostCls}
                                disabled={busy === b.batch_id}
                                onClick={() => void setMarkdown(b.batch_id, null)}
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
    </div>
  );
}
