"use client";

// Tenant Performance (owner decision, 12 Oct 2026: the platform
// shows every restaurant's stats and earnings in full) — sales
// today / this month / all time, a 14-trading-day net-sales chart,
// the top items of the last 30 days, and the small counts. Figures
// come from GET /api/platform/tenants/[id]/stats, which computes
// them with the restaurant's OWN canonical report definitions —
// what shows here is exactly what the restaurant sees in Reports.
// Viewing this section is written to the tenant's platform audit
// trail (platform.stats_viewed).

import { useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import { Card, EmptyNote, StatCard } from "../components/ui";
import { IconBanknote, IconOrders, IconReports } from "../components/icons";
import { pfetch } from "./platform-shared";

interface PeriodFig {
  orders: number;
  gross_paisa: number;
  refunds_paisa: number;
  net_paisa: number;
  avg_ticket_paisa: number;
}
interface Stats {
  today: PeriodFig;
  month: PeriodFig;
  all_time: PeriodFig;
  last_14_days: { day: string; orders: number; gross_paisa: number; net_paisa: number }[];
  top_items_30d: { name: string; qty: number; net_paisa: number }[];
  last_order_at: string | null;
  menu_items: number;
  customers: number;
}

function dayLabel(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("en-PK", { day: "numeric", month: "short" });
}

export default function PerformanceCard({ tenantId }: { tenantId: string }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    pfetch<{ stats: Stats }>(`/api/platform/tenants/${tenantId}/stats`)
      .then((d) => { if (!cancelled) setStats(d.stats); })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load performance");
      });
    return () => { cancelled = true; };
  }, [tenantId]);

  const maxNet = stats ? Math.max(0, ...stats.last_14_days.map((d) => d.net_paisa)) : 0;
  const periodSub = (p: PeriodFig) =>
    `${p.orders} orders · avg ticket ${formatPaisa(p.avg_ticket_paisa)} · gross ${formatPaisa(p.gross_paisa)}`;

  return (
    <Card title="Performance">
      {error ? (
        <EmptyNote>Performance could not be loaded — {error}</EmptyNote>
      ) : !stats ? (
        <p className="text-sm text-muted">Loading performance…</p>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard
              label="Sales today"
              value={formatPaisa(stats.today.net_paisa)}
              sub={periodSub(stats.today)}
              icon={<IconBanknote className="h-5 w-5" />}
            />
            <StatCard
              label="Sales this month"
              value={formatPaisa(stats.month.net_paisa)}
              sub={periodSub(stats.month)}
              icon={<IconReports className="h-5 w-5" />}
            />
            <StatCard
              label="Sales all time"
              value={formatPaisa(stats.all_time.net_paisa)}
              sub={periodSub(stats.all_time)}
              icon={<IconOrders className="h-5 w-5" />}
            />
          </div>

          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-faint">
              Net sales — last 14 trading days
            </p>
            {maxNet === 0 ? (
              <div className="mt-3">
                <EmptyNote>No sales in the last 14 days.</EmptyNote>
              </div>
            ) : (
              <>
                <div className="mt-3 flex h-[132px] items-end gap-[3px]">
                  {stats.last_14_days.map((d) => (
                    <div
                      key={d.day}
                      title={`${dayLabel(d.day)} — ${formatPaisa(d.net_paisa)} net · ${d.orders} order${d.orders === 1 ? "" : "s"}`}
                      className={`flex-1 rounded-t-md transition-colors duration-150 ${
                        d.net_paisa === maxNet && maxNet > 0
                          ? "bg-gradient-to-t from-emerald-600/80 to-emerald-400"
                          : "bg-teal-500/30 hover:bg-teal-400/45"
                      }`}
                      style={{
                        height: `${maxNet > 0 ? Math.max(d.net_paisa > 0 ? 2 : 0, (d.net_paisa / maxNet) * 100) : 0}%`,
                      }}
                    />
                  ))}
                </div>
                <div className="mt-1.5 flex gap-[3px]">
                  {stats.last_14_days.map((d, i) => (
                    <span key={d.day} className="flex-1 text-center text-[10px] leading-tight text-faint">
                      {i % 2 === 0 ? dayLabel(d.day) : ""}
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-faint">
                Top items — last 30 days
              </p>
              {stats.top_items_30d.length === 0 ? (
                <p className="mt-2.5 text-sm text-muted">No items sold in the last 30 days.</p>
              ) : (
                <div className="mt-2.5 space-y-1.5">
                  {stats.top_items_30d.map((it) => (
                    <div key={it.name} className="flex items-baseline justify-between gap-3 rounded-lg px-2 py-1.5 transition hover:bg-raised/40">
                      <span className="min-w-0 truncate text-sm text-ink2">
                        {it.name}
                        <span className="text-faint"> · ×{it.qty}</span>
                      </span>
                      <span className="tnum text-sm font-semibold text-ink">{formatPaisa(it.net_paisa)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-faint">
                At a glance
              </p>
              <dl className="mt-2.5 space-y-1.5 text-sm">
                <div className="flex justify-between gap-3 px-2 py-1.5">
                  <dt className="text-muted">Menu items</dt>
                  <dd className="tnum font-semibold text-ink">{stats.menu_items}</dd>
                </div>
                <div className="flex justify-between gap-3 px-2 py-1.5">
                  <dt className="text-muted">Customers</dt>
                  <dd className="tnum font-semibold text-ink">{stats.customers}</dd>
                </div>
                <div className="flex justify-between gap-3 px-2 py-1.5">
                  <dt className="text-muted">Last order</dt>
                  <dd className="tnum font-semibold text-ink">
                    {stats.last_order_at
                      ? new Date(stats.last_order_at).toLocaleString("en-PK", {
                          day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
                        })
                      : "No paid orders yet"}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          <p className="text-xs text-faint">
            Net = gross − refunds, on the restaurant&apos;s trading days (the Karachi calendar day) — identical to
            the figures in the restaurant&apos;s own Reports. This view is recorded in the audit
            trail below.
          </p>
        </div>
      )}
    </Card>
  );
}
