"use client";

// Retail Sales (Xona full-parity, Nov 2026) — /retail/sales.
// The per-bill view Xona's Sales tab is: monthly Jan–Dec chart,
// Total Sales / Profit (est.) / Paid / Pending, Units Sold, and
// the bill table. One definition everywhere: the KPI cards and
// the table are plain sums of the SAME summary rows the table
// shows (GET /api/retail/sales?summary=1), and the monthly chart
// is the shared MonthlyChartSection over /api/retail/reports/
// monthly — the same endpoint Reports uses — so the page, the
// dashboard Business Overview and the day close all read the
// same completed sales. Profit is an estimate (total minus lines
// at current product cost). Paid / Pending come from the checkout
// Payment Status (145): paid → all paid, unpaid (credit) → all
// pending, partial → received paid, the rest pending. Voided
// bills are listed, struck through, and count in no total; void
// is the same PIN void Shift Close uses.
import { useCallback, useEffect, useMemo, useState } from "react";
import { usePagedRows } from "../components/PagedList";
import Link from "next/link";
import { apiGet, apiPost } from "@/lib/client";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  RETAIL_BRANCH_CHANGED_EVENT,
  readStoredRetailBranch,
} from "@/lib/retail-branch-selection";
import { formatPaisa } from "@/lib/money";
import { handleEnterToNextField } from "@/lib/enter-next-field";
import {
  filterSaleRowsByCustomer,
  saleBillRef,
  saleMethodDisplay,
  salePaidPending,
  saleTypeLabel,
  summarizeSaleRows,
  type RetailSaleSummaryRow,
} from "@/lib/retail-sales-page";
import {
  Card,
  EmptyNote,
  ErrorBox,
  PageHeader,
  StatCard,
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
} from "../../components/ui";
import { ExportButtons, MonthlyChartSection, ReportPrintShell, monthRangeDefaults } from "../components/ReportSections";
import { OriginTag } from "../components/OriginTag";
import {
  FilterDateRange,
  FilterPicker,
  FilterSelect,
  PremiumFilterBar,
  useRetailProductSearch,
  type PickerOption,
} from "../components/PremiumFilterBar";

export default function SalesApp() {
  const [range, setRange] = useState(monthRangeDefaults);
  const [rows, setRows] = useState<RetailSaleSummaryRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [customerQuery, setCustomerQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "completed" | "void">("all");
  const [reloadKey, setReloadKey] = useState(0);
  // Branch (Dec 8, 2026 — Branch Switcher): the header switcher
  // owns the selection; this screen follows it. "" = server decides
  // (cashier: own branch; head office: all) until resolved.
  const [branch, setBranch] = useState<string>(() => {
    if (typeof window === "undefined") return "";
    const url = new URLSearchParams(window.location.search).get("branch");
    return url ?? readStoredRetailBranch() ?? "";
  });
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      if (typeof detail === "string" && detail !== "") setBranch(detail);
    };
    window.addEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
    return () =>
      window.removeEventListener(RETAIL_BRANCH_CHANGED_EVENT, onChange);
  }, []);
  // Premium filter (owner Dec 7): specific item — the server
  // returns only bills containing that item (SKU/barcode match).
  const [item, setItem] = useState<PickerOption | null>(null);
  const productSearch = useRetailProductSearch();

  // PIN void dialog (the same void Shift Close uses).
  const [voidSale, setVoidSale] = useState<RetailSaleSummaryRow | null>(null);
  const [password, setPassword] = useState("");
  // (173, Candela C5) Void reason — required by the API.
  const [voidReason, setVoidReason] = useState("");
  const [voidError, setVoidError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  // (173, Candela C5) Return history for one bill — loaded on
  // demand from the return API (GET lists the bill's returns
  // with their lines, reasons and refund splits).
  const [returnHistory, setReturnHistory] = useState<{
    saleId: string;
    billRef: string;
    returns: {
      return_no: string;
      reason: string;
      total_paisa: number;
      refund_paisa: number;
      credit_reversed_paisa: number;
      created_at: string;
      items: {
        sale_item_id: string;
        qty: number;
        amount_paisa: number;
        product_name: string;
      }[];
    }[];
  } | null>(null);
  const [returnHistoryLoading, setReturnHistoryLoading] = useState(false);

  async function loadReturnHistory(sale: RetailSaleSummaryRow) {
    if (returnHistory?.saleId === sale.id) {
      setReturnHistory(null);
      return;
    }
    setReturnHistoryLoading(true);
    try {
      const res = await apiGet<{
        returns: {
          return_no: string;
          reason: string;
          total_paisa: number;
          refund_paisa: number;
          credit_reversed_paisa: number;
          created_at: string;
          items: {
            sale_item_id: string;
            qty: number;
            amount_paisa: number;
            product_name: string;
          }[];
        }[];
      }>(`/api/retail/sales/${sale.id}/return`);
      setReturnHistory({
        saleId: sale.id,
        billRef: saleBillRef(sale.id),
        returns: res.returns,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReturnHistoryLoading(false);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams({ summary: "1", from: range.from, to: range.to, limit: "200" });
      if (item) query.set("itemId", item.sub ?? item.label);
      if (branch !== "" && branch !== "all") query.set("branch", branch);
      const res = await apiGet<{ sales: RetailSaleSummaryRow[] }>(
        `/api/retail/sales?${query.toString()}`,
      );
      setRows(res.sales);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [range, item, reloadKey, branch]);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch the sales list in place.
  useRetailRefresh(() => load());

  const visible = useMemo(() => {
    let list = rows ?? [];
    if (statusFilter !== "all") list = list.filter((r) => r.status === statusFilter);
    return filterSaleRowsByCustomer(list, customerQuery);
  }, [rows, statusFilter, customerQuery]);

  const totals = useMemo(() => summarizeSaleRows(rows ?? []), [rows]);

  async function submitVoid() {
    if (!voidSale) return;
    setVoiding(true);
    setVoidError(null);
    try {
      await apiPost(`/api/retail/sales/${voidSale.id}/void`, {
        password,
        reason: voidReason.trim(),
      });
      setVoidSale(null);
      setPassword("");
      setVoidReason("");
      setReloadKey((k) => k + 1);
    } catch (e) {
      setVoidError((e as Error).message);
    } finally {
      setVoiding(false);
    }
  }

  const rowsPaging = usePagedRows(visible);
  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Sales"
        subtitle="Every bill in the range, with what was paid, what is still pending, and the profit on each bill."
        back="sidebar"
        tone="light"
        actions={
          <Link href="/retail/sales/import" className={`${btnGhostCls} inline-flex items-center gap-1.5`}>
            Load Sales (CSV)
          </Link>
        }
      />

      <div className="retail-scroll">
      <ReportPrintShell title="Sales">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-5">
        <StatCard label="Total Sales" value={formatPaisa(totals.total_paisa)} sub={`${totals.bills} completed bills`} icon={<span aria-hidden>Rs</span>} />
        <StatCard label="Profit (est.)" value={totals.profit_paisa === null ? "—" : formatPaisa(totals.profit_paisa)} sub="Total minus lines at current cost" icon={<span aria-hidden>◈</span>} />
        <StatCard label="Paid" value={formatPaisa(totals.paid_paisa)} sub="Received on these bills" icon={<span aria-hidden>✓</span>} />
        <StatCard label="Pending" value={formatPaisa(totals.pending_paisa)} sub="Still owed on these bills" icon={<span aria-hidden>◷</span>} />
        <StatCard label="Units Sold" value={String(totals.units)} sub="Base units across all bills" icon={<span aria-hidden>▦</span>} />
      </div>

      <MonthlyChartSection />

      <Card title="Bills">
        <PremiumFilterBar
          title="Filter bills"
          hasActiveFilters={item !== null || statusFilter !== "all" || customerQuery.trim() !== ""}
          onClear={() => {
            setItem(null);
            setStatusFilter("all");
            setCustomerQuery("");
          }}
          resultText={rows !== null ? `${visible.length} of ${rows.length} bills` : undefined}
          activeChips={[
            ...(item ? [{ key: "item", label: `Item: ${item.label}`, onRemove: () => setItem(null) }] : []),
            ...(statusFilter !== "all" ? [{ key: "status", label: `Status: ${statusFilter}`, onRemove: () => setStatusFilter("all") }] : []),
          ]}
        >
          <FilterDateRange range={range} onChange={setRange} />
          <FilterPicker
            label="Item"
            placeholder="Type code, name or SKU — or press F1"
            options={null} searchOptions={productSearch}
            value={item}
            onPick={setItem}
            onClear={() => setItem(null)}
            f1Opens
          />
          <label className="text-sm text-muted">
            Customer
            <input
              type="text"
              className={inputCls}
              value={customerQuery}
              placeholder="Search by customer name"
              onChange={(e) => setCustomerQuery(e.target.value)}
            />
          </label>
          <FilterSelect
            label="Status"
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as "all" | "completed" | "void")}
            options={[
              { value: "all", label: "All bills" },
              { value: "completed", label: "Completed" },
              { value: "void", label: "Voided" },
            ]}
          />
          <ExportButtons base="/api/retail/exports/sales" query={`from=${range.from}&to=${range.to}${item ? `&itemId=${encodeURIComponent(item.sub ?? item.label)}` : ""}`} />
          <span className="text-xs text-muted">
            {rows !== null && rows.length === 200 && "Showing the latest 200; narrow the range to see more."}
          </span>
        </PremiumFilterBar>
        <ErrorBox error={error} onDismiss={() => setError(null)} />
        {loading && rows === null && <p className="text-sm text-muted">Loading bills…</p>}
        {rows !== null && visible.length === 0 && (
          <EmptyNote>No bills in this range.</EmptyNote>
        )}
        {visible.length > 0 && (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Bill No</th>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Customer</th>
                  <th className={thNumCls}>Items</th>
                  <th className={thNumCls}>Amount</th>
                  <th className={thNumCls}>Paid</th>
                  <th className={thNumCls}>Pending</th>
                  <th className={thNumCls}>Profit (est.)</th>
                  <th className={thCls}>Sale Type</th>
                  <th className={thCls}>Action</th>
                </tr>
              </thead>
              <tbody>
                {rowsPaging.paged.map((r) => {
                  const split = salePaidPending(r);
                  const voided = r.status === "void";
                  return (
                    <tr key={r.id} className={`border-t border-line ${trCls} ${voided ? "opacity-60" : ""}`}>
                      <td className={`${tdCls} font-medium text-ink`}>{saleBillRef(r.id)}<OriginTag origin={r.invoice_series} /></td>
                      <td className={tdCls}>{r.sale_date}</td>
                      <td className={tdCls}>
                        {r.customer_name ?? "Walk-in"}
                        {r.salesperson_name && (
                          <span className="block text-xs text-faint">by {r.salesperson_name}</span>
                        )}
                      </td>
                      <td className={tdNumCls}>
                        {r.item_count} <span className="text-xs text-muted">({Math.round(r.units * 1000) / 1000} units)</span>
                      </td>
                      <td className={tdNumCls}>
                        {formatPaisa(r.total_paisa)}
                        {/* (173, Candela C5) Returned marker — the
                            original total stays; what returns took
                            back reads under it. */}
                        {r.returned_paisa > 0 && (
                          <span className="block text-xs font-semibold text-amber-300">
                            Returned {formatPaisa(r.returned_paisa)}
                          </span>
                        )}
                      </td>
                      <td className={tdNumCls}>{formatPaisa(split.paid_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(split.pending_paisa)}</td>
                      <td className={tdNumCls}>{voided || r.profit_paisa === null ? "—" : formatPaisa(r.profit_paisa)}</td>
                      <td className={tdCls}>
                        {saleTypeLabel(r.rate_type)}
                        <span className="block text-xs text-faint">{saleMethodDisplay(r.payment_method, r.split_legs, formatPaisa)}</span>
                      </td>
                      <td className={tdCls}>
                        {voided ? (
                          <span className="text-xs text-muted">Voided</span>
                        ) : (
                          <span className="flex flex-wrap gap-2">
                            {r.returned_paisa > 0 && (
                              <button
                                type="button"
                                className={btnGhostCls}
                                disabled={returnHistoryLoading}
                                onClick={() => void loadReturnHistory(r)}
                              >
                                {returnHistory?.saleId === r.id
                                  ? "Hide returns"
                                  : "Returns"}
                              </button>
                            )}
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => {
                                setVoidSale(r);
                                setPassword("");
                                setVoidReason("");
                                setVoidError(null);
                              }}
                            >
                              Void
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          {rowsPaging.pager}
          </div>
        )}
      </Card>

      {voidSale && (
        <Card title={`Void bill ${saleBillRef(voidSale.id)}`}>
          <p className="mb-4 text-sm text-muted">
            Voiding returns the stock and reverses the bill ({formatPaisa(voidSale.total_paisa)}
            {voidSale.customer_name ? `, ${voidSale.customer_name}` : ""}). Enter the reason and your supervisor password to confirm.
          </p>
          <div
            className="flex flex-wrap items-end gap-3"
            onKeyDown={(e) => handleEnterToNextField(e, () => {})}
          >
            <label className="text-sm text-muted">
              Reason
              <input
                type="text"
                className={inputCls}
                placeholder="Why is this bill voided?"
                maxLength={500}
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                aria-label="Reason for voiding the bill"
              />
            </label>
            <label className="text-sm text-muted">
              Supervisor password
              <input
                type="password"
                className={inputCls}
                value={password}
                autoFocus
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submitVoid();
                  }
                }}
              />
            </label>
            <button type="button" className={btnCls} disabled={voiding || password.trim() === "" || voidReason.trim() === ""} onClick={() => void submitVoid()}>
              {voiding ? "Voiding…" : "Void bill"}
            </button>
            <button type="button" className={btnGhostCls} disabled={voiding} onClick={() => setVoidSale(null)}>
              Cancel
            </button>
          </div>
          <ErrorBox error={voidError} onDismiss={() => setVoidError(null)} />
        </Card>
      )}

      {/* (173, Candela C5) Return history for one bill — the
          returns with their reasons, lines and refund splits. */}
      {returnHistory && (
        <Card title={`Returns — bill ${returnHistory.billRef}`}>
          {returnHistory.returns.length === 0 ? (
            <p className="text-sm text-muted">No returns recorded for this bill.</p>
          ) : (
            <ul className="space-y-3">
              {returnHistory.returns.map((ret) => (
                <li key={ret.return_no} className="rounded-xl border border-line bg-inset/40 px-3 py-2 text-sm">
                  <p className="font-semibold text-ink">
                    {ret.return_no} · {formatPaisa(ret.total_paisa)}
                    <span className="ml-2 font-normal text-muted">
                      refund {formatPaisa(ret.refund_paisa)}
                      {ret.credit_reversed_paisa > 0 &&
                        ` (${formatPaisa(ret.credit_reversed_paisa)} back to credit)`}
                    </span>
                  </p>
                  <p className="text-muted">Reason: {ret.reason}</p>
                  <ul className="mt-1 space-y-0.5 text-muted">
                    {ret.items.map((it) => (
                      <li key={it.sale_item_id}>
                        {it.product_name} — {it.qty} · {formatPaisa(it.amount_paisa)}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      </ReportPrintShell>
      </div>
    </div>
  );
}
