"use client";

// Shift roster / duty schedule (166, Phase 3 People/Shop) — who
// works which station, when. One shift per person per day: a week
// grid of staff × days, one Add form below it. Full access for now
// (owner decision, Nov 10 2026) — no role gate; the API enforces
// bakery/department-store tenants only.
//
// The roster is a working plan, not money: adding a shift is one
// tap, deleting one asks once. A person who already has a shift on
// a day gets a plain message, never a silent double booking.

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, apiGet, apiPost } from "@/lib/client";
import {
  addDays,
  dayLabel,
  ROSTER_STATIONS,
  rosterStationLabel,
  todayStr,
  weekDays,
  weekMonday,
  type RosterStation,
} from "@/lib/staff-roster";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  PageHeader,
  Pill,
  btnCls,
  btnGhostCls,
  inputCls,
  tableWrapCls,
  tdCls,
  thCls,
  theadCls,
  trCls,
} from "../../components/ui";

interface RosterStaff {
  id: string;
  full_name: string;
  role_name: string | null;
  branch_name: string | null;
}

interface RosterEntry {
  id: string;
  user_id: string;
  full_name: string;
  role_name: string | null;
  work_date: string;
  start_time: string;
  end_time: string;
  station: string;
  notes: string | null;
}

interface RosterResponse {
  week: string;
  days: string[];
  staff: RosterStaff[];
  entries: RosterEntry[];
}

const emptyForm = {
  userId: "",
  workDate: "",
  startTime: "09:00",
  endTime: "17:00",
  station: "counter" as RosterStation,
  notes: "",
};

export default function RosterApp() {
  const [week, setWeek] = useState(() => weekMonday(todayStr()));
  const [days, setDays] = useState<string[]>(() => weekDays(weekMonday(todayStr())));
  const [staff, setStaff] = useState<RosterStaff[]>([]);
  const [entries, setEntries] = useState<RosterEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState(emptyForm);
  // Karigar performance is a bakery-only view (its API 403s for a
  // department store), so the link shows only for bakery tenants.
  const [isBakery, setIsBakery] = useState(false);

  const load = useCallback(async (w: string) => {
    try {
      const [data, me] = await Promise.all([
        apiGet<RosterResponse>(`/api/staff/roster?week=${w}`),
        apiGet<{ businessType?: string }>("/api/me"),
      ]);
      setWeek(data.week);
      setDays(data.days);
      setStaff(data.staff ?? []);
      setEntries(data.entries ?? []);
      setIsBakery(me.businessType === "bakery");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load the roster");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load(week);
  }, [load, week]);

  const visibleStaff = staff.filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.full_name.toLowerCase().includes(q) ||
      (s.role_name ?? "").toLowerCase().includes(q) ||
      (s.branch_name ?? "").toLowerCase().includes(q)
    );
  });

  function entryFor(userId: string, date: string): RosterEntry | undefined {
    return entries.find((e) => e.user_id === userId && e.work_date === date);
  }

  function prefill(userId: string, date: string) {
    setForm((f) => ({ ...f, userId, workDate: date }));
    setError(null);
    setNotice(null);
    document.getElementById("roster-add-form")?.scrollIntoView({ behavior: "smooth" });
  }

  async function onAdd(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!form.userId) {
      setError("Choose a staff member for this shift.");
      return;
    }
    if (!form.workDate) {
      setError("Choose a date for this shift.");
      return;
    }
    setBusy(true);
    try {
      await apiPost("/api/staff/roster", {
        userId: form.userId,
        workDate: form.workDate,
        startTime: form.startTime,
        endTime: form.endTime,
        station: form.station,
        notes: form.notes.trim() || null,
      });
      const name = staff.find((s) => s.id === form.userId)?.full_name ?? "Staff member";
      setNotice(`${name} is on the roster for ${dayLabel(form.workDate)}.`);
      setForm((f) => ({ ...f, notes: "" }));
      await load(week);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The shift could not be saved");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(entry: RosterEntry) {
    if (
      !window.confirm(
        `Remove ${entry.full_name}'s shift on ${dayLabel(entry.work_date)} (${entry.start_time}–${entry.end_time})?`,
      )
    ) {
      return;
    }
    setError(null);
    try {
      await api(`/api/staff/roster/${entry.id}`, { method: "DELETE" });
      setNotice(`${entry.full_name}'s shift on ${dayLabel(entry.work_date)} was removed.`);
      await load(week);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The shift could not be removed");
    }
  }

  const weekLabel = days.length > 0 ? `${dayLabel(days[0])} – ${dayLabel(days[6])}` : "";

  return (
    <div className="retail-neat retail-fit space-y-4">
      <PageHeader
        title="Shift Roster"
        subtitle="Who works which station, when. One shift per person per day — pick a day, pick a person, set the times."
      />
      <div className="retail-scroll space-y-4">
      <ErrorBox error={error} />
      {notice && (
        <p className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-300">
          {notice}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnGhostCls} onClick={() => setWeek(addDays(week, -7))}>
          ← Previous week
        </button>
        <button type="button" className={btnGhostCls} onClick={() => setWeek(weekMonday(todayStr()))}>
          This week
        </button>
        <button type="button" className={btnGhostCls} onClick={() => setWeek(addDays(week, 7))}>
          Next week →
        </button>
        <span className="text-sm font-medium text-ink2">{weekLabel}</span>
        <span className="ml-auto flex items-center gap-2 text-sm">
          <Link href="/staff" className="text-ink2 underline underline-offset-2">
            Staff
          </Link>
          {isBakery && (
            <Link href="/bakery/performance" className="text-ink2 underline underline-offset-2">
              Karigar performance →
            </Link>
          )}
        </span>
      </div>

      <Card title="This week's shifts">
        <div className="mb-3 max-w-xs">
          <input
            className={inputCls}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Find a staff member…"
            aria-label="Find a staff member"
          />
        </div>
        {!loaded ? (
          <p className="text-sm text-muted">Loading roster…</p>
        ) : visibleStaff.length === 0 ? (
          <EmptyNote>
            {staff.length === 0
              ? "No active staff yet. Add staff on the Staff page first, then put them on the roster here."
              : "No staff member matches that search."}
          </EmptyNote>
        ) : (
          <div className={tableWrapCls}>
            <table className="w-full text-sm">
              <thead className={theadCls}>
                <tr>
                  <th className={thCls}>Staff member</th>
                  {days.map((d) => (
                    <th key={d} className={thCls}>
                      {dayLabel(d)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visibleStaff.map((s) => (
                  <tr key={s.id} className={trCls}>
                    <td className={`${tdCls} font-medium`}>
                      {s.full_name}
                      <span className="block text-xs font-normal text-muted">
                        {[s.role_name, s.branch_name].filter(Boolean).join(" · ") || "—"}
                      </span>
                    </td>
                    {days.map((d) => {
                      const entry = entryFor(s.id, d);
                      return (
                        <td key={d} className={tdCls}>
                          {entry ? (
                            <span className="block rounded-lg border border-line bg-inset/50 px-2 py-1.5">
                              <span className="block font-medium">
                                {entry.start_time}–{entry.end_time}
                              </span>
                              <span className="block text-xs text-muted">
                                {rosterStationLabel(entry.station)}
                              </span>
                              {entry.notes && (
                                <span className="block text-xs text-muted">{entry.notes}</span>
                              )}
                              <button
                                type="button"
                                className="mt-1 text-xs text-red-400 underline underline-offset-2"
                                onClick={() => void onDelete(entry)}
                              >
                                Remove
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className={btnGhostCls}
                              onClick={() => prefill(s.id, d)}
                            >
                              + Add
                            </button>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card title="Add a shift">
        <form id="roster-add-form" onSubmit={onAdd} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Staff member">
            <select
              className={inputCls}
              value={form.userId}
              onChange={(e) => setForm({ ...form, userId: e.target.value })}
              required
            >
              <option value="">Choose a staff member…</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.full_name}
                  {s.role_name ? ` — ${s.role_name}` : ""}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date">
            <input
              type="date"
              className={inputCls}
              value={form.workDate}
              onChange={(e) => setForm({ ...form, workDate: e.target.value })}
              required
            />
          </Field>
          <Field label="Where they work">
            <select
              className={inputCls}
              value={form.station}
              onChange={(e) => setForm({ ...form, station: e.target.value as RosterStation })}
            >
              {ROSTER_STATIONS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Starts">
            <input
              type="time"
              className={inputCls}
              value={form.startTime}
              onChange={(e) => setForm({ ...form, startTime: e.target.value })}
              required
            />
          </Field>
          <Field label="Ends">
            <input
              type="time"
              className={inputCls}
              value={form.endTime}
              onChange={(e) => setForm({ ...form, endTime: e.target.value })}
              required
            />
          </Field>
          <Field label="Note (optional)">
            <input
              className={inputCls}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              placeholder="e.g. Covering the morning counter"
              maxLength={200}
            />
          </Field>
          <div className="flex items-end gap-2">
            <button className={btnCls} disabled={busy}>
              {busy ? "Saving…" : "Add shift"}
            </button>
          </div>
        </form>
      </Card>

      <p className="text-sm text-muted">
        Today is {todayStr()}. Staff are managed on the <Link href="/staff" className="underline underline-offset-2">Staff page</Link> —
        only active staff appear here.
      </p>
      </div>
    </div>
  );
}
