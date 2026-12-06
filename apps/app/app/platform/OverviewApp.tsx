"use client";

// Platform Overview — the operator's whole business at a glance
// (owner request, 12 Oct 2026: "proper professional — hr detail").
// Every figure is REAL data from platform-owned sources only:
//   * counts + subscription badges — GET /api/platform/tenants
//     (the platform list aggregates);
//   * restaurant earnings — GET /api/platform/stats, computed with
//     the restaurants' own canonical report definitions, so the
//     platform and a restaurant's Reports always agree;
//   * recorded fees — the subscription records' own amounts
//     (bookkeeping, NEVER collected payments — the card says so);
//   * activity — GET /api/platform/activity, the platform's own
//     audit actions across tenants.
// Anything unavailable shows a calm, honest empty state — no
// placeholder numbers anywhere.

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";
import {
  Card, EmptyNote, ErrorBox, PageHeader, StatCard,
  btnCls, btnGhostCls, tableWrapCls, tdCls, tdNumCls, thCls, thNumCls, theadCls, trCls,
} from "../components/ui";
import {
  IconAccounting, IconBanknote, IconCheck, IconCustomers, IconOrders, IconReports, IconStore,
} from "../components/icons";
import {
  SubscriptionPill, TenantStatusPill, pfetch, platformActionText,
  type PlatformTenant,
} from "./platform-shared";

interface PeriodFig {
  orders: number;
  gross_paisa: number;
  refunds_paisa: number;
  net_paisa: number;
  avg_ticket_paisa: number;
}
interface StatsRow {
  tenant_id: string;
  name: string;
  slug: string;
  status: string;
  subscription: PlatformTenant["subscription"];
  today: PeriodFig;
  month: PeriodFig;
}
interface StatsResp {
  tenants: StatsRow[];
  totals: { today: PeriodFig; month: PeriodFig };
  recorded_fees: {
    monthly_paisa: number;
    records_with_amount: number;
    records_total: number;
  };
}
interface ActivityRow {
  tenant_id: string;
  tenant_name: string;
  action: string;
  details: Record<string, unknown>;
  created_at: string;
}

export default function OverviewApp() {
  const [tenants, setTenants] = useState<PlatformTenant[] | null>(null);
  const [stats, setStats] = useState<StatsResp | null>(null);
  const [activity, setActivity] = useState<ActivityRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);

  useEffect(() => {
    pfetch<{ tenants: PlatformTenant[] }>("/api/platform/tenants")
      .then((d) => setTenants(d.tenants))
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load tenants"));
    pfetch<StatsResp>("/api/platform/stats")
      .then(setStats)
      .catch((e) => setStatsError(e instanceof Error ? e.message : "Failed to load earnings"));
    pfetch<{ activity: ActivityRow[] }>("/api/platform/activity")
      .then((d) => setActivity(d.activity))
      .catch((e) => setActivityError(e instanceof Error ? e.message : "Failed to load activity"));
  }, []);

  const totalUsers = tenants?.reduce((a, t) => a + t.users_count, 0) ?? 0;
  const totalOrders = tenants?.reduce((a, t) => a + t.paid_orders_count, 0) ?? 0;
  const activeCount = tenants?.filter((t) => t.status === "active").length ?? 0;

  const attention = (tenants ?? []).filter(
    (t) =>
      t.subscription === null ||
      t.subscription.status === "expiring" ||
      t.subscription.status === "expired" ||
      t.subscription.status === "cancelled",
  );
  const recent = [...(tenants ?? [])]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
    .slice(0, 5);
  const earnings = [...(stats?.tenants ?? [])].sort(
    (a, b) => b.month.net_paisa - a.month.net_paisa,
  );
  const fees = stats?.recorded_fees;

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="Every business on AsanTech POS — counts, earnings, subscriptions and platform activity, all live."
        actions={
          <>
            <Link href="/platform/onboard" className={btnCls}>Onboard a restaurant</Link>
            <Link href="/platform/onboard?type=retail" className={btnGhostCls}>Onboard a retail business</Link>
            <Link href="/platform/onboard?type=bakery" className={btnGhostCls}>Onboard a bakery</Link>
            <Link href="/platform/onboard?type=department_store" className={btnGhostCls}>Onboard a department store</Link>
            <Link href="/platform/tenants" className={btnGhostCls}>View all tenants</Link>
          </>
        }
      />
      <div className="space-y-6">
        <ErrorBox error={error} />

        {/* ---- counts ---- */}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Total tenants"
            value={tenants ? String(tenants.length) : "—"}
            sub={tenants ? `${activeCount} active` : "Loading…"}
            icon={<IconStore className="h-5 w-5" />}
          />
          <StatCard
            label="Active tenants"
            value={tenants ? String(activeCount) : "—"}
            sub={tenants ? `${tenants.length - activeCount} not active` : "Loading…"}
            icon={<IconCheck className="h-5 w-5" />}
          />
          <StatCard
            label="Users (all businesses)"
            value={tenants ? String(totalUsers) : "—"}
            sub="Staff accounts across every tenant"
            icon={<IconCustomers className="h-5 w-5" />}
          />
          <StatCard
            label="Paid orders (all time)"
            value={tenants ? totalOrders.toLocaleString() : "—"}
            sub="Completed sales, all businesses"
            icon={<IconOrders className="h-5 w-5" />}
          />
        </div>

        {/* ---- money ---- */}
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <StatCard
            label="Sales today — all businesses"
            value={stats ? formatPaisa(stats.totals.today.net_paisa) : "—"}
            sub={
              stats
                ? `Net of refunds · gross ${formatPaisa(stats.totals.today.gross_paisa)} · ${stats.totals.today.orders} orders`
                : statsError ?? "Loading…"
            }
            icon={<IconBanknote className="h-5 w-5" />}
          />
          <StatCard
            label="Sales this month — all businesses"
            value={stats ? formatPaisa(stats.totals.month.net_paisa) : "—"}
            sub={
              stats
                ? `Net of refunds · gross ${formatPaisa(stats.totals.month.gross_paisa)} · ${stats.totals.month.orders} orders`
                : statsError ?? "Loading…"
            }
            icon={<IconReports className="h-5 w-5" />}
          />
          <StatCard
            label="Recorded fees / month"
            value={fees && fees.records_with_amount > 0 ? `${formatPaisa(fees.monthly_paisa)}/mo` : "—"}
            sub={
              fees
                ? fees.records_total === 0
                  ? "No live subscription records yet"
                  : fees.records_with_amount === 0
                    ? "No fee amount recorded on any live subscription"
                    : `From ${fees.records_with_amount} of ${fees.records_total} live subscription records (annual counted at 1/12; cancelled excluded) — bookkeeping only, not collected payments`
                : statsError ?? "Loading…"
            }
            icon={<IconAccounting className="h-5 w-5" />}
          />
        </div>

        {/* ---- earnings per restaurant ---- */}
        <Card title="Business earnings">
          {statsError ? (
            <EmptyNote>Earnings could not be loaded — {statsError}</EmptyNote>
          ) : !stats ? (
            <p className="text-sm text-muted">Loading earnings…</p>
          ) : earnings.length === 0 ? (
            <EmptyNote>No businesses yet — onboard the first one and its earnings will appear here.</EmptyNote>
          ) : (
            <div className={tableWrapCls}>
              <table className="w-full text-sm">
                <thead className={theadCls}>
                  <tr>
                    <th className={thCls}>Business</th>
                    <th className={thNumCls}>Sales today</th>
                    <th className={thNumCls}>Sales this month</th>
                    <th className={thNumCls}>Orders (month)</th>
                    <th className={thNumCls}>Avg ticket (month)</th>
                    <th className={thCls}>Subscription</th>
                  </tr>
                </thead>
                <tbody>
                  {earnings.map((r) => (
                    <tr key={r.tenant_id} className={`${trCls} border-t border-line/60`}>
                      <td className={tdCls}>
                        <Link href={`/platform/tenants/${r.tenant_id}`} className="font-semibold text-ink underline decoration-line2 underline-offset-4 transition hover:text-emerald-300 hover:decoration-emerald-400/50">
                          {r.name}
                        </Link>
                        <span className="block text-xs text-faint">/{r.slug} · {r.status}</span>
                      </td>
                      <td className={tdNumCls}>{formatPaisa(r.today.net_paisa)}</td>
                      <td className={tdNumCls}>{formatPaisa(r.month.net_paisa)}</td>
                      <td className={tdNumCls}>{r.month.orders}</td>
                      <td className={tdNumCls}>{formatPaisa(r.month.avg_ticket_paisa)}</td>
                      <td className={tdCls}><SubscriptionPill subscription={r.subscription} /></td>
                    </tr>
                  ))}
                  <tr className="border-t border-line bg-inset/40 font-semibold">
                    <td className={tdCls}>All businesses</td>
                    <td className={tdNumCls}>{formatPaisa(stats.totals.today.net_paisa)}</td>
                    <td className={tdNumCls}>{formatPaisa(stats.totals.month.net_paisa)}</td>
                    <td className={tdNumCls}>{stats.totals.month.orders}</td>
                    <td className={tdNumCls}>{formatPaisa(stats.totals.month.avg_ticket_paisa)}</td>
                    <td className={tdCls} />
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-xs text-faint">
            Sales are net of refunds, on the businesses&apos; trading days (the Karachi calendar day) — the same
            figures each business sees in its own Reports.
          </p>
        </Card>

        <div className="grid gap-6 xl:grid-cols-2">
          {/* ---- subscriptions needing attention ---- */}
          <Card title="Subscriptions needing attention">
            {!tenants ? (
              <p className="text-sm text-muted">Loading…</p>
            ) : attention.length === 0 ? (
              <p className="text-sm text-muted">
                All subscriptions are fine — nothing expiring, expired, cancelled or missing.
              </p>
            ) : (
              <div className="space-y-2.5">
                {attention.map((t) => (
                  <div key={t.tenant_id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/70 bg-raised/30 px-3.5 py-2.5">
                    <Link href={`/platform/tenants/${t.tenant_id}`} className="font-medium text-ink underline decoration-line2 underline-offset-4 transition hover:text-emerald-300 hover:decoration-emerald-400/50">
                      {t.name}
                    </Link>
                    <SubscriptionPill subscription={t.subscription} />
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* ---- recent tenants ---- */}
          <Card title="Recent tenants">
            {!tenants ? (
              <p className="text-sm text-muted">Loading…</p>
            ) : recent.length === 0 ? (
              <EmptyNote>No tenants yet.</EmptyNote>
            ) : (
              <div className="space-y-2.5">
                {recent.map((t) => (
                  <div key={t.tenant_id} className="rounded-xl border border-line/70 bg-raised/30 px-3.5 py-2.5">
                    <p className="flex flex-wrap items-center gap-2">
                      <Link href={`/platform/tenants/${t.tenant_id}`} className="font-medium text-ink underline decoration-line2 underline-offset-4 transition hover:text-emerald-300 hover:decoration-emerald-400/50">
                        {t.name}
                      </Link>
                      <TenantStatusPill status={t.status} />
                      <SubscriptionPill subscription={t.subscription} />
                    </p>
                    <p className="tnum mt-1 text-[13px] text-muted">
                      since {new Date(t.created_at).toLocaleDateString()} · {t.users_count} users · {t.paid_orders_count} paid orders
                    </p>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        {/* ---- recent platform activity ---- */}
        <Card title="Recent platform activity">
          {activityError ? (
            <EmptyNote>Activity could not be loaded — {activityError}</EmptyNote>
          ) : !activity ? (
            <p className="text-sm text-muted">Loading activity…</p>
          ) : activity.length === 0 ? (
            <EmptyNote>No platform activity yet — actions taken in this console will appear here.</EmptyNote>
          ) : (
            <div className="space-y-1">
              {activity.map((a, i) => (
                <div key={`${a.tenant_id}-${a.created_at}-${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-lg px-2 py-2 transition hover:bg-raised/40">
                  <span className="tnum w-40 shrink-0 text-[13px] text-faint">
                    {new Date(a.created_at).toLocaleString("en-PK", {
                      day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
                    })}
                  </span>
                  <span className="min-w-0 text-sm text-ink2">
                    {platformActionText(a.action, a.details)}
                    {" · "}
                    <Link href={`/platform/tenants/${a.tenant_id}`} className="font-medium text-ink underline decoration-line2 underline-offset-4 transition hover:text-emerald-300 hover:decoration-emerald-400/50">
                      {a.tenant_name}
                    </Link>
                    {typeof a.details?.platform_admin_email === "string" && (
                      <span className="text-faint"> · by {a.details.platform_admin_email}</span>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </>
  );
}
