"use client";

// Retail Home premium graphs (owner Dec 6 2026: "home mpr hma ny
// premium animated graphs show krvany animated type vip premium"
// + "kuch 3d tpe"). The retail Home previously rendered only the
// quick actions — this section adds the shop's figures as
// animated, premium graphs ABOVE them (the actions stay):
//   * hero counters — Today's Sales (deep-green VIP card with
//     gold accents, count-up, vs-yesterday chip), Profit today
//     (estimate), This Month (vs last month);
//   * Sales Trend — animated SVG area/line, last 14 days, sales
//     vs profit (estimate), draw-in line, hover dots;
//   * Payment Mix — today's Cash/Card/Credit as a 3D-tilted
//     donut (CSS perspective over a floor shadow, no 3D engine);
//   * Top Products — last-30-days best sellers as 3D bars
//     (front + top + side faces in pure CSS), growing in.
// Every figure comes from /api/retail/home-graphs, which derives
// from the same lib/retail-dashboard functions as the Retail
// Dashboard — Home can never disagree with it. Lightweight by
// design: inline SVG + CSS only, no chart library. Brand green
// rides the --brand-* vars (per-tenant brand_color); gold is the
// fixed premium accent. prefers-reduced-motion turns every
// animation off (CSS + the count-up hook).
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { useRetailRefresh } from "@/lib/retail-refresh";
import {
  countUpValue,
  donutSegments,
  pctChange,
  smoothPath,
} from "@/lib/retail-home-graphs";
import { Card, EmptyNote } from "./ui";
import { IconBanknote, IconOrders, IconReports } from "./icons";

interface DailyPoint {
  date: string;
  sales_paisa: number;
  profit_paisa: number;
  bills: number;
}
interface TopProduct {
  product_id: string;
  product_name: string;
  revenue_paisa: number;
  units: number;
}
interface HomeGraphsData {
  date: string;
  today: {
    total_paisa: number;
    bills: number;
    gross_paisa: number;
    discount_paisa: number;
    cash_paisa: number;
    card_paisa: number;
    credit_paisa: number;
    jazzcash_paisa: number;
    easypaisa_paisa: number;
    bank_transfer_paisa: number;
    cash_on_delivery_paisa: number;
    split_paisa: number;
    items_sold: number;
  };
  yesterday: { total_paisa: number; bills: number };
  daily: DailyPoint[];
  top_products: TopProduct[];
  month: {
    total_sale_paisa: number;
    bills: number;
    prev_month_sale_paisa: number;
    change_pct: number | null;
  };
}

const GOLD = "#b08d57";
const GOLD_LIGHT = "#d9c08a";
const TEAL = "#5f8f88";
const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function shortDateLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return `${d.getUTCDate()} ${SHORT_MONTHS[d.getUTCMonth()]}`;
}

function fmtUnits(units: number): string {
  const n = Math.round(units * 1000) / 1000;
  return String(n);
}

/** Count-up from 0 to `target` on mount (and when the target
 *  changes after a refresh). Reduced motion → final value now. */
function useCountUp(target: number, duration = 1100): number {
  const [val, setVal] = useState(0);
  useEffect(() => {
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      setVal(target);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setVal(countUpValue(target, t));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return val;
}

/** True after the first paint — flips bars/donut from their zero
 *  state so the CSS transitions run once. */
function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setMounted(true));
    return () => cancelAnimationFrame(raf);
  }, []);
  return mounted;
}

function ChangeChip({
  pct,
  label,
  onGreen = false,
}: {
  pct: number | null;
  label: string;
  onGreen?: boolean;
}) {
  if (pct === null) {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${
          onGreen
            ? "bg-white/10 text-white/70 ring-white/20"
            : "bg-inset text-muted ring-line"
        }`}
      >
        — {label}
      </span>
    );
  }
  const up = pct >= 0;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${
        onGreen
          ? "bg-white/15 text-white ring-white/25"
          : up
            ? "bg-emerald-500/15 text-emerald-300 ring-emerald-400/30"
            : "bg-red-500/15 text-red-300 ring-red-400/30"
      }`}
    >
      <span aria-hidden="true">{up ? "▲" : "▼"}</span>
      {up ? "+" : ""}
      {pct}% {label}
    </span>
  );
}

function HeroCards({ data }: { data: HomeGraphsData }) {
  const todaySales = useCountUp(data.today.total_paisa);
  const todayPoint = data.daily[data.daily.length - 1];
  const profitToday = useCountUp(todayPoint?.profit_paisa ?? 0);
  const monthSales = useCountUp(data.month.total_sale_paisa);
  const vsYesterday = pctChange(data.today.total_paisa, data.yesterday.total_paisa);
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {/* Today's Sales — the VIP card: deep-green gradient, gold
          pattern + divider, animated counter. */}
      <div className="rhg-hero rhg-rise rhg-rise-1 relative overflow-hidden rounded-2xl p-5 text-white shadow-xl ring-1 ring-inset ring-white/15">
        <div aria-hidden="true" className="rhg-hero-pattern pointer-events-none absolute inset-0" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-white/15 blur-2xl"
        />
        <div className="relative">
          <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-white/75">
            <IconBanknote className="h-4 w-4" />
            Today&rsquo;s Sales
          </p>
          <p className="tnum mt-2 text-[30px] font-bold leading-none tracking-tight">
            {formatPaisa(todaySales)}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[13px] text-white/80">
              {data.today.bills} bill{data.today.bills === 1 ? "" : "s"} ·{" "}
              {fmtUnits(data.today.items_sold)} items sold
            </span>
            <ChangeChip pct={vsYesterday} label="vs yesterday" onGreen />
          </div>
          <div aria-hidden="true" className="rhg-gold-line mt-4 h-px w-full" />
        </div>
      </div>

      {/* Profit today (estimate) — gold-accented panel. */}
      <div className="panel-sheen rhg-rise rhg-rise-2 relative overflow-hidden rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl">
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[3px]"
          style={{ background: `linear-gradient(90deg, transparent, ${GOLD}, ${GOLD_LIGHT}, ${GOLD}, transparent)` }}
        />
        <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-faint">
          <IconReports className="h-4 w-4" style={{ color: GOLD }} />
          Profit Today
          <span className="rounded-full bg-inset px-1.5 py-px text-[9px] font-bold uppercase tracking-wider text-muted ring-1 ring-inset ring-line">
            Estimate
          </span>
        </p>
        <p className="tnum mt-2 text-[30px] font-bold leading-none tracking-tight text-ink">
          {formatPaisa(profitToday)}
        </p>
        <p className="mt-3 text-[13px] text-muted">
          Today&rsquo;s sales minus sold lines at current product cost
        </p>
      </div>

      {/* This Month — brand panel with the month comparison. */}
      <div className="panel-sheen rhg-rise rhg-rise-3 relative overflow-hidden rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl">
        <div aria-hidden="true" className="bg-grad-primary absolute inset-x-0 top-0 h-[3px]" />
        <p className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-faint">
          <IconOrders className="h-4 w-4 text-accent" />
          This Month
        </p>
        <p className="tnum mt-2 text-[30px] font-bold leading-none tracking-tight text-ink">
          {formatPaisa(monthSales)}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-muted">
            {data.month.bills} bill{data.month.bills === 1 ? "" : "s"}
          </span>
          <ChangeChip pct={data.month.change_pct} label="vs last month" />
        </div>
      </div>
    </div>
  );
}

/** Sales Trend — animated SVG area + line (sales) with the gold
 *  profit line, last 14 days. The lines draw in, the area fades
 *  up, dots pop in sequence; hover enlarges a dot and the native
 *  tooltip carries the day's real figures. */
function SalesTrend({ daily }: { daily: DailyPoint[] }) {
  const points = daily.slice(-14);
  const maxSales = Math.max(0, ...points.map((p) => p.sales_paisa));
  if (points.length === 0 || maxSales === 0) {
    return (
      <Card title="Sales Trend">
        <EmptyNote>
          No sales in the last 14 days — completed sales appear here day by day.
        </EmptyNote>
      </Card>
    );
  }
  const W = 640;
  const H = 220;
  const PL = 22;
  const PR = 22;
  const PT = 18;
  const PB = 26;
  const minProfit = Math.min(0, ...points.map((p) => p.profit_paisa));
  const range = maxSales - minProfit || 1;
  const x = (i: number) =>
    points.length <= 1
      ? (W - PL - PR) / 2 + PL
      : PL + (i * (W - PL - PR)) / (points.length - 1);
  const y = (v: number) => PT + (1 - (v - minProfit) / range) * (H - PT - PB);
  const salesPts = points.map((p, i) => ({ x: x(i), y: y(p.sales_paisa) }));
  const profitPts = points.map((p, i) => ({ x: x(i), y: y(p.profit_paisa) }));
  const salesPath = smoothPath(salesPts);
  const profitPath = smoothPath(profitPts);
  const last = points.length - 1;
  const peak = points.reduce((a, p) => (p.sales_paisa > a.sales_paisa ? p : a), points[0]);
  return (
    <Card
      title="Sales Trend"
      action={
        <span className="flex items-center gap-2 text-xs text-muted">
          <span className="flex items-center gap-1.5 rounded-full bg-inset px-2 py-0.5 ring-1 ring-inset ring-line">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ background: "var(--brand-solid, #1cab52)" }}
            />{" "}
            Sales
          </span>
          <span className="flex items-center gap-1.5 rounded-full bg-inset px-2 py-0.5 ring-1 ring-inset ring-line">
            <span
              className="inline-block h-2.5 w-2.5 rounded-full"
              style={{ background: GOLD }}
            />{" "}
            Profit (estimate)
          </span>
        </span>
      }
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`Sales trend for the last ${points.length} days; highest day ${formatPaisa(maxSales)}`}
      >
        <defs>
          <linearGradient id="rhg-trend-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: "var(--brand-solid, #1cab52)" }} stopOpacity="0.3" />
            <stop offset="100%" style={{ stopColor: "var(--brand-solid, #1cab52)" }} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line
            key={f}
            x1={PL}
            x2={W - PR}
            y1={PT + f * (H - PT - PB)}
            y2={PT + f * (H - PT - PB)}
            style={{ stroke: "var(--color-line, #2a2f3a)" }}
            strokeOpacity={0.5}
            strokeDasharray={f === 1 ? undefined : "3 4"}
          />
        ))}
        <path
          className="rhg-area"
          d={`${salesPath} L ${x(last)},${y(minProfit)} L ${x(0)},${y(minProfit)} Z`}
          fill="url(#rhg-trend-area)"
          stroke="none"
        />
        <path
          className="rhg-draw-late"
          d={profitPath}
          fill="none"
          stroke={GOLD}
          strokeWidth={2}
          strokeLinejoin="round"
          strokeLinecap="round"
          pathLength={1}
        />
        <path
          className="rhg-draw"
          d={salesPath}
          fill="none"
          style={{ stroke: "var(--brand-solid, #1cab52)" }}
          strokeWidth={2.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          pathLength={1}
        />
        {/* Latest day's real figures at the line ends. */}
        <text
          x={x(last) - 6}
          y={Math.max(10, y(points[last].sales_paisa) - 8)}
          textAnchor="end"
          fontSize={10}
          fontWeight={700}
          style={{ fill: "var(--brand-solid, #1cab52)" }}
        >
          {formatPaisa(points[last].sales_paisa)}
        </text>
        <text
          x={x(last) - 6}
          y={Math.min(H - PB - 2, y(points[last].profit_paisa) + 14)}
          textAnchor="end"
          fontSize={10}
          fontWeight={700}
          fill={GOLD}
        >
          {formatPaisa(points[last].profit_paisa)}
        </text>
        {points.map((p, i) => (
          <g key={p.date}>
            <circle
              className="rhg-dot"
              style={{ animationDelay: `${0.5 + i * 0.06}s` }}
              cx={x(i)}
              cy={y(p.profit_paisa)}
              r={3}
              fill={GOLD}
            >
              <title>{`${p.date} profit (estimate): ${formatPaisa(p.profit_paisa)}`}</title>
            </circle>
            <circle
              className="rhg-dot"
              style={{ animationDelay: `${0.2 + i * 0.06}s`, fill: "var(--brand-solid, #1cab52)" }}
              cx={x(i)}
              cy={y(p.sales_paisa)}
              r={3.5}
            >
              <title>{`${p.date}: sales ${formatPaisa(p.sales_paisa)} · profit (estimate) ${formatPaisa(p.profit_paisa)} · ${p.bills} bills`}</title>
            </circle>
            {i % 2 === 0 && (
              <text
                x={x(i)}
                y={H - 8}
                textAnchor="middle"
                fontSize={10}
                style={{ fill: "var(--color-faint, #8a93a6)" }}
              >
                {shortDateLabel(p.date)}
              </text>
            )}
          </g>
        ))}
      </svg>
      <p className="mt-3 text-xs text-faint">
        Last {points.length} days · best day {shortDateLabel(peak.date)} —{" "}
        {formatPaisa(peak.sales_paisa)}. Profit is the estimate — sales minus
        sold lines at current product cost.
      </p>
    </Card>
  );
}

/** Payment Mix — today's tenders as a 3D-tilted donut: the ring
 *  leans back over a soft floor shadow and each slice sweeps in.
 *  Split legs are already inside the methods (the dashboard's
 *  own rule); JazzCash / Easypaisa / Bank Transfer / COD ride in
 *  one "Other" slice (shown only when non-zero) so the slices
 *  always sum to today's total. */
function PaymentMix({ today }: { today: HomeGraphsData["today"] }) {
  const mounted = useMounted();
  const totalCount = useCountUp(today.total_paisa);
  const other =
    today.jazzcash_paisa +
    today.easypaisa_paisa +
    today.bank_transfer_paisa +
    today.cash_on_delivery_paisa;
  const parts = [
    { key: "cash", label: "Cash", value: today.cash_paisa, color: "var(--brand-solid, #1cab52)" },
    { key: "card", label: "Card", value: today.card_paisa, color: GOLD },
    { key: "credit", label: "Credit", value: today.credit_paisa, color: TEAL },
    ...(other > 0
      ? [{ key: "other", label: "Other", value: other, color: "#94a3b8" }]
      : []),
  ];
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (total <= 0) {
    return (
      <Card title="Payment Mix">
        <EmptyNote>No sales yet today — the payment mix appears here.</EmptyNote>
      </Card>
    );
  }
  const R = 52;
  const C = 2 * Math.PI * R;
  const segs = donutSegments(parts, C, 3);
  return (
    <Card title="Payment Mix" action={<span className="text-sm text-muted">Today</span>}>
      <div className="flex flex-col items-center">
        <div className="rhg-donut-scene relative h-[168px] w-[168px]">
          <div
            aria-hidden="true"
            className="rhg-donut-shadow absolute inset-x-3 bottom-0 h-8 rounded-full"
          />
          <div className="rhg-donut-tilt absolute inset-0">
            <svg viewBox="0 0 140 140" className="h-full w-full" role="img" aria-label={`Payment mix today: total ${formatPaisa(total)}`}>
              <circle
                cx={70}
                cy={70}
                r={R}
                fill="none"
                style={{ stroke: "var(--color-line, #2a2f3a)" }}
                strokeOpacity={0.45}
                strokeWidth={16}
              />
              <g transform="rotate(-90 70 70)">
                {segs.map((s, i) => (
                  <circle
                    key={s.key}
                    className="rhg-seg"
                    cx={70}
                    cy={70}
                    r={R}
                    fill="none"
                    style={{
                      stroke: parts[i].color,
                      transitionDelay: `${i * 0.18}s`,
                    }}
                    strokeWidth={16}
                    strokeDasharray={mounted ? `${s.dash} ${C - s.dash}` : `0 ${C}`}
                    strokeDashoffset={s.offset}
                  >
                    <title>{`${parts[i].label}: ${formatPaisa(s.value)} (${s.pct}%)`}</title>
                  </circle>
                ))}
              </g>
            </svg>
          </div>
          {/* Centre readout sits outside the tilt so it stays flat
              and readable. */}
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-faint">
              Today
            </span>
            <span className="tnum text-lg font-bold leading-tight text-ink">
              {formatPaisa(totalCount)}
            </span>
          </div>
        </div>
        <ul className="mt-4 w-full space-y-2">
          {segs.map((s, i) => (
            <li key={s.key} className="flex items-center gap-2.5 text-sm">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: parts[i].color }}
              />
              <span className="flex-1 text-muted">{parts[i].label}</span>
              <span className="tnum font-semibold text-ink">{formatPaisa(s.value)}</span>
              <span className="tnum w-10 text-right text-xs text-faint">{s.pct}%</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

/** Top Products — the last 30 days' best sellers as 3D bars
 *  (front + top + side faces in pure CSS), growing in with a
 *  stagger. The #1 bar wears the gold faces. */
function TopProducts({ products }: { products: TopProduct[] }) {
  const mounted = useMounted();
  const topRevenue = products.length > 0 ? products[0].revenue_paisa : 0;
  return (
    <Card
      title="Top Products"
      action={<span className="text-sm text-muted">Last 30 days · by sales</span>}
    >
      {products.length === 0 ? (
        <EmptyNote>No completed sales in the last 30 days.</EmptyNote>
      ) : (
        <ul className="space-y-4 pt-1.5">
          {products.map((p, i) => (
            <li key={p.product_id} className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className={`tnum flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold shadow ${
                  i === 0 ? "text-[#3d2c00]" : "text-white"
                }`}
                style={{
                  background:
                    i === 0
                      ? `linear-gradient(180deg, ${GOLD_LIGHT}, ${GOLD})`
                      : "linear-gradient(180deg, var(--brand-grad-1, #2fbf71), var(--brand-grad-3, #159947))",
                }}
              >
                {i + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-medium text-ink">
                    {p.product_name}
                    <span className="ml-2 text-xs font-normal text-faint">
                      ×{fmtUnits(p.units)} sold
                    </span>
                  </span>
                  <span className="tnum shrink-0 text-sm font-semibold text-ink">
                    {formatPaisa(p.revenue_paisa)}
                  </span>
                </span>
                <span className="mt-2 block rounded-md bg-inset/60 px-1.5 py-[7px] ring-1 ring-inset ring-line/60">
                  <span
                    className={`rhg-bar3d block ${i === 0 ? "rhg-bar3d-gold" : ""}`}
                    style={{
                      width: mounted
                        ? `${topRevenue > 0 ? Math.max(4, (p.revenue_paisa / topRevenue) * 100) : 0}%`
                        : "0%",
                      transitionDelay: `${i * 0.12}s`,
                    }}
                    title={`${p.product_name}: ${formatPaisa(p.revenue_paisa)} · ×${fmtUnits(p.units)} sold`}
                  />
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function GraphsSkeleton() {
  return (
    <div aria-hidden="true" className="space-y-4">
      <div className="grid gap-4 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="rounded-2xl border border-line bg-gradient-to-b from-raised/45 to-panel p-5 shadow-xl"
          >
            <span className="skeleton-shimmer block h-3.5 w-24 rounded" />
            <span className="skeleton-shimmer mt-4 block h-7 w-28 rounded" />
            <span className="skeleton-shimmer mt-2.5 block h-3.5 w-32 rounded" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-line bg-panel p-6 shadow-lg lg:col-span-2">
          <span className="skeleton-shimmer block h-4 w-32 rounded" />
          <span className="skeleton-shimmer mt-4 block h-[196px] w-full rounded" />
        </div>
        <div className="rounded-2xl border border-line bg-panel p-6 shadow-lg">
          <span className="skeleton-shimmer block h-4 w-28 rounded" />
          <span className="skeleton-shimmer mx-auto mt-4 block h-[168px] w-[168px] rounded-full" />
        </div>
      </div>
    </div>
  );
}

export default function RetailHomeGraphs() {
  const [data, setData] = useState<HomeGraphsData | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiGet<HomeGraphsData>("/api/retail/home-graphs");
      setData(res);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Header refresh button: re-fetch the figures in place.
  useRetailRefresh(() => load());

  if (data === null) {
    return failed ? (
      <Card title="Sales graphs">
        <EmptyNote>Sales graphs could not be loaded.</EmptyNote>
      </Card>
    ) : (
      <GraphsSkeleton />
    );
  }

  return (
    <div className="space-y-4">
      <HeroCards data={data} />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rhg-rise rhg-rise-4 min-w-0 lg:col-span-2">
          <SalesTrend daily={data.daily} />
        </div>
        <div className="rhg-rise rhg-rise-5 min-w-0">
          <PaymentMix today={data.today} />
        </div>
      </div>
      <div className="rhg-rise rhg-rise-5">
        <TopProducts products={data.top_products} />
      </div>
      <p className="text-right text-xs text-faint">
        Full figures on the{" "}
        <Link href="/retail/dashboard" className="font-medium text-accent hover:underline">
          Retail Dashboard →
        </Link>
      </p>
    </div>
  );
}
