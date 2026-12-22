"use client";

// Nimbus-style report filter panel — one shared panel for every
// report screen (owner Dec 7, 2026: "nimbus jesa search filtter ku
// ni bnaya ye to just search bar h single bsss").
//
// What Nimbus C-01 shows, and what this panel copies in layout:
//   From / To | Customer (code, name, phone) | Report Type
//   Item Code (type the code, or F1 for the list) | Supplier |
//   Department
//   [ ] Apply Department Filter  [ ] Apply Item Filter
//   [DOWNLOAD green]  [GENERATE REPORT blue]
//
// Owner Dec 19, 2026: the whole panel collapses (starts
// collapsed, header + DOWNLOAD / GENERATE + active chips stay
// visible), fields are compact premium in ONE aligned grid —
// the second row sits directly under the first, no over-space.
//
// The hub's single SEARCH REPORTS bar only finds a report — this
// panel is what filters the report itself, on the report screen.
// Improvements over Nimbus (same as PremiumFilterBar): the pickers
// search by substring (code, name, SKU, phone — not an exact code),
// picked values show as chips with a clear button, quick date
// ranges (Today / Yesterday / Last 7 days / This month), and the
// download file always carries the same filters as the screen.
//
// Behaviour: picking a value applies it at once (as the premium
// bar already did); GENERATE REPORT re-runs the report with the
// values shown (e.g. after typing a date); DOWNLOAD downloads the
// same filtered report as CSV, with PDF / Excel beside it. The
// Apply checkboxes are Nimbus parity with real effect: when
// "Apply Department Filter" is off, the picked department is
// ignored; same for the item. Sections that do not need a checkbox
// simply do not pass it. Simple English labels only; light + dark
// via the shared tokens. Font sizes stay as the app uses them.
import { useState, type ReactNode } from "react";
import {
  FilterDateRange,
  filterGhostBtnCls,
  filterGridCls,
  FilterPicker,
  FilterSelect,
  useRetailCustomers,
  useRetailDepartments,
  useRetailProductSearch,
  useRetailSuppliers,
  type PickerOption,
} from "./PremiumFilterBar";
import { SafeDownloadButton, useMyPermissions } from "./SafeDownload";
import { canSeeDownload } from "@/lib/retail-download";

export interface NimbusPickerField {
  value: PickerOption | null;
  onPick: (option: PickerOption) => void;
  onClear: () => void;
}

export interface NimbusSelectField {
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
}

/** Supplier / department selects: the panel loads their options
 *  itself (useRetailSuppliers / useRetailDepartments), so callers
 *  only pass the value. */
export interface NimbusIdField {
  value: string;
  onChange: (value: string) => void;
}

export interface NimbusApplyToggle {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function NimbusReportFilter({
  title,
  range,
  onRangeChange,
  onAllTime,
  allTimeActive,
  extraDateChips,
  customer,
  item,
  supplier,
  department,
  reportType,
  branch,
  applyDepartment,
  applyItem,
  onGenerate,
  onClear,
  hasActiveFilters,
  resultText,
  activeChips,
  exportBase,
  exportQuery,
  onDownloadCsv,
  downloadDisabled,
  extra,
}: {
  title: string;
  /** Date range — omitted for as-of-now reports (stock snapshot). */
  range?: { from: string; to: string };
  onRangeChange?: (range: { from: string; to: string }) => void;
  /** "All time" chip + screen-specific chips (This year, Last 30
   *  days) in the same chips row — see FilterDateRange. */
  onAllTime?: () => void;
  allTimeActive?: boolean;
  extraDateChips?: {
    key: string;
    label: string;
    active: boolean;
    onClick: () => void;
  }[];
  /** Customer picker (search by code, name, phone). */
  customer?: NimbusPickerField;
  /** Item Code picker — type the code or press F1 for the list. */
  item?: NimbusPickerField;
  /** Supplier dropdown; value "all" or a supplier id. */
  supplier?: NimbusIdField;
  /** Department dropdown; value "all", "general" or a department id. */
  department?: NimbusIdField;
  /** Report Type dropdown (e.g. Day / Items / Branch / Counter). */
  reportType?: NimbusSelectField;
  /** Branch dropdown — only when the tenant has more than one branch. */
  branch?: NimbusSelectField;
  /** Nimbus "Apply Department Filter" checkbox. */
  applyDepartment?: NimbusApplyToggle;
  /** Nimbus "Apply Item Filter" checkbox. */
  applyItem?: NimbusApplyToggle;
  /** Re-run the report with the values shown. */
  onGenerate: () => void;
  onClear?: () => void;
  hasActiveFilters: boolean;
  resultText?: string;
  activeChips?: { key: string; label: string; onRemove: () => void }[];
  /** Export base (e.g. /api/retail/exports/sales-report) — DOWNLOAD
   *  is the CSV of the same query; PDF / Excel sit beside it. */
  exportBase?: string;
  /** Query string (without format) the export must carry. */
  exportQuery?: string;
  /** Client-side CSV download (stock reports) instead of an export link. */
  onDownloadCsv?: () => void;
  downloadDisabled?: boolean;
  /** Extra fields a section needs (status, search box, ...). */
  extra?: ReactNode;
}) {
  const customers = useRetailCustomers();
  const productSearch = useRetailProductSearch();
  const suppliers = useRetailSuppliers();
  const departments = useRetailDepartments();
  // Whole-panel collapse (owner Dec 19, 2026: collapse on every
  // report filter, premium, less space). Starts collapsed — the
  // header, DOWNLOAD / GENERATE and active-filter chips stay
  // visible, one tap opens every field in ONE aligned grid. The
  // old separate second row is gone: it pushed the
  // second row of fields far below the first.
  const [collapsed, setCollapsed] = useState(true);
  const myPermissions = useMyPermissions();

  // Fetched as a blob by SafeDownloadButton, never a plain link
  // (owner Dec 22, 2026): a refused download stays on this screen
  // with a plain English popup, never raw JSON with no way back.
  const downloadUrl = (format: string) => {
    const params = new URLSearchParams(exportQuery ?? "");
    params.set("format", format);
    return `${exportBase}?${params.toString()}`;
  };

  const actionBtnCls =
    "inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold text-white shadow-sm transition focus-visible:outline-none focus-visible:ring-2";

  return (
    <div className="premium-filter no-print @container overflow-hidden rounded-xl border border-line bg-panel shadow-sm">
      <div className="h-0.5 bg-grad-primary" aria-hidden />
      <div className="space-y-2 px-3.5 py-2.5 sm:px-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? `Expand ${title}` : `Collapse ${title}`}
            onClick={() => setCollapsed((c) => !c)}
            className="inline-flex items-center gap-2 rounded-lg py-0.5 pr-1 text-left transition hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60"
          >
            <span
              aria-hidden
              className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-grad-primary text-[9px] leading-none text-white shadow-sm"
            >
              <span
                className={`inline-block transition-transform duration-200 ${collapsed ? "" : "rotate-90"}`}
              >
                ▶
              </span>
            </span>
            <span className="text-sm font-semibold leading-tight text-ink">{title}</span>
            {collapsed && (
              <span className="text-[11px] font-medium leading-tight text-faint">
                Tap to open
              </span>
            )}
          </button>
          {resultText ? (
            <span className="rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold leading-tight text-emerald-300">
              {resultText}
            </span>
          ) : null}
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            {exportBase ? (
              <>
                <SafeDownloadButton
                  url={downloadUrl("csv")}
                  disabled={downloadDisabled}
                  className={`${actionBtnCls} bg-emerald-600 hover:bg-emerald-700 focus-visible:ring-emerald-500/60 disabled:opacity-50`}
                >
                  <span aria-hidden>↓</span> DOWNLOAD
                </SafeDownloadButton>
                <SafeDownloadButton url={downloadUrl("pdf")} disabled={downloadDisabled} className={filterGhostBtnCls}>
                  PDF
                </SafeDownloadButton>
                <SafeDownloadButton url={downloadUrl("xlsx")} disabled={downloadDisabled} className={filterGhostBtnCls}>
                  Excel
                </SafeDownloadButton>
              </>
            ) : onDownloadCsv && canSeeDownload(myPermissions, ["export_data"]) ? (
              <button
                type="button"
                onClick={onDownloadCsv}
                disabled={downloadDisabled}
                className={`${actionBtnCls} bg-emerald-600 hover:bg-emerald-700 focus-visible:ring-emerald-500/60 disabled:opacity-50`}
              >
                <span aria-hidden>↓</span> DOWNLOAD
              </button>
            ) : null}
            <button
              type="button"
              onClick={onGenerate}
              className={`${actionBtnCls} bg-blue-600 hover:bg-blue-700 focus-visible:ring-blue-500/60`}
            >
              <span aria-hidden>▤</span> GENERATE REPORT
            </button>
            {onClear && hasActiveFilters && (
              <button type="button" onClick={onClear} className={filterGhostBtnCls}>
                Clear all
              </button>
            )}
          </span>
        </div>

        {!collapsed && (
          <>
            {/* ONE aligned grid for every field (owner Dec 19,
                2026) — the second row sits directly under the
                first, columns line up, no over-space. */}
            <div className={filterGridCls}>
              {range && onRangeChange ? (
                <FilterDateRange
                  range={range}
                  onChange={onRangeChange}
                  onAllTime={onAllTime}
                  allTimeActive={allTimeActive}
                  extraChips={extraDateChips}
                />
              ) : null}
              {customer ? (
                <FilterPicker
                  label="Customer"
                  placeholder="Search by Code, Name, Phone"
                  options={customers}
                  value={customer.value}
                  onPick={customer.onPick}
                  onClear={customer.onClear}
                />
              ) : null}
              {reportType ? (
                <FilterSelect
                  label="Report Type"
                  value={reportType.value}
                  onChange={reportType.onChange}
                  options={reportType.options}
                />
              ) : null}
              {branch ? (
                <FilterSelect
                  label="Branch"
                  value={branch.value}
                  onChange={branch.onChange}
                  options={branch.options}
                />
              ) : null}
              {item ? (
                <FilterPicker
                  label="Item Code"
                  placeholder="Enter Item Code or press F1"
                  options={null} searchOptions={productSearch}
                  value={item.value}
                  onPick={item.onPick}
                  onClear={item.onClear}
                  f1Opens
                />
              ) : null}
              {supplier ? (
                <FilterSelect
                  label="Supplier"
                  value={supplier.value}
                  onChange={supplier.onChange}
                  options={[
                    { value: "all", label: "--Select Supplier--" },
                    ...(suppliers ?? []).map((s) => ({ value: s.id, label: s.label })),
                  ]}
                />
              ) : null}
              {department ? (
                <span className="block min-w-0">
                  <FilterSelect
                    label="Department"
                    value={department.value}
                    onChange={department.onChange}
                    options={[
                      { value: "all", label: "All Departments" },
                      { value: "general", label: "General (no department)" },
                      ...(departments ?? []).map((d) => ({ value: d.id, label: d.label })),
                    ]}
                  />
                  {departments !== null && departments.length === 0 && (
                    <span className="mt-1 block text-[11px] text-muted">
                      No departments yet — add one in Departments (sidebar).
                    </span>
                  )}
                </span>
              ) : null}
              {extra}
            </div>

            {(applyDepartment || applyItem) && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-ink2">
                {applyDepartment ? (
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={applyDepartment.checked}
                      onChange={(e) => applyDepartment.onChange(e.target.checked)}
                      className="h-3.5 w-3.5 accent-emerald-600"
                    />
                    Apply Department Filter
                  </label>
                ) : null}
                {applyItem ? (
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={applyItem.checked}
                      onChange={(e) => applyItem.onChange(e.target.checked)}
                      className="h-3.5 w-3.5 accent-emerald-600"
                    />
                    Apply Item Filter
                  </label>
                ) : null}
              </div>
            )}
          </>
        )}

        {activeChips && activeChips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
            <span className="text-xs text-muted">Filtered by:</span>
            {activeChips.map((c) => (
              <span
                key={c.key}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-300"
              >
                {c.label}
                <button
                  type="button"
                  aria-label={`Remove filter ${c.label}`}
                  onClick={c.onRemove}
                  className="rounded-full px-1 leading-none hover:bg-emerald-500/20"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
