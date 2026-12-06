"use client";

// Live Profit & Loss block (Train 36B) — mounted on the Accounting
// Dashboard below its posted-journal statement. This block reads
// /api/owner-dashboard/pnl: LIVE figures (paid orders, COGS, recorded
// expenses and finalized salary sheets) with its own period switch,
// so the owner can see the profit picture without posting a day.
// The posted P&L above remains the official record — the note under
// the title says exactly that. Stock purchases are deliberately NOT
// an expense line here: their cost already flows through Food cost,
// and the line under Expenses explains it in plain words.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { Card, btnCls, btnGhostCls, inputCls } from "../components/ui";

type Preset = "today" | "week" | "month" | "custom";

const PRESETS: { key: Preset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "month", label: "This month" },
  { key: "custom", label: "Custom" },
];

interface PnlData {
  period: { preset: Preset; from: string; to: string };
  sales_paisa: number;
  paid_orders: number;
  food_cost_paisa: number;
  gross_profit_paisa: number;
  expenses: {
    manual_paisa: number;
    salaries_paisa: number;
    total_paisa: number;
    by_category: {
      category_id: string | null;
      name: string;
      total_paisa: number;
      auto: boolean;
    }[];
  };
  net_profit_paisa: number;
  salary_sheets: { id: string; period: string; total_net_paisa: number }[];
  stock_purchases_paisa: number;
}

function fmtDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function Line({
  label,
  amount,
  less,
  total,
  strong,
  sub,
}: {
  label: string;
  amount: number;
  less?: boolean;
  total?: boolean;
  strong?: boolean;
  sub?: string;
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-3 py-1.5 ${
        total ? "border-t border-line mt-1 pt-2.5" : ""
      }`}
    >
      <span className={`text-sm ${strong ? "font-semibold text-ink" : "text-ink2"}`}>
        {label}
        {sub && <span className="block text-xs font-normal text-muted">{sub}</span>}
      </span>
      <span
        className={`tnum text-sm ${
          strong ? "text-base font-bold" : total ? "font-semibold text-ink" : "text-ink2"
        } ${amount < 0 ? "text-red-400" : ""}`}
      >
        {less && amount !== 0 ? "− " : ""}
        {formatPaisa(Math.abs(amount))}
      </span>
    </div>
  );
}

export default function PnlBlock() {
  const [preset, setPreset] = useState<Preset>("month");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<PnlData | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (p: Preset, f: string, t: string) => {
    try {
      const qs =
        p === "custom"
          ? `preset=custom&from=${encodeURIComponent(f)}&to=${encodeURIComponent(t)}`
          : `preset=${p}`;
      const d = await apiGet<PnlData>(`/api/owner-dashboard/pnl?${qs}`);
      setData(d);
      setFailed(false);
    } catch {
      // The block is additive: if the live P&L cannot load (gate,
      // network), the dashboard above it stands on its own.
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (preset !== "custom") void load(preset, "", "");
  }, [preset, load]);

  if (failed) return null;
  if (!data) return null;

  const loss = data.net_profit_paisa < 0;
  const expensesHref = `/expenses?preset=${data.period.preset}&from=${data.period.from}&to=${data.period.to}`;

  return (
    <div className="mb-6">
      <Card
        title={`Profit & Loss — live figures (${fmtDay(data.period.from)} – ${fmtDay(data.period.to)})`}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              className={preset === p.key ? btnCls : btnGhostCls}
              onClick={() => setPreset(p.key)}
            >
              {p.label}
            </button>
          ))}
          {preset === "custom" && (
            <span className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className={`${inputCls} mt-0 w-auto`}
                aria-label="From date"
              />
              <span className="text-sm text-muted">to</span>
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className={`${inputCls} mt-0 w-auto`}
                aria-label="To date"
              />
              <button
                className={btnCls}
                onClick={() => {
                  if (from && to) void load("custom", from, to);
                }}
              >
                Apply
              </button>
            </span>
          )}
        </div>

        <Line
          label={`Sales (${data.paid_orders} paid order${data.paid_orders === 1 ? "" : "s"})`}
          amount={data.sales_paisa}
        />
        <Line label="Food cost" amount={data.food_cost_paisa} less />
        <Line label="Gross profit" amount={data.gross_profit_paisa} total />
        <Line
          label="Expenses"
          amount={data.expenses.total_paisa}
          less
          sub={
            data.expenses.salaries_paisa > 0
              ? `Includes salaries of ${formatPaisa(data.expenses.salaries_paisa)} from finalized salary sheets`
              : undefined
          }
        />
        <p className="py-1 text-xs text-muted">
          Stock purchases are not counted here — their cost is already in Food
          cost. (Stock bought in this period: {formatPaisa(data.stock_purchases_paisa)}.)
        </p>
        <div
          className={`mt-2 flex items-baseline justify-between gap-3 rounded-xl border px-4 py-3 ${
            loss ? "border-red-500/40 bg-red-500/10" : "border-emerald-500/40 bg-emerald-500/10"
          }`}
        >
          <span className="text-sm font-semibold text-ink">
            Net {loss ? "loss" : "profit"}
          </span>
          <span className={`tnum text-xl font-bold ${loss ? "text-red-400" : "text-emerald-400"}`}>
            {formatPaisa(Math.abs(data.net_profit_paisa))}
            {loss ? " (loss)" : ""}
          </span>
        </div>

        {data.expenses.by_category.length > 0 && (
          <div className="mt-4">
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted">
              Expenses by category
            </p>
            <div className="divide-y divide-line">
              {data.expenses.by_category.map((c) => {
                const href = c.auto
                  ? expensesHref
                  : `${expensesHref}&categoryId=${c.category_id ?? ""}`;
                return (
                  <Link
                    key={`${c.name}-${c.category_id ?? "auto"}`}
                    href={href}
                    className="flex min-h-10 items-baseline justify-between gap-3 py-2.5 hover:bg-raised/45"
                  >
                    <span className="text-sm text-ink2">
                      {c.name}
                      {c.auto && (
                        <span className="ml-2 rounded-full bg-inset px-2 py-0.5 text-[11px] font-medium text-muted">
                          AUTO
                        </span>
                      )}
                    </span>
                    <span className="tnum text-sm text-ink2">
                      {formatPaisa(c.total_paisa)}
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        )}

        <p className="mt-4 text-xs text-muted">
          Live figures from sales, stock and recorded expenses — the posted
          journal P&amp;L (Post Day) remains the official record.
        </p>
      </Card>
    </div>
  );
}
