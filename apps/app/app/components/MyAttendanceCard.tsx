"use client";

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { Card, EmptyNote, inputCls } from "./ui";

// My Attendance — the shared home of a staff member's OWN attendance
// view (owner order, Oct 19 2026; sidebar tab owner order, Oct 25
// 2026). It lives here so both /account ("My Attendance") and
// /my-attendance (the sidebar tab — every role must find their
// attendance from their own navigation) render exactly the same
// record: no second screen, no drift. My own days, fed by the
// fingerprint machine (or added by hand by my manager when the
// machine is down — those days say "Manual"). There is deliberately
// NO edit or delete control here: changes belong to the owner/manager
// in the Staff section, and the API behind this card
// (/api/payroll/attendance/mine) can only ever return the signed-in
// member's own record — the query is bound to session.userId in SQL,
// and a foreign userId is refused 403.

interface MyAttDay {
  id: string; work_date: string;
  clock_in_at: string | null; clock_out_at: string | null;
  status: string; note: string | null;
  source: string; corrected_at: string | null; punch_count: number;
}
interface MyAttSummary {
  present: number; half: number; absent: number; leave: number;
  markedDays: number; workedMinutes: number;
}

export default function MyAttendanceCard() {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [month, setMonth] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }).slice(0, 7));
  const [days, setDays] = useState<MyAttDay[]>([]);
  const [summary, setSummary] = useState<MyAttSummary | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiGet<{ records: MyAttDay[]; summary: MyAttSummary }>(
        `/api/payroll/attendance/mine?month=${month}`,
      );
      setDays(d.records);
      setSummary(d.summary);
      setAvailable(true);
    } catch {
      setAvailable(false);
    }
  }, [month]);
  useEffect(() => { void load(); }, [load]);

  if (available === false) return null;
  const statusLabel: Record<string, string> = {
    present: "Present", absent: "Absent", leave: "On leave", half: "Half day",
  };
  const fmt = (iso: string | null) =>
    iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
  return (
    <Card title="My Attendance" action={
      <input
        type="month"
        className={inputCls}
        value={month}
        onChange={(e) => setMonth(e.target.value)}
      />
    }>
      {summary && (
        <div className="mb-3 flex flex-wrap gap-2 text-sm">
          <span className="rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">Present {summary.present}</span>
          <span className="rounded-full bg-sky-500/12 px-2.5 py-0.5 text-xs font-semibold text-sky-300">Half {summary.half}</span>
          <span className="rounded-full bg-amber-500/12 px-2.5 py-0.5 text-xs font-semibold text-amber-300">On leave {summary.leave}</span>
          <span className="rounded-full bg-red-500/12 px-2.5 py-0.5 text-xs font-semibold text-red-300">Absent {summary.absent}</span>
          <span className="rounded-full bg-inset px-2.5 py-0.5 text-xs font-semibold text-ink2">
            {Math.floor(summary.workedMinutes / 60)}h {summary.workedMinutes % 60}m worked
          </span>
        </div>
      )}
      <div className="divide-y divide-line">
        {days.map((d) => (
          <div key={d.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            <span className="w-24 font-medium">{d.work_date}</span>
            <span>{statusLabel[d.status] ?? d.status}</span>
            <span className="text-muted">in {fmt(d.clock_in_at)} · out {fmt(d.clock_out_at)}</span>
            <span className="ml-auto text-xs text-muted">
              {d.source === "device" ? "Fingerprint machine" : d.source === "correction" ? "Corrected by manager" : "Added by manager"}
              {d.punch_count > 0 ? ` · ${d.punch_count} punch${d.punch_count > 1 ? "es" : ""}` : ""}
            </span>
          </div>
        ))}
        {days.length === 0 && <EmptyNote>No attendance recorded for this month yet.</EmptyNote>}
      </div>
      <p className="mt-3 text-xs text-muted">
        This is a view of your own record — only the owner or your manager can change an
        attendance day. If a day looks wrong, tell your manager.
      </p>
    </Card>
  );
}
