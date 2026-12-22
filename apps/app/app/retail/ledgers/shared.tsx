"use client";

// Shared ledger UI (Xona parity Phase 4): the seven date-filter
// pills, the five Xona ledger cards, the row-status pill and the
// CSV download used by the Generate Report button on both ledger
// pages. Styling follows the Credit Ledger page (dark/green premium
// panels, the same ui.tsx classes).
import { useEffect, useRef, useState } from "react";
import { formatPaisa } from "@/lib/money";
import {
  LEDGER_RANGES,
  LEDGER_RANGE_LABELS,
  ledgerBalanceDisplayPaisa,
  ledgerRangeLabel,
  type LedgerRange,
  type LedgerReportFormat,
  type LedgerRowStatus,
} from "@/lib/retail-ledgers";
import {
  downloadFileSafely,
  showDownloadErrorPopup,
  useMyPermissions,
} from "../components/SafeDownload";
import {
  canSeeDownload,
  friendlyDownloadError,
} from "@/lib/retail-download";

/**
 * One signed ledger figure (Dec 15, client feedback): Debit reads
 * red with a minus sign, Credit green with a plus sign, a blank
 * column stays a faint dash. The sign is the display sign from
 * lib/retail-ledgers (supplierLedgerColumns/customerLedgerColumns).
 */
export function SignedLedgerAmount({
  paisa,
  bold = false,
}: {
  paisa: number;
  bold?: boolean;
}) {
  if (paisa === 0) return <span className="text-faint">—</span>;
  return (
    <span
      className={`tnum whitespace-nowrap ${bold ? "font-extrabold" : "font-semibold"} ${
        paisa < 0 ? "text-red-500" : "text-emerald-600"
      }`}
    >
      {paisa < 0 ? "−" : "+"}
      {formatPaisa(Math.abs(paisa))}
    </span>
  );
}

/**
 * Running / remaining balance (Dec 15): red minus while money is
 * outstanding (Candela A-04 "-34,400.00"), green plus in advance,
 * plain zero when settled.
 */
export function LedgerBalanceAmount({
  balancePaisa,
  bold = true,
}: {
  /** Internal outstanding (positive = still outstanding). */
  balancePaisa: number;
  bold?: boolean;
}) {
  const display = ledgerBalanceDisplayPaisa(balancePaisa);
  if (display === 0) {
    return (
      <span className={`tnum whitespace-nowrap text-muted ${bold ? "font-extrabold" : "font-semibold"}`}>
        {formatPaisa(0)}
      </span>
    );
  }
  return <SignedLedgerAmount paisa={display} bold={bold} />;
}

/** The one-line reading key under every ledger table (English). */
export function LedgerReadingKey({ kind }: { kind: "supplier" | "customer" }) {
  return (
    <p className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium text-muted">
      <span>
        <span className="font-extrabold text-red-500">− Debit</span>
        {kind === "supplier" ? " = Payment made" : " = Sales on credit"}
      </span>
      <span>
        <span className="font-extrabold text-emerald-600">+ Credit</span>
        {kind === "supplier" ? " = Supplies received" : " = Payment received"}
      </span>
      <span>
        <span className="font-extrabold text-red-500">Balance −</span>
        {kind === "supplier"
          ? " = amount still owed to the supplier"
          : " = amount still receivable from the customer"}
      </span>
      <span>
        <span className="font-extrabold text-emerald-600">Balance +</span> = advance
      </span>
    </p>
  );
}

export function LedgerRangeFilter({
  range,
  onChange,
  customFrom,
  customTo,
  onCustomChange,
}: {
  range: LedgerRange;
  onChange: (range: LedgerRange) => void;
  /** Custom Range dates (YYYY-MM-DD). Shown when range is "custom". */
  customFrom?: string;
  customTo?: string;
  onCustomChange?: (from: string, to: string) => void;
}) {
  return (
    <div>
      <div
        className="flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label="Date range"
      >
        {LEDGER_RANGES.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => onChange(r)}
            aria-pressed={r === range}
            className={`whitespace-nowrap rounded-full border px-2.5 py-1 text-[13px] font-semibold transition ${
              r === range
                ? "border-emerald-500/60 bg-emerald-500/[0.12] text-emerald-200"
                : "border-line text-muted hover:bg-raised hover:text-ink"
            }`}
          >
            {LEDGER_RANGE_LABELS[r]}
          </button>
        ))}
      </div>
      {range === "custom" && onCustomChange && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm text-muted">
            From
            <input
              type="date"
              className="mt-1 block rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink"
              value={customFrom ?? ""}
              onChange={(e) => onCustomChange(e.target.value, customTo ?? "")}
              aria-label="Custom range from date"
            />
          </label>
          <label className="text-sm text-muted">
            To
            <input
              type="date"
              className="mt-1 block rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink"
              value={customTo ?? ""}
              onChange={(e) => onCustomChange(customFrom ?? "", e.target.value)}
              aria-label="Custom range to date"
            />
          </label>
          <span className="pb-2 text-xs text-muted">
            {customFrom && customTo
              ? ledgerRangeLabel("custom", customFrom, customTo)
              : "Pick both dates to apply the range."}
          </span>
        </div>
      )}
    </div>
  );
}

/** Today in Asia/Karachi (YYYY-MM-DD) — the same day the till uses. */
export function ledgerTodayPkt(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Default Custom Range: this calendar month so far. */
export function defaultCustomRange(): { from: string; to: string } {
  const to = ledgerTodayPkt();
  return { from: `${to.slice(0, 8)}01`, to };
}

export interface PartyPickerOption {
  id: string;
  name: string;
  phone: string;
}

/**
 * Focus one party (customer / supplier) — type name or phone, pick
 * from the list; Enter picks the top match, Esc clears. The picked
 * party shows as a chip with a clear ×. Used on both ledger pages
 * so a report can be generated for one specific party.
 */
export function PartyPicker({
  label,
  placeholder,
  options,
  value,
  onPick,
}: {
  label: string;
  placeholder: string;
  options: readonly PartyPickerOption[];
  value: string | null;
  onPick: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const picked = options.find((o) => o.id === value) ?? null;

  const q = query.trim().toLowerCase();
  const matches = !q
    ? options.slice(0, 8)
    : options
        .filter(
          (o) =>
            o.name.toLowerCase().includes(q) ||
            (q.replace(/\D/g, "") !== "" && o.phone.replace(/\D/g, "").includes(q.replace(/\D/g, ""))),
        )
        .slice(0, 8);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open ]);

  if (picked) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted">{label}:</span>
        <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/50 bg-emerald-500/[0.08] px-3 py-1.5 text-sm font-semibold text-ink">
          {picked.name}
          {picked.phone ? <span className="font-normal text-muted">{picked.phone}</span> : null}
          <button
            type="button"
            onClick={() => onPick(null)}
            aria-label={`Clear ${label.toLowerCase()} filter`}
            title="Clear"
            className="rounded-full px-1 leading-none text-muted transition hover:text-ink"
          >
            ×
          </button>
        </span>
      </div>
    );
  }
  return (
    <div ref={boxRef} className="relative w-full max-w-sm">
      <label className="text-sm text-muted">
        {label}
        <input
          type="text"
          className="mt-1 w-full rounded-xl border border-line bg-raised px-3 py-2 text-sm text-ink"
          placeholder={placeholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && matches.length > 0) {
              e.preventDefault();
              onPick(matches[0].id);
              setQuery("");
              setOpen(false);
            } else if (e.key === "Escape") {
              setQuery("");
              setOpen(false);
            }
          }}
          aria-label={placeholder}
        />
      </label>
      {open && matches.length > 0 && (
        <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-xl border border-line bg-panel py-1 shadow-2xl">
          {matches.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                className="block w-full px-3 py-2 text-left text-sm transition hover:bg-raised"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onPick(o.id);
                  setQuery("");
                  setOpen(false);
                }}
              >
                <span className="block font-semibold text-ink">{o.name}</span>
                {o.phone ? (
                  <span className="block text-xs text-muted">{o.phone}</span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Generate Report format menu — CSV (the screen's own table), PDF
 * or Excel (the server export of the same table). One button, one
 * pick; Esc or a tap outside closes it.
 */
export function ReportFormatMenu({
  label,
  onPick,
  disabled,
  prominent = false,
  requiredPermissions = ["export_data"],
}: {
  label: string;
  onPick: (format: LedgerReportFormat) => void;
  disabled?: boolean;
  /** Solid main-button look (Dec 15: the main button must stand
   *  out clearly from the secondary buttons beside it). */
  prominent?: boolean;
  /** Ticks the download needs; the menu hides itself when the
   *  user is known to lack them (owner Dec 22, 2026 — never offer
   *  a download that can only fail). */
  requiredPermissions?: readonly string[];
}) {
  const permissions = useMyPermissions();
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open ]);
  if (!canSeeDownload(permissions, requiredPermissions)) return null;
  const formats: { key: LedgerReportFormat; label: string }[] = [
    { key: "csv", label: "CSV" },
    { key: "pdf", label: "PDF" },
    { key: "xlsx", label: "Excel" },
  ];
  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={
          prominent
            ? "min-h-10 whitespace-nowrap rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-md ring-1 ring-inset ring-white/20 transition hover:bg-emerald-500 disabled:opacity-50"
            : "min-h-10 whitespace-nowrap rounded-xl border-2 border-ink/25 bg-panel px-3.5 py-2 text-sm font-bold text-ink shadow-sm transition hover:bg-raised disabled:opacity-50"
        }
      >
        {label} ▾
      </button>
      {open && (
        <ul
          role="menu"
          className="absolute right-0 z-20 mt-1 w-36 overflow-hidden rounded-xl border border-line bg-panel py-1 shadow-2xl"
        >
          {formats.map((f) => (
            <li key={f.key}>
              <button
                type="button"
                role="menuitem"
                className="block w-full px-3 py-2 text-left text-sm font-semibold text-ink transition hover:bg-raised"
                onClick={() => {
                  setOpen(false);
                  onPick(f.key);
                }}
              >
                {f.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Download a server export (CSV/PDF/Excel) by fetch + blob —
 * never by navigating to the /api URL (owner Dec 22, 2026: a
 * refused download left a counter screen stuck on raw JSON).
 * A refusal shows the plain English popup with Back / Go to
 * Till over the current screen.
 */
export function downloadExportFile(
  kind: string,
  params: Record<string, string>,
  format: LedgerReportFormat,
) {
  const qs = new URLSearchParams({ ...params, format });
  downloadFileSafely(`/api/retail/exports/${kind}?${qs.toString()}`).catch(
    (e: unknown) =>
      showDownloadErrorPopup(
        e instanceof Error ? e.message : friendlyDownloadError({}),
      ),
  );
}

export interface LedgerCardFigure {
  label: string;
  paisa: number;
  /** "balance" figures read red minus outstanding / green plus
   *  advance (Dec 15), with a matching tinted card. */
  tone?: "plain" | "balance";
}

export function LedgerCards({ figures }: { figures: LedgerCardFigure[] }) {
  return (
    <div className="mb-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
      {figures.map((f) => {
        const isBalance = f.tone === "balance";
        const outstanding = isBalance && f.paisa > 0;
        const advance = isBalance && f.paisa < 0;
        return (
          <div
            key={f.label}
            className={`rounded-xl border px-3.5 py-2.5 shadow-sm ${
              outstanding
                ? "border-red-500/40 bg-red-500/[0.06]"
                : advance
                  ? "border-emerald-500/40 bg-emerald-500/[0.07]"
                  : "border-line bg-panel"
            }`}
          >
            <p className="text-[11px] font-semibold uppercase tracking-wide text-faint">
              {f.label}
            </p>
            <p className="mt-0.5 text-lg leading-tight">
              {isBalance ? (
                <LedgerBalanceAmount balancePaisa={f.paisa} />
              ) : (
                <span className="tnum font-extrabold text-ink">
                  {formatPaisa(f.paisa)}
                </span>
              )}
            </p>
          </div>
        );
      })}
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
