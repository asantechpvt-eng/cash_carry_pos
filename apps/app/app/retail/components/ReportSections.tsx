"use client";

// Retail report sections shared by /retail/reports and the dedicated
// Xona-parity pages (Xona full-parity, Nov 2026) — ONE component, ONE
// home: the Sales, Top Selling, Purchases and Other Income pages
// render these same sections, so a figure can never disagree between
// Reports and its own tab. Moving the code changed no query: every
// figure still comes from the same API the section already used.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
  writeRetailBranchSelection,
} from "@/lib/retail-branch-selection";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import { formatPaisa } from "@/lib/money";
import { CashFlowBadge } from "@/lib/CashFlowBadge";
import { cashFlowOfAmount } from "@/lib/cash-flow-label";
import {
  reportPrintGeneratedAt,
  reportPrintPeriod,
} from "@/lib/retail-report-print";
import {
  filterManualProfits,
  filterPurchaseGrns,
  filterTopSelling,
  matchesQuery,
} from "@/lib/retail-list-search";
import { sortTopSellingByUnits, reorderStatusLabel } from "@/lib/retail-top-selling";
import type { RetailCategoryRow } from "@/lib/retail-categories";
import { karachiMonthRange } from "@/lib/retail-dates";
import { shiftIsoDays } from "@/lib/retail-date-filter";
import {
  netUnitPriceAfterDefaultDiscount,
  type DefaultDiscountValue,
} from "@/lib/retail-schemes";
import {
  DeadStockDiscountButton,
  discountLabel,
} from "./DeadStockDiscount";
import {
  FilterDateRange,
  FilterPicker,
  FilterSelect,
  PremiumFilterBar,
  shiftToday,
  useRetailDepartments,
  useRetailSuppliers,
  type PickerOption,
} from "./PremiumFilterBar";
import { NimbusReportFilter } from "./NimbusReportFilter";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Pill,
  StatCard,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  reportThCls,
  reportThNumCls,
  reportTheadCls,
  reportTotalsRowCls,
  trCls,
} from "../../components/ui";
import { useBranchLock } from "./useBranchLock";
import {
  fetchRetailPrinterNames,
  sendRetailHtmlDirect,
} from "@/lib/retail-direct-print";
import { ReportPager, usePagedRows } from "./PagedList";
import {
  SafeDownloadButton,
  fetchPrintHtmlSafely,
  showDownloadErrorPopup,
  useMyPermissions,
} from "./SafeDownload";
import {
  canSeeDownload,
  friendlyDownloadError,
  requiredPermissionsForDownloadUrl,
} from "@/lib/retail-download";
export { ReportPager, usePagedRows };

// ---------------------------------------------------------------------------
// Shared export buttons (Phase 5, Xona parity) — every report section
// offers the same three downloads of the SAME table the screen shows:
// CSV (the pre-existing format), PDF and Excel, fetched from
// GET /api/retail/exports/[kind]?format=… with the section's own
// filters in the query string, so the file always matches the
// figures on screen. Fetched as a blob, never a plain link
// (owner Dec 22, 2026): a refused download must stay on this
// screen with a plain English popup, never raw JSON.
// ---------------------------------------------------------------------------

/** Specific-slice search field (owner Dec 14, 2026: any report
 *  must extract one product / supplier / customer / category).
 *  The section filters its rows with the same text and passes
 *  ?q= to its export, so print/PDF/Excel show only that slice. */
export function ReportSearchField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="block min-w-0 text-[11px] font-semibold uppercase leading-tight tracking-wide text-faint">
      {label}
      <input
        className={inputCls}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
      />
    </label>
  );
}

export function ExportButtons({ base, query }: { base: string; query?: string }) {
  const [printing, setPrinting] = useState(false);
  const permissions = useMyPermissions();
  const downloadUrl = (format: string) => {
    const params = new URLSearchParams(query ?? "");
    params.set("format", format);
    return `${base}?${params.toString()}`;
  };
  // No Export / download tick (or no tick for this report) = no
  // export row at all, Print included — it reads the same gated
  // export route. Display only; the server enforces the ticks.
  if (
    !canSeeDownload(
      permissions,
      requiredPermissionsForDownloadUrl(downloadUrl("csv")),
    )
  ) {
    return null;
  }
  // (237, owner Dec 14) Direct report printing: with an A4 /
  // Report printer configured (Settings -> Printers) the print
  // sheet goes silently to it via QZ Tray; otherwise the sheet
  // opens in a tab with the browser dialog, exactly as before.
  // The sheet is fetched first (Dec 22): a refusal shows the
  // plain English popup here instead of a raw JSON tab, and the
  // tab that does open carries the fetched sheet as a blob.
  const onPrint = async () => {
    if (printing) return;
    setPrinting(true);
    try {
      const html = await fetchPrintHtmlSafely(downloadUrl("print"));
      const names = await fetchRetailPrinterNames().catch(() => ({
        bill: null,
        label: null,
        report: null,
      }));
      if (names.report) {
        const sentTo = await sendRetailHtmlDirect({
          printer: names.report,
          html,
          role: "report",
        });
        if (sentTo) return;
      }
      const blobUrl = URL.createObjectURL(
        new Blob([html], { type: "text/html;charset=utf-8" }),
      );
      window.open(blobUrl, "_blank", "noreferrer");
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (e) {
      showDownloadErrorPopup(
        e instanceof Error ? e.message : friendlyDownloadError({}),
      );
    } finally {
      setPrinting(false);
    }
  };
  // Print (owner Dec 3, 2026: "hr reports ka print nikal skyn";
  // fixed Dec 14, 2026: the Dead Stock section Print printed the
  // WHOLE Stock Health report edge-to-edge, because it called
  // window.print() on the page). Print now opens the SAME export
  // table as a premium print sheet (format=print) — a section
  // button prints only its section, all filtered rows, with
  // proper margins; the full-report button prints the full
  // report. The whole export row is .no-print.
  return (
    <span className="no-print ml-auto flex flex-wrap items-center justify-end gap-2">
      <span className="text-xs text-muted">Export:</span>
      <SafeDownloadButton url={downloadUrl("csv")} className={btnGhostCls}>CSV</SafeDownloadButton>
      <SafeDownloadButton url={downloadUrl("pdf")} className={btnGhostCls}>PDF</SafeDownloadButton>
      <SafeDownloadButton url={downloadUrl("xlsx")} className={btnGhostCls}>Excel</SafeDownloadButton>
      <button type="button" onClick={() => void onPrint()} disabled={printing} className={btnGhostCls}>
        {printing ? "Printing…" : "Print"}
      </button>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Report print shell (owner Dec 3, 2026: "hr reports ka print
// nikal skyn") — the ONE shared print mechanism for every retail
// report. Wrapping a report section in this shell makes
// window.print() print ONLY that report, on A4: the print rules in
// app/globals.css (.report-print-area) hide the app chrome and
// every control, force black on white, and show the print header
// below — shop name (the tenant's own name from /api/me, never
// invented), the report's exact title, the period read from the
// section's own date/month inputs at print time, and the
// printed-at line. On screen the header is invisible and the
// section renders exactly as before.
// ---------------------------------------------------------------------------

export function ReportPrintShell({
  title,
  children,
}: {
  /** The report's exact title (the hub catalog's wording). */
  title: string;
  children: ReactNode;
}) {
  const [shopName, setShopName] = useState<string | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const periodRef = useRef<HTMLSpanElement>(null);
  const generatedRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let live = true;
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (live) setShopName((d?.tenant?.name as string | undefined) ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  // Fill the period + printed-at lines the moment printing starts,
  // from the inputs on screen right then — written straight to the
  // DOM nodes so the print snapshot always carries them.
  useEffect(() => {
    const fill = () => {
      const area = areaRef.current;
      if (!area) return;
      const dates = [...area.querySelectorAll<HTMLInputElement>('input[type="date"]')]
        .map((i) => i.value)
        .filter(Boolean);
      const month =
        area.querySelector<HTMLInputElement>('input[type="month"]')?.value || null;
      if (periodRef.current) {
        const period = reportPrintPeriod({ dates, month }) ?? "";
        const filterLine =
          area.querySelector<HTMLElement>("[data-print-filter-line]")?.dataset
            .printFilterLine ?? "";
        periodRef.current.textContent = [period, filterLine]
          .filter(Boolean)
          .join(" · ");
      }
      if (generatedRef.current) {
        generatedRef.current.textContent = reportPrintGeneratedAt(new Date());
      }
    };
    window.addEventListener("beforeprint", fill);
    return () => window.removeEventListener("beforeprint", fill);
  }, []);

  return (
    <div ref={areaRef} className="report-print-area">
      <div className="report-print-header" aria-hidden>
        {shopName && <div className="report-print-shop">{shopName}</div>}
        <div className="report-print-title">{title}</div>
        <div className="report-print-meta">
          <span ref={periodRef} />
          <span ref={generatedRef} />
        </div>
      </div>
      <div className="space-y-4">{children}</div>
    </div>
  );
}

export function monthRangeDefaults(): { from: string; to: string } {
  // (DoE Train B, Nov 2026) Karachi, not UTC: the old body built
  // "today" from toISOString(), so a Karachi evening was already
  // tomorrow in UTC and the default range dropped same-day sales
  // made after midnight PKT. This is now the same Karachi month
  // the C6/C7 sections already used (karachiMonthRangeDefaults
  // below) — one definition, so the older Sales / Top Selling /
  // Purchases / Other Income sections can never disagree with
  // them about the month.
  return karachiMonthRangeDefaults();
}

// Karachi-correct month defaults (175, Candela C6) — the C6
// report sections use this, and monthRangeDefaults above now
// delegates to it as well (DoE Train B): one Karachi definition
// for every section, so no section's default can drop same-day
// sales made after midnight PKT.
export function karachiMonthRangeDefaults(): { from: string; to: string } {
  return karachiMonthRange();
}

export function karachiToday(): string {
  return karachiMonthRangeDefaults().to;
}

// Monthly sales / profit chart (Phase 5, Xona parity) — Jan–Dec bars
// for the picked year: sales (emerald) beside profit (dark green;
// red below the line when a month loses money). The dashboard owns
// no chart component in this base (DashboardApp draws no charts),
// so this is a small bespoke SVG chart — see the Phase 5 notes for
// the duplication risk if a shared chart lands later. Profit is the
// gross-profit ESTIMATE (revenue − lines at current cost).
// ---------------------------------------------------------------------------

interface MonthlyRow {
  month: string;
  label: string;
  revenue_paisa: number;
  cost_paisa: number | null;
  profit_paisa: number | null;
  bills: number;
}

export function MonthlyChartSection() {
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [months, setMonths] = useState<MonthlyRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ months: MonthlyRow[] }>(`/api/retail/reports/monthly?year=${year}`);
        if (live) {
          setMonths(res.months);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [year]);

  const totals = months?.reduce(
    (t, m) => ({
      revenue: t.revenue + m.revenue_paisa,
      profit: t.profit + (m.profit_paisa ?? 0),
      bills: t.bills + m.bills,
    }),
    { revenue: 0, profit: 0, bills: 0 },
  );

  // SVG geometry: 720×260, left gutter for rupee labels, 24px below
  // the zero line for loss months. LEFT widened 58 -> 96 (Dec 5,
  // owner screenshot): Y-axis labels are end-anchored at LEFT-6 and
  // a value like "Rs 67,900.50" is ~68px wide at 10px font, so the
  // old 52px of room clipped the "Rs" at the SVG's left edge.
  const W = 720;
  const H = 260;
  const LEFT = 96;
  const TOP = 12;
  const BOTTOM = 30;
  const NEG_H = 24;
  const chartH = H - TOP - BOTTOM;
  const maxVal = Math.max(1, ...(months ?? []).map((m) => Math.max(m.revenue_paisa, Math.abs(m.profit_paisa ?? 0))));
  const scale = (chartH - NEG_H) / maxVal;
  const zeroY = TOP + (chartH - NEG_H);
  const slotW = (W - LEFT - 16) / 12;
  const barW = 16;

  return (
    <Card title="Monthly sales & profit">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label className="text-sm text-muted">
          Year
          <input
            type="number"
            className={inputCls}
            value={year}
            min={2000}
            max={2100}
            onChange={(e) => setYear(Number(e.target.value))}
          />
        </label>
        <ExportButtons base="/api/retail/exports/monthly" query={`year=${year}`} />
        <span className="text-xs text-muted">
          Completed sales only. Profit is an estimate — revenue minus lines valued at current product cost.
        </span>
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {months === null && !error && <p className="text-sm text-muted">Loading monthly chart…</p>}
      {months && totals && (
        <>
          <div className="mb-4 grid grid-cols-2 gap-4 xl:grid-cols-3">
            <StatCard label={`Sales ${year}`} value={formatPaisa(totals.revenue)} sub={`${totals.bills} completed bills`} icon={<span aria-hidden>Rs</span>} />
            <StatCard label={`Profit (est.) ${year}`} value={months?.some((m) => m.profit_paisa === null) ? "—" : formatPaisa(totals.profit)} sub="Revenue minus cost at current prices" icon={<span aria-hidden>◈</span>} />
            <StatCard label="Best month" value={months.reduce((b, m) => (m.revenue_paisa > b.revenue_paisa ? m : b), months[0]).label} sub={formatPaisa(Math.max(...months.map((m) => m.revenue_paisa)))} icon={<span aria-hidden>▤</span>} />
          </div>
          {totals.bills === 0 ? (
            <EmptyNote>No completed sales in {year} yet — the chart fills in as bills are paid.</EmptyNote>
          ) : (
            <div className="overflow-x-auto">
              <svg viewBox={`0 0 ${W} ${H}`} className="min-w-[640px] w-full" role="img" aria-label={`Monthly sales and profit chart for ${year}`}>
                {/* Premium (Dec 1): theme-aware grid + gradient
                    bars. The old hardcoded light grays (#e5e7eb /
                    #6b7280) were invisible in the dark theme;
                    profit moves from near-black green to the same
                    amber the dashboard uses. Data identical. */}
                <defs>
                  <linearGradient id="retail-monthly-sales" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#34d399" />
                    <stop offset="100%" stopColor="#059669" />
                  </linearGradient>
                  <linearGradient id="retail-monthly-profit" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#fbbf24" />
                    <stop offset="100%" stopColor="#d97706" />
                  </linearGradient>
                </defs>
                {[0, 0.5, 1].map((f) => {
                  const y = zeroY - maxVal * f * scale;
                  return (
                    <g key={f}>
                      <line x1={LEFT} y1={y} x2={W - 16} y2={y} stroke="var(--color-line, #2a2f3a)" strokeOpacity="0.6" strokeDasharray={f === 0 ? undefined : "3 4"} strokeWidth="1" />
                      <text x={LEFT - 6} y={y + 3} textAnchor="end" fontSize="10" fill="var(--color-faint, #8a93a6)">
                        {formatPaisa(Math.round(maxVal * f))}
                      </text>
                    </g>
                  );
                })}
                <line x1={LEFT} y1={zeroY} x2={W - 16} y2={zeroY} stroke="var(--color-line2, #3a4152)" strokeWidth="1" />
                {months.map((m, i) => {
                  const x = LEFT + i * slotW + (slotW - barW * 2 - 4) / 2;
                  const revH = m.revenue_paisa * scale;
                  const profH = Math.abs(m.profit_paisa ?? 0) * scale;
                  const isPeak = m.revenue_paisa > 0 && m.revenue_paisa === Math.max(...months.map((mm) => mm.revenue_paisa));
                  return (
                    <g key={m.month}>
                      <rect x={x} y={zeroY - revH} width={barW} height={Math.max(revH, 0)} fill="url(#retail-monthly-sales)" rx="3">
                        <title>{`${m.label}: Sales ${formatPaisa(m.revenue_paisa)} · ${m.bills} bills`}</title>
                      </rect>
                      {isPeak && (
                        <text x={x + barW / 2} y={Math.max(10, zeroY - revH - 4)} textAnchor="middle" fontSize="10" fontWeight="700" fill="#34d399">
                          {formatPaisa(m.revenue_paisa)}
                        </text>
                      )}
                      <rect
                        x={x + barW + 4}
                        y={(m.profit_paisa ?? 0) >= 0 ? zeroY - profH : zeroY}
                        width={barW}
                        height={Math.max(profH, 0)}
                        fill={(m.profit_paisa ?? 0) >= 0 ? "url(#retail-monthly-profit)" : "#dc2626"}
                        rx="3"
                      >
                        <title>{`${m.label}: Profit (est.) ${m.profit_paisa === null ? "—" : formatPaisa(m.profit_paisa)}`}</title>
                      </rect>
                      <text x={x + barW + 2} y={H - 10} textAnchor="middle" fontSize="10" fill="var(--color-faint, #8a93a6)">{m.label}</text>
                    </g>
                  );
                })}
              </svg>
              <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
                <span className="flex items-center gap-1.5 rounded-full bg-inset px-2 py-0.5 ring-1 ring-inset ring-line"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-emerald-500" />Sales</span>
                <span className="flex items-center gap-1.5 rounded-full bg-inset px-2 py-0.5 ring-1 ring-inset ring-line"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-400" />Profit (est.)</span>
                <span>Red below the line is a loss month</span>
              </p>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// Purchases report (Phase 5) — goods received notes in the range.
// A GRN is a purchase once POSTED (180); drafts and received-but-
// unposted notes are listed with their status and only posted notes
// add stock. Draft rows carry a Receive button — the same POST the
// Stock page uses — so a draft can be received from the list
// without rebuilding GRN entry; a received note is posted from
// Goods Receipts Posting, linked from the Stock screen.
// ---------------------------------------------------------------------------

interface PurchaseGrn {
  id: string;
  grn_no: string;
  created_at: string;
  supplier_name: string;
  status: string;
  item_count: number;
  total_cost_paisa: number;
  received_at: string | null;
  posted_at: string | null;
}

/** This calendar year's full range — the Purchases page's old
 *  year view, kept as a chip beside Today/Yesterday/Last 7 days/
 *  This month (owner Dec 17, 2026 date filter). */
export function thisYearRange(): { from: string; to: string } {
  const year = shiftToday().slice(0, 4);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

export function PurchasesSection({
  range: controlledRange,
  onRangeChange,
  supplier: controlledSupplier,
  onSupplierChange,
  branch,
}: {
  /** Controlled date range (the Purchases page drives its KPI
   *  cards from the same range, so list and cards can never
   *  disagree). Absent = own state, This month, as Reports had. */
  range?: { from: string; to: string };
  onRangeChange?: (range: { from: string; to: string }) => void;
  /** Controlled supplier, same reason as the range. */
  supplier?: string;
  onSupplierChange?: (supplier: string) => void;
  /** Header branch selection ("all" / branch id / "" = server
   *  decides) — the list, cards and download all follow it. */
  branch?: string;
} = {}) {
  const [ownRange, setOwnRange] = useState(monthRangeDefaults);
  const range = controlledRange ?? ownRange;
  const setRange = onRangeChange ?? setOwnRange;
  const [report, setReport] = useState<{ grns: PurchaseGrn[]; totals: { count: number; posted_count: number; total_cost_paisa: number; posted_cost_paisa?: number; returns_claim_paisa?: number; net_posted_cost_paisa?: number } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receiving, setReceiving] = useState<string | null>(null);
  const [receiveError, setReceiveError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [query, setQuery] = useState("");
  // Premium filter (owner Dec 7): status — draft / received /
  // posted, filtered on screen (the list already holds them all).
  const [status, setStatus] = useState("all");
  // Nimbus filter (owner Dec 7, 2026): one supplier — filtered on
  // screen by supplier name (the list already holds them all),
  // plus GENERATE REPORT (re-reads the list).
  const [ownSupplier, setOwnSupplier] = useState<string>("all");
  const supplier = controlledSupplier ?? ownSupplier;
  const setSupplier = onSupplierChange ?? setOwnSupplier;
  const suppliers = useRetailSuppliers();
  const [generation, setGeneration] = useState(0);
  const visible = useMemo(
    () =>
      filterPurchaseGrns(report?.grns ?? [], query)
        .filter((g) => status === "all" || g.status === status)
        .filter(
          (g) =>
            supplier === "all" ||
            g.supplier_name === suppliers?.find((s) => s.id === supplier)?.label,
        ),
    [report, query, status, supplier, suppliers],
  );
  const statuses = useMemo(
    () => Array.from(new Set((report?.grns ?? []).map((g) => g.status))).sort(),
    [report],
  );

  // "all" travels as no branch (server decides: owner = every
  // branch, branch staff = their own, never a refusal).
  const branchQuery =
    branch && branch !== "" && branch !== "all"
      ? `&branch=${encodeURIComponent(branch)}`
      : "";
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ grns: PurchaseGrn[]; totals: { count: number; posted_count: number; total_cost_paisa: number; posted_cost_paisa?: number; returns_claim_paisa?: number; net_posted_cost_paisa?: number } }>(
          `/api/retail/reports/purchases?from=${range.from}&to=${range.to}${branchQuery}`,
        );
        if (live) {
          setReport(res);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [range, reloadKey, generation, branchQuery]);

  async function receiveDraft(id: string) {
    setReceiving(id);
    setReceiveError(null);
    try {
      await apiPost(`/api/retail/grns/${id}/receive`, {});
      setReloadKey((k) => k + 1);
    } catch (e) {
      setReceiveError((e as Error).message);
    } finally {
      setReceiving(null);
    }
  }

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Purchases report">
      <NimbusReportFilter
        title="Filter"
        range={range}
        onRangeChange={setRange}
        extraDateChips={[
          {
            key: "thisYear",
            label: "This year",
            active:
              range.from === thisYearRange().from &&
              range.to === thisYearRange().to,
            onClick: () => setRange(thisYearRange()),
          },
        ]}
        supplier={{ value: supplier, onChange: setSupplier }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={status !== "all" || query.trim() !== "" || supplier !== "all"}
        onClear={() => {
          setStatus("all");
          setQuery("");
          setSupplier("all");
        }}
        resultText={report ? `${visible.length} of ${report.grns.length} notes` : undefined}
        activeChips={[
          ...(status !== "all"
            ? [{ key: "status", label: `Status: ${status}`, onRemove: () => setStatus("all") }]
            : []),
          ...(supplier !== "all"
            ? [{ key: "supplier", label: `Supplier: ${suppliers?.find((s) => s.id === supplier)?.label ?? supplier}`, onRemove: () => setSupplier("all") }]
            : []),
        ]}
        exportBase="/api/retail/exports/purchases"
        exportQuery={`from=${range.from}&to=${range.to}${branchQuery}${supplier !== "all" ? `&supplier_id=${supplier}` : ""}${status !== "all" ? `&status=${encodeURIComponent(status)}` : ""}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`}
        extra={
          <>
            <span className="text-xs text-muted">
              {report ? `${report.totals.count} notes (${report.totals.posted_count} posted) · ${formatPaisa(report.totals.posted_cost_paisa ?? report.totals.total_cost_paisa)} posted${(report.totals.returns_claim_paisa ?? 0) > 0 ? ` − ${formatPaisa(report.totals.returns_claim_paisa ?? 0)} purchase returns = ${formatPaisa(report.totals.net_posted_cost_paisa ?? 0)} net purchases` : ""}` : ""}
            </span>
            <FilterSelect
              label="Status"
              value={status}
              onChange={setStatus}
              options={[{ value: "all", label: "All statuses" }, ...statuses.map((s) => ({ value: s, label: s }))]}
            />
            <label className="text-sm text-muted">
              Search
              <input
                type="text"
                className={inputCls}
                value={query}
                placeholder="Search by GRN no, supplier or status"
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search purchases"
              />
            </label>
            {report && query.trim() !== "" && (
              <span className="text-xs text-muted">
                {visible.length} of {report.grns.length} notes shown
              </span>
            )}
          </>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      <ErrorBox error={receiveError} onDismiss={() => setReceiveError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading purchases…</p>}
      {report && (
        report.grns.length === 0 ? (
          <EmptyNote>No goods received notes in this range.</EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No goods received notes match this search.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>GRN No</th>
                  <th className={reportThCls}>Date</th>
                  <th className={reportThCls}>Supplier</th>
                  <th className={reportThCls}>Status</th>
                  <th className={reportThNumCls}>Items</th>
                  <th className={reportThNumCls}>Total Cost</th>
                  <th className={reportThCls}>Received</th>
                  <th className={reportThCls}>Action</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((g) => (
                  <tr key={g.grn_no} className={`border-t border-line ${trCls}`}>
                    <td className={`${tdCls} font-medium text-ink`}>{g.grn_no}</td>
                    <td className={tdCls}>{g.created_at.slice(0, 10)}</td>
                    <td className={tdCls}>{g.supplier_name}</td>
                    <td className={tdCls}>{g.status}</td>
                    <td className={tdNumCls}>{g.item_count}</td>
                    <td className={tdNumCls}>{formatPaisa(g.total_cost_paisa)}</td>
                    <td className={tdCls}>{g.received_at?.slice(0, 10) ?? "—"}</td>
                    <td className={tdCls}>
                      {g.status === "draft" || g.status === "received" ? (
                        <button
                          type="button"
                          className={btnGhostCls}
                          disabled={receiving === g.id}
                          onClick={() => void receiveDraft(g.id)}
                        >
                          {receiving === g.id ? "Receiving…" : "Receive (Add Stock)"}
                        </button>
                      ) : (
                        <span className="text-xs text-muted">Posted</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
        )
      )}
    </Card>
  );
}

// Top Selling ranking (Phase 5, Xona parity) — ranked by revenue over
// the window's completed sales, with units, bills, average price and
// profit (est.) per product. The dedicated /retail/top-selling page
// renders this same section; its By units view re-sorts the SAME
// rows (sortTopSellingByUnits) — a display order, never a second
// definition of "top selling".
// ---------------------------------------------------------------------------

interface TopSellingRow {
  rank: number;
  product_id: string;
  product_name: string;
  category: string;
  units_sold: number;
  bills: number;
  avg_price_paisa: number;
  revenue_paisa: number;
  cost_paisa: number | null;
  profit_paisa: number | null;
  stock_qty: number;
  daily_rate: number;
  days_cover: number | null;
  reorder_status: "order" | "low" | "ok" | "unknown";
}

/** Last N shift days ending today — Top Selling's old period
 *  buttons, kept as chips beside Today/Yesterday/Last 7 days/
 *  This month (owner Dec 17, 2026 date filter). */
function lastDaysRange(days: number): { from: string; to: string } {
  const to = shiftToday();
  return { from: shiftIsoDays(to, -(days - 1)), to };
}

export function TopSellingSection({ initialDepartment }: { initialDepartment?: string } = {}) {
  // Default stays the old view: Last 30 days.
  const [range, setRange] = useState(() => lastDaysRange(30));
  // Fast moving items (owner Dec 8, 2026): ranked by units sold by
  // default — the owner wants to see what moves fastest first; the
  // Revenue view re-sorts the same rows.
  const [rankBy, setRankBy] = useState<"revenue" | "units">("units");
  // Premium filter (owner Dec 7): department — the server ranks
  // within the department only ("general" = products with no
  // department). The hub carries its scope here.
  const [department, setDepartment] = useState<string>(initialDepartment ?? "all");
  const departments = useRetailDepartments();
  // Nimbus filter (owner Dec 7, 2026): one item (F1) + GENERATE
  // REPORT (re-runs the ranking).
  const [item, setItem] = useState<PickerOption | null>(null);
  const [generation, setGeneration] = useState(0);
  // Fast moving items (owner Dec 8, 2026): category — the server
  // ranks within the category only ("uncategorised" = blank/NULL
  // category). Options come from the derived categories list.
  const [category, setCategory] = useState<string>("all");
  const [categories, setCategories] = useState<RetailCategoryRow[] | null>(null);
  // Branch Switcher (owner Dec 8, 2026): "all" or one branch id. The
  // header switcher owns the selection: this picker follows it (URL
  // ?branch=, stored selection, change event) and writes through the
  // same shared selection so the header badge stays in sync. Shown
  // only when the tenant has more than one branch.
  const [branch, setBranchState] = useState<string>(() => {
    if (typeof window === "undefined") return "all";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "all";
  });
  const setBranch = useCallback((next: string) => {
    setBranchState(next);
    writeRetailBranchSelection(next);
  }, []);
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranchState(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranchState(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  // "Needs order only" — show just the rows whose cover is under
  // 14 days (Order now + Low stock), so the owner sees at a glance
  // what to buy before the shelf runs out.
  const [needsOrderOnly, setNeedsOrderOnly] = useState(false);
  const [report, setReport] = useState<{ rows: TopSellingRow[]; totals: { revenue_paisa: number; profit_paisa: number | null; units_sold: number; bills: number }; branches: { id: string; name: string }[]; branch_filter: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{ categories: RetailCategoryRow[] }>("/api/retail/categories");
        if (live) setCategories(res.categories);
      } catch {
        if (live) setCategories([]);
      }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (department !== "all") query.set("department", department);
        if (category !== "all") query.set("category", category);
        if (branch !== "all") query.set("branch", branch);
        const res = await apiGet<{ rows: TopSellingRow[]; totals: { revenue_paisa: number; profit_paisa: number | null; units_sold: number; bills: number }; branches: { id: string; name: string }[]; branch_filter: string }>(
          `/api/retail/reports/top-selling?${query.toString()}`,
        );
        if (live) {
          setReport({
            rows: res.rows,
            totals: res.totals,
            branches: res.branches ?? [],
            branch_filter: res.branch_filter ?? "all",
          });
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => { live = false; };
  }, [range, department, category, branch, generation]);

  const rows = report === null ? [] : rankBy === "units" ? sortTopSellingByUnits(report.rows) : report.rows;
  const searched = useMemo(() => filterTopSelling(rows, query), [rows, query]);
  const visible = useMemo(
    () => {
      const picked = item === null ? searched : searched.filter((r) => r.product_id === item.id);
      return needsOrderOnly ? picked.filter((r) => r.reorder_status === "order" || r.reorder_status === "low") : picked;
    },
    [searched, item, needsOrderOnly],
  );
  const needsOrderCount = rows.filter((r) => r.reorder_status === "order" || r.reorder_status === "low").length;

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Top selling products">
      <NimbusReportFilter
        title="Filter top sellers"
        range={range}
        onRangeChange={setRange}
        extraDateChips={[30, 90].map((d) => ({
          key: `last${d}`,
          label: `Last ${d} days`,
          active:
            range.from === lastDaysRange(d).from &&
            range.to === lastDaysRange(d).to,
          onClick: () => setRange(lastDaysRange(d)),
        }))}
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        department={{ value: department, onChange: setDepartment }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={department !== "all" || category !== "all" || branch !== "all" || needsOrderOnly || query.trim() !== "" || item !== null || range.from !== lastDaysRange(30).from || range.to !== lastDaysRange(30).to}
        onClear={() => {
          setRange(lastDaysRange(30));
          setDepartment("all");
          setCategory("all");
          setBranch("all");
          setNeedsOrderOnly(false);
          setQuery("");
          setItem(null);
        }}
        resultText={report ? `${visible.length} of ${report.rows.length} products` : undefined}
        activeChips={[
          ...(item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(branch !== "all"
            ? [{ key: "branch", label: `Branch: ${report?.branches.find((b) => b.id === branch)?.name ?? branch}`, onRemove: () => setBranch("all") }]
            : []),
          ...(department !== "all"
            ? [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]
            : []),
          ...(category !== "all"
            ? [{ key: "category", label: `Category: ${category === "uncategorised" ? "Uncategorised" : category}`, onRemove: () => setCategory("all") }]
            : []),
          ...(needsOrderOnly
            ? [{ key: "needs-order", label: "Needs order only", onRemove: () => setNeedsOrderOnly(false) }]
            : []),
        ]}
        exportBase="/api/retail/exports/top-selling"
        exportQuery={`from=${range.from}&to=${range.to}${branch !== "all" ? `&branch=${branch}` : ""}${department !== "all" ? `&department=${department}` : ""}${category !== "all" ? `&category=${encodeURIComponent(category)}` : ""}${(query.trim() || item?.label) ? `&q=${encodeURIComponent(query.trim() || item?.label || "")}` : ""}`}
        extra={
          <>
            <span className="text-sm text-muted">Ranked by:</span>
            <button
              type="button"
              onClick={() => setRankBy("revenue")}
              className={rankBy === "revenue" ? btnCls : btnGhostCls}
              aria-pressed={rankBy === "revenue"}
            >
              Revenue
            </button>
            <button
              type="button"
              onClick={() => setRankBy("units")}
              className={rankBy === "units" ? btnCls : btnGhostCls}
              aria-pressed={rankBy === "units"}
            >
              Units sold
            </button>
            {report !== null && report.branches.length > 1 && branchLock.canSwitch && (
              <FilterSelect
                label="Branch"
                value={branch}
                onChange={setBranch}
                options={[
                  { value: "all", label: "All branches" },
                  ...report.branches.map((b) => ({ value: b.id, label: b.name })),
                ]}
              />
            )}
            {categories !== null && categories.length > 0 && (
              <FilterSelect
                label="Category"
                value={category}
                onChange={setCategory}
                options={[
                  { value: "all", label: "All categories" },
                  ...categories.map((c) => ({
                    value: c.category === "" ? "uncategorised" : c.category,
                    label: `${c.label} (${c.product_count})`,
                  })),
                ]}
              />
            )}
            <label className="flex items-center gap-2 text-sm text-muted">
              <input
                type="checkbox"
                checked={needsOrderOnly}
                onChange={(e) => setNeedsOrderOnly(e.target.checked)}
                aria-label="Show only items that need ordering"
              />
              Needs order only
            </label>
            <label className="text-sm text-muted">
              Search
              <input
                type="text"
                className={inputCls}
                value={query}
                placeholder="Search by product name"
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search top selling products"
              />
            </label>
            <span className="text-xs text-muted">Ranked by {rankBy === "units" ? "units sold" : "revenue"} — the same products, the same figures, only the order changes. Profit is an estimate — revenue minus lines valued at current product cost. Days cover = current stock ÷ daily sale rate: under 7 days means order now, under 14 days means low stock.</span>
          </>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading top sellers…</p>}
      {report && (
        report.rows.length === 0 ? (
          <EmptyNote>No completed sales in this period.</EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No products match this search.</EmptyNote>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">
              Top {rows.length} products: {formatPaisa(report.totals.revenue_paisa)} revenue · {report.totals.profit_paisa === null ? "—" : formatPaisa(report.totals.profit_paisa)} profit (est.) · {report.totals.units_sold} units
              {query.trim() !== "" && ` · ${visible.length} shown`}
              {needsOrderCount > 0 && ` · ${needsOrderCount} need ordering`}
            </p>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThNumCls}>Rank</th>
                    <th className={reportThCls}>Product</th>
                    <th className={reportThNumCls}>Units Sold</th>
                    <th className={reportThNumCls}>Bills</th>
                    <th className={reportThNumCls}>Avg Price</th>
                    <th className={reportThNumCls}>Revenue</th>
                    <th className={reportThNumCls}>Profit (est.)</th>
                    <th className={reportThNumCls}>Current Stock</th>
                    <th className={reportThNumCls}>Daily Sale</th>
                    <th className={reportThNumCls}>Days Cover</th>
                    <th className={reportThCls}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((r) => (
                    <tr key={r.product_id} className={`border-t border-line ${trCls}`}>
                      <td className={`${tdNumCls} font-semibold text-ink`}>{r.rank}</td>
                      <td className={tdCls}>{r.product_name}</td>
                      <td className={tdNumCls}>{r.units_sold}</td>
                      <td className={tdNumCls}>{r.bills}</td>
                      <td className={tdNumCls}>{formatPaisa(r.avg_price_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.revenue_paisa)}</td>
                      <td className={tdNumCls}>{r.profit_paisa === null ? "—" : formatPaisa(r.profit_paisa)}</td>
                      <td className={tdNumCls}>{r.stock_qty}</td>
                      <td className={tdNumCls}>{r.daily_rate}</td>
                      <td className={tdNumCls}>{r.days_cover === null ? "—" : r.days_cover}</td>
                      <td className={tdCls}>
                        <Pill tone={r.reorder_status === "order" ? "red" : r.reorder_status === "low" ? "amber" : r.reorder_status === "ok" ? "green" : "neutral"}>
                          {reorderStatusLabel(r.reorder_status)}
                        </Pill>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            {rowsPaging.pager}
            </div>
          </>
        )
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Slow / Dead Stock (T9 3.7) — the Top Selling page's second tab.
// One ranked list from the SAME stock-health report Reports shows
// (dead stock first — never-sold, then longest idle — then the
// slowest sellers of the last 30 days), so the two screens can
// never disagree. Each row carries its last sale, days since
// sale, quantity + value locked on the shelf, and a Markdown
// link for clearance pricing.
// ---------------------------------------------------------------------------

interface SlowStockRow {
  product_id: string;
  sku: string;
  name: string;
  base_unit: string;
  stock_qty: number;
  stock_value_paisa: number;
  last_sale_date: string | null;
  units_sold_30d: number;
  days_since_last_sale: number | null;
  dead: boolean;
  category: string | null;
  retail_price_paisa: number;
  default_discount?: DefaultDiscountValue | null;
}

export function SlowStockSection() {
  const [report, setReport] = useState<{
    slow_stock: SlowStockRow[];
    settings: { retail_dead_stock_days: number };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [windowDays, setWindowDays] = useState(30);
  const [refreshTick, setRefreshTick] = useState(0);
  // Branch scope follows the header switcher (owner) / own branch
  // (staff — the server enforces the same lock).
  const [branch, setBranch] = useState<string>(() => readStoredRetailBranch() ?? "all");
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranch(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranch(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          report: {
            slow_stock: SlowStockRow[];
            settings: { retail_dead_stock_days: number };
          };
        }>(`/api/retail/reports/stock-health?window_days=${windowDays}${branch !== "all" ? `&branch=${encodeURIComponent(branch)}` : ""}`);
        if (live) {
          setReport(res.report);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [refreshTick, branch, windowDays]);

  const rows = report?.slow_stock ?? [];
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) => r.name.toLowerCase().includes(q) || r.sku.toLowerCase().includes(q),
    );
  }, [rows, query]);
  const deadDays = report?.settings.retail_dead_stock_days ?? 90;
  const lockedValue = visible.reduce((s, r) => s + r.stock_value_paisa, 0);

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Slow / Dead Stock">
      <p className="no-print mb-4 max-w-3xl text-sm leading-relaxed text-muted">
        Stock that is not moving: dead stock first (no sale in {deadDays} days, or
        never sold), then the slowest sellers of the selected period. Value is at batch
        cost — the money locked on the shelf. Use Markdown or a Default Discount
        to clear it.
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="text-sm text-muted">
          Search
          <input
            type="text"
            className={inputCls}
            value={query}
            placeholder="Search by product name or SKU"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search slow stock products"
          />
        </label>
        <label className="text-sm text-muted">
          Average period
          <select className={inputCls} value={windowDays} onChange={(e) => setWindowDays(Number(e.target.value))} aria-label="Average period">
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        </label>
        <Link href="/retail/stock/markdown" className={btnGhostCls}>
          Open Markdown
        </Link>
        <ExportButtons base="/api/retail/exports/stock-health" query={`section=slowstock&window_days=${windowDays}${branch !== "all" ? `&branch=${branch}` : ""}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
      </div>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {report === null && !error && <p className="text-sm text-muted">Loading slow stock…</p>}
      {report && (
        rows.length === 0 ? (
          <EmptyNote>Every stocked product has sold recently — no slow or dead stock.</EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No products match this search.</EmptyNote>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">
              {rows.length} slow/dead product{rows.length === 1 ? "" : "s"} ·{" "}
              {formatPaisa(lockedValue)} locked at batch cost
              {query.trim() !== "" && ` · ${visible.length} shown`}
            </p>
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={reportTheadCls}>
                  <tr>
                    <th className={reportThCls}>Product</th>
                    <th className={reportThCls}>Status</th>
                    <th className={reportThCls}>Last Sale</th>
                    <th className={reportThNumCls}>Days Since Sale</th>
                    <th className={reportThNumCls}>Sold ({windowDays}d)</th>
                    <th className={reportThNumCls}>On Hand</th>
                    <th className={reportThNumCls}>Value Locked</th>
                    <th className={reportThCls}>Discount</th>
                    <th className={reportThCls}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rowsPaging.paged.map((r) => (
                    <tr key={r.product_id} className={`border-t border-line ${trCls}`}>
                      <td className={tdCls}>
                        <span className="block font-medium text-ink">{r.name}</span>
                        <span className="block text-xs text-muted">{r.sku}</span>
                      </td>
                      <td className={tdCls}>
                        {r.dead ? (
                          <span className="font-semibold text-red-400">Dead</span>
                        ) : (
                          <span className="font-semibold text-amber-400">Slow</span>
                        )}
                      </td>
                      <td className={tdCls}>{r.last_sale_date ?? "Never sold"}</td>
                      <td className={tdNumCls}>
                        {r.days_since_last_sale === null ? "—" : r.days_since_last_sale}
                      </td>
                      <td className={tdNumCls}>{r.units_sold_30d}</td>
                      <td className={tdNumCls}>
                        {r.stock_qty} {r.base_unit}
                      </td>
                      <td className={tdNumCls}>{formatPaisa(r.stock_value_paisa)}</td>
                      <td className={tdCls}>
                        {r.default_discount ? (
                          <>
                            <span className="mr-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-xs font-semibold text-emerald-300">Discounted</span><span className="font-semibold text-emerald-400">{discountLabel(r.default_discount)}</span>
                            <span className="block text-xs text-muted">Net {formatPaisa(netUnitPriceAfterDefaultDiscount(r.retail_price_paisa, r.default_discount))}</span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={tdCls}>
                        <span className="flex flex-wrap items-center gap-3">
                          <Link
                            href="/retail/stock/markdown"
                            className="font-semibold text-emerald-400 hover:underline"
                          >
                            Markdown →
                          </Link>
                          <DeadStockDiscountButton
                            productId={r.product_id}
                            productName={r.name}
                            retailPricePaisa={r.retail_price_paisa}
                            current={r.default_discount ?? null}
                            onSaved={() => setRefreshTick((t) => t + 1)}
                          />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            {rowsPaging.pager}
            </div>
          </>
        )
      )}
    </Card>
  );
}

interface ManualProfit {
  id: string;
  profit_date: string;
  source: string;
  note: string | null;
  amount_paisa: number;
  created_by_name: string | null;
  created_at: string;
}

export function ManualProfitsSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [records, setRecords] = useState<ManualProfit[] | null>(null);
  const [totals, setTotals] = useState<{ count: number; total_paisa: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [source, setSource] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const visible = useMemo(
    () => filterManualProfits(records ?? [], query),
    [records, query],
  );

  const load = async () => {
    try {
      const res = await apiGet<{ records: ManualProfit[]; totals: { count: number; total_paisa: number } }>(
        `/api/retail/reports/manual-profits?from=${range.from}&to=${range.to}`,
      );
      setRecords(res.records);
      setTotals(res.totals);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    let live = true;
    (async () => { if (live) await load(); })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSaving(true);
    try {
      await apiPost("/api/retail/reports/manual-profits", {
        profitDate: date,
        source,
        note: note || undefined,
        amount,
      });
      setSource("");
      setAmount("");
      setNote("");
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Other income">
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={false}>
        <FilterDateRange range={range} onChange={setRange} />
        <ExportButtons base="/api/retail/exports/manual-profits" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
        <span className="text-xs text-muted">
          Hand-recorded profit, not from sales — {totals ? <>{totals.count} records · {formatPaisa(totals.total_paisa)} total<CashFlowBadge direction={cashFlowOfAmount(totals.total_paisa)} /></> : ""}
        </span>
        <label className="text-sm text-muted">
          Search
          <input
            type="text"
            className={inputCls}
            value={query}
            placeholder="Search by source, note or recorded by"
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search other income"
          />
        </label>
        {records && query.trim() !== "" && (
          <span className="text-xs text-muted">
            {visible.length} of {records.length} records shown
          </span>
        )}
      </PremiumFilterBar>
      <form onKeyDown={handleEnterToNextField} onSubmit={submit} className="mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-line bg-inset/50 px-3.5 py-3">
        <label className="text-sm text-muted">
          Date
          <input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
        <label className="text-sm text-muted">
          Source
          <input type="text" className={inputCls} value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. Side sale — counter" maxLength={120} required />
        </label>
        <label className="text-sm text-muted">
          Amount (Rs)
          <input type="text" className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="1250.50" inputMode="decimal" required />
          <span className="block text-xs text-muted">Money in shows <span className="font-bold text-emerald-600">Cash+</span> (green) in the list and exports.</span>
        </label>
        <label className="text-sm text-muted">
          Note
          <input type="text" className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" maxLength={500} />
        </label>
        <button type="submit" className={btnCls} disabled={saving}>{saving ? "Saving…" : "Add profit"}</button>
      </form>
      <ErrorBox error={formError} onDismiss={() => setFormError(null)} />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {records === null && !error && <p className="text-sm text-muted">Loading other income…</p>}
      {records && (
        records.length === 0 ? (
          <EmptyNote>No other income records in this range. Add one above when the shop earns profit outside the till.</EmptyNote>
        ) : visible.length === 0 ? (
          <EmptyNote>No other income records match this search.</EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Date</th>
                  <th className={reportThCls}>Source</th>
                  <th className={reportThCls}>Note</th>
                  <th className={reportThNumCls}>Amount</th>
                  <th className={reportThCls}>Recorded By</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((r) => (
                  <tr key={r.id} className={`border-t border-line ${trCls}`}>
                    <td className={tdCls}>{r.profit_date}</td>
                    <td className={tdCls}>{r.source}</td>
                    <td className={tdCls}>{r.note ?? "—"}</td>
                    <td className={`${tdNumCls} font-semibold ${r.amount_paisa < 0 ? "text-red-500" : "text-emerald-600"}`}>{formatPaisa(r.amount_paisa)}<CashFlowBadge direction={cashFlowOfAmount(r.amount_paisa)} /></td>
                    <td className={tdCls}>{r.created_by_name ?? "—"}</td>
                  </tr>
                ))}
                <tr className={`border-t border-line ${trCls} font-semibold`}>
                  <td className={tdCls}>Total</td>
                  <td className={tdCls}>{totals?.count} records</td>
                  <td className={tdCls} />
                  <td className={`${tdNumCls} font-semibold ${(totals?.total_paisa ?? 0) < 0 ? "text-red-500" : "text-emerald-600"}`}>{formatPaisa(totals?.total_paisa ?? 0)}<CashFlowBadge direction={cashFlowOfAmount(totals?.total_paisa ?? 0)} /></td>
                  <td className={tdCls} />
                </tr>
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
        )
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Cashier exceptions (165, Phase 2) — voids, discounts and supervisor
// overrides per cashier per day. Owner/supervisor only (the API
// refuses cashiers): a cashier must never see another cashier's
// voids. An override is a supervisor-PIN void, read from the audit
// trail, so the count can never be edited after the fact.
// ---------------------------------------------------------------------------

interface ExceptionRow {
  cashier_user_id: string;
  cashier_name: string | null;
  business_date: string;
  voids_count: number;
  voids_paisa: number;
  discounts_count: number;
  discounts_paisa: number;
  overrides_count: number;
  overrides_paisa: number;
}

export function ExceptionsSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [rows, setRows] = useState<ExceptionRow[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiGet<{ rows: ExceptionRow[] }>(
        `/api/retail/reports/exceptions?from=${range.from}&to=${range.to}`,
      );
      setRows(res.rows);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  useEffect(() => {
    let live = true;
    (async () => { if (live) await load(); })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  const visibleRows = (rows ?? []).filter((r) => matchesQuery([r.cashier_name, r.business_date], query));
  const totals = visibleRows.reduce(
    (t, r) => ({
      voids_count: t.voids_count + r.voids_count,
      voids_paisa: t.voids_paisa + r.voids_paisa,
      discounts_count: t.discounts_count + r.discounts_count,
      discounts_paisa: t.discounts_paisa + r.discounts_paisa,
      overrides_count: t.overrides_count + r.overrides_count,
      overrides_paisa: t.overrides_paisa + r.overrides_paisa,
    }),
    { voids_count: 0, voids_paisa: 0, discounts_count: 0, discounts_paisa: 0, overrides_count: 0, overrides_paisa: 0 },
  );

  const rowsPaging = usePagedRows(visibleRows);
  return (
    <Card title="Cashier exceptions">
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={query.trim() !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search cashier" value={query} onChange={setQuery} placeholder="Cashier name or date" />
        <ExportButtons base="/api/retail/exports/exceptions" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
        <span className="text-xs text-muted">
          Voids, discounts and supervisor overrides per cashier per day — {rows === null ? "" : `${visibleRows.length} rows · `}
          {totals.voids_count} voids · {formatPaisa(totals.voids_paisa)} · {totals.discounts_count} discounts ·{" "}
          {formatPaisa(totals.discounts_paisa)}
        </span>
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {rows !== null && visibleRows.length === 0 && (
        <EmptyNote>No voids, discounts or supervisor overrides in this period.</EmptyNote>
      )}
      {rows !== null && visibleRows.length > 0 && (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Date</th>
                <th className={reportThCls}>Cashier</th>
                <th className={reportThNumCls}>Voids</th>
                <th className={reportThNumCls}>Void amount</th>
                <th className={reportThNumCls}>Discounts</th>
                <th className={reportThNumCls}>Discount amount</th>
                <th className={reportThNumCls}>Overrides</th>
                <th className={reportThNumCls}>Override amount</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r) => (
                <tr key={`${r.cashier_user_id}::${r.business_date}`} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{r.business_date}</td>
                  <td className={tdCls}>{r.cashier_name ?? "—"}</td>
                  <td className={tdNumCls}>{r.voids_count === 0 ? <span className="text-faint">0</span> : <span className="font-semibold text-red-300">{r.voids_count}</span>}</td>
                  <td className={tdNumCls}>{r.voids_paisa === 0 ? "—" : formatPaisa(r.voids_paisa)}</td>
                  <td className={tdNumCls}>{r.discounts_count === 0 ? <span className="text-faint">0</span> : r.discounts_count}</td>
                  <td className={tdNumCls}>{r.discounts_paisa === 0 ? "—" : formatPaisa(r.discounts_paisa)}</td>
                  <td className={tdNumCls}>{r.overrides_count === 0 ? <span className="text-faint">0</span> : r.overrides_count}</td>
                  <td className={tdNumCls}>{r.overrides_paisa === 0 ? "—" : formatPaisa(r.overrides_paisa)}</td>
                </tr>
              ))}
              <tr className={`border-t border-line ${trCls} font-semibold`}>
                <td className={tdCls}>Total</td>
                <td className={tdCls} />
                <td className={tdNumCls}>{totals.voids_count}</td>
                <td className={tdNumCls}>{formatPaisa(totals.voids_paisa)}</td>
                <td className={tdNumCls}>{totals.discounts_count}</td>
                <td className={tdNumCls}>{formatPaisa(totals.discounts_paisa)}</td>
                <td className={tdNumCls}>{totals.overrides_count}</td>
                <td className={tdNumCls}>{formatPaisa(totals.overrides_paisa)}</td>
              </tr>
            </tbody>
          </table>
        {rowsPaging.pager}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Missed sales (Dec 1, Candela completion T3 — Candela O6):
// items customers asked for that the shop could not sell,
// recorded from the counter's Product List popup. The purchasing
// demand signal: what to stock next, and how often it was asked.
// ---------------------------------------------------------------------------

interface MissedSaleReportRow {
  id: string;
  product_id: string | null;
  product_name: string;
  qty: string;
  note: string | null;
  cashier_name: string | null;
  created_at: string;
}

interface MissedSaleTopRow {
  product_name: string;
  times: number;
  total_qty: string;
}

function missedDateTime(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

export function MissedSalesSection() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [rows, setRows] = useState<MissedSaleReportRow[] | null>(null);
  const [top, setTop] = useState<MissedSaleTopRow[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await apiGet<{
          rows: MissedSaleReportRow[];
          top: MissedSaleTopRow[];
        }>(`/api/retail/missed-sales?from=${range.from}&to=${range.to}`);
        if (live) {
          setRows(res.rows);
          setTop(res.top);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range]);

  const visibleRows = (rows ?? []).filter((r) => matchesQuery([r.product_name, r.note, r.cashier_name], query));
  const visibleTop = top.filter((t) => matchesQuery([t.product_name], query));
  const rowsPaging = usePagedRows(visibleRows);
  return (
    <Card title="Missed Sales">
      <PremiumFilterBar defaultCollapsed title="Filter" hasActiveFilters={query.trim() !== ""}>
        <FilterDateRange range={range} onChange={setRange} />
        <ReportSearchField label="Search product" value={query} onChange={setQuery} placeholder="Product, note or cashier" />
        <ExportButtons base="/api/retail/exports/missed-sales" query={`from=${range.from}&to=${range.to}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ""}`} />
        <span className="text-xs text-muted">
          Items customers asked for that could not be sold — recorded at the counter.
          {rows !== null && ` ${visibleRows.length} recorded in this period.`}
        </span>
      </PremiumFilterBar>
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {rows !== null && visibleRows.length === 0 && (
        <EmptyNote>No missed sales recorded in this period.</EmptyNote>
      )}
      {visibleTop.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {visibleTop.map((t) => (
            <span
              key={t.product_name}
              className="rounded-full border border-line bg-inset/50 px-2.5 py-1 text-xs font-semibold text-ink"
              title="Most asked — a purchasing signal"
            >
              {t.product_name} · asked {t.times}× · qty {t.total_qty}
            </span>
          ))}
        </div>
      )}
      {rows !== null && visibleRows.length > 0 && (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>When</th>
                <th className={reportThCls}>Product asked</th>
                <th className={reportThNumCls}>Qty</th>
                <th className={reportThCls}>Note</th>
                <th className={reportThCls}>Cashier</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r) => (
                <tr key={r.id} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{missedDateTime(r.created_at)}</td>
                  <td className={tdCls}>
                    {r.product_name}
                    {r.product_id && (
                      <span className="ml-1.5 rounded-full bg-amber-500/15 px-1.5 py-px text-[10px] font-bold text-amber-300">
                        In catalog
                      </span>
                    )}
                  </td>
                  <td className={tdNumCls}>{r.qty}</td>
                  <td className={tdCls}>{r.note ?? "—"}</td>
                  <td className={tdCls}>{r.cashier_name ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        {rowsPaging.pager}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Discounted items detail (190, Candela completion T7 — Candela
// J23): every completed sale line in the period whose per-line
// discount is above zero — product, qty, rate before the
// discount, the discount and the net line total, with the
// bill's cashier. Figures are the stored line values (gross =
// net + discount); bill-level discounts are not spread.
// ---------------------------------------------------------------------------

interface DiscountedItemRow {
  sale_id: string;
  sale_date: string;
  cashier_name: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  unit_price_paisa: number;
  gross_paisa: number;
  discount_paisa: number;
  line_total_paisa: number;
  scheme_name?: string | null;
}

interface DiscountedItemsTotals {
  lines: number;
  bills: number;
  qty: number;
  gross_paisa: number;
  discount_paisa: number;
  net_paisa: number;
}

export function DiscountedItemsSection({ initialDepartment }: { initialDepartment?: string } = {}) {
  const [range, setRange] = useState(monthRangeDefaults);
  const [rows, setRows] = useState<DiscountedItemRow[] | null>(null);
  const [totals, setTotals] = useState<DiscountedItemsTotals | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Premium filters (owner Dec 7): specific item (on screen — the
  // totals below recompute for that item, bills included) and
  // department (server). The hub carries its scope here.
  const [item, setItem] = useState<PickerOption | null>(null);
  const [department, setDepartment] = useState<string>(initialDepartment ?? "all");
  // Nimbus filter (owner Dec 7, 2026): GENERATE REPORT re-runs the
  // list. The item now filters server-side too, so the download
  // matches the screen.
  const [generation, setGeneration] = useState(0);
  const departments = useRetailDepartments();
  const visible = useMemo(
    () => (rows ?? []).filter((r) => item === null || r.product_name === item.label),
    [rows, item],
  );
  const visibleTotals = useMemo<DiscountedItemsTotals | null>(() => {
    if (item === null) return totals;
    return {
      lines: visible.length,
      bills: new Set(visible.map((r) => r.sale_id)).size,
      qty: visible.reduce((s, r) => s + r.qty, 0),
      gross_paisa: visible.reduce((s, r) => s + r.gross_paisa, 0),
      discount_paisa: visible.reduce((s, r) => s + r.discount_paisa, 0),
      net_paisa: visible.reduce((s, r) => s + r.line_total_paisa, 0),
    };
  }, [visible, totals, item]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (department !== "all") query.set("department", department);
        if (item) query.set("product_id", item.id);
        const res = await apiGet<{
          rows: DiscountedItemRow[];
          totals: DiscountedItemsTotals;
        }>(`/api/retail/reports/discounted-items?${query.toString()}`);
        if (live) {
          setRows(res.rows);
          setTotals(res.totals);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range, department, item, generation]);

  const rowsPaging = usePagedRows(visible);
  return (
    <Card title="Discounted Items Detail">
      <NimbusReportFilter
        title="Filter"
        range={range}
        onRangeChange={setRange}
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        department={{ value: department, onChange: setDepartment }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={item !== null || department !== "all"}
        onClear={() => {
          setItem(null);
          setDepartment("all");
        }}
        resultText={rows !== null ? `${visible.length} of ${rows.length} lines` : undefined}
        activeChips={[
          ...(item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(department !== "all"
            ? [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]
            : []),
        ]}
        exportBase="/api/retail/exports/discounted-items"
        exportQuery={`from=${range.from}&to=${range.to}${department !== "all" ? `&department=${department}` : ""}${item ? `&product_id=${item.id}` : ""}`}
        extra={
          <span className="text-xs text-muted">
            Every bill line sold below its rate in this period.
            {visibleTotals !== null && ` ${visibleTotals.lines} lines on ${visibleTotals.bills} bills · ${formatPaisa(visibleTotals.discount_paisa)} given in line discounts.`}
          </span>
        }
      />
      <ErrorBox error={error} onDismiss={() => setError(null)} />
      {rows !== null && visible.length === 0 && (
        <EmptyNote>No discounted lines in this period.</EmptyNote>
      )}
      {visible.length > 0 && visibleTotals !== null && (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Date</th>
                <th className={reportThCls}>Product</th>
                <th className={reportThNumCls}>Qty</th>
                <th className={reportThNumCls}>Rate</th>
                <th className={reportThNumCls}>Gross</th>
                <th className={reportThNumCls}>Discount</th>
                <th className={reportThNumCls}>Net</th>
                <th className={reportThCls}>Scheme</th>
                <th className={reportThCls}>Cashier</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r, i) => (
                <tr key={`${r.sale_id}-${i}`} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{r.sale_date}</td>
                  <td className={tdCls}>
                    {r.product_name}
                    {r.unit_name && <span className="text-faint"> · {r.unit_name}</span>}
                  </td>
                  <td className={tdNumCls}>{r.qty}</td>
                  <td className={tdNumCls}>{formatPaisa(r.unit_price_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.gross_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.discount_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.line_total_paisa)}</td>
                  <td className={tdCls}>{r.scheme_name ?? "—"}</td>
                  <td className={tdCls}>{r.cashier_name}</td>
                </tr>
              ))}
              <tr className={`border-t border-line ${trCls} font-semibold`}>
                <td className={tdCls}>Total</td>
                <td className={tdCls} />
                <td className={tdNumCls}>{visibleTotals.qty}</td>
                <td className={tdNumCls} />
                <td className={tdNumCls}>{formatPaisa(visibleTotals.gross_paisa)}</td>
                <td className={tdNumCls}>{formatPaisa(visibleTotals.discount_paisa)}</td>
                <td className={tdNumCls}>{formatPaisa(visibleTotals.net_paisa)}</td>
                <td className={tdCls} />
                <td className={tdCls} />
              </tr>
            </tbody>
          </table>
        {rowsPaging.pager}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Return Items Report (owner Dec 3, 2026: "reports mn mjy clearly
// kahi b pta ni lg raha return items ki report ka") — every item
// customers returned in the period, from all return sources:
// bill returns, returns on a new bill (exchange), manual returns
// without a bill, and return lines on bills. Same table as the
// CSV / PDF / Excel export; printable through ReportPrintShell.
// ---------------------------------------------------------------------------

interface ReturnItemRow {
  return_date: string;
  return_no: string;
  product_name: string;
  unit_name: string | null;
  qty: number;
  rate_paisa: number;
  amount_paisa: number;
  customer_name: string;
  return_type: string;
  return_type_label: string;
  reason: string;
}

interface ReturnItemsTotals {
  lines: number;
  returns: number;
  qty: number;
  amount_paisa: number;
}

export function ReturnItemsSection({ initialDepartment }: { initialDepartment?: string } = {}) {
  const [range, setRange] = useState(() => {
    const today = karachiToday();
    return { from: today, to: today };
  });
  const [search, setSearch] = useState("");
  // Premium filters (owner Dec 7): specific item (the picker sets
  // the server search to that item's name) and department (server).
  // The hub carries its scope here.
  const [item, setItem] = useState<PickerOption | null>(null);
  const [department, setDepartment] = useState<string>(initialDepartment ?? "all");
  // Nimbus filter (owner Dec 7, 2026): GENERATE REPORT re-runs the
  // list. The item picker sets the server search to that item's
  // name, so the download matches the screen.
  const [generation, setGeneration] = useState(0);
  const departments = useRetailDepartments();
  const [rows, setRows] = useState<ReturnItemRow[] | null>(null);
  const [totals, setTotals] = useState<ReturnItemsTotals | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const q = item ? item.label : search.trim();
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (q) query.set("q", q);
        if (department !== "all") query.set("department", department);
        const res = await apiGet<{
          rows: ReturnItemRow[];
          totals: ReturnItemsTotals;
        }>(`/api/retail/reports/return-items?${query.toString()}`);
        if (live) {
          setRows(res.rows);
          setTotals(res.totals);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range, search, item, department, generation]);

  const exportQuery = (() => {
    const q = new URLSearchParams({ from: range.from, to: range.to });
    const term = item ? item.label : search.trim();
    if (term) q.set("q", term);
    if (department !== "all") q.set("department", department);
    return q.toString();
  })();

  const rowsPaging = usePagedRows(rows ?? []);
  return (
    <Card title="Return Items Report">
      <NimbusReportFilter
        title="Filter"
        range={range}
        onRangeChange={setRange}
        item={{ value: item, onPick: setItem, onClear: () => setItem(null) }}
        department={{ value: department, onChange: setDepartment }}
        onGenerate={() => setGeneration((g) => g + 1)}
        hasActiveFilters={item !== null || department !== "all" || search.trim() !== ""}
        onClear={() => {
          setItem(null);
          setDepartment("all");
          setSearch("");
        }}
        resultText={rows !== null ? `${rows.length} ${rows.length === 1 ? "line" : "lines"}` : undefined}
        activeChips={[
          ...(item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
          ...(department !== "all"
            ? [{ key: "department", label: `Department: ${department === "general" ? "General (no department)" : departments?.find((d) => d.id === department)?.label ?? department}`, onRemove: () => setDepartment("all") }]
            : []),
        ]}
        exportBase="/api/retail/exports/return-items"
        exportQuery={exportQuery}
        extra={
          <>
            <label className="text-sm text-muted">
              Search item
              <input
                type="search"
                className={inputCls}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Item name"
                aria-label="Search returned item by name"
              />
            </label>
            <span className="text-xs text-muted">
              Every item customers returned in this period — bill returns, exchanges, manual returns and return lines on bills.
              {totals !== null && ` ${totals.lines} item lines on ${totals.returns} returns · ${formatPaisa(totals.amount_paisa)} returned in total.`}
            </span>
          </>
        }
      />
      <ErrorBox error={error} />
      {rows !== null && rows.length === 0 && (
        <EmptyNote>No items were returned in this period.</EmptyNote>
      )}
      {rows !== null && rows.length > 0 && totals !== null && (
        <div className={tableWrapCls}>
          <table className="w-full text-sm">
            <thead className={reportTheadCls}>
              <tr>
                <th className={reportThCls}>Date</th>
                <th className={reportThCls}>Return #</th>
                <th className={reportThCls}>Item</th>
                <th className={reportThNumCls}>Qty Returned</th>
                <th className={reportThNumCls}>Rate</th>
                <th className={reportThNumCls}>Amount Returned</th>
                <th className={reportThCls}>Customer</th>
                <th className={reportThCls}>Type</th>
                <th className={reportThCls}>Reason</th>
              </tr>
            </thead>
            <tbody>
              {rowsPaging.paged.map((r, i) => (
                <tr key={`${r.return_no}-${r.return_date}-${i}`} className={`border-t border-line ${trCls}`}>
                  <td className={tdCls}>{r.return_date}</td>
                  <td className={tdCls}>{r.return_no}</td>
                  <td className={tdCls}>
                    {r.product_name}
                    {r.unit_name && <span className="text-faint"> · {r.unit_name}</span>}
                  </td>
                  <td className={tdNumCls}>{r.qty}</td>
                  <td className={tdNumCls}>{formatPaisa(r.rate_paisa)}</td>
                  <td className={tdNumCls}>{formatPaisa(r.amount_paisa)}</td>
                  <td className={tdCls}>{r.customer_name}</td>
                  <td className={tdCls}>{r.return_type_label}</td>
                  <td className={tdCls}>{r.reason}</td>
                </tr>
              ))}
              <tr className={`border-t border-line ${trCls} font-semibold`}>
                <td className={tdCls}>Total</td>
                <td className={tdCls} />
                <td className={tdCls} />
                <td className={tdNumCls}>{totals.qty}</td>
                <td className={tdNumCls} />
                <td className={tdNumCls}>{formatPaisa(totals.amount_paisa)}</td>
                <td className={tdCls} />
                <td className={tdCls} />
                <td className={tdCls} />
              </tr>
            </tbody>
          </table>
        {rowsPaging.pager}
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Audit Stock Report (owner Dec 8, 2026) — every counted audit line
// in the date range: system stock vs physical count, variance qty
// and amount. Loss is RED (stock missing), gain is GREEN (stock
// found). Date is the audit's own date. Printable through
// ReportPrintShell; same rows as the CSV / PDF / Excel export.
// ---------------------------------------------------------------------------

interface AuditReportRow {
  session_id: string;
  audit_date: string | null;
  counted_by: string | null;
  branch_name: string | null;
  sku: string;
  name: string;
  expected_qty: number;
  counted_qty: number;
  variance_qty: number;
  value_paisa: number;
  count_type: string;
  applied: boolean;
}

interface AuditReportTotals {
  lines: number;
  loss_qty: number;
  gain_qty: number;
  loss_value_paisa: number;
  gain_value_paisa: number;
  net_value_paisa: number;
}

export function AuditReportSection() {
  const [range, setRange] = useState(() => {
    const today = karachiToday();
    return { from: today, to: today };
  });
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("all");
  const branchLock = useBranchLock();
  useEffect(() => {
    if (branchLock.ready && !branchLock.canSwitch && branchLock.boundBranchId) {
      setBranch(branchLock.boundBranchId);
    }
  }, [branchLock.ready, branchLock.canSwitch, branchLock.boundBranchId]);
  const [branches, setBranches] = useState<{ id: string; name: string }[] | null>(null);
  const [rows, setRows] = useState<AuditReportRow[] | null>(null);
  const [totals, setTotals] = useState<AuditReportTotals | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void apiGet<{ branches: { id: string; name: string }[] }>("/api/branches").then((res) => {
      if (!("error" in res)) {
        setBranches(res.branches);
      }
    });
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const query = new URLSearchParams({ from: range.from, to: range.to });
        if (search.trim() !== "") query.set("q", search.trim());
        if (branch !== "all") query.set("branch", branch);
        const res = await apiGet<{
          rows: AuditReportRow[];
          totals: AuditReportTotals;
        }>(`/api/retail/reports/audit?${query.toString()}`);
        if (live) {
          setRows(res.rows);
          setTotals(res.totals);
          setError(null);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [range, search, branch]);

  const exportQuery = (() => {
    const q = new URLSearchParams({ from: range.from, to: range.to });
    if (search.trim() !== "") q.set("q", search.trim());
    if (branch !== "all") q.set("branch", branch);
    return q.toString();
  })();

  const fmtQty = (qty: number) =>
    Number.isInteger(qty) ? String(qty) : String(Math.round(qty * 1000) / 1000);

  const rowsPaging = usePagedRows(rows ?? []);
  return (
    <ReportPrintShell title="Audit Stock Report">
      <Card title="Audit Stock Report">
        <PremiumFilterBar defaultCollapsed
          title="Filter"
          hasActiveFilters={branch !== "all" || search.trim() !== ""}
          onClear={() => {
            setBranch("all");
            setSearch("");
          }}
          resultText={rows !== null ? `${rows.length} ${rows.length === 1 ? "line" : "lines"}` : undefined}
          activeChips={
            branch !== "all" && branchLock.canSwitch
              ? [
                  {
                    key: "branch",
                    label: `Branch: ${branches?.find((b) => b.id === branch)?.name ?? branch}`,
                    onRemove: () => setBranch("all"),
                  },
                ]
              : []
          }
        >
          <FilterDateRange range={range} onChange={setRange} />
          {branches !== null && branches.length > 0 && branchLock.canSwitch && (
            <FilterSelect
              label="Branch"
              value={branch}
              onChange={setBranch}
              options={[
                { value: "all", label: "All branches" },
                ...branches.map((b) => ({ value: b.id, label: b.name })),
              ]}
            />
          )}
          <label className="text-sm text-muted">
            Search item
            <input
              type="search"
              className={inputCls}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Item name, barcode or SKU"
              aria-label="Search audit item by name, barcode or SKU"
            />
          </label>
          <span className="text-xs text-muted">
            Physical stock audits and counts in this period — counted vs system stock. Negative variance is
            stock missing (loss, red); positive variance is stock found (gain, green). Applied lines have
            already changed the stock; Pending lines are counted but not yet applied.
            {totals !== null &&
              ` ${totals.lines} counted lines · loss ${fmtQty(totals.loss_qty)} items ${formatPaisa(totals.loss_value_paisa)} · gain ${fmtQty(totals.gain_qty)} items ${formatPaisa(totals.gain_value_paisa)}.`}
          </span>
          <span className="ml-auto">
            <ExportButtons base="/api/retail/exports/audit" query={exportQuery} />
          </span>
        </PremiumFilterBar>
        <ErrorBox error={error} />
        {rows !== null && rows.length === 0 && (
          <EmptyNote>No audits were counted in this period.</EmptyNote>
        )}
        {rows !== null && rows.length > 0 && totals !== null && (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={reportTheadCls}>
                <tr>
                  <th className={reportThCls}>Audit Date</th>
                  <th className={reportThCls}>Counted By</th>
                  <th className={reportThCls}>Branch</th>
                  <th className={reportThCls}>Type</th>
                  <th className={reportThCls}>Item</th>
                  <th className={reportThNumCls}>System Stock</th>
                  <th className={reportThNumCls}>Physical Count</th>
                  <th className={reportThNumCls}>Variance</th>
                  <th className={reportThNumCls}>Variance Amount</th>
                  <th className={reportThCls}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((r, i) => (
                  <tr
                    key={`${r.session_id}-${r.sku}-${i}`}
                    className={`border-t border-line ${trCls}`}
                  >
                    <td className={tdCls}>{r.audit_date ?? "—"}</td>
                    <td className={tdCls}>{r.counted_by ?? "—"}</td>
                    <td className={tdCls}>{r.branch_name ?? "Whole shop"}</td>
                    <td className={tdCls}>
                      {r.count_type === "audit" ? "Audit" : r.count_type === "cycle" ? "Cycle count" : "Full count"}
                    </td>
                    <td className={tdCls}>
                      {r.name}
                      <span className="text-faint"> · {r.sku}</span>
                    </td>
                    <td className={tdNumCls}>{fmtQty(r.expected_qty)}</td>
                    <td className={tdNumCls}>{fmtQty(r.counted_qty)}</td>
                    <td
                      className={`${tdNumCls} ${r.variance_qty < 0 ? "font-semibold text-red-600" : r.variance_qty > 0 ? "font-semibold text-green-600" : ""}`}
                    >
                      {r.variance_qty > 0 ? `+${fmtQty(r.variance_qty)}` : fmtQty(r.variance_qty)}
                    </td>
                    <td
                      className={`${tdNumCls} ${r.variance_qty < 0 ? "font-semibold text-red-600" : r.variance_qty > 0 ? "font-semibold text-green-600" : ""}`}
                    >
                      {formatPaisa(r.value_paisa)}
                    </td>
                    <td className={tdCls}>{r.applied ? "Applied" : "Pending"}</td>
                  </tr>
                ))}
                <tr className={`border-t border-line ${trCls} font-semibold`}>
                  <td className={tdCls}>Total</td>
                  <td className={tdCls} />
                  <td className={tdCls} />
                  <td className={tdCls} />
                  <td className={tdCls} />
                  <td className={tdNumCls}>{fmtQty(rows.reduce((s, r) => s + r.expected_qty, 0))}</td>
                  <td className={tdNumCls}>{fmtQty(rows.reduce((s, r) => s + r.counted_qty, 0))}</td>
                  <td className={tdNumCls}>{fmtQty(rows.reduce((s, r) => s + r.variance_qty, 0))}</td>
                  <td
                    className={`${tdNumCls} ${totals.net_value_paisa < 0 ? "text-red-600" : totals.net_value_paisa > 0 ? "text-green-600" : ""}`}
                  >
                    {formatPaisa(totals.net_value_paisa)}
                  </td>
                  <td className={tdCls} />
                </tr>
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
        )}
      </Card>
    </ReportPrintShell>
  );
}
