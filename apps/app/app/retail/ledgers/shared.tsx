"use client";

// Shared ledger UI (Xona parity Phase 4): the seven date-filter
// pills, the five Xona ledger cards, the row-status pill and the
// CSV download used by the Generate Report button on both ledger
// pages. Styling follows the Credit Ledger page (dark/green premium
// panels, the same ui.tsx classes).
import { formatPaisa } from "@/lib/money";
import {
  LEDGER_RANGES,
  LEDGER_RANGE_LABELS,
  type LedgerRange,
  type LedgerRowStatus,
} from "@/lib/retail-ledgers";

export function LedgerRangeFilter({
  range,
  onChange,
}: {
  range: LedgerRange;
  onChange: (range: LedgerRange) => void;
}) {
  return (
    <div
      className="flex flex-wrap gap-2"
      role="group"
      aria-label="Date range"
    >
      {LEDGER_RANGES.map((r) => (
        <button
          key={r}
          type="button"
          onClick={() => onChange(r)}
          aria-pressed={r === range}
          className={`rounded-full border px-3 py-1.5 text-sm font-semibold transition ${
            r === range
              ? "border-emerald-500/60 bg-emerald-500/[0.12] text-emerald-200"
              : "border-line text-muted hover:bg-raised hover:text-ink"
          }`}
        >
          {LEDGER_RANGE_LABELS[r]}
        </button>
      ))}
    </div>
  );
}

export interface LedgerCardFigure {
  label: string;
  paisa: number;
}

export function LedgerCards({ figures }: { figures: LedgerCardFigure[] }) {
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
      {figures.map((f) => (
        <div
          key={f.label}
          className="rounded-2xl border border-line bg-panel p-4 shadow"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-faint">
            {f.label}
          </p>
          <p className="tnum mt-1 text-xl font-extrabold text-ink">
            {formatPaisa(f.paisa)}
          </p>
        </div>
      ))}
    </div>
  );
}

export function StatusPill({ status }: { status: LedgerRowStatus }) {
  const cls =
    status === "Paid"
      ? "bg-emerald-500/[0.12] text-emerald-300"
      : status === "Over Limit"
        ? "bg-red-500/[0.12] text-red-300"
        : "bg-amber-500/[0.12] text-amber-300";
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>
      {status}
    </span>
  );
}

/** Download a CSV string as a file (the Generate Report button).
 *  PHASE 5 HOOK: when Phase 5 adds the PDF/Excel exporter, this
 *  becomes `downloadLedgerReport(csv, format)` — the button keeps
 *  calling one helper, and the new formats branch here. */
export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
