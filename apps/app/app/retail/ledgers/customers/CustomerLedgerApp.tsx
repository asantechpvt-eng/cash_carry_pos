"use client";

// All Customer Ledger (Xona parity Phase 4) — the Xona ledger view
// over the AsanTech credit ledger (039). Cards: Total, Sales
// Pending, Manual Pending, Manual Paid (all for the selected date
// range) and Remaining Balance (ALL-TIME — it reconciles exactly
// with the Credit Ledger's outstanding for every customer, whatever
// the range). Per-customer rows carry Total Due / Balance / Status.
//
// This page never writes and never touches the credit-limit /
// PIN-override logic: payments, openings and limits stay on the
// Credit Ledger page, linked from the header. Profiles are NOT
// shrunk — the rows link through to the full customer profile on
// the Credit Ledger (credit limit, type, salesman, aging).
import { useCallback, useEffect, useMemo, useState } from "react";
import { readStoredRetailBranch } from "@/lib/retail-branch-selection";
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { formatPaisa } from "@/lib/money";
import {
  EmptyNote,
  ErrorBox,
  PageHeader,
  btnCls,
  btnGhostCls,
  inputCls,
  reportThCls,
  reportThNumCls,
  reportTheadCls,
  reportTotalsRowCls,
  tableWrapCls,
  tdCls,
  tdNumCls,
  trCls,
} from "../../../components/ui";
import { PaymentMethodBadge } from "../../components/PaymentMethodBadge";
import { billRefForSale } from "@/lib/retail-receipt";
import {
  buildCustomerLedgerCsv,
  ledgerDebitCredit,
  ledgerDebitCreditTotals,
  inRangeBounds,
  ledgerRangeLabel,
  plainLedgerEntryDescription,
  plainLedgerEntryLabel,
  resolveLedgerBounds,
  ledgerReportFilename,
  type LedgerRange,
  type LedgerReportFormat,
  type LedgerRowStatus,
} from "@/lib/retail-ledgers";
import {
  LedgerBalanceAmount,
  LedgerBalancePlain,
  LedgerCards,
  LedgerRangeFilter,
  LedgerReadingKey,
  ReportFormatMenu,
  LedgerDebitCreditAmount,
  StatusPill,
  defaultCustomRange,
  downloadCsv,
  downloadExportFile,
} from "../shared";
import { PremiumFilterBar } from "../../components/PremiumFilterBar";
import { PartyImportButton } from "../../components/PartyImport";
import { useMyPermissions } from "../../components/SafeDownload";
import { canSeeDownload } from "@/lib/retail-download";
import { buildKhataReminderMessage, waLink } from "@/lib/retail-whatsapp";
import { demoShopName, isDemoMode } from "@/lib/demo-mode";

interface CustomerLedgerRow {
  id: string;
  name: string;
  phone: string;
  customer_type: string;
  credit_limit_paisa: number;
  total_billed_paisa: number;
  sales_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
  status: LedgerRowStatus;
}

interface Totals {
  total_billed_paisa: number;
  sales_pending_paisa: number;
  manual_pending_paisa: number;
  manual_paid_paisa: number;
  remaining_balance_paisa: number;
}

interface CustomerEntry {
  id: string;
  kind: string;
  amount_paisa: number;
  sale_id: string | null;
  note: string | null;
  created_at: string;
  balance_after_paisa: number;
  payment_method?: string | null;
  bank_name?: string | null;
  split_legs?: { method: string; amountPaisa: number }[] | null;
  sale_total_paisa?: number | null;
}

const KIND_LABELS: Record<string, string> = {
  credit_sale: "Credit Sale",
  payment: "Payment",
  opening: "Opening Balance",
  adjustment: "Adjustment",
};

function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-PK", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const TYPE_LABELS: Record<string, string> = {
  retail: "Retail",
  wholesale: "Wholesale",
  distributor: "Distributor",
  none: "None",
};

export default function CustomerLedgerApp() {
  const myPermissions = useMyPermissions();
  const canDownloadReport = canSeeDownload(myPermissions, [
    "export_data",
    "report:customer-ledgers",
  ]);
  const [rows, setRows] = useState<CustomerLedgerRow[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [businessName, setBusinessName] = useState<string | null>(null);
  const [range, setRange] = useState<LedgerRange>("all-time");
  // (Dec 7, owner order) Custom Range dates — default this month.
  const [customFrom, setCustomFrom] = useState(() => defaultCustomRange().from);
  const [customTo, setCustomTo] = useState(() => defaultCustomRange().to);
  const [query, setQuery] = useState("");
  // (Dec 7, owner order) Focus one specific customer — the table,
  // the cards and the report all narrow to them.
  const [focusId, setFocusId] = useState<string | null>(null);
  const [entries, setEntries] = useState<CustomerEntry[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  // Bumped after a ledger import so the open ledger re-reads.
  const [importTick, setImportTick] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (r: LedgerRange, from?: string, to?: string) => {
    setLoading(true);
    try {
      const branch = readStoredRetailBranch();
      const qs =
        (r === "custom" && from && to
          ? `?range=custom&from=${from}&to=${to}`
          : `?range=${r}`) + (branch ? `&branch=${branch}` : "");
      const data = await apiGet<{
        rows: CustomerLedgerRow[];
        totals: Totals;
        business_name?: string | null;
      }>(`/api/retail/ledgers/customers${qs}`);
      setRows(data.rows ?? []);
      setTotals(data.totals ?? null);
      setBusinessName(data.business_name ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Customer could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // A half-picked custom pair (or from after to) loads nothing —
    // the previous rows stay until both dates are valid.
    if (range === "custom" && (!customFrom || !customTo || customFrom > customTo)) return;
    void load(range, customFrom, customTo);
  }, [range, customFrom, customTo, load]);

  // Header refresh button: re-fetch the ledger for the current range.
  useRetailRefresh(() => load(range, customFrom, customTo));

  // Click a customer name — their full ledger opens on the right
  // (Dec 15, client feedback: no select-then-type flow).
  useEffect(() => {
    if (!focusId) {
      setEntries([]);
      return;
    }
    let live = true;
    setDetailLoading(true);
    apiGet<{ entries: CustomerEntry[] }>(`/api/retail/credit/${focusId}${readStoredRetailBranch() ? `?branch=${readStoredRetailBranch()}` : ""}`)
      .then((d) => {
        if (live) setEntries(d.entries ?? []);
      })
      .catch((e) => {
        if (live) setError(e instanceof Error ? e.message : "Customer could not be loaded.");
      })
      .finally(() => {
        if (live) setDetailLoading(false);
      });
    return () => {
      live = false;
    };
  }, [focusId, importTick]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows;
    if (!q) return list;
    return list.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (q.replace(/\D/g, "") !== "" && r.phone.replace(/\D/g, "").includes(q.replace(/\D/g, ""))),
    );
  }, [rows, query]);

  const selected = rows.find((r) => r.id === focusId) ?? null;
  // Oldest first (Dec 22, owner): the khata reads top to bottom,
  // running Balance beside each Debit/Credit row.
  const shownEntries = useMemo(() => {
    const bounds = resolveLedgerBounds(range, customFrom, customTo);
    return entries.filter((e) => inRangeBounds(e.created_at, bounds)).reverse();
  }, [entries, range, customFrom, customTo]);
  const shownDebitCredit = useMemo(
    () =>
      ledgerDebitCreditTotals(
        shownEntries.map((e) => ledgerDebitCredit("customer", e.amount_paisa)),
      ),
    [shownEntries],
  );
  // Cards follow the focus: one customer's figures when focused,
  // otherwise the whole ledger's totals for the range.
  const displayTotals = useMemo((): Totals | null => {
    if (!focusId) return totals;
    const r = rows.find((x) => x.id === focusId);
    if (!r) return totals;
    return {
      total_billed_paisa: r.total_billed_paisa,
      sales_pending_paisa: r.sales_pending_paisa,
      manual_pending_paisa: r.manual_pending_paisa,
      manual_paid_paisa: r.manual_paid_paisa,
      remaining_balance_paisa: r.remaining_balance_paisa,
    };
  }, [focusId, rows, totals]);

  const rangeLabel = ledgerRangeLabel(range, customFrom, customTo);

  const generateReport = (format: LedgerReportFormat) => {
    // One customer selected: their own ledger report (same columns
    // as the screen). Nobody selected: the whole list report.
    if (focusId) {
      downloadExportFile(
        "customer-ledger",
        range === "custom"
          ? { customer_id: focusId, range, from: customFrom, to: customTo }
          : { customer_id: focusId, range },
        format,
      );
      return;
    }
    if (format === "csv") {
      downloadCsv(
        ledgerReportFilename("customers", range, "csv"),
        buildCustomerLedgerCsv(
          visible.map((r) => ({
            name: r.name,
            phone: r.phone,
            customer_type: TYPE_LABELS[r.customer_type] ?? r.customer_type,
            total_billed_paisa: r.total_billed_paisa,
            sales_pending_paisa: r.sales_pending_paisa,
            manual_pending_paisa: r.manual_pending_paisa,
            manual_paid_paisa: r.manual_paid_paisa,
            remaining_balance_paisa: r.remaining_balance_paisa,
            status: r.status,
          })),
          rangeLabel,
        ),
      );
      return;
    }
    // PDF/Excel come from the server export of the same table, so
    // the file can never disagree with the screen.
    downloadExportFile(
      "customer-ledger-list",
      range === "custom"
        ? { range, from: customFrom, to: customTo }
        : { range },
      format,
    );
  };

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Customer Ledger (A-03)"
        subtitle="Click a customer name — the full ledger opens: Payment, Sales and Balance. The top amount says plainly how much is to receive from the customer."
        back="sidebar"
        tone="light"
        actions={
          <>
            <a href="/retail/credit" className={`${btnCls} whitespace-nowrap`}>
              Receive Payment
            </a>
            <PartyImportButton
              kind="customer-ledger"
              party={selected ? { id: selected.id, name: selected.name, phone: selected.phone } : null}
              onImported={() => {
                void load(range, customFrom, customTo);
                setImportTick((t) => t + 1);
              }}
            />
            <ReportFormatMenu label="Generate Report" onPick={generateReport} requiredPermissions={["export_data", "report:customer-ledgers"]} />
          </>
        }
      />
      <div className="retail-scroll">
      {error && (
        <div className="mb-4">
          <ErrorBox error={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {/* Premium filter bar (owner Dec 7): the same range pills and
          name/phone search, in the shared bar with a live result
          count — same `range` semantics, no behaviour change. The
          bar also carries this train's Custom Range dates and the
          focused customer's chip. */}
      <PremiumFilterBar
        title="Filter ledger"
        hasActiveFilters={
          query.trim() !== "" || range !== "all-time" || focusId !== null
        }
        onClear={() => {
          setQuery("");
          setRange("all-time");
          setFocusId(null);
        }}
        resultText={`${visible.length} of ${rows.length} customers`}
        activeChips={
          focusId
            ? [
                {
                  key: `focus-${focusId}`,
                  label: `Customer: ${rows.find((r) => r.id === focusId)?.name ?? "selected"}`,
                  onRemove: () => setFocusId(null),
                },
              ]
            : undefined
        }
      >
        <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-2">
          <LedgerRangeFilter
            range={range}
            onChange={setRange}
            customFrom={customFrom}
            customTo={customTo}
            onCustomChange={(from, to) => {
              setCustomFrom(from);
              setCustomTo(to);
            }}
          />
          <input
            className={`${inputCls} ml-auto min-w-[210px] max-w-[340px] flex-1 [margin-top:0] [padding-top:0.45rem] [padding-bottom:0.45rem] [font-size:0.875rem]`}
            type="text"
            placeholder="Search customers by name or phone"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search customers by name or phone"
          />
        </div>
      </PremiumFilterBar>

      <LedgerCards
        figures={[
          { label: "Total", paisa: displayTotals?.total_billed_paisa ?? 0 },
          { label: "Sales Pending", paisa: displayTotals?.sales_pending_paisa ?? 0 },
          { label: "Manual Pending", paisa: displayTotals?.manual_pending_paisa ?? 0 },
          { label: "Manual Paid", paisa: displayTotals?.manual_paid_paisa ?? 0 },
          { label: "Remaining Balance", paisa: displayTotals?.remaining_balance_paisa ?? 0, tone: "balance", partyKind: "customer" },
        ]}
      />

      <div className="flex flex-col gap-3 pb-28 lg:flex-row">
        {/* Customer list — click a name, ledger opens (Dec 15). */}
        <section className="w-full shrink-0 self-start rounded-2xl border border-line bg-panel p-3 shadow-lg lg:w-[340px]">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
            <p className="text-base font-extrabold text-ink">Customers</p>
            <p className="text-xs font-semibold text-muted">Click a name — ledger opens</p>
          </div>
          <p className="mt-1 px-1 text-xs text-muted">
            Showing {visible.length} of {rows.length} customers · {rangeLabel}
          </p>
          {loading ? (
            <p className="mt-4 text-sm text-muted">Loading customers…</p>
          ) : visible.length === 0 ? (
            <div className="mt-4">
              <EmptyNote>
                No customers found. Customers are managed on the Customers screen.
              </EmptyNote>
            </div>
          ) : (
            <ul className="mt-2.5 space-y-1.5">
              {visible.map((r) => (
                <li key={r.id} className="flex items-stretch gap-2">
                  <button
                    type="button"
                    onClick={() => setFocusId(r.id)}
                    className={`min-w-0 flex-1 rounded-xl border px-3 py-2 text-left transition ${
                      r.id === focusId
                        ? "border-emerald-500/50 bg-emerald-500/[0.07]"
                        : "border-line hover:bg-raised"
                    }`}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block break-words text-sm font-semibold leading-snug text-ink">
                          {r.name}
                        </span>
                        <span className="mt-0.5 block break-words text-xs text-muted">
                          {r.phone || "No phone"} · {TYPE_LABELS[r.customer_type] ?? r.customer_type} ·{" "}
                          <LedgerBalancePlain kind="customer" balancePaisa={r.remaining_balance_paisa} short />
                        </span>
                      </span>
                      <StatusPill status={r.status} />
                    </span>
                  </button>
                  {canDownloadReport && (
                  <button
                    type="button"
                    title={`Download ${r.name}'s ledger report (${rangeLabel})`}
                    onClick={() =>
                      downloadExportFile(
                        "customer-ledger",
                        range === "custom"
                          ? { customer_id: r.id, range, from: customFrom, to: customTo }
                          : { customer_id: r.id, range },
                        "csv",
                      )
                    }
                    className="shrink-0 self-center rounded-lg border-2 border-ink/25 px-3 py-2 text-xs font-extrabold text-ink shadow-sm transition hover:bg-raised"
                  >
                    Report
                  </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Detail — same setting as Supplier Ledger (Dec 15). */}
        <section className="min-w-0 flex-1 self-start rounded-2xl border border-line bg-panel p-3 shadow-lg">
          {!selected ? (
            <div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 px-1 pb-2">
                <p className="text-sm font-bold text-ink">Top receivable</p>
                <p className="text-xs text-muted">Select a customer — full ledger opens here</p>
              </div>
              {rows.filter((r) => r.remaining_balance_paisa > 0).length === 0 ? (
                <p className="rounded-xl border border-dashed border-line2 bg-inset/30 px-4 py-5 text-center text-sm text-muted">
                  No customer balance receivable.
                </p>
              ) : (
                <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                  {[...rows]
                    .filter((r) => r.remaining_balance_paisa > 0)
                    .sort((a, b) => b.remaining_balance_paisa - a.remaining_balance_paisa)
                    .slice(0, 6)
                    .map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          onClick={() => setFocusId(r.id)}
                          className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition hover:bg-raised"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-semibold text-ink">{r.name}</span>
                            <span className="block text-xs text-muted">{r.phone || "No phone"}</span>
                          </span>
                          <span className="shrink-0 text-sm">
                            <LedgerBalancePlain kind="customer" balancePaisa={r.remaining_balance_paisa} short />
                          </span>
                        </button>
                      </li>
                    ))}
                </ul>
              )}
            </div>
          ) : detailLoading ? (
            <p className="text-sm text-muted">Loading Customer Ledger…</p>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-ink">{selected.name}</h2>
                  <p className="text-sm text-muted">
                    {[selected.phone, TYPE_LABELS[selected.customer_type] ?? selected.customer_type]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={`/retail/credit?customer=${encodeURIComponent(selected.id)}`}
                    className="min-h-11 whitespace-nowrap rounded-xl bg-emerald-600 px-5 py-3 text-base font-extrabold text-white shadow-md ring-1 ring-inset ring-white/20 transition hover:bg-emerald-500"
                  >
                    Receive Payment
                  </a>
                  <ReportFormatMenu
                    requiredPermissions={["export_data", "report:customer-ledgers"]}
                    label="Download Report"
                    onPick={(f) =>
                      downloadExportFile(
                        "customer-ledger",
                        range === "custom"
                          ? { customer_id: selected.id, range, from: customFrom, to: customTo }
                          : { customer_id: selected.id, range },
                        f,
                      )
                    }
                  />
                  {selected.remaining_balance_paisa > 0 &&
                    (() => {
                      const link = waLink(
                        selected.phone,
                        buildKhataReminderMessage({
                          shopName: businessName ?? demoShopName("AsanTech Retail POS"),
                          customerName: selected.name,
                          outstandingPaisa: selected.remaining_balance_paisa,
                        }),
                      );
                      return link ? (
                        <a href={link} target="_blank" rel="noreferrer" className={`${btnGhostCls} whitespace-nowrap`}>
                          Send Reminder
                        </a>
                      ) : null;
                    })()}
                </div>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="col-span-2 lg:col-span-1">
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">Balance</p>
                  <p className="mt-1 text-xl leading-snug">
                    <LedgerBalancePlain kind="customer" balancePaisa={selected.remaining_balance_paisa} />
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">Total Debit ({rangeLabel})</p>
                  <p className="mt-1 text-lg">
                    <LedgerDebitCreditAmount side="debit" paisa={shownDebitCredit.debit_paisa} bold />
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">Total Credit ({rangeLabel})</p>
                  <p className="mt-1 text-lg">
                    <LedgerDebitCreditAmount side="credit" paisa={shownDebitCredit.credit_paisa} bold />
                  </p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-faint">Entries</p>
                  <p className="tnum mt-1 text-lg font-extrabold text-ink">{shownEntries.length}</p>
                </div>
              </div>

              {shownEntries.length === 0 ? (
                <p className="mt-4 text-sm text-muted">
                  No ledger entries in {rangeLabel} — credit sales and payments for this
                  customer will show here.
                </p>
              ) : (
                <>
                <div className={`${tableWrapCls} mt-3 max-h-[520px] overflow-y-auto`}>
                  <table className="w-full text-sm">
                    <thead className={`${reportTheadCls} sticky top-0 z-10`}>
                      <tr>
                        <th className={reportThCls}>Date</th>
                        <th className={reportThCls}>Type</th>
                        <th className={reportThCls}>Pay Mode</th>
                        <th className={reportThCls}>Ref #</th>
                        <th className={reportThCls}>Description</th>
                        <th className={reportThNumCls}>Debit</th>
                        <th className={reportThNumCls}>Credit</th>
                        <th className={reportThNumCls}>Balance (To Receive)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownEntries.map((e) => {
                        const dc = ledgerDebitCredit("customer", e.amount_paisa);
                        return (
                          <tr key={e.id} className={trCls}>
                            <td className={`${tdCls} whitespace-nowrap py-2.5`}>{fmtDateTime(e.created_at)}</td>
                            <td className={`${tdCls} whitespace-nowrap py-2.5 font-semibold text-ink`}>
                              {plainLedgerEntryLabel(e.kind, e.note, KIND_LABELS[e.kind] ?? e.kind)}
                            </td>
                            <td className={`${tdCls} whitespace-nowrap py-2.5`}>
                              {e.kind === "payment" ? (
                                <PaymentMethodBadge method={e.payment_method} bankName={e.bank_name} />
                              ) : e.kind === "credit_sale" ? (
                                <span className="font-semibold text-amber-600">Credit</span>
                              ) : (
                                <span className="text-faint">—</span>
                              )}
                            </td>
                            <td className={`${tdCls} whitespace-nowrap py-2.5`}>
                              {e.sale_id ? billRefForSale(e.sale_id) : "—"}
                            </td>
                            <td className={`${tdCls} max-w-[230px] truncate py-2.5`} title={plainLedgerEntryDescription({ partyKind: "customer", kind: e.kind, amountPaisa: e.amount_paisa, note: e.note }) || undefined}>
                              {plainLedgerEntryDescription({ partyKind: "customer", kind: e.kind, amountPaisa: e.amount_paisa, note: e.note }) || "—"}
                              {e.split_legs && e.split_legs.length > 0 ? (
                                <span className="block text-xs font-semibold text-sky-600">
                                  Split bill{e.sale_total_paisa != null ? ` · bill ${formatPaisa(e.sale_total_paisa)}` : ""}
                                </span>
                              ) : null}
                            </td>
                            <td className={`${tdNumCls} py-2.5`}>
                              <LedgerDebitCreditAmount side="debit" paisa={dc.debit_paisa} />
                            </td>
                            <td className={`${tdNumCls} py-2.5`}>
                              <LedgerDebitCreditAmount side="credit" paisa={dc.credit_paisa} />
                            </td>
                            <td className={`${tdNumCls} py-2.5`}>
                              <LedgerBalanceAmount kind="customer" balancePaisa={e.balance_after_paisa} />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className={reportTotalsRowCls}>
                        <td className={`${tdCls} py-2.5`} colSpan={5}>Total ({rangeLabel})</td>
                        <td className={`${tdNumCls} py-2.5`}>
                          <LedgerDebitCreditAmount side="debit" paisa={shownDebitCredit.debit_paisa} bold />
                        </td>
                        <td className={`${tdNumCls} py-2.5`}>
                          <LedgerDebitCreditAmount side="credit" paisa={shownDebitCredit.credit_paisa} bold />
                        </td>
                        <td className={`${tdNumCls} py-2.5`}>
                          <LedgerBalanceAmount kind="customer"
                            balancePaisa={shownEntries[shownEntries.length - 1]?.balance_after_paisa ?? selected.remaining_balance_paisa}
                          />
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
                <LedgerReadingKey kind="customer" />
                </>
              )}
            </>
          )}
        </section>
      </div>
      {/* Bottom clearance: last rows scroll clear of the fixed
          Asan avatar (owner Dec 10). */}
      <div className="pb-28" />
      </div>
    </div>
  );
}
