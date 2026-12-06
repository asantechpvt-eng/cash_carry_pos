"use client";

// Home operations dashboard (Design Phase 2) — the working desk, not
// just a greeting: today's KPIs, a sales-by-hour chart, top items, an
// attention strip and quick actions. EVERY figure comes from the
// existing canonical report endpoints (daily-sales, hourly-sales,
// items-sold, sessions, theft-radar) or the live KDS board — the page
// computes nothing of its own, so Home can never disagree with
// Reports. Role/feature gates mirror AppShell's nav exactly (fail
// closed): a role only sees widgets for screens it may open, and a
// failed fetch shows a dash or hides the chip — never a guess.
//
// Display Customize (schema 029): on top of those gates, the tenant's
// home_widgets map (Settings → Display) decides which blocks exist at
// all — a block that is off does not render AND does not fire its
// fetch. The map can only ever narrow what the role/feature gates
// already allow; it never widens them.
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  apiGet,
  type DailySalesRow,
  type HourlySalesReportRow,
  type ItemsSoldRow,
  type ReportSessionRow,
  type TheftRadarReportRow,
} from "@/lib/client";
import type { FeatureSet } from "@/lib/feature-keys";
import type { HomeWidgetMap } from "@/lib/home-widgets";
import {
  isRetailFamilyBusinessType,
  type BusinessType,
} from "@/lib/business-type";
import { formatPaisa } from "@/lib/money";
import { useRetailRefresh } from "@/lib/retail-refresh";
import { Card, EmptyNote, StatCard } from "./ui";
import RetailHomeGraphs from "./RetailHomeGraphs";
import {
  IconAlert,
  IconBanknote,
  IconKds,
  IconMenu,
  IconOrders,
  IconProducts,
  IconReports,
  IconTill,
} from "./icons";

function isoOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function hourLabel(h: number): string {
  const hr = h % 12 === 0 ? 12 : h % 12;
  return `${hr}${h < 12 ? "a" : "p"}`;
}

interface Kpis {
  net: number;
  orders: number;
  avg: number;
}
interface Hours {
  hours: { hour: number; orders: number; gross_paisa: number; is_peak: boolean }[];
  gross: number;
  orders: number;
}
type TopItem = ItemsSoldRow["items"][number];

export default function HomeDashboard({
  role,
  features,
  lowStockCount,
  widgets,
  businessType,
}: {
  role: string | null;
  features: FeatureSet;
  lowStockCount: number;
  widgets: HomeWidgetMap;
  businessType: BusinessType;
}) {
  const r = role?.toLowerCase() ?? null;
  const isManager = r === "owner" || r === "supervisor";
  // Retail-family tenants (035): every figure block below reads the
  // restaurant order reports — orders, tickets, kitchen attention —
  // none of which exists for a shop (its figures live on
  // /retail/dashboard). A retail Home therefore renders the retail
  // premium graphs (managers, own fetch) and the retail quick
  // actions; the restaurant blocks and their fetches stay off
  // entirely, exactly like a feature gate.
  const retail = isRetailFamilyBusinessType(businessType);
  // Same gates as AppShell's NAV_ROLES / NAV_FEATURES, fail closed.
  const canReports = !retail && isManager && features.reports === true;
  const canKds = !retail && features.kds === true;
  const canInventory = !retail && isManager && features.inventory === true;
  const canAddItem = isManager; // menu writes are owner/supervisor (API gate)

  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [kpisFailed, setKpisFailed] = useState(false);
  const [hours, setHours] = useState<Hours | null>(null);
  const [hoursFailed, setHoursFailed] = useState(false);
  const [top, setTop] = useState<TopItem[] | null>(null);
  const [topFailed, setTopFailed] = useState(false);
  const [openSessions, setOpenSessions] = useState<number | null>(null);
  const [radarFlags, setRadarFlags] = useState(0);
  const [kdsCount, setKdsCount] = useState(0);
  const [alertCount, setAlertCount] = useState(0);
  const [alertCritical, setAlertCritical] = useState(false);
  // Header refresh button: bump the key to re-run the fetch
  // effect below in place (retail tenants fetch nothing here —
  // marking the refresh handled still matters, because the
  // shell's router.refresh() already re-rendered the server
  // parts of Home and a full reload would only lose the place).
  const [refreshKey, setRefreshKey] = useState(0);
  useRetailRefresh(() => setRefreshKey((k) => k + 1));
  const canAi = !retail && isManager && features.ai === true;

  // Display Customize: the daily-sales fetch feeds the summary line
  // and three of the four KPI cards; every other fetch belongs to
  // exactly one block. A block that is off fires nothing.
  const needDaily =
    widgets.summary || widgets.kpi_sales || widgets.kpi_orders || widgets.kpi_avg;
  const showAttention = widgets.attention;

  useEffect(() => {
    let cancelled = false;
    const today = isoOf(new Date());
    const q = `?from=${today}&to=${today}`;
    if (canReports && needDaily) {
      apiGet<DailySalesRow>(`/api/reports/daily-sales${q}`)
        .then((res) => {
          if (cancelled) return;
          const t = res.days?.[0]?.totals;
          setKpis(
            t
              ? { net: t.net_paisa, orders: t.orders, avg: t.avg_bill_paisa }
              : { net: 0, orders: 0, avg: 0 },
          );
        })
        .catch(() => {
          if (!cancelled) setKpisFailed(true);
        });
    }
    if (canReports && widgets.chart) {
      apiGet<HourlySalesReportRow>(`/api/reports/hourly-sales${q}`)
        .then((res) => {
          if (cancelled) return;
          const d = res.days?.[0];
          setHours(
            d
              ? { hours: d.hours, gross: d.totals.gross_paisa, orders: d.totals.orders }
              : { hours: [], gross: 0, orders: 0 },
          );
        })
        .catch(() => {
          if (!cancelled) setHoursFailed(true);
        });
    }
    if (canReports && widgets.top_items) {
      apiGet<ItemsSoldRow>(`/api/reports/items-sold${q}`)
        .then((res) => {
          if (!cancelled) setTop(res.items.slice(0, 5));
        })
        .catch(() => {
          if (!cancelled) setTopFailed(true);
        });
    }
    if (canReports && widgets.kpi_sessions) {
      // Open drawers right now: sessions opened in the last 30 trading
      // days whose status is still "open" (the sessions report's rows).
      const from = isoOf(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000));
      apiGet<{ sessions: ReportSessionRow[] }>(
        `/api/reports/sessions?from=${from}&to=${today}`,
      )
        .then((res) => {
          if (!cancelled) {
            setOpenSessions(
              res.sessions.filter((s) => s.status === "open").length,
            );
          }
        })
        .catch(() => {});
    }
    if (canReports && showAttention) {
      apiGet<TheftRadarReportRow>(`/api/reports/theft-radar${q}`)
        .then((res) => {
          if (!cancelled) {
            setRadarFlags(
              res.staff.reduce((a, s) => a + s.flags.length, 0),
            );
          }
        })
        .catch(() => {});
    }
    if (canKds && showAttention) {
      apiGet<{ tickets: { id: string }[] }>("/api/kds/tickets")
        .then((res) => {
          if (!cancelled) setKdsCount(res.tickets.length);
        })
        .catch(() => {});
    }
    if (canAi && showAttention) {
      // Smart Alerts (AI Phase 1): the deterministic rules engine's
      // live count for this manager — the chip deep-links to the
      // Alerts tab, where every alert shows its rule + figures.
      apiGet<{ alerts: { severity: string }[] }>("/api/ai/alerts")
        .then((res) => {
          if (cancelled) return;
          setAlertCount(res.alerts.length);
          setAlertCritical(res.alerts.some((a) => a.severity === "critical"));
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [
    canReports,
    canKds,
    canAi,
    needDaily,
    showAttention,
    widgets.chart,
    widgets.top_items,
    widgets.kpi_sessions,
    refreshKey,
  ]);

  const chips: {
    key: string;
    href: string;
    cls: string;
    icon: React.ReactNode;
    text: string;
  }[] = [];
  if (canInventory && lowStockCount > 0) {
    chips.push({
      key: "stock",
      href: "/inventory",
      cls: "border-amber-500/30 bg-amber-500/[0.08] text-amber-200 hover:border-amber-400/50",
      icon: <IconAlert className="h-4 w-4 text-amber-300" />,
      text: `${lowStockCount} ingredient${lowStockCount === 1 ? "" : "s"} at or below reorder level`,
    });
  }
  if (canKds && kdsCount > 0) {
    chips.push({
      key: "kds",
      href: "/kds",
      cls: "border-sky-500/30 bg-sky-500/[0.08] text-sky-200 hover:border-sky-400/50",
      icon: <IconKds className="h-4 w-4 text-sky-300" />,
      text: `${kdsCount} ticket${kdsCount === 1 ? "" : "s"} on the kitchen board`,
    });
  }
  if (canAi && alertCount > 0) {
    chips.push({
      key: "alerts",
      href: "/reports?tab=alerts",
      cls: alertCritical
        ? "border-red-500/30 bg-red-500/[0.07] text-red-200 hover:border-red-400/50"
        : "border-amber-500/30 bg-amber-500/[0.08] text-amber-200 hover:border-amber-400/50",
      icon: (
        <IconAlert
          className={`h-4 w-4 ${alertCritical ? "text-red-300" : "text-amber-300"}`}
        />
      ),
      text: `Smart Alerts: ${alertCount} need${alertCount === 1 ? "s" : ""} attention`,
    });
  }
  if (canReports && radarFlags > 0) {
    chips.push({
      key: "radar",
      href: "/reports?tab=theft",
      cls: "border-red-500/30 bg-red-500/[0.07] text-red-200 hover:border-red-400/50",
      icon: <IconAlert className="h-4 w-4 text-red-300" />,
      text: `Theft Radar: ${radarFlags} flag${radarFlags === 1 ? "" : "s"} today`,
    });
  }

  const maxGross = hours ? Math.max(0, ...hours.hours.map((h) => h.gross_paisa)) : 0;
  const peakHour = hours?.hours.find((h) => h.is_peak) ?? null;

  // KPI row geometry follows how many cards the tenant kept: the
  // standard four keep the exact original grid.
  const kpiCount =
    (widgets.kpi_sales ? 1 : 0) +
    (widgets.kpi_orders ? 1 : 0) +
    (widgets.kpi_avg ? 1 : 0) +
    (widgets.kpi_sessions ? 1 : 0);
  const kpiGridCls =
    kpiCount === 1
      ? "grid-cols-1"
      : kpiCount === 2
        ? "grid-cols-2"
        : kpiCount === 3
          ? "grid-cols-2 xl:grid-cols-3"
          : "grid-cols-2 xl:grid-cols-4";
  const kpiLoading = needDaily && kpis === null && !kpisFailed;

  return (
    <div>
      {/* ---------- Display Customize entry (managers only) ---------- */}
      {isManager && (
        <div className="mb-3 flex justify-end">
          <Link
            href="/settings/display"
            className="inline-flex min-h-10 items-center px-1 text-[13px] font-medium text-muted transition brand-link-hover"
          >
            ✦ Customize
          </Link>
        </div>
      )}

      {/* ---------- live summary — one line, only facts already
          loaded above; renders nothing until the first order ---------- */}
      {widgets.summary && canReports && kpis !== null && kpis.orders > 0 && (
        <p className="mb-4 text-sm text-muted">
          Today so far:{" "}
          <span className="tnum font-semibold text-ink">{kpis.orders} order{kpis.orders === 1 ? "" : "s"}</span>
          {" · "}
          <span className="tnum font-semibold text-ink">{formatPaisa(kpis.net)}</span> net sales
          {peakHour && (
            <>
              {" · "}peak hour{" "}
              <span className="font-semibold text-ink">{hourLabel(peakHour.hour)}</span>
            </>
          )}
        </p>
      )}

      {/* ---------- KPI row (managers with the reports feature) ---------- */}
      {canReports && kpiCount > 0 && (
        <div className={`grid gap-4 ${kpiGridCls}`}>
          {kpiLoading ? (
            <>
              {Array.from({ length: kpiCount }, (_, i) => (
                <div
                  key={i}
                  aria-hidden="true"
                  className="rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl"
                >
                  <span className="skeleton-shimmer block h-3.5 w-24 rounded" />
                  <span className="skeleton-shimmer mt-4 block h-7 w-28 rounded" />
                  <span className="skeleton-shimmer mt-2.5 block h-3.5 w-32 rounded" />
                </div>
              ))}
            </>
          ) : (
            <>
              {widgets.kpi_sales && (
                <StatCard
                  label="Net sales today"
                  value={kpis ? formatPaisa(kpis.net) : "—"}
                  sub="After discounts & refunds"
                  icon={<IconBanknote className="h-[18px] w-[18px]" />}
                />
              )}
              {widgets.kpi_orders && (
                <StatCard
                  label="Orders today"
                  value={kpis ? String(kpis.orders) : "—"}
                  sub="Paid orders this trading day"
                  icon={<IconOrders className="h-[18px] w-[18px]" />}
                />
              )}
              {widgets.kpi_avg && (
                <StatCard
                  label="Average ticket"
                  value={kpis ? formatPaisa(kpis.avg) : "—"}
                  sub="Per paid order today"
                  icon={<IconReports className="h-[18px] w-[18px]" />}
                />
              )}
              {widgets.kpi_sessions && (
                <StatCard
                  label="Open till sessions"
                  value={openSessions === null ? "…" : String(openSessions)}
                  sub="Drawers open across branches"
                  icon={<IconTill className="h-[18px] w-[18px]" />}
                />
              )}
            </>
          )}
        </div>
      )}

      {/* ---------- attention strip (only when something needs it) ---------- */}
      {showAttention && chips.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-faint">
            Needs attention
          </span>
          {chips.map((c) => (
            <Link
              key={c.key}
              href={c.href}
              className={`inline-flex min-h-10 items-center gap-2 rounded-lg border px-3.5 py-2 text-[13px] font-medium shadow-sm transition duration-200 hover:-translate-y-px ${c.cls}`}
            >
              {c.icon}
              {c.text}
              <span aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      )}

      {/* ---------- sales by hour + top items ---------- */}
      {canReports && (widgets.chart || widgets.top_items) && (
        <div
          className={`mt-4 grid gap-4 ${widgets.chart && widgets.top_items ? "lg:grid-cols-3" : ""}`}
        >
          {widgets.chart && (
          <div className={widgets.top_items ? "lg:col-span-2" : undefined}>
            <Card
              title="Sales by hour"
              action={
                hours && hours.gross > 0 ? (
                  <span className="tnum text-[13px] text-muted">
                    {formatPaisa(hours.gross)} · {hours.orders} orders
                  </span>
                ) : undefined
              }
            >
              {hours === null ? (
                hoursFailed ? (
                  <EmptyNote>Sales by hour could not be loaded.</EmptyNote>
                ) : (
                  <div aria-hidden="true" className="flex h-[196px] items-end gap-1.5">
                    {[35, 55, 40, 70, 50, 85, 62, 45, 75, 58, 38, 66].map((h, i) => (
                      <span
                        key={i}
                        className="skeleton-shimmer flex-1 rounded-t-md"
                        style={{ height: `${h}%` }}
                      />
                    ))}
                  </div>
                )
              ) : hours.gross === 0 ? (
                <EmptyNote>
                  No sales yet today — paid orders appear here hour by hour.
                </EmptyNote>
              ) : (
                <>
                  <div className="relative">
                    {/* faint hour gridlines + a real baseline, so even
                        a sparse day reads as a chart, not a void */}
                    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[168px]">
                      {[25, 50, 75].map((pc) => (
                        <span
                          key={pc}
                          className="absolute inset-x-0 border-t border-line/50"
                          style={{ top: `${pc}%` }}
                        />
                      ))}
                    </div>
                    <div className="relative flex h-[168px] items-end gap-[3px] border-b-2 border-line2">
                      {hours.hours.map((h) => (
                        <div
                          key={h.hour}
                          title={`${hourLabel(h.hour)} — ${formatPaisa(h.gross_paisa)} · ${h.orders} order${h.orders === 1 ? "" : "s"}`}
                          className={`flex-1 rounded-t-md transition-colors duration-150 ${
                            h.gross_paisa <= 0
                              ? "bg-line2/60"
                              : h.is_peak
                                ? "bg-gradient-to-t from-emerald-600/80 to-emerald-400"
                                : "bg-teal-500/30 hover:bg-teal-400/45"
                          }`}
                          style={{
                            height:
                              h.gross_paisa > 0 && maxGross > 0
                                ? `${Math.max(2, (h.gross_paisa / maxGross) * 100)}%`
                                : 3,
                          }}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="mt-1.5 flex gap-[3px]">
                    {hours.hours.map((h, i) => (
                      <span
                        key={h.hour}
                        className="flex-1 text-center text-[10px] leading-none text-faint"
                      >
                        {i % 3 === 0 ? hourLabel(h.hour) : ""}
                      </span>
                    ))}
                  </div>
                  <p className="mt-3 text-xs text-faint">
                    The day runs midnight → midnight · the brightest bar is the peak hour.
                  </p>
                </>
              )}
            </Card>
          </div>
          )}
          {widgets.top_items && (
          <Card title="Top items today">
            {top === null ? (
              topFailed ? (
                <EmptyNote>Top items could not be loaded.</EmptyNote>
              ) : (
                <div aria-hidden="true" className="space-y-3.5">
                  {[0, 1, 2, 3, 4].map((i) => (
                    <div key={i} className="flex items-center gap-3">
                      <span className="skeleton-shimmer h-4 flex-1 rounded" />
                      <span className="skeleton-shimmer h-4 w-14 rounded" />
                    </div>
                  ))}
                </div>
              )
            ) : top.length === 0 ? (
              <EmptyNote>No paid items yet today.</EmptyNote>
            ) : (
              <ul className="divide-y divide-line">
                {top.map((it, i) => (
                  <li key={`${it.identity}-${i}`} className="flex items-center gap-3 py-2.5">
                    <span className="tnum w-5 shrink-0 text-sm font-bold text-faint">
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-sm font-medium text-ink">
                        {it.identity}
                      </span>
                      <span className="block text-xs text-faint">
                        {it.category} · ×{it.qty}
                      </span>
                    </span>
                    <span className="tnum shrink-0 text-sm font-semibold text-ink">
                      {formatPaisa(it.net_paisa)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          )}
        </div>
      )}

      {/* ---------- retail premium graphs (owner Dec 6 2026) —
          managers only, like every figure block on Home; the
          API re-checks the same gates server-side. ---------- */}
      {retail && isManager && widgets.retail_graphs && (
        <div className="mt-4">
          <RetailHomeGraphs />
        </div>
      )}

      {/* ---------- quick actions ---------- */}
      {widgets.quick_actions && retail && (
      <div className="mt-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Link
          href="/retail/counter"
          className="group flex items-center gap-3 rounded-2xl bg-grad-primary p-4 text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15 transition duration-200 brand-sel-shadow-hover active:scale-[0.99]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-inset ring-white/20">
            <IconTill className="h-5 w-5" />
          </span>
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold leading-tight">New sale</span>
            <span className="block text-[13px] text-white/75">Open the counter</span>
          </span>
          <span aria-hidden="true" className="ml-auto transition group-hover:translate-x-0.5">→</span>
        </Link>
        {isManager && (
          <Link
            href="/retail/products"
            className="panel-sheen group flex items-center gap-3 rounded-2xl border border-line bg-gradient-to-b from-raised/40 to-panel p-4 shadow-xl transition duration-200 hover:-translate-y-0.5 brand-hover-border"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl brand-icon-chip shadow-inner ring-1 ring-inset ring-white/10">
              <IconProducts className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold leading-tight text-ink">Add product</span>
              <span className="block text-[13px] text-muted">Products</span>
            </span>
            <span aria-hidden="true" className="ml-auto text-faint transition group-hover:translate-x-0.5">→</span>
          </Link>
        )}
        {isManager && (
          <Link
            href="/retail/reports"
            className="panel-sheen group flex items-center gap-3 rounded-2xl border border-line bg-gradient-to-b from-raised/40 to-panel p-4 shadow-xl transition duration-200 hover:-translate-y-0.5 brand-hover-border"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl brand-icon-chip shadow-inner ring-1 ring-inset ring-white/10">
              <IconReports className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold leading-tight text-ink">View reports</span>
              <span className="block text-[13px] text-muted">Sales, stock &amp; more</span>
            </span>
            <span aria-hidden="true" className="ml-auto text-faint transition group-hover:translate-x-0.5">→</span>
          </Link>
        )}
      </div>
      )}
      {widgets.quick_actions && !retail && (
      <div className="mt-4 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Link
          href="/till"
          className="group flex items-center gap-3 rounded-2xl bg-grad-primary p-4 text-white shadow-lg brand-sel-shadow-lg ring-1 ring-inset ring-white/15 transition duration-200 brand-sel-shadow-hover active:scale-[0.99]"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15 ring-1 ring-inset ring-white/20">
            <IconTill className="h-5 w-5" />
          </span>
          <span className="min-w-0">
            <span className="block text-[15px] font-semibold leading-tight">New order</span>
            <span className="block text-[13px] text-white/75">Open the till</span>
          </span>
          <span aria-hidden="true" className="ml-auto transition group-hover:translate-x-0.5">→</span>
        </Link>
        {canAddItem && (
          <Link
            href="/menu"
            className="panel-sheen group flex items-center gap-3 rounded-2xl border border-line bg-gradient-to-b from-raised/40 to-panel p-4 shadow-xl transition duration-200 hover:-translate-y-0.5 brand-hover-border"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl brand-icon-chip shadow-inner ring-1 ring-inset ring-white/10">
              <IconMenu className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold leading-tight text-ink">Add item</span>
              <span className="block text-[13px] text-muted">Menu → Items</span>
            </span>
            <span aria-hidden="true" className="ml-auto text-faint transition group-hover:translate-x-0.5">→</span>
          </Link>
        )}
        {canKds && (
          <Link
            href="/kds"
            className="panel-sheen group flex items-center gap-3 rounded-2xl border border-line bg-gradient-to-b from-raised/40 to-panel p-4 shadow-xl transition duration-200 hover:-translate-y-0.5 brand-hover-border"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl brand-icon-chip shadow-inner ring-1 ring-inset ring-white/10">
              <IconKds className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold leading-tight text-ink">Open kitchen</span>
              <span className="block text-[13px] text-muted">Live tickets</span>
            </span>
            <span aria-hidden="true" className="ml-auto text-faint transition group-hover:translate-x-0.5">→</span>
          </Link>
        )}
        {canReports && (
          <Link
            href="/reports"
            className="panel-sheen group flex items-center gap-3 rounded-2xl border border-line bg-gradient-to-b from-raised/40 to-panel p-4 shadow-xl transition duration-200 hover:-translate-y-0.5 brand-hover-border"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl brand-icon-chip shadow-inner ring-1 ring-inset ring-white/10">
              <IconReports className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] font-semibold leading-tight text-ink">View reports</span>
              <span className="block text-[13px] text-muted">Sales, Z-report &amp; more</span>
            </span>
            <span aria-hidden="true" className="ml-auto text-faint transition group-hover:translate-x-0.5">→</span>
          </Link>
        )}
      </div>
      )}
    </div>
  );
}
