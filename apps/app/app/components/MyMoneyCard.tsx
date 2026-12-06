"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { Card, EmptyNote, ErrorBox, btnCls, inputCls } from "./ui";
import { SalarySlipOverlay, type SalarySlipData } from "../payroll/SalarySlip";

// My Money — the shared home of a staff member's OWN salary view
// (owner order, Oct 22 2026). It lives here so both /account
// ("My Money") and /my-salary (the sidebar tab, owner order Oct 25
// 2026 — every role must find their salary from their own
// navigation) render exactly the same record: no second screen,
// no drift. Fed by GET /api/payroll/money/mine, which serves the
// salary sheet's own figures for my account only — the same
// numbers the owner sees on his sheet for me, never anyone
// else's. The month is an ESTIMATE until the owner finalizes it;
// afterwards the figures are the frozen ones, exactly like my
// printed slip (which this card opens — my own slip only; the
// endpoint refuses anyone else's).

interface MyMoneyLineT {
  kind: string; label: string; detail: string | null; amount_paisa: number;
}
interface MyMoneyResp {
  user_id: string;
  period: string;
  money: null | {
    period: string;
    finalized: boolean;
    salary: {
      salary_type: "fixed" | "per_day";
      monthly_salary_paisa: number;
      daily_rate_paisa: number;
      salary_basis_days: number;
      per_day_paisa: number;
      commission_percent: number;
    };
    view: {
      earnings: MyMoneyLineT[];
      deductions: MyMoneyLineT[];
      notes: string[];
      totals: {
        gross_paisa: number; additions_paisa: number;
        deductions_paisa: number; net_paisa: number;
      };
      balances_after_paisa: { advances: number; self_orders: number };
    };
  };
}

export default function MyMoneyCard() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [month, setMonth] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }).slice(0, 7));
  const [data, setData] = useState<MyMoneyResp | null>(null);
  const [slip, setSlip] = useState<SalarySlipData | null>(null);
  const [slipBusy, setSlipBusy] = useState(false);
  const [slipErr, setSlipErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet<MyMoneyResp>(`/api/payroll/money/mine?period=${month}`)
      .then((d) => { if (!cancelled) { setData(d); setAvailable(true); } })
      .catch(() => { if (!cancelled) setAvailable(false); });
    return () => { cancelled = true; };
  }, [month]);

  if (available === false) return null;
  const rs = (p: number) =>
    `Rs ${(p / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const m = data?.money ?? null;

  async function openSlip() {
    if (!data) return;
    setSlipBusy(true);
    setSlipErr(null);
    try {
      const d = await apiGet<{ slip: SalarySlipData }>(
        `/api/payroll/employees/${data.user_id}/slip?period=${month}`,
      );
      setSlip(d.slip);
    } catch (e) {
      setSlipErr(e instanceof Error ? e.message : "Failed to load your salary slip");
    } finally {
      setSlipBusy(false);
    }
  }

  return (
    <Card title="My Money — my salary" action={
      <input type="month" className={inputCls} value={month} onChange={(e) => setMonth(e.target.value)} />
    }>
      {!data ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : !m ? (
        <EmptyNote>
          No salary profile yet. The owner sets salaries up in Payroll
          &amp; HR — once yours is set, your month-by-month position
          appears here.
        </EmptyNote>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-full bg-inset px-2.5 py-0.5 text-xs font-semibold text-ink2">
              {m.salary.salary_type === "per_day"
                ? `Per-day salary — ${rs(m.salary.per_day_paisa)} per day worked`
                : `Fixed salary — ${rs(m.salary.monthly_salary_paisa)} per month (${m.salary.salary_basis_days}-day month)`}
            </span>
            {m.salary.commission_percent > 0 && (
              <span className="rounded-full bg-inset px-2.5 py-0.5 text-xs font-semibold text-ink2">
                Commission {m.salary.commission_percent}% of my sales
              </span>
            )}
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${m.finalized
              ? "bg-emerald-500/12 text-emerald-300"
              : "bg-amber-500/12 text-amber-300"}`}>
              {m.finalized ? "Final — month finalized" : "Estimate so far"}
            </span>
          </div>

          <div className="divide-y divide-line">
            {m.view.earnings.map((l, i) => (
              <div key={`e${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                <span className="font-medium">{l.label}</span>
                <span className="ml-auto font-semibold">{rs(l.amount_paisa)}</span>
                {l.detail && <span className="w-full text-xs text-muted">{l.detail}</span>}
              </div>
            ))}
          </div>

          {m.view.deductions.length > 0 && (
            <>
              <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-muted">
                Deductions — and why
              </p>
              <div className="divide-y divide-line">
                {m.view.deductions.map((l, i) => (
                  <div key={`d${i}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                    <span className="font-medium">{l.label}</span>
                    <span className="ml-auto font-semibold text-rose-300">− {rs(l.amount_paisa)}</span>
                    {l.detail && <span className="w-full text-xs text-muted">{l.detail}</span>}
                  </div>
                ))}
              </div>
            </>
          )}

          {m.view.notes.map((n, i) => (
            <p key={`n${i}`} className="mt-2 text-xs text-muted">{n}</p>
          ))}

          <div className="mt-4 rounded-xl border border-line bg-inset px-3.5 py-3 text-sm">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <span>Gross <strong>{rs(m.view.totals.gross_paisa)}</strong></span>
              {m.view.totals.additions_paisa > 0 && (
                <span>Additions <strong>+ {rs(m.view.totals.additions_paisa)}</strong></span>
              )}
              {m.view.totals.deductions_paisa > 0 && (
                <span>Deductions <strong>− {rs(m.view.totals.deductions_paisa)}</strong></span>
              )}
              <span className="ml-auto">
                Net pay <strong className="text-base">{rs(m.view.totals.net_paisa)}</strong>
                {!m.finalized && <span className="text-muted"> (estimate)</span>}
              </span>
            </div>
            {(m.view.balances_after_paisa.advances > 0 || m.view.balances_after_paisa.self_orders > 0) && (
              <p className="mt-2 text-xs text-muted">
                Still owed after this month:
                {m.view.balances_after_paisa.advances > 0 &&
                  ` advances ${rs(m.view.balances_after_paisa.advances)}`}
                {m.view.balances_after_paisa.advances > 0 && m.view.balances_after_paisa.self_orders > 0 && " ·"}
                {m.view.balances_after_paisa.self_orders > 0 &&
                  ` self-orders ${rs(m.view.balances_after_paisa.self_orders)}`}
                {" "}— these come out of future salaries.
              </p>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className={btnCls} onClick={openSlip} disabled={slipBusy}>
              {slipBusy ? "Loading…" : "View / print my salary slip"}
            </button>
            <span className="text-xs text-muted">
              Your figures are the same ones on the owner&rsquo;s salary sheet.
            </span>
          </div>
          <ErrorBox error={slipErr} />
        </>
      )}
      {slip && <SalarySlipOverlay slip={slip} onClose={() => setSlip(null)} />}
    </Card>
  );
}
