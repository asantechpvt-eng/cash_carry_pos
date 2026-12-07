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
  LEDGER_RANGE_LABELS,
  buildCustomerLedgerCsv,
  ledgerReportFilename,
  type LedgerRange,
  type LedgerRowStatus,
} from "@/lib/retail-ledgers";
import {
  LedgerCards,
  LedgerRangeFilter,
  StatusPill,
  downloadCsv,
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
};

export default function CustomerLedgerApp() {
  const [rows, setRows] = useState<CustomerLedgerRow[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [businessName, setBusinessName] = useState<string | null>(null);
  const [range, setRange] = useState<LedgerRange>("all-time");
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (r: LedgerRange) => {
    setLoading(true);
    try {
      const data = await apiGet<{
        rows: CustomerLedgerRow[];
        totals: Totals;
        business_name?: string | null;
      }>(`/api/retail/ledgers/customers?range=${r}`);
      setRows(data.rows ?? []);
      setTotals(data.totals ?? null);
      setBusinessName(data.business_name ?? null);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The customer ledger could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(range);
  }, [range, load]);

  // Header refresh button: re-fetch the ledger for the current range.
  useRetailRefresh(() => load(range));

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.phone.replace(/\D/g, "").includes(q.replace(/\D/g, "")),
    );
  }, [rows, query]);

  const generateReport = () => {
    downloadCsv(
      ledgerReportFilename("customers", range),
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
        LEDGER_RANGE_LABELS[range],
      ),
    );
  };

  return (
    <div className="retail-neat retail-fit">
      <PageHeader
        title="Customer Ledger Report (A-03)"
        subtitle="Every customer's credit position for the selected period. Remaining Balance is the all-time outstanding — the same figure the Credit Ledger shows."
        back={{ href: "/retail/dashboard", label: "Dashboard" }}
        tone="light"
        actions={
          <>
            <a href="/retail/credit" className={btnGhostCls}>
              Open Credit Ledger
            </a>
            <button type="button" className={btnGhostCls} onClick={generateReport}>
              Generate Report (CSV)
            </button>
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
          count — same `range` semantics, no behaviour change. */}
      <PremiumFilterBar
        title="Filter ledger"
        hasActiveFilters={query.trim() !== ""}
        onClear={() => setQuery("")}
        resultText={`${visible.length} of ${rows.length} customers`}
      >
        <LedgerRangeFilter range={range} onChange={setRange} />
        <input
          className={inputCls}
          type="text"
          placeholder="Search customers by name or phone"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search customers by name or phone"
        />
      </PremiumFilterBar>

      <LedgerCards
        figures={[
          { label: "Total", paisa: totals?.total_billed_paisa ?? 0 },
          { label: "Sales Pending", paisa: totals?.sales_pending_paisa ?? 0 },
          { label: "Manual Pending", paisa: totals?.manual_pending_paisa ?? 0 },
          { label: "Manual Paid", paisa: totals?.manual_paid_paisa ?? 0 },
          { label: "Remaining Balance", paisa: totals?.remaining_balance_paisa ?? 0 },
        ]}
      />

      <Card title="Customers">
        {loading ? (
          <p className="mt-4 text-sm text-muted">Loading the customer ledger…</p>
        ) : visible.length === 0 ? (
          <div className="mt-4">
            <EmptyNote>
              No customers found. Customers are managed on the Customers screen; credit
              sales, payments and limits live on the Credit Ledger.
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
                      <a
                        href="/retail/credit"
                        className="font-semibold text-emerald-400 hover:underline"
                      >
                        Credit Ledger →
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
      </div>
    </div>
  );
}
