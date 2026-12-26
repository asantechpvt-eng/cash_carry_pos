"use client";

// Karigar performance (166, Phase 3 People/Shop) — per-karigar
// view of the karkhana: orders completed, units made, wastage, and
// what is in progress right now. Every karigar shows even with zero
// completed orders in the period, so an idle karigar is visible
// instead of invisible. Full access for now (owner decision, Nov 10
// 2026) — no role gate; the API enforces bakery tenants only.

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { wastagePct, type KarigarPerformanceRow, type PerformanceTotals } from "@/lib/karigar-performance";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface PerformanceResponse {
  from: string;
  to: string;
  label: string;
  rows: KarigarPerformanceRow[];
  totals: PerformanceTotals;
}

type Preset = "7d" | "30d" | "month";

const PRESETS: { key: Preset; label: string }[] = [
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "month", label: "This month" },
];

export default function PerformanceApp() {
  const [preset, setPreset] = useState<Preset>("30d");
  const [data, setData] = useState<PerformanceResponse | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");

  const load = useCallback(async (p: Preset) => {
    try {
      const res = await apiGet<PerformanceResponse>(`/api/bakery/karigar-performance?preset=${p}`);
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load baker performance");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load(preset);
  }, [load, preset]);

  const q = search.trim().toLowerCase();
  const rows = (data?.rows ?? []).filter((r) => !q || r.name.toLowerCase().includes(q));
  const t = data?.totals;

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Baker Performance"
        subtitle="Read-only: who made what in Production — orders completed, units made, and wastage. Completed orders count on the day the work finished."
        back="sidebar"
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            className={preset === p.key ? "rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white" : btnGhostCls}
            onClick={() => setPreset(p.key)}
          >
            {p.label}
          </button>
        ))}
        <span className="text-sm text-muted">{data ? `${data.from} to ${data.to.slice(0, 10)}` : ""}</span>
      </div>
      {t && (
        <div className="mb-3 flex flex-wrap gap-2">
          {[
            { label: "Bakers", value: String(t.karigars) },
            { label: "Orders completed", value: String(t.completedOrders) },
            { label: "Units made", value: String(t.unitsProduced) },
            { label: "Units wasted", value: String(t.unitsWasted) },
            { label: "Wastage", value: `${t.wastagePct.toFixed(1)}%` },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-line bg-panel px-3 py-2">
              <span className="text-xs text-muted">{s.label}: </span>
              <span className="text-sm font-bold">{s.value}</span>
            </div>
          ))}
        </div>
      )}
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} />

      <Card title="Per baker">
        <div className="mb-3 max-w-xs">
          <input
            className={inputCls}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Find a baker…"
            aria-label="Find a baker"
          />
        </div>
        {!loaded ? (
          <p className="text-sm text-muted">Loading performance…</p>
        ) : rows.length === 0 ? (
          <EmptyNote>
            {(data?.rows ?? []).length === 0
              ? "No baker has completed a production order in this period yet. Orders completed in Production show up here."
              : "No baker matches that search."}
          </EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Baker</th>
                  <th className={thCls}>Orders completed</th>
                  <th className={thCls}>Units made</th>
                  <th className={thCls}>Units wasted</th>
                  <th className={thCls}>Wastage</th>
                  <th className={thCls}>In progress now</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.userId} className={trCls}>
                    <td className={`${tdCls} font-medium`}>{r.name}</td>
                    <td className={tdCls}>{r.completedOrders}</td>
                    <td className={tdCls}>{r.unitsProduced}</td>
                    <td className={tdCls}>{r.unitsWasted}</td>
                    <td className={tdCls}>{wastagePct(r).toFixed(1)}%</td>
                    <td className={tdCls}>{r.inProgressOrders}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="text-sm text-muted">
        Wastage is finished units lost during production, as a share of everything made (made + wasted).
        In-progress orders are the ones open right now, whatever week they started in.
      </p>
      </div>
    </div>
  );
}
