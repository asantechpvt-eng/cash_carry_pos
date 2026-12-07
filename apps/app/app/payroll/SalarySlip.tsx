"use client";

// Salary slip — the printable per-employee salary document. The
// figures arrive ready-made from GET /api/payroll/employees/[id]/slip
// (the salary sheet's own line: frozen when the month is finalized,
// the live computation otherwise) — this component only lays them
// out, via the print machinery the receipts use: the paper carries
// `.receipt-print` so the print stylesheet isolates it, plus
// `.paper-a4` so it takes the named A4 page, and the overlay follows
// PrintSlips' SlipOverlay shape (Modal portal, no-print header,
// window.print()). Presentation only — no math beyond the remaining-
// balance notes under the net, computed from the line's own figures.

import { useState } from "react";
import Modal from "../components/Modal";
import { formatPaisa } from "@/lib/money";
import {
  buildSlipRows,
  formatHours,
  monthLabel,
  SLIP_LABELS,
  type SlipFigures,
  type SlipLang,
} from "@/lib/salary-slip";
import { waLink } from "@/lib/retail-whatsapp";

export interface SalarySlipData {
  tenant_name: string;
  period: string;
  finalized: boolean;
  employee: {
    full_name: string;
    staff_code: string | null;
    role_name: string | null;
    designation: string | null;
    phone: string | null;
  };
  salary: {
    salary_type: string;
    monthly_salary_paisa: number;
    daily_rate_paisa: number;
    salary_basis_days: number;
    per_day_paisa: number;
    commission_percent: number;
    duty_hours: number;
    weekly_off_day: string;
  };
  figures: SlipFigures;
}

/** Paisa with the fraction always shown — for the per-day figure,
 *  where the paisa part IS the point (Rs 666.67, not Rs 667). Same
 *  helper the employee detail popup uses. */
/** Weekly-off day names for the Urdu slip (the stored value stays
 *  the English weekday key). */
const WEEKDAY_UR: Record<string, string> = {
  monday: "پیر",
  tuesday: "منگل",
  wednesday: "بدھ",
  thursday: "جمعرات",
  friday: "جمعہ",
  saturday: "ہفتہ",
  sunday: "اتوار",
  none: "کوئی نہیں",
};

const formatPaisaExact = (paisa: number) =>
  `Rs ${(paisa / 100).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-1">
      <span className="text-neutral-500">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </div>
  );
}

export function SalarySlipPaper({
  slip,
  lang = "en",
}: {
  slip: SalarySlipData;
  lang?: SlipLang;
}) {
  const f = slip.figures;
  const s = slip.salary;
  const L = SLIP_LABELS[lang];
  const rows = buildSlipRows(f, s.salary_type === "per_day" ? "per_day" : "fixed", lang);
  const earnings = rows.filter((r) => r.section === "earnings");
  const deductions = rows.filter((r) => r.section === "deductions");
  const advanceRemaining = f.staff_advance_outstanding_paisa - f.staff_advance_deduction_paisa;
  const selfRemaining = f.self_order_outstanding_paisa - f.self_order_deduction_paisa;
  const attendanceStats: [string, string][] = [
    [L.present, String(f.days_present)],
    [L.absent, String(f.days_absent)],
    [L.onLeave, String(f.days_leave)],
  ];
  if (f.worked_hours > 0) attendanceStats.push([L.workedHours, formatHours(f.worked_hours)]);
  if (f.overtime_hours > 0) attendanceStats.push([L.overtimeHours, formatHours(f.overtime_hours)]);
  return (
    <div className="receipt-print paper-a4 mx-auto w-full max-w-[820px] bg-white p-10 font-sans text-[14px] leading-6 text-neutral-900 shadow-2xl">
      <div className="text-center">
        <p className="text-[26px] font-bold leading-8">{slip.tenant_name}</p>
        <p className="mt-3 border-y-2 border-neutral-900 py-1.5 text-lg font-extrabold uppercase tracking-[0.2em]">
          {L.salarySlip}
        </p>
        <p className="mt-2 text-sm text-neutral-600">
          {monthLabel(slip.period)} · {slip.finalized ? L.statusFinalized : L.statusDraft}
        </p>
      </div>

      <div className="mt-6 grid gap-x-10 sm:grid-cols-2">
        <div>
          <p className="border-b border-neutral-300 pb-1 text-[11px] font-bold uppercase tracking-[0.14em] text-neutral-500">
            {L.employee}
          </p>
          <InfoRow label={L.name} value={slip.employee.full_name} />
          {slip.employee.staff_code && (
            <InfoRow label={L.staffCode} value={slip.employee.staff_code} />
          )}
          {slip.employee.role_name && (
            <InfoRow label={L.role} value={slip.employee.role_name} />
          )}
          {slip.employee.designation && (
            <InfoRow label={L.designation} value={slip.employee.designation} />
          )}
        </div>
        <div>
          <p className="border-b border-neutral-300 pb-1 text-[11px] font-bold uppercase tracking-[0.14em] text-neutral-500">
            {L.salary}
          </p>
          <InfoRow
            label={L.salaryType}
            value={s.salary_type === "per_day" ? L.perDay : L.fixedMonthly}
          />
          {s.salary_type === "per_day" ? (
            <InfoRow label={L.dailyRate} value={formatPaisa(s.daily_rate_paisa)} />
          ) : (
            <>
              <InfoRow label={L.monthlySalary} value={formatPaisa(s.monthly_salary_paisa)} />
              <InfoRow label={L.salaryBasis} value={`${s.salary_basis_days} ${L.days}`} />
            </>
          )}
          <InfoRow label={L.perDayRate} value={formatPaisaExact(s.per_day_paisa)} />
          {s.commission_percent > 0 && (
            <InfoRow label={L.commission} value={`${s.commission_percent}% ${L.commissionOnSales}`} />
          )}
          <InfoRow
            label={L.duty}
            value={`${formatHours(s.duty_hours)} ${L.hrs} · ${L.weeklyOff}: ${lang === "ur" ? WEEKDAY_UR[s.weekly_off_day] ?? s.weekly_off_day : s.weekly_off_day === "none" ? "None" : s.weekly_off_day}`}
          />
        </div>
      </div>

      <div className="mt-6">
        <p className="border-b border-neutral-300 pb-1 text-[11px] font-bold uppercase tracking-[0.14em] text-neutral-500">
          {L.attendance} — {monthLabel(slip.period)}
        </p>
        <div
          className="grid gap-4 py-2 text-center"
          style={{ gridTemplateColumns: `repeat(${attendanceStats.length}, minmax(0, 1fr))` }}
        >
          {attendanceStats.map(([label, v]) => (
            <div key={label}>
              <p className="text-lg font-bold">{v}</p>
              <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-neutral-500">{label}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="mt-4">
        <table className="w-full border-collapse">
          <tbody>
            <tr>
              <td colSpan={2} className="border-b border-neutral-300 pb-1 pt-2 text-[11px] font-bold uppercase tracking-[0.14em] text-neutral-500">
                {L.earnings}
              </td>
            </tr>
            {earnings.map((r) => (
              <tr key={r.label} className="border-b border-dotted border-neutral-300">
                <td className="py-1.5">{r.label}</td>
                <td className="py-1.5 text-right font-medium">
                  {r.sign ? `${r.sign} ` : ""}{formatPaisa(r.amount_paisa)}
                </td>
              </tr>
            ))}
            <tr>
              <td colSpan={2} className="border-b border-neutral-300 pb-1 pt-4 text-[11px] font-bold uppercase tracking-[0.14em] text-neutral-500">
                {L.deductions}
              </td>
            </tr>
            {deductions.length === 0 ? (
              <tr className="border-b border-dotted border-neutral-300">
                <td className="py-1.5 text-neutral-500">{L.noDeductions}</td>
                <td className="py-1.5 text-right font-medium">{formatPaisa(0)}</td>
              </tr>
            ) : (
              deductions.map((r) => (
                <tr key={r.label} className="border-b border-dotted border-neutral-300">
                  <td className="py-1.5">{r.label}</td>
                  <td className="py-1.5 text-right font-medium">
                    {r.sign} {formatPaisa(r.amount_paisa)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
        <div className="mt-4 flex items-baseline justify-between border-y-2 border-neutral-900 py-2.5">
          <span className="text-base font-extrabold uppercase tracking-[0.14em]">{L.netPayable}</span>
          <span className="text-xl font-extrabold">{formatPaisa(f.net_paisa)}</span>
        </div>
        {advanceRemaining > 0 && (
          <p className="mt-2 text-xs text-neutral-600">
            {L.advanceRemaining}: {formatPaisa(advanceRemaining)} — {L.carriesForward}.
          </p>
        )}
        {selfRemaining > 0 && (
          <p className="mt-1 text-xs text-neutral-600">
            {L.selfRemaining}: {formatPaisa(selfRemaining)} — {L.carriesForward}.
          </p>
        )}
        {!slip.finalized && (
          <p className="mt-2 text-xs text-neutral-600">{L.draftNote}</p>
        )}
      </div>

      <div className="mt-16 grid grid-cols-2 gap-12">
        <div>
          <div className="border-t border-neutral-900 pt-1.5 text-center text-xs font-semibold uppercase tracking-[0.12em]">
            {L.employeeSignature}
          </div>
        </div>
        <div>
          <div className="border-t border-neutral-900 pt-1.5 text-center text-xs font-semibold uppercase tracking-[0.12em]">
            {L.managerSignature}
          </div>
        </div>
      </div>
      <p className="mt-10 text-center text-[11px] text-neutral-500">
        {L.systemGenerated}
      </p>
    </div>
  );
}

/** The one-click WhatsApp slip summary (owner rule: one-click only —
 *  WhatsApp opens with the message ready, the sender taps send). The
 *  message is the slip's own figures in plain words; the paper slip
 *  stays the full document. */
export function slipWhatsAppMessage(slip: SalarySlipData, lang: SlipLang): string {
  const f = slip.figures;
  const L = SLIP_LABELS[lang];
  const lines = [
    `${slip.tenant_name} — ${L.salarySlip} (${monthLabel(slip.period)})`,
    `${L.name}: ${slip.employee.full_name}`,
    `${L.present}: ${f.days_present} · ${L.absent}: ${f.days_absent} · ${L.onLeave}: ${f.days_leave}`,
  ];
  if (f.overtime_paisa > 0) {
    lines.push(`${L.overtime} (${formatHours(f.overtime_hours)} ${L.hrs}): ${formatPaisa(f.overtime_paisa)}`);
  }
  if (f.refreshment_paisa > 0) {
    lines.push(`${L.refreshment}: ${formatPaisa(f.refreshment_paisa)}`);
  }
  lines.push(`${L.netPayable}: ${formatPaisa(f.net_paisa)}`);
  return lines.join("\n");
}

/** The preview overlay: SlipOverlay's shape (Modal portal, dark
 *  backdrop, no-print header with Print + Close) at an A4-friendly
 *  width — the receipts' overlay is sized for 80mm paper. */
export function SalarySlipOverlay({
  slip,
  onClose,
}: {
  slip: SalarySlipData;
  onClose: () => void;
}) {
  const [lang, setLang] = useState<SlipLang>("en");
  const wa = waLink(slip.employee.phone, slipWhatsAppMessage(slip, lang));
  return (
    <Modal>
      <div
        className="fixed inset-0 z-50 overflow-y-auto bg-black/70 p-4"
        onClick={onClose}
      >
        <div className="mx-auto w-full max-w-3xl" onClick={(e) => e.stopPropagation()}>
          <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-white">
              Salary slip — {slip.employee.full_name} · {monthLabel(slip.period)}
            </h2>
            <div className="flex gap-2">
              <button
                onClick={() => setLang(lang === "en" ? "ur" : "en")}
                className="rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/20"
              >
                {lang === "en" ? "اردو" : "English"}
              </button>
              {wa && (
                <a
                  href={wa}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/20"
                >
                  WhatsApp
                </a>
              )}
              <button
                onClick={() => window.print()}
                className="rounded-xl bg-[var(--brand-solid-600)] px-4 py-2 text-sm font-medium text-white shadow-lg brand-sel-shadow transition hover:bg-[var(--brand-solid-500)]"
              >
                Print
              </button>
              <button
                onClick={onClose}
                className="rounded-xl border border-white/25 bg-white/10 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-white/20"
              >
                Close
              </button>
            </div>
          </div>
          <SalarySlipPaper slip={slip} lang={lang} />
        </div>
      </div>
    </Modal>
  );
}
