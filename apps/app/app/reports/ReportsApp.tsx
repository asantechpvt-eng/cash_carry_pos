"use client";

// Core Reports (M7). Every number on this page comes from the report
// APIs, which read ONLY the billing engine's stored figures — the page
// computes nothing itself, so the screen, the CSV export, the till and
// the receipt always tell the same story (Guarantee #2).

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  apiGet,
  apiPut,
  type BranchRow,
  type CashiersRow,
  type CategorySalesReportRow,
  type CustomerReportRow,
  type DailyFiguresRow,
  type DailySalesRow,
  type DiscountReportRow,
  type HourlySalesReportRow,
  type ItemsSoldRow,
  type KitchenPerformanceReportRow,
  type LoyaltyLiabilityRow,
  type OrderRow,
  type OrdersReportRow,
  type PaymentModesRow,
  type ReportSessionRow,
  type TaxCollectedReportRow,
  type TheftRadarReportRow,
  type VoidsAuditReportRow,
  type ZReportRow,
} from "@/lib/client";
import type { FbrSalesReportRow } from "@/lib/client-accounting";
import { formatPaisa } from "@/lib/money";
import { orderTypeLabel } from "@/lib/order-types";
import { initialReportPeriod } from "@/lib/report-period";
import {
  Card,
  EmptyNote,
  Pill,
  StatCard,
  btnCls,
  ErrorBox,
  PageHeader,
  inputCls,
  tableWrapCls,
  theadCls,
  thCls,
  thNumCls,
  tdCls,
  tdNumCls,
  trCls,
} from "../components/ui";
import { IconBanknote, IconOrders, IconReports, IconTill } from "../components/icons";
import Modal from "../components/Modal";
import OrderDetailView from "../components/OrderDetailView";
import AlertsPanel from "./AlertsPanel";

type Tab =
  | "z" | "daily" | "orders" | "modes" | "items" | "cashiers"
  | "hourly" | "categories" | "discounts" | "tax" | "voids" | "theft" | "kitchen" | "customers"
  | "fbr" | "alerts";

const TABS: { key: Tab; label: string }[] = [
  { key: "z", label: "Z-Report" },
  { key: "daily", label: "Daily Sales" },
  { key: "orders", label: "Orders" },
  { key: "modes", label: "Payment Modes" },
  { key: "items", label: "Items Sold" },
  { key: "cashiers", label: "Sales by Cashier" },
  { key: "hourly", label: "Hourly Sales" },
  { key: "categories", label: "Category Sales" },
  { key: "discounts", label: "Discounts" },
  { key: "tax", label: "Tax Collected" },
  { key: "voids", label: "Voids & Refunds" },
  { key: "theft", label: "Theft Radar" },
  { key: "alerts", label: "Smart Alerts" },
  { key: "kitchen", label: "Kitchen Performance" },
  { key: "customers", label: "Customers" },
  { key: "fbr", label: "FBR Sales" },
];

interface Filters {
  from: string;
  to: string;
  branchId: string;
  cashierId: string;
}

function queryOf(f: Filters): string {
  const q = new URLSearchParams();
  if (f.from) q.set("from", f.from);
  if (f.to) q.set("to", f.to);
  if (f.branchId) q.set("branchId", f.branchId);
  if (f.cashierId) q.set("cashierId", f.cashierId);
  const s = q.toString();
  return s ? `?${s}` : "";
}

const th = `${thCls} border-b border-line`;
const thNum = `${thNumCls} border-b border-line`;
const td = `${tdCls} border-b border-line/60 text-sm`;
const num = `${tdNumCls} border-b border-line/60 text-sm`;

function FiguresCells({ x }: { x: DailyFiguresRow }) {
  return (
    <>
      <td className={num}>{x.orders}</td>
      <td className={num}>{formatPaisa(x.subtotal_paisa)}</td>
      <td className={num}>−{formatPaisa(x.discount_paisa)}</td>
      <td className={num}>{formatPaisa(x.service_paisa)}</td>
      <td className={num}>{formatPaisa(x.tax_paisa)}</td>
      <td className={`${num} font-medium`}>{formatPaisa(x.gross_paisa)}</td>
      <td className={num}>{x.refunds_count > 0 ? `−${formatPaisa(x.refunds_paisa)} (${x.refunds_count})` : "—"}</td>
      <td className={num}>{formatPaisa(x.net_paisa)}</td>
      <td className={num}>{formatPaisa(x.avg_bill_paisa)}</td>
    </>
  );
}

const ORDER_STATUS_LABELS: Record<string, string> = {
  open: "Open",
  held: "Held",
  paid: "Paid",
  voided: "Voided",
  refunded: "Refunded",
  rejected: "Rejected",
};

function orderStatusTone(s: string): "green" | "amber" | "red" | "neutral" {
  if (s === "paid") return "green";
  if (s === "open" || s === "held") return "amber";
  if (s === "voided" || s === "refunded" || s === "rejected") return "red";
  return "neutral";
}

export default function ReportsApp() {
  const [tab, setTab] = useState<Tab>("z");
  // Initial period: ?from=/?to= URL params are honoured (audit fix,
  // Oct 2026 — §06 I-5: a shared report link now carries its
  // period). Invalid/absent params fall back to the blank default
  // (current trading day); the picker stays editable either way.
  const [filters, setFilters] = useState<Filters>(() => ({
    ...(typeof window === "undefined"
      ? { from: "", to: "" }
      : initialReportPeriod(window.location.search)),
    branchId: "",
    cashierId: "",
  }));
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [cashierOptions, setCashierOptions] = useState<CashiersRow["cashiers"]>([]);
  const [error, setError] = useState<string | null>(null);

  const [sessions, setSessions] = useState<ReportSessionRow[]>([]);
  const [sessionId, setSessionId] = useState("");
  const [z, setZ] = useState<ZReportRow | null>(null);
  const [daily, setDaily] = useState<DailySalesRow | null>(null);
  const [ordersRep, setOrdersRep] = useState<OrdersReportRow | null>(null);
  const [ordersPage, setOrdersPage] = useState(1);
  const [orderDetail, setOrderDetail] = useState<OrderRow | null>(null);
  const [modes, setModes] = useState<PaymentModesRow | null>(null);
  const [items, setItems] = useState<ItemsSoldRow | null>(null);
  const [cashiers, setCashiers] = useState<CashiersRow | null>(null);
  const [hourly, setHourly] = useState<HourlySalesReportRow | null>(null);
  const [categories, setCategories] = useState<CategorySalesReportRow | null>(null);
  const [discounts, setDiscounts] = useState<DiscountReportRow | null>(null);
  const [tax, setTax] = useState<TaxCollectedReportRow | null>(null);
  const [voids, setVoids] = useState<VoidsAuditReportRow | null>(null);
  const [radar, setRadar] = useState<TheftRadarReportRow | null>(null);
  const [limitForm, setLimitForm] = useState({
    discountPercent: "15", voidCount: "3", singleAmount: "500", sessionVariance: "100",
  });
  const [limitBusy, setLimitBusy] = useState(false);
  const [limitNotice, setLimitNotice] = useState<string | null>(null);
  const [kitchen, setKitchen] = useState<KitchenPerformanceReportRow | null>(null);
  const [customers, setCustomers] = useState<CustomerReportRow | null>(null);
  const [fbr, setFbr] = useState<FbrSalesReportRow | null>(null);
  const [liability, setLiability] = useState<LoyaltyLiabilityRow | null>(null);

  useEffect(() => {
    apiGet<LoyaltyLiabilityRow>("/api/reports/loyalty-liability")
      .then(setLiability)
      .catch(() => undefined);
  }, []);

  // Deep link: /reports?tab=<key> opens that tab (Home's attention
  // strip points at ?tab=theft). No param → the default Z-Report tab,
  // exactly as before.
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    if (t && TABS.some((x) => x.key === t)) setTab(t as Tab);
  }, []);

  useEffect(() => {
    apiGet<{ branches: BranchRow[] }>("/api/branches")
      .then((d) => setBranches(d.branches))
      .catch(() => {});
    // Cashier filter options: everyone who has ever sold (wide range).
    apiGet<CashiersRow>("/api/reports/cashiers?from=2000-01-01&to=2100-01-01")
      .then((d) => setCashierOptions(d.cashiers))
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const q = queryOf(filters);
      if (tab === "z") {
        const s = await apiGet<{ sessions: ReportSessionRow[] }>(`/api/reports/sessions${q}`);
        setSessions(s.sessions);
        const pick = s.sessions.some((x) => x.id === sessionId)
          ? sessionId
          : (s.sessions[0]?.id ?? "");
        setSessionId(pick);
        setZ(pick ? (await apiGet<{ z: ZReportRow }>(`/api/reports/z-report?sessionId=${pick}`)).z : null);
      } else if (tab === "daily") {
        setDaily(await apiGet<DailySalesRow>(`/api/reports/daily-sales${q}`));
      } else if (tab === "orders") {
        setOrdersRep(
          await apiGet<OrdersReportRow>(
            `/api/reports/orders${q}${q ? "&" : "?"}page=${ordersPage}&pageSize=100`,
          ),
        );
      } else if (tab === "modes") {
        setModes(await apiGet<PaymentModesRow>(`/api/reports/payment-modes${q}`));
      } else if (tab === "items") {
        setItems(await apiGet<ItemsSoldRow>(`/api/reports/items-sold${q}`));
      } else if (tab === "cashiers") {
        setCashiers(await apiGet<CashiersRow>(`/api/reports/cashiers${q}`));
      } else if (tab === "hourly") {
        setHourly(await apiGet<HourlySalesReportRow>(`/api/reports/hourly-sales${q}`));
      } else if (tab === "categories") {
        setCategories(await apiGet<CategorySalesReportRow>(`/api/reports/category-sales${q}`));
      } else if (tab === "discounts") {
        setDiscounts(await apiGet<DiscountReportRow>(`/api/reports/discounts${q}`));
      } else if (tab === "tax") {
        setTax(await apiGet<TaxCollectedReportRow>(`/api/reports/tax-collected${q}`));
      } else if (tab === "voids") {
        setVoids(await apiGet<VoidsAuditReportRow>(`/api/reports/voids-audit${q}`));
      } else if (tab === "theft") {
        const r = await apiGet<TheftRadarReportRow>(`/api/reports/theft-radar${q}`);
        setRadar(r);
        setLimitForm({
          discountPercent: String(r.thresholds.discount_percent),
          voidCount: String(r.thresholds.void_count),
          singleAmount: String(r.thresholds.single_amount_paisa / 100),
          sessionVariance: String(r.thresholds.session_variance_paisa / 100),
        });
      } else if (tab === "alerts") {
        // Self-contained panel (lib/ai/alerts via /api/ai/alerts) —
        // it fetches and renders itself; nothing to load here.
      } else if (tab === "kitchen") {
        setKitchen(await apiGet<KitchenPerformanceReportRow>(`/api/reports/kitchen-performance${q}`));
      } else if (tab === "fbr") {
        setFbr(await apiGet<FbrSalesReportRow>(`/api/reports/fbr-sales${q}`));
      } else {
        setCustomers(await apiGet<CustomerReportRow>(`/api/reports/customers${q}`));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load report");
    }
    // sessionId intentionally not a dependency: changing the select
    // reloads through its own effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, filters, ordersPage]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (tab !== "z" || !sessionId) return;
    apiGet<{ z: ZReportRow }>(`/api/reports/z-report?sessionId=${sessionId}`)
      .then((d) => setZ(d.z))
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load Z-report"));
  }, [tab, sessionId]);

  async function saveLimits() {
    setLimitBusy(true);
    setLimitNotice(null);
    setError(null);
    try {
      await apiPut("/api/reports/theft-radar/thresholds", {
        discountPercent: Number(limitForm.discountPercent),
        voidCount: Number(limitForm.voidCount),
        singleAmount: limitForm.singleAmount,
        sessionVariance: limitForm.sessionVariance,
      });
      setLimitNotice("Limits saved — the radar above already uses them.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save limits");
    } finally {
      setLimitBusy(false);
    }
  }

  const set = (patch: Partial<Filters>) => {
    setFilters((f) => ({ ...f, ...patch }));
    // A new scope starts the per-order list back at the first page.
    setOrdersPage(1);
  };
  const exportHref = (name: string) => `/api/reports/${name}/export${queryOf(filters)}`;

  // The detail drawer reads the SAME canonical detail the Orders
  // board uses (GET /api/till/orders/[id]) and renders it through the
  // shared OrderDetailView — figures identical by construction.
  async function openOrderDetail(id: string) {
    try {
      const d = await apiGet<{ order: OrderRow }>(`/api/till/orders/${id}`);
      setOrderDetail(d.order);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to open order");
    }
  }

  return (
    <main className="mx-auto w-full max-w-[1500px] p-6">
      <div className="no-print">
        <PageHeader
          back={{ href: "/", label: "Home" }}
          title="Reports"
          subtitle="One engine, one set of figures — reports read the till’s stored totals."
        />

        {liability && liability.enabled && (
          <p className="mt-3 rounded-xl border border-amber-500/25 bg-gradient-to-b from-amber-500/[0.14] to-amber-500/[0.06] px-3.5 py-2.5 text-sm text-amber-300 shadow-sm">
            ★ Loyalty liability: <strong>{liability.outstanding_points} points</strong> outstanding
            ({formatPaisa(liability.value_paisa)}) across {liability.customers_with_points} customers —
            discounts the house owes, at {formatPaisa(liability.point_value_paisa)} per point.
          </p>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`min-h-10 rounded-xl px-3.5 py-1.5 text-sm font-medium transition duration-200 active:scale-[0.98] max-[1100px]:min-h-11 ${
                tab === t.key
                  ? "bg-grad-primary text-white shadow-lg brand-sel-shadow ring-1 ring-inset ring-white/15"
                  : "border border-line bg-gradient-to-b from-raised/80 to-panel text-ink2 shadow-sm brand-ghost-hover hover:bg-raised hover:text-ink"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <section className="panel-sheen mt-4 flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-4 shadow-xl">
          <label className="text-sm font-medium">
            Trading day from
            <input
              type="date"
              className={inputCls}
              value={filters.from}
              onChange={(e) => set({ from: e.target.value })}
            />
          </label>
          <label className="text-sm font-medium">
            to
            <input
              type="date"
              className={inputCls}
              value={filters.to}
              onChange={(e) => set({ to: e.target.value })}
            />
          </label>
          <label className="text-sm font-medium">
            Branch
            <select
              className={inputCls}
              value={filters.branchId}
              onChange={(e) => set({ branchId: e.target.value })}
            >
              <option value="">All branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">
            Cashier
            <select
              className={inputCls}
              value={filters.cashierId}
              onChange={(e) => set({ cashierId: e.target.value })}
            >
              <option value="">All cashiers</option>
              {cashierOptions.map((c) => (
                <option key={c.user_id} value={c.user_id}>{c.name}</option>
              ))}
            </select>
          </label>
          <p className="text-xs text-muted">
            Blank dates = current trading day (the Karachi calendar day).
          </p>
        </section>
        <div className="mt-3">
          <ErrorBox error={error} />
        </div>
      </div>

      {tab === "z" && (
        <div className="mt-4">
          <div className="no-print mb-4 flex flex-wrap items-center gap-3">
            <label className="text-sm font-medium">
              Till session
              <select
                className={inputCls}
                value={sessionId}
                onChange={(e) => setSessionId(e.target.value)}
              >
                {sessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.cashier_name ?? "Cashier"} · {s.branch_name ?? "Branch"} ·{" "}
                    {new Date(s.opened_at).toLocaleString("en-PK")} · {s.status}
                  </option>
                ))}
              </select>
            </label>
            {z && (
              <button
                onClick={() => window.print()}
                className="mt-5 rounded-xl bg-grad-primary px-4 py-2 text-sm font-medium text-white shadow-lg brand-sel-shadow ring-1 ring-inset ring-white/15 transition duration-200 active:scale-[0.98] min-h-10"
              >
                Print Z-report
              </button>
            )}
          </div>
          {z ? <ZView z={z} /> : <EmptyNote>No till sessions in this scope yet.</EmptyNote>}
        </div>
      )}

      {tab === "daily" && daily && daily.days.length > 0 && (
        <div className="mb-4 grid grid-cols-2 gap-4 xl:grid-cols-4">
          {(() => {
            // Scope totals are the table's own day rows added up; the
            // average uses the report's own basis (gross ÷ orders).
            const t = daily.days.reduce(
              (a, d) => ({
                net: a.net + d.totals.net_paisa,
                orders: a.orders + d.totals.orders,
                gross: a.gross + d.totals.gross_paisa,
                discount: a.discount + d.totals.discount_paisa,
              }),
              { net: 0, orders: 0, gross: 0, discount: 0 },
            );
            return (
              <>
                <StatCard
                  label="Net sales"
                  value={formatPaisa(t.net)}
                  sub="For the selected scope"
                  icon={<IconBanknote className="h-[18px] w-[18px]" />}
                />
                <StatCard
                  label="Orders"
                  value={String(t.orders)}
                  sub="Paid orders in scope"
                  icon={<IconOrders className="h-[18px] w-[18px]" />}
                />
                <StatCard
                  label="Average bill"
                  value={formatPaisa(t.orders > 0 ? Math.round(t.gross / t.orders) : 0)}
                  sub="Gross per paid order"
                  icon={<IconReports className="h-[18px] w-[18px]" />}
                />
                <StatCard
                  label="Discounts"
                  value={formatPaisa(t.discount)}
                  sub="Given in the selected scope"
                  icon={<IconTill className="h-[18px] w-[18px]" />}
                />
              </>
            );
          })()}
        </div>
      )}

      {tab === "daily" && daily?.byType && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-faint">
            By order type
          </span>
          {daily.byType.map((t) => (
            <span
              key={t.type}
              className="tnum rounded-lg border border-line bg-panel px-3 py-1.5 text-sm text-ink2"
            >
              {orderTypeLabel(t.type)} · {t.orders} orders ·{" "}
              <strong className="text-ink">{formatPaisa(t.gross_paisa)}</strong>
            </span>
          ))}
        </div>
      )}

      {tab === "daily" && (
        <Card
          title="Daily Sales"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("daily-sales")}>
              Export CSV
            </a>
          }
        >
          {daily && daily.days.length > 0 ? (
            <div className={tableWrapCls}>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Trading day</th>
                    <th className={thNum}>Orders</th>
                    <th className={thNum}>Subtotal</th>
                    <th className={thNum}>Discount</th>
                    <th className={thNum}>Service</th>
                    <th className={thNum}>Tax</th>
                    <th className={thNum}>Gross</th>
                    <th className={thNum}>Refunds</th>
                    <th className={thNum}>Net</th>
                    <th className={thNum}>Avg bill</th>
                  </tr>
                </thead>
                <tbody>
                  {daily.days.map((d) => (
                    <Fragment key={d.trading_day}>
                      <tr className={`${trCls} border-b border-line`}>
                        <td className={`${td} font-medium`}>{d.trading_day}</td>
                        <FiguresCells x={d.totals} />
                      </tr>
                      {d.branches.length > 1 &&
                        d.branches.map((b) => (
                          <tr key={`${d.trading_day}-${b.branch_id}`} className={`${trCls} border-b border-line/60 text-muted`}>
                            <td className={`${td} pl-6`}>{b.branch_name}</td>
                            <FiguresCells x={b.figures} />
                          </tr>
                        ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyNote>No paid orders in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "modes" && (
        <Card
          title="Payment Modes"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("payment-modes")}>
              Export CSV
            </a>
          }
        >
          {modes && modes.modes.length > 0 ? (
            <div className={tableWrapCls}>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Method</th>
                    <th className={thNum}>Payments</th>
                    <th className={thNum}>Amount</th>
                    <th className={thNum}>Share</th>
                    <th className={thNum}>Refunded</th>
                  </tr>
                </thead>
                <tbody>
                  {modes.modes.map((m) => (
                    <tr key={`${m.name}-${m.type}`} className={`${trCls} border-b border-line`}>
                      <td className={td}>{m.name} <span className="text-faint">({m.type})</span></td>
                      <td className={num}>{m.payments}</td>
                      <td className={`${num} font-medium`}>{formatPaisa(m.amount_paisa)}</td>
                      <td className={num}>{m.share_percent.toFixed(2)}%</td>
                      <td className={num}>{m.refunds_paisa > 0 ? `−${formatPaisa(m.refunds_paisa)}` : "—"}</td>
                    </tr>
                  ))}
                  <tr className="bg-emerald-500/[0.05]">
                    <td className={`${td} font-medium`}>Total</td>
                    <td className={num}></td>
                    <td className={`${num} font-semibold`}>{formatPaisa(modes.total_paisa)}</td>
                    <td className={num}></td>
                    <td className={num}>{modes.refunds_total_paisa > 0 ? `−${formatPaisa(modes.refunds_total_paisa)}` : "—"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyNote>No payments in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "orders" && (
        <Card
          title="Orders"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("orders")}>
              Export CSV
            </a>
          }
        >
          {ordersRep && ordersRep.orders.length > 0 ? (
            <>
              <p className="tnum mb-3 text-sm text-muted">
                {ordersRep.totals.paid_orders} paid orders · Paid total{" "}
                <strong className="text-ink">{formatPaisa(ordersRep.totals.paid_gross_paisa)}</strong>
                {ordersRep.totals.by_method.length > 0 && (
                  <>
                    {" "}(
                    {ordersRep.totals.by_method
                      .map((m) => `${m.name} ${formatPaisa(m.amount_paisa)}`)
                      .join(" · ")}
                    )
                  </>
                )}
                {" "}— the same figures as Daily Sales and Payment Modes for this scope.
                Click any order to see exactly what was in it.
              </p>
              <div className={tableWrapCls}>
                <table className="w-full border-collapse">
                  <thead className={theadCls}>
                    <tr className="border-b border-line">
                      <th className={th}>Order</th>
                      <th className={th}>Date &amp; time</th>
                      <th className={th}>Type</th>
                      <th className={th}>Customer</th>
                      <th className={thNum}>Items</th>
                      <th className={thNum}>Total</th>
                      <th className={th}>Payment</th>
                      <th className={th}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ordersRep.orders.map((o) => (
                      <tr
                        key={o.id}
                        onClick={() => void openOrderDetail(o.id)}
                        className={`${trCls} cursor-pointer border-b border-line`}
                        title="Open this order — see exactly what was in it"
                      >
                        <td className={`${td} font-medium`}>#{o.order_number}</td>
                        <td className={td}>{new Date(o.created_at).toLocaleString()}</td>
                        <td className={td}>
                          {orderTypeLabel(o.type)}
                          {o.type === "dine_in" && o.table_name ? ` · ${o.table_name}` : ""}
                        </td>
                        <td className={td}>{o.customer_name ?? "—"}</td>
                        <td className={num}>{o.items_count}</td>
                        <td className={`${num} font-medium`}>{formatPaisa(o.grand_total_paisa)}</td>
                        <td className={td}>{o.payment_methods ?? "—"}</td>
                        <td className={td}>
                          <Pill tone={orderStatusTone(o.status)}>
                            {ORDER_STATUS_LABELS[o.status] ?? o.status}
                          </Pill>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted">
                  Showing {(ordersRep.page - 1) * ordersRep.page_size + 1}–
                  {(ordersRep.page - 1) * ordersRep.page_size + ordersRep.orders.length}{" "}
                  of {ordersRep.total_count} orders
                </p>
                <div className="flex items-center gap-2">
                  <button
                    className={btnCls}
                    disabled={ordersRep.page <= 1}
                    onClick={() => setOrdersPage((p) => Math.max(1, p - 1))}
                  >
                    ← Previous
                  </button>
                  <span className="text-sm text-muted">
                    Page {ordersRep.page} of{" "}
                    {Math.max(1, Math.ceil(ordersRep.total_count / ordersRep.page_size))}
                  </span>
                  <button
                    className={btnCls}
                    disabled={ordersRep.page * ordersRep.page_size >= ordersRep.total_count}
                    onClick={() => setOrdersPage((p) => p + 1)}
                  >
                    Next →
                  </button>
                </div>
              </div>
            </>
          ) : (
            <EmptyNote>No orders in this period.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "items" && (
        <div className="grid gap-4">
          <Card
            title="Items Sold"
            action={
              <a className="text-sm font-medium text-ink2 underline" href={exportHref("items-sold")}>
                Export CSV
              </a>
            }
          >
            {items && items.items.length > 0 ? (
              <div className={tableWrapCls}>
                <table className="w-full border-collapse">
                  <thead className={theadCls}>
                    <tr className="border-b border-line">
                      <th className={th}>Item</th>
                      <th className={th}>Category</th>
                      <th className={thNum}>Qty</th>
                      <th className={thNum}>Gross</th>
                      <th className={thNum}>Line discount</th>
                      <th className={thNum}>Net</th>
                      <th className={thNum}>Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.items.map((i, k) => (
                      <tr key={k} className={`${trCls} border-b border-line`}>
                        <td className={td}>{i.identity}</td>
                        <td className={td}>{i.category}</td>
                        <td className={num}>{i.qty}</td>
                        <td className={`${num} font-medium`}>{formatPaisa(i.gross_paisa)}</td>
                        <td className={num}>{i.line_discount_paisa > 0 ? `−${formatPaisa(i.line_discount_paisa)}` : "—"}</td>
                        <td className={num}>{formatPaisa(i.net_paisa)}</td>
                        <td className={num}>{i.share_percent.toFixed(2)}%</td>
                      </tr>
                    ))}
                    <tr className="bg-emerald-500/[0.05]">
                      <td className={`${td} font-medium`}>Total</td>
                      <td className={td}></td>
                      <td className={`${num} font-semibold`}>{items.total_qty}</td>
                      <td className={`${num} font-semibold`}>{formatPaisa(items.total_gross_paisa)}</td>
                      <td className={num}></td>
                      <td className={num}></td>
                      <td className={num}></td>
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyNote>Nothing sold in this scope.</EmptyNote>
            )}
          </Card>
          {items && items.categories.length > 0 && (
            <Card title="By Category">
              <ul className="divide-y divide-line">
                {items.categories.map((c) => (
                  <li key={c.category} className="flex items-center justify-between py-2 text-sm">
                    <span>{c.category}</span>
                    <span className="tabular-nums">
                      {c.qty} sold · {formatPaisa(c.gross_paisa)}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      {tab === "cashiers" && (
        <Card
          title="Sales by Cashier"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("cashiers")}>
              Export CSV
            </a>
          }
        >
          {cashiers && cashiers.cashiers.length > 0 ? (
            <div className={tableWrapCls}>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Cashier</th>
                    <th className={thNum}>Sessions</th>
                    <th className={thNum}>Orders</th>
                    <th className={thNum}>Gross</th>
                    <th className={thNum}>Avg bill</th>
                    <th className={thNum}>Refunds</th>
                  </tr>
                </thead>
                <tbody>
                  {cashiers.cashiers.map((c) => (
                    <tr key={c.user_id} className={`${trCls} border-b border-line`}>
                      <td className={td}>{c.name}</td>
                      <td className={num}>{c.sessions}</td>
                      <td className={num}>{c.orders}</td>
                      <td className={`${num} font-medium`}>{formatPaisa(c.gross_paisa)}</td>
                      <td className={num}>{formatPaisa(c.avg_bill_paisa)}</td>
                      <td className={num}>{c.refunds_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyNote>No cashier sales in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "hourly" && (
        <div className="grid gap-4">
          <Card
            title="Hourly Sales"
            action={
              <a className="text-sm font-medium text-ink2 underline" href={exportHref("hourly-sales")}>
                Export CSV
              </a>
            }
          >
            {hourly && hourly.days.length > 0 ? (
              <div className="space-y-6">
                {hourly.days.map((d) => (
                  <div key={d.trading_day}>
                    <p className="text-sm font-medium">
                      {d.trading_day} — {d.totals.orders} orders · {formatPaisa(d.totals.gross_paisa)}
                    </p>
                    <div className="mt-2 grid grid-cols-4 gap-1 sm:grid-cols-6 lg:grid-cols-8">
                      {d.hours.map((h) => (
                        <div
                          key={h.hour}
                          className={`rounded-lg px-2 py-1.5 text-center ${
                            h.is_peak
                              ? "bg-grad-primary text-white shadow-md brand-sel-shadow ring-1 ring-inset ring-white/15"
                              : h.orders > 0
                                ? "border border-line/60 bg-gradient-to-b from-raised/70 to-raised/40"
                                : "border border-line/40 bg-gradient-to-b from-raised/50 to-raised/25 text-faint"
                          }`}
                        >
                          <p className="text-xs font-medium">
                            {String(h.hour).padStart(2, "0")}:00{h.is_peak ? " ★" : ""}
                          </p>
                          <p className="text-xs tabular-nums">
                            {h.orders > 0 ? `${h.orders} · ${formatPaisa(h.gross_paisa)}` : "—"}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                <p className="text-xs text-muted">
                  Hours are wall-clock (Asia/Karachi) inside each day, listed from
                  00:00. ★ = the day&rsquo;s peak hour. The day totals equal Daily Sales gross.
                </p>
              </div>
            ) : (
              <EmptyNote>No paid orders in this scope.</EmptyNote>
            )}
          </Card>
        </div>
      )}

      {tab === "categories" && (
        <Card
          title="Category Sales (sub-categories roll up into their parent)"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("category-sales")}>
              Export CSV
            </a>
          }
        >
          {categories && (categories.categories.length > 0 || categories.total_gross_paisa > 0) ? (
            <div className={tableWrapCls}>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Category</th>
                    <th className={thNum}>Own qty</th>
                    <th className={thNum}>Own gross</th>
                    <th className={thNum}>Qty (incl. sub)</th>
                    <th className={thNum}>Gross (incl. sub)</th>
                    <th className={thNum}>Share</th>
                  </tr>
                </thead>
                <tbody>
                  {categories.categories.map((c) => (
                    <tr key={c.category_id} className={`${trCls} border-b border-line`}>
                      <td className={td} style={{ paddingLeft: `${12 + c.depth * 20}px` }}>
                        {c.depth > 0 ? "↳ " : ""}{c.category}
                      </td>
                      <td className={num}>{c.own_qty}</td>
                      <td className={num}>{formatPaisa(c.own_gross_paisa)}</td>
                      <td className={num}>{c.qty}</td>
                      <td className={`${num} font-medium`}>{formatPaisa(c.gross_paisa)}</td>
                      <td className={num}>{c.share_percent.toFixed(2)}%</td>
                    </tr>
                  ))}
                  <tr className={`${trCls} border-b border-line text-muted`}>
                    <td className={td}>Deals</td>
                    <td className={num}>{categories.deals.qty}</td>
                    <td className={num}>{formatPaisa(categories.deals.gross_paisa)}</td>
                    <td className={num}>{categories.deals.qty}</td>
                    <td className={num}>{formatPaisa(categories.deals.gross_paisa)}</td>
                    <td className={num}>{categories.deals.share_percent.toFixed(2)}%</td>
                  </tr>
                  <tr className={`${trCls} border-b border-line text-muted`}>
                    <td className={td}>Uncategorized</td>
                    <td className={num}>{categories.uncategorized.qty}</td>
                    <td className={num}>{formatPaisa(categories.uncategorized.gross_paisa)}</td>
                    <td className={num}>{categories.uncategorized.qty}</td>
                    <td className={num}>{formatPaisa(categories.uncategorized.gross_paisa)}</td>
                    <td className={num}>{categories.uncategorized.share_percent.toFixed(2)}%</td>
                  </tr>
                  <tr className="bg-emerald-500/[0.05]">
                    <td className={`${td} font-medium`}>Total (= Items Sold)</td>
                    <td className={num}></td>
                    <td className={num}></td>
                    <td className={`${num} font-semibold`}>{categories.total_qty}</td>
                    <td className={`${num} font-semibold`}>{formatPaisa(categories.total_gross_paisa)}</td>
                    <td className={num}></td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyNote>Nothing sold in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "discounts" && (
        <Card
          title="Discount Report"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("discounts")}>
              Export CSV
            </a>
          }
        >
          {discounts && discounts.rows.length > 0 ? (
            <div className={tableWrapCls}>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Discount</th>
                    <th className={thNum}>Orders</th>
                    <th className={thNum}>Subtotal</th>
                    <th className={thNum}>Given</th>
                    <th className={thNum}>% of subtotal</th>
                    <th className={th}>Approved by</th>
                  </tr>
                </thead>
                <tbody>
                  {discounts.rows.map((r, i) => (
                    <tr key={i} className={`${trCls} border-b border-line`}>
                      <td className={td}>
                        {r.name}{" "}
                        <span className="text-faint">
                          ({r.kind === "rule" ? "rule" : r.kind === "manual" ? "manual" : r.kind === "coupon" ? "coupon" : r.kind === "loyalty" ? "loyalty points" : r.kind === "campaign" ? "campaign" : "per-line"})
                        </span>
                      </td>
                      <td className={num}>{r.orders}</td>
                      <td className={num}>{formatPaisa(r.subtotal_paisa)}</td>
                      <td className={`${num} font-medium`}>−{formatPaisa(r.discount_paisa)}</td>
                      <td className={num}>{r.percent_of_subtotal.toFixed(2)}%</td>
                      <td className={td}>
                        {r.approvers.length > 0
                          ? r.approvers.map((a) => `${a.name ?? "Supervisor"} ×${a.orders}`).join(", ")
                          : r.approved_orders > 0
                            ? `${r.approved_orders} approved`
                            : "—"}
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-emerald-500/[0.05]">
                    <td className={`${td} font-medium`}>Total</td>
                    <td className={`${num} font-semibold`}>{discounts.totals.orders}</td>
                    <td className={`${num} font-semibold`}>{formatPaisa(discounts.totals.subtotal_paisa)}</td>
                    <td className={`${num} font-semibold`}>−{formatPaisa(discounts.totals.discount_paisa)}</td>
                    <td className={`${num} font-semibold`}>{discounts.totals.percent_of_subtotal.toFixed(2)}%</td>
                    <td className={td}></td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-3 px-3.5 text-xs text-muted">
                Rule/manual rows carry the order-level discount; per-line discounts are
                their own row — together they equal the discount figure in Daily Sales.
              </p>
              {discounts.coupons.length > 0 && (
                <div className="mt-4 border-t border-line px-3.5 pb-3.5 pt-3">
                  <h4 className="text-sm font-medium">Coupons in this scope</h4>
                  <ul className="mt-1 space-y-1 text-sm">
                    {discounts.coupons.map((c) => (
                      <li key={c.coupon_id} className="flex justify-between">
                        <span className="font-mono">{c.code}</span>
                        <span>{c.redemptions} redemptions · −{formatPaisa(c.discount_paisa)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ) : (
            <EmptyNote>No discounts given in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "tax" && (
        <Card
          title="Tax Collected (per rate, from the bills' tax snapshots)"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("tax-collected")}>
              Export CSV
            </a>
          }
        >
          {tax && tax.groups.length > 0 ? (
            <div className={tableWrapCls}>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Tax profile / rate</th>
                    <th className={thNum}>Taxable base</th>
                    <th className={thNum}>Tax collected</th>
                  </tr>
                </thead>
                <tbody>
                  {tax.groups.map((g) => (
                    <tr key={g.label} className={`${trCls} border-b border-line`}>
                      <td className={td}>{g.label}</td>
                      <td className={num}>{formatPaisa(g.taxable_paisa)}</td>
                      <td className={`${num} font-medium`}>{formatPaisa(g.tax_paisa)}</td>
                    </tr>
                  ))}
                  <tr className="bg-emerald-500/[0.05]">
                    <td className={`${td} font-medium`}>Total</td>
                    <td className={`${num} font-semibold`}>{formatPaisa(tax.total_taxable_paisa)}</td>
                    <td className={`${num} font-semibold`}>{formatPaisa(tax.total_tax_paisa)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyNote>No tax collected in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "fbr" && (
        <Card
          title="FBR Sales — the fiscal register (invoice number per paid order)"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("fbr-sales")}>
              Export CSV
            </a>
          }
        >
          {fbr && fbr.invoices.length > 0 ? (
            <div className={tableWrapCls}>
              {fbr.failed_count > 0 && (
                <p className="m-3 rounded-lg bg-red-500/10 px-3 py-2 text-sm font-medium text-red-300">
                  ⚠ {fbr.failed_count} invoice(s) FAILED submission — retry them from the Orders board.
                  The sales completed; only the FBR filing is outstanding.
                </p>
              )}
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>FBR invoice #</th>
                    <th className={th}>Order</th>
                    <th className={th}>Day</th>
                    <th className={th}>Status</th>
                    <th className={thNum}>Total</th>
                    <th className={thNum}>Tax</th>
                  </tr>
                </thead>
                <tbody>
                  {fbr.invoices.map((i) => (
                    <tr key={i.invoice_no} className={`${trCls} border-b border-line`}>
                      <td className={`${td} font-medium`}>{i.invoice_no}</td>
                      <td className={td}>#{i.order_number}</td>
                      <td className={td}>{i.trading_day}</td>
                      <td className={td}>
                        {i.status === "failed" ? (
                          <span className="rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-bold text-red-300">FAILED</span>
                        ) : i.status === "test" ? (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-300">TEST</span>
                        ) : (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-300">LIVE ✓</span>
                        )}
                      </td>
                      <td className={num}>{formatPaisa(i.total_paisa)}</td>
                      <td className={`${num} font-medium`}>{formatPaisa(i.tax_paisa)}</td>
                    </tr>
                  ))}
                  <tr className="bg-emerald-500/[0.05]">
                    <td className={`${td} font-medium`} colSpan={4}>
                      Total — {fbr.totals.invoices} invoices (tax total must equal Tax Collected for the same scope)
                    </td>
                    <td className={`${num} font-semibold`}>{formatPaisa(fbr.totals.total_paisa)}</td>
                    <td className={`${num} font-semibold`}>{formatPaisa(fbr.totals.tax_paisa)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyNote>No FBR invoices in this scope — enable FBR for a branch in Settings → FBR.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "voids" && (
        <Card
          title="Voids & Refunds Audit"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("voids-audit")}>
              Export CSV
            </a>
          }
        >
          {voids && voids.rows.length > 0 ? (
            <div className={tableWrapCls}>
              <p className="mb-3 px-3.5 pt-3 text-sm text-muted">
                Voids: {voids.totals.voids} · {formatPaisa(voids.totals.voids_paisa)} —
                Refunds: {voids.totals.refunds} · {formatPaisa(voids.totals.refunds_paisa)}
                {voids.truncated ? " (list capped at 500 rows; totals cover the full scope)" : ""}
              </p>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Time</th>
                    <th className={th}>Kind</th>
                    <th className={th}>Order</th>
                    <th className={thNum}>Amount</th>
                    <th className={th}>Reason</th>
                    <th className={th}>By</th>
                    <th className={th}>Approved by</th>
                  </tr>
                </thead>
                <tbody>
                  {voids.rows.map((r) => (
                    <tr key={r.id} className={`${trCls} border-b border-line`}>
                      <td className={td}>{new Date(r.created_at).toLocaleString("en-PK")}</td>
                      <td className={td}>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.kind === "refund" ? "bg-sky-500/15 text-sky-300" : "bg-red-500/15 text-red-300"}`}>
                          {r.kind}
                        </span>
                      </td>
                      <td className={td}>#{r.order_number} <span className="text-faint">({r.branch_name ?? ""})</span></td>
                      <td className={`${num} font-medium`}>{formatPaisa(r.amount_paisa)}</td>
                      <td className={td}>{r.reason_name ?? r.reason_text ?? "—"}</td>
                      <td className={td}>{r.cashier_name ?? "—"}</td>
                      <td className={td}>{r.approver_name ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyNote>No voids or refunds in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "alerts" && <AlertsPanel />}

      {tab === "theft" && (
        <div className="space-y-4">
          <Card title="Theft Radar">
            {radar && radar.staff.length > 0 ? (
              <div className={tableWrapCls}>
                <p className="mb-3 px-3.5 pt-3 text-sm text-muted">
                  {radar.attention_count > 0 ? (
                    <>
                      <strong className="text-amber-300">Needs attention: {radar.attention_count}</strong>{" "}
                      of {radar.staff.length} staff over a limit in this period.
                    </>
                  ) : (
                    <>Nobody is over a limit in this period ({radar.staff.length} staff active).</>
                  )}{" "}
                  Every flag shows the actual figure and the limit — there is no hidden score.
                  {radar.truncated ? " Event list capped at 500." : ""}
                </p>
                <table className="w-full border-collapse">
                  <thead className={theadCls}>
                    <tr className="border-b border-line">
                      <th className={th}>Staff</th>
                      <th className={thNum}>Bills</th>
                      <th className={thNum}>Gross sales</th>
                      <th className={thNum}>Discounts</th>
                      <th className={thNum}>Voids</th>
                      <th className={thNum}>Refunds</th>
                      <th className={thNum}>Sessions</th>
                      <th className={thNum}>Cash variance</th>
                      <th className={th}>Flags</th>
                    </tr>
                  </thead>
                  <tbody>
                    {radar.staff.map((r) => (
                      <tr key={r.user_id} className={`${trCls} border-b border-line`}>
                        <td className={`${td} font-medium`}>{r.name ?? "—"}</td>
                        <td className={num}>{r.bills}</td>
                        <td className={num}>{formatPaisa(r.gross_paisa)}</td>
                        <td className={num}>
                          {r.discounts_count > 0
                            ? `${r.discounts_count} · ${formatPaisa(r.discounts_paisa)}${r.discount_percent !== null ? ` · ${r.discount_percent}%` : ""}`
                            : "—"}
                        </td>
                        <td className={num}>
                          {r.voids_count > 0 ? `${r.voids_count} · ${formatPaisa(r.voids_paisa)}` : "—"}
                        </td>
                        <td className={num}>
                          {r.refunds_count > 0 ? `${r.refunds_count} · ${formatPaisa(r.refunds_paisa)}` : "—"}
                        </td>
                        <td className={num}>{r.sessions_closed}</td>
                        <td className={num}>
                          {r.sessions_closed > 0
                            ? `${r.variance_total_paisa < 0 ? "−" : r.variance_total_paisa > 0 ? "+" : ""}${formatPaisa(Math.abs(r.variance_total_paisa))}`
                            : "—"}
                        </td>
                        <td className={td}>
                          {r.flags.length > 0 ? (
                            <span className="flex flex-wrap gap-1">
                              {r.flags.map((fl) => (
                                <Pill key={fl.rule} tone="amber">
                                  {fl.label}
                                </Pill>
                              ))}
                            </span>
                          ) : (
                            <span className="text-faint">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p className="mt-3 px-3.5 pb-3.5 text-xs text-muted">
                  Discount % is of the staff member&rsquo;s own gross sales. Voids and refunds are
                  counted for the person who performed them (the approver is named on each event).
                  Cash variance is the signed total of their closed sessions. Not tracked: the till
                  records no &ldquo;drawer opened without a sale&rdquo; event and no per-item void
                  actor, so the radar never guesses at those.
                </p>
              </div>
            ) : (
              <EmptyNote>
                No staff activity in this period — sales, voids, refunds and session closes will show up here.
              </EmptyNote>
            )}
          </Card>

          {radar && radar.events.length > 0 && (
            <Card title="Events in this period">
              <div className={tableWrapCls}>
                <table className="w-full border-collapse">
                  <thead className={theadCls}>
                    <tr className="border-b border-line">
                      <th className={th}>Time</th>
                      <th className={th}>Event</th>
                      <th className={th}>Staff</th>
                      <th className={th}>Order</th>
                      <th className={thNum}>Amount</th>
                      <th className={th}>Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {radar.events.map((e) => (
                      <tr key={e.id} className={`${trCls} border-b border-line`}>
                        <td className={td}>{new Date(e.at).toLocaleString("en-PK")}</td>
                        <td className={td}>
                          <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                            e.kind === "void"
                              ? "bg-red-500/15 text-red-300"
                              : e.kind === "refund"
                                ? "bg-sky-500/15 text-sky-300"
                                : e.kind === "discount"
                                  ? "bg-amber-500/15 text-amber-300"
                                  : "bg-violet-500/15 text-violet-300"
                          }`}>
                            {e.kind === "session_variance" ? "session variance" : e.kind}
                          </span>
                          {e.breached.length > 0 && (
                            <span className="ml-1.5 rounded-full bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-300">
                              over limit
                            </span>
                          )}
                        </td>
                        <td className={td}>{e.staff_name ?? "—"}</td>
                        <td className={td}>{e.order_number !== null ? `#${e.order_number}` : "—"}</td>
                        <td className={`${num} font-medium`}>
                          {e.kind === "session_variance" && e.amount_paisa !== 0
                            ? `${e.amount_paisa < 0 ? "−" : "+"}${formatPaisa(Math.abs(e.amount_paisa))}`
                            : formatPaisa(e.amount_paisa)}
                        </td>
                        <td className={td}>{e.detail ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}

          {radar && (
            <Card title="Alert limits">
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-sm font-medium">
                  Discount limit — % of a staff member&rsquo;s own sales
                  <input
                    type="number" min={0} max={100} step={1}
                    className={inputCls}
                    value={limitForm.discountPercent}
                    disabled={radar.viewer_role !== "owner"}
                    onChange={(e) => setLimitForm({ ...limitForm, discountPercent: e.target.value })}
                  />
                </label>
                <label className="text-sm font-medium">
                  Void limit — voids per staff member in the period
                  <input
                    type="number" min={0} step={1}
                    className={inputCls}
                    value={limitForm.voidCount}
                    disabled={radar.viewer_role !== "owner"}
                    onChange={(e) => setLimitForm({ ...limitForm, voidCount: e.target.value })}
                  />
                </label>
                <label className="text-sm font-medium">
                  Large single event — a single void, refund or discount of Rs or more is listed
                  <input
                    type="number" min={0} step={1}
                    className={inputCls}
                    value={limitForm.singleAmount}
                    disabled={radar.viewer_role !== "owner"}
                    onChange={(e) => setLimitForm({ ...limitForm, singleAmount: e.target.value })}
                  />
                </label>
                <label className="text-sm font-medium">
                  Session variance limit — cash variance over Rs in one closed session is flagged
                  <input
                    type="number" min={0} step={1}
                    className={inputCls}
                    value={limitForm.sessionVariance}
                    disabled={radar.viewer_role !== "owner"}
                    onChange={(e) => setLimitForm({ ...limitForm, sessionVariance: e.target.value })}
                  />
                </label>
              </div>
              {radar.viewer_role === "owner" ? (
                <div className="mt-4 flex items-center gap-3">
                  <button type="button" className={btnCls} disabled={limitBusy} onClick={() => void saveLimits()}>
                    {limitBusy ? "Saving…" : "Save limits"}
                  </button>
                  {limitNotice && <span className="text-sm text-emerald-300">{limitNotice}</span>}
                </div>
              ) : (
                <p className="mt-3 text-xs text-muted">Only the owner can change these limits.</p>
              )}
            </Card>
          )}
        </div>
      )}

      {tab === "kitchen" && (
        <Card
          title="Kitchen Performance"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("kitchen-performance")}>
              Export CSV
            </a>
          }
        >
          {kitchen && kitchen.stations.length > 0 ? (
            <div className={tableWrapCls}>
              <table className="w-full border-collapse">
                <thead className={theadCls}>
                  <tr className="border-b border-line">
                    <th className={th}>Station</th>
                    <th className={thNum}>Tickets</th>
                    <th className={thNum}>Acked</th>
                    <th className={thNum}>Ready</th>
                    <th className={thNum}>Cancelled</th>
                    <th className={thNum}>Avg ack</th>
                    <th className={thNum}>Avg ready</th>
                    <th className={thNum}>Stale now</th>
                  </tr>
                </thead>
                <tbody>
                  {kitchen.stations.map((s) => (
                    <tr key={s.station_id} className={`${trCls} border-b border-line`}>
                      <td className={td}>
                        {s.station_name} <span className="text-faint">({s.branch_name ?? ""})</span>
                      </td>
                      <td className={num}>{s.tickets}</td>
                      <td className={num}>{s.acknowledged}</td>
                      <td className={num}>{s.ready}</td>
                      <td className={num}>{s.cancelled}</td>
                      <td className={num}>{s.avg_ack_seconds !== null ? `${s.avg_ack_seconds.toFixed(1)}s` : "—"}</td>
                      <td className={num}>{s.avg_ready_seconds !== null ? `${s.avg_ready_seconds.toFixed(1)}s` : "—"}</td>
                      <td className={num}>{s.stale > 0 ? <span className="font-semibold text-red-400">{s.stale}</span> : 0}</td>
                    </tr>
                  ))}
                  <tr className="bg-emerald-500/[0.05]">
                    <td className={`${td} font-medium`}>Total</td>
                    <td className={`${num} font-semibold`}>{kitchen.totals.tickets}</td>
                    <td className={num}></td>
                    <td className={num}></td>
                    <td className={num}></td>
                    <td className={`${num} font-semibold`}>{kitchen.totals.avg_ack_seconds !== null ? `${kitchen.totals.avg_ack_seconds.toFixed(1)}s` : "—"}</td>
                    <td className={`${num} font-semibold`}>{kitchen.totals.avg_ready_seconds !== null ? `${kitchen.totals.avg_ready_seconds.toFixed(1)}s` : "—"}</td>
                    <td className={`${num} font-semibold`}>{kitchen.totals.stale}</td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-3 px-3.5 pb-3.5 text-xs text-muted">
                Averages run from the ticket&rsquo;s own timestamps (created → acknowledged /
                created → ready). “Stale now” counts tickets still outstanding past{" "}
                {kitchen.stale_minutes} minutes — the KDS board&rsquo;s own threshold.
              </p>
            </div>
          ) : (
            <EmptyNote>No kitchen tickets in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {tab === "customers" && (
        <Card
          title="Customer Report"
          action={
            <a className="text-sm font-medium text-ink2 underline" href={exportHref("customers")}>
              Export CSV
            </a>
          }
        >
          {customers ? (
            <div>
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  ["Customers", customers.summary.customers_in_period],
                  ["New", customers.summary.new_customers],
                  ["Returning", customers.summary.returning_customers],
                  ["Repeat (2+ orders)", customers.summary.repeat_customers],
                  ["Orders w/ customer", customers.summary.orders_with_customer],
                  ["Walk-in orders", customers.summary.walk_in_orders],
                ].map(([label, v]) => (
                  <div key={label} className="rounded-xl border border-line bg-gradient-to-b from-raised/60 to-panel px-3 py-3 text-center shadow-sm">
                    <p className="tnum text-lg font-bold">{v}</p>
                    <p className="text-xs text-muted">{label}</p>
                  </div>
                ))}
              </div>
              {customers.top.length > 0 ? (
                <div className={tableWrapCls}>
                  <table className="w-full border-collapse">
                    <thead className={theadCls}>
                      <tr className="border-b border-line">
                        <th className={th}>Customer</th>
                        <th className={th}>Phone</th>
                        <th className={thNum}>Orders</th>
                        <th className={thNum}>Total spent</th>
                        <th className={th}>Last order</th>
                      </tr>
                    </thead>
                    <tbody>
                      {customers.top.map((c) => (
                        <tr key={c.customer_id} className={`${trCls} border-b border-line`}>
                          <td className={`${td} font-medium`}>{c.name}</td>
                          <td className={td}>{c.phone}</td>
                          <td className={num}>{c.orders}</td>
                          <td className={`${num} font-medium`}>{formatPaisa(c.total_spent_paisa)}</td>
                          <td className={td}>{new Date(c.last_order_at).toLocaleString("en-PK")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyNote>No customer orders in this scope.</EmptyNote>
              )}
            </div>
          ) : (
            <EmptyNote>No customer orders in this scope.</EmptyNote>
          )}
        </Card>
      )}

      {orderDetail && (
        <Modal>
          <div
            className="fixed inset-0 z-40 flex justify-end bg-black/50"
            onClick={() => setOrderDetail(null)}
          >
            <aside
              className="panel-sheen h-full w-full max-w-md overflow-y-auto border-l border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between">
                <h2 className="text-lg font-semibold">Order #{orderDetail.order_number}</h2>
                <button onClick={() => setOrderDetail(null)} className="rounded-xl border border-line bg-gradient-to-b from-raised/80 to-panel px-2.5 py-1 text-sm text-ink2 shadow-sm transition duration-200 hover:border-emerald-500/25 hover:text-ink active:scale-[0.98]">✕</button>
              </div>
              <OrderDetailView detail={orderDetail} />
            </aside>
          </div>
        </Modal>
      )}
    </main>
  );
}

function ZView({ z }: { z: ZReportRow }) {
  const s = z.session;
  const f = z.figures;
  const line = (label: string, value: string, bold = false) => (
    <div className={`flex justify-between ${bold ? "text-base font-bold" : ""}`}>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  );
  return (
    <div className="receipt-print mx-auto max-w-[440px] rounded-sm bg-white p-5 font-mono text-[13px] leading-5 text-neutral-900 shadow-2xl shadow-black/40">
      <div className="text-center">
        <p className="text-base font-bold">Z-REPORT</p>
        <p>{s.branch_name ?? "Branch"}</p>
        <p className="text-xs">Cashier: {s.cashier_name ?? "—"}</p>
      </div>
      <div className="my-3 border-t border-dashed" />
      {line("Session status", s.status.toUpperCase())}
      {line("Opened", new Date(s.opened_at).toLocaleString("en-PK"))}
      {s.closed_at && line("Closed", new Date(s.closed_at).toLocaleString("en-PK"))}
      {line("Opening float", formatPaisa(s.opening_float_paisa, ""))}
      <div className="my-3 border-t border-dashed" />
      {line("Orders paid", String(f.orders_paid))}
      {line("Orders open / held", `${f.orders_open} / ${f.orders_held}`)}
      {line("Subtotal", formatPaisa(f.subtotal_paisa, ""))}
      {line("Discounts", `−${formatPaisa(f.discount_paisa, "")}`)}
      {f.service_breakdown.map((c) => (
        <div key={c.name} className="flex justify-between">
          <span>{c.name}</span>
          <span>{formatPaisa(c.amount_paisa, "")}</span>
        </div>
      ))}
      {line("Tax", formatPaisa(f.tax_paisa, ""))}
      <div className="pl-4 text-xs text-neutral-600">
        {f.tax_breakdown.map((g) => (
          <div key={g.label} className="flex justify-between">
            <span>{g.label} on {formatPaisa(g.taxable_paisa, "")}</span>
            <span>{formatPaisa(g.tax_paisa, "")}</span>
          </div>
        ))}
      </div>
      <div className="my-2 border-t border-double" />
      {line("GROSS SALES", formatPaisa(f.gross_paisa, ""), true)}
      <div className="my-3 border-t border-dashed" />
      {f.payments_by_method.map((m) => (
        <div key={`${m.name}-${m.type}`} className="flex justify-between">
          <span>{m.name} × {m.payments}</span>
          <span>{formatPaisa(m.amount_paisa, "")}</span>
        </div>
      ))}
      <div className="my-3 border-t border-dashed" />
      {line("Refunds", `${f.refunds_count} · −${formatPaisa(f.refunds_paisa, "")}`)}
      {line("Voids", String(f.voids_count))}
      <div className="my-3 border-t border-dashed" />
      {line("Expected cash", s.expected_paisa !== null ? formatPaisa(s.expected_paisa, "") : "—")}
      {line("Blind count", s.blind_count_paisa !== null ? formatPaisa(s.blind_count_paisa, "") : "—")}
      {line("Variance", s.variance_paisa !== null ? formatPaisa(s.variance_paisa, "") : "—", s.variance_paisa !== null)}
    </div>
  );
}
