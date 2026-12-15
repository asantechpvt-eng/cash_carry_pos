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
import { apiGet } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { formatPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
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
import {
  buildCustomerLedgerCsv,
  ledgerRangeLabel,
  ledgerReportFilename,
  type LedgerRange,
  type LedgerReportFormat,
  type LedgerRowStatus,
} from "@/lib/retail-ledgers";
import {
  LedgerCards,
  LedgerRangeFilter,
  PartyPicker,
  ReportFormatMenu,
  StatusPill,
  defaultCustomRange,
  downloadCsv,
  downloadExportFile,
} from "../shared";
import { PremiumFilterBar } from "../../components/PremiumFilterBar";
import { buildKhataReminderMessage, waLink } from "@/lib/retail-whatsapp";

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

const TYPE_LABELS: Record<string, string> = {
  retail: "Retail",
  wholesale: "Wholesale",
  distributor: "Distributor",
  none: "None",
};

export default function CustomerLedgerApp() {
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
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (r: LedgerRange, from?: string, to?: string) => {
    setLoading(true);
    try {
      const qs =
        r === "custom" && from && to
          ? `?range=custom&from=${from}&to=${to}`
          : `?range=${r}`;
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

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = rows;
    if (focusId) list = list.filter((r) => r.id === focusId);
    if (!q) return list;
    return list.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.phone.replace(/\D/g, "").includes(q.replace(/\D/g, "")),
    );
  }, [rows, query, focusId]);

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
        title="Customer Report (A-03)"
        subtitle="Customer credit position for the selected period. Remaining Balance is the all-time outstanding."
        back="sidebar"
        tone="light"
        actions={
          <>
            <a href="/retail/credit" className={btnGhostCls}>
              Open Customer
            </a>
            <ReportFormatMenu label="Generate Report" onPick={generateReport} />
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
          { label: "Remaining Balance", paisa: displayTotals?.remaining_balance_paisa ?? 0 },
        ]}
      />

      <Card title="Customers">
        <div className="flex flex-wrap items-end gap-3">
          {/* (Dec 7, owner order) Focus one specific customer — the
              report below is generated for them alone. */}
          <PartyPicker
            label="Specific customer"
            placeholder="Pick a customer for their own report"
            options={rows.map((r) => ({ id: r.id, name: r.name, phone: r.phone }))}
            value={focusId}
            onPick={setFocusId}
          />
        </div>
        <p className="mt-2 text-xs text-muted">
          Showing {visible.length} of {rows.length} customers · {rangeLabel}
          {focusId ? " · focused on one customer" : ""}
        </p>
        {loading ? (
          <p className="mt-4 text-sm text-muted">Loading customers…</p>
        ) : visible.length === 0 ? (
          <div className="mt-4">
            <EmptyNote>
              No customers found. Customers are managed on the Customers screen; credit
              sales, payments and limits live on the Customer page.
            </EmptyNote>
          </div>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Customer</th>
                  <th className={thCls}>Type</th>
                  <th className={thNumCls}>Total Due</th>
                  <th className={thNumCls}>Balance</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Detail</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id} className={trCls}>
                    <td className={tdCls}>
                      <span className="block font-semibold text-ink">{r.name}</span>
                      <span className="block text-xs text-muted">{r.phone}</span>
                    </td>
                    <td className={tdCls}>{TYPE_LABELS[r.customer_type] ?? r.customer_type}</td>
                    <td className={tdNumCls}>{formatPaisa(r.total_billed_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(r.remaining_balance_paisa)}</td>
                    <td className={tdCls}>
                      <StatusPill status={r.status} />
                    </td>
                    <td className={tdCls}>
                      {/* (Dec 7, owner order) Every specific customer
                          has their own Report shortcut — it opens
                          that customer's own ledger report on the
                          Credit Ledger, focused on them. */}
                      <a
                        href={`/retail/credit?customer=${encodeURIComponent(r.id)}`}
                        className="font-semibold text-emerald-400 hover:underline"
                      >
                        Report →
                      </a>
                      {/* (T9 3.2) One-click khata reminder — WhatsApp
                          opens with the message ready; the cashier
                          sends it himself. Only for a real balance
                          with a usable number. */}
                      {r.remaining_balance_paisa > 0 &&
                        (() => {
                          const link = waLink(
                            r.phone,
                            buildKhataReminderMessage({
                              shopName: businessName ?? "AsanTech Retail POS",
                              customerName: r.name,
                              outstandingPaisa: r.remaining_balance_paisa,
                            }),
                          );
                          return link ? (
                            <a
                              href={link}
                              target="_blank"
                              rel="noreferrer"
                              className="ml-3 font-semibold text-emerald-400 hover:underline"
                            >
                              Remind
                            </a>
                          ) : null;
                        })()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-muted">
          Total Due is what was billed in the selected period; Balance is the all-time
          outstanding (credit sales + opening + adjustments − payments). Paid in full
          shows when the balance is zero or the customer has overpaid.
        </p>
      </Card>
      {/* Bottom clearance: last rows scroll clear of the fixed
          Asan avatar (owner Dec 10). */}
      <div className="pb-28" />
      </div>
    </div>
  );
}
