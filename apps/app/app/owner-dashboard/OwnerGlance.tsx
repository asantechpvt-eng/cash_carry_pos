"use client";

// Owner Clarity — the "at a glance" strip at the top of the
// Accounting Dashboard: five LIVE figures (Sales, Stock in, Stock
// out, Expenses, Estimated profit) for Today / This week / This
// month, plus a clear Expenses view (category totals + recent
// entries) for the same period. Renders ONLY what
// /api/owner-dashboard/glance returns; that API reads the
// canonical sources (Reports' sales, the stock ledger, the
// recorded-expenses store — see lib/owner-glance-server.ts), so
// this strip can never disagree with Reports, Inventory or
// Accounting. The estimated profit is a LIVE estimate, labelled
// as such — the official figure stays the posted P&L in
// Accounting (after Post Day), which appears below on this page
// in journal form and is not touched by this strip.
//
// Mobile-first like the rest of the owner's phone checks: the
// figures stack two-up, the expenses rows are stacked lines (no
// wide table), and every tappable is at least 44px tall.

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  GLANCE_PRESETS,
  type GlancePreset,
  type OwnerGlanceData,
} from "@/lib/owner-glance";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Pill,
  StatCard,
  btnCls,
} from "../components/ui";
import {
  IconAccounting,
  IconBanknote,
  IconInbox,
  IconInventory,
  IconReports,
} from "../components/icons";

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function fmtDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function rangeText(from: string, to: string): string {
  return from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`;
}

function chipCls(active: boolean): string {
  return active
    ? "inline-flex min-h-[44px] items-center rounded-lg bg-emerald-500 px-4 text-sm font-semibold text-white shadow-glow ring-1 ring-inset ring-white/15 transition active:scale-[0.98]"
    : "inline-flex min-h-[44px] items-center rounded-lg border border-line bg-panel px-4 text-sm font-medium text-ink2 shadow-sm transition brand-ghost-hover hover:text-ink active:scale-[0.98]";
}

export default function OwnerGlance() {
  const [preset, setPreset] = useState<GlancePreset>("today");
  const [data, setData] = useState<OwnerGlanceData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    apiGet<OwnerGlanceData>(`/api/owner-dashboard/glance?preset=${preset}`)
      .then((d) => {
        if (live) setData(d);
      })
      .catch((e: unknown) => {
        if (live) {
          setError(e instanceof Error ? e.message : "Could not load the glance figures");
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [preset]);

  // The page itself shows the owner/accountant-only note when the
  // gate refuses — this strip simply stays out of the way.
  if (error && /forbidden|not allowed|pin verification/i.test(error)) {
    return null;
  }

  const range = data ? rangeText(data.period.from, data.period.to) : "";

  return (
    <section className="mb-6" aria-label="At a glance">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2.5 text-base font-semibold tracking-tight text-ink">
          <span className="h-4 w-1 rounded-full bg-grad-primary shadow-[0_0_8px_var(--brand-bar-glow)]" />
          At a glance
        </h2>
        <Pill tone="green">Live estimate</Pill>
        <div className="ml-auto flex flex-wrap gap-2">
          {GLANCE_PRESETS.map((p) => (
            <button
              key={p.key}
              className={chipCls(preset === p.key)}
              onClick={() => setPreset(p.key)}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <ErrorBox error={error} />
      {loading && !data && (
        <p className="py-6 text-center text-sm text-muted">
          Loading the live figures…
        </p>
      )}

      {data && (
        <div className={loading ? "opacity-60 transition-opacity" : ""}>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 2xl:grid-cols-5">
            <StatCard
              label="Sales"
              value={formatPaisa(data.sales_paisa)}
              sub="Paid orders, net of refunds — the Reports figure"
              icon={<IconBanknote className="h-5 w-5" />}
            />
            <StatCard
              label="Stock in"
              value={formatPaisa(data.stock_in_paisa)}
              sub="Stock received & added, at ledger value"
              icon={<IconInbox className="h-5 w-5" />}
            />
            <StatCard
              label="Stock out"
              value={formatPaisa(data.stock_out_paisa)}
              sub="Stock used, wasted & adjusted out, at ledger value"
              icon={<IconInventory className="h-5 w-5" />}
            />
            <StatCard
              label="Expenses"
              value={formatPaisa(data.expenses_paisa)}
              sub="Expenses recorded in this period"
              icon={<IconAccounting className="h-5 w-5" />}
            />
            <div className="col-span-2 lg:col-span-1">
              <StatCard
                label="Estimated profit"
                value={formatPaisa(data.estimated_profit_paisa)}
                sub="Sales − stock out − expenses"
                icon={<IconReports className="h-5 w-5" />}
              />
            </div>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-faint">
            Live estimate for {range}, worked out from live sales, stock
            movements and recorded expenses. The official profit figure is
            the posted P&amp;L in Accounting, finalised when each day is
            posted (Post Day).
          </p>

          <div className="mt-5">
            <Card title={`Expenses — ${range}`}>
              {data.expenses_by_category.length === 0 ? (
                <EmptyNote>
                  No expenses recorded in this period yet.
                </EmptyNote>
              ) : (
                <>
                  <div>
                    {data.expenses_by_category.map((c) => (
                      <div
                        key={c.category_id}
                        className="flex items-baseline justify-between gap-3 border-b border-line/60 py-2.5 last:border-0"
                      >
                        <span className="min-w-0 text-sm text-ink">
                          {c.category_name}
                          <span className="text-muted">
                            {" · "}
                            {c.entries === 1 ? "1 entry" : `${c.entries} entries`}
                          </span>
                        </span>
                        <span className="shrink-0 text-sm font-semibold text-ink">
                          {formatPaisa(c.total_paisa)}
                        </span>
                      </div>
                    ))}
                    <div className="flex items-baseline justify-between gap-3 py-2.5">
                      <span className="text-sm font-semibold text-ink">
                        Total expenses
                      </span>
                      <span className="shrink-0 text-sm font-semibold text-ink">
                        {formatPaisa(data.expenses_paisa)}
                      </span>
                    </div>
                  </div>

                  {data.expenses_recent.length > 0 && (
                    <div className="mt-4">
                      <h3 className="text-sm font-medium text-ink">
                        Recent entries
                      </h3>
                      <div className="mt-1">
                        {data.expenses_recent.map((e) => (
                          <div
                            key={e.id}
                            className="border-b border-line/60 py-2.5 last:border-0"
                          >
                            <div className="flex items-baseline justify-between gap-3">
                              <span className="min-w-0 text-sm text-ink">
                                {e.category_name}
                                <span className="text-muted">
                                  {" · "}
                                  {fmtDay(e.expense_date)}
                                </span>
                              </span>
                              <span className="shrink-0 text-sm font-semibold text-ink">
                                {formatPaisa(e.amount_paisa)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-muted">
                              {e.note ? `${e.note} · ` : ""}
                              Recorded by {e.created_by_name} · {e.branch_name}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <a
                  href="/accounting"
                  className={`${btnCls} inline-flex min-h-[44px] items-center`}
                >
                  Record an expense
                </a>
                <span className="text-sm text-muted">
                  Opens Accounting → Expenses — recording there posts the
                  expense to the books right away.
                </span>
              </div>
            </Card>
          </div>
        </div>
      )}
    </section>
  );
}
