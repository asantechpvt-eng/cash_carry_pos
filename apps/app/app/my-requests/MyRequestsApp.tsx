"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import {
  Card,
  EmptyNote,
  ErrorBox,
  Field,
  btnCls,
  inputCls,
} from "../components/ui";
import {
  parseRupeesToPaisa,
  validateLeaveRange,
} from "@/lib/staff-requests";

const todayStr = () => new Date().toISOString().slice(0, 10);

interface MyLeave {
  id: string;
  from_date: string;
  to_date: string;
  reason: string | null;
  status: string;
  decided_at: string | null;
  decided_reason: string | null;
  decider_name: string | null;
  created_at: string;
}

interface MyAdvanceRequest {
  id: string;
  amount_paisa: number;
  reason: string | null;
  status: string;
  decided_at: string | null;
  decided_reason: string | null;
  decider_name: string | null;
  created_at: string;
}

function statusChip(status: string) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
        status === "approved"
          ? "bg-emerald-500/15 text-emerald-300"
          : status === "rejected"
            ? "bg-red-500/15 text-red-300"
            : "bg-amber-500/15 text-amber-300"
      }`}
    >
      {status}
    </span>
  );
}

// My Requests — one tab for both things a staff member asks for:
// leave (chhutti) and an advance (peshgi). Everything here is
// self-scoped: the forms file for the signed-in member only, and
// the lists show only their own requests with their status — the
// decide side lives in Staff (leave) and Payroll & HR (advance),
// never here. A request is decided by someone else, never by the
// requester; a rejection always carries its reason.
export default function MyRequestsApp() {
  const [leaves, setLeaves] = useState<MyLeave[]>([]);
  const [advanceRequests, setAdvanceRequests] = useState<MyAdvanceRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [leaveFrom, setLeaveFrom] = useState(todayStr());
  const [leaveTo, setLeaveTo] = useState(todayStr());
  const [leaveReason, setLeaveReason] = useState("");
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [advanceReason, setAdvanceReason] = useState("");

  const load = useCallback(async () => {
    try {
      const [l, a] = await Promise.all([
        apiGet<{ leaves: MyLeave[] }>("/api/payroll/leaves/mine"),
        apiGet<{ advanceRequests: MyAdvanceRequest[] }>(
          "/api/payroll/advance-requests/mine",
        ),
      ]);
      setLeaves(l.leaves);
      setAdvanceRequests(a.advanceRequests);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load your requests");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function requestLeave(ev: FormEvent) {
    ev.preventDefault();
    const rangeError = validateLeaveRange(leaveFrom, leaveTo);
    if (rangeError) {
      setError(rangeError);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api("/api/payroll/leaves/mine", {
        method: "POST",
        body: JSON.stringify({
          fromDate: leaveFrom,
          toDate: leaveTo,
          reason: leaveReason || null,
        }),
      });
      setNotice("Leave requested — the owner or the manager will decide it");
      setLeaveReason("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  async function requestAdvance(ev: FormEvent) {
    ev.preventDefault();
    const paisa = parseRupeesToPaisa(advanceAmount);
    if (paisa === null) {
      setError("Enter an amount in rupees");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api("/api/payroll/advance-requests/mine", {
        method: "POST",
        body: JSON.stringify({ amountPaisa: paisa, reason: advanceReason || null }),
      });
      setNotice("Advance requested — the owner or the accountant will decide it");
      setAdvanceAmount("");
      setAdvanceReason("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-3 py-5 sm:px-6 sm:py-6">
      <div className="mb-4">
        <h1 className="text-2xl font-bold">My Requests</h1>
        <p className="mt-1 text-sm text-muted">
          Ask for leave or an advance. Someone else decides — never you —
          and a rejection always tells you why. Approved leave appears
          on your attendance; an approved advance appears on your salary.
        </p>
      </div>
      <ErrorBox error={error} />
      {notice && (
        <p className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-300">
          {notice}
        </p>
      )}
      <div className="grid gap-4">
        <Card title="Request leave">
          <form onSubmit={requestLeave} className="grid gap-3 sm:grid-cols-4">
            <Field label="From">
              <input
                type="date"
                className={inputCls}
                value={leaveFrom}
                onChange={(e) => setLeaveFrom(e.target.value)}
                required
              />
            </Field>
            <Field label="To">
              <input
                type="date"
                className={inputCls}
                value={leaveTo}
                onChange={(e) => setLeaveTo(e.target.value)}
                required
              />
            </Field>
            <Field label="Reason">
              <input
                className={inputCls}
                value={leaveReason}
                onChange={(e) => setLeaveReason(e.target.value)}
                placeholder="e.g. Family function"
              />
            </Field>
            <div className="flex items-end">
              <button className={btnCls} disabled={busy}>
                Request leave
              </button>
            </div>
          </form>
        </Card>
        <Card title="My leave requests">
          {leaves.length === 0 && <EmptyNote>No leave requests yet.</EmptyNote>}
          <div className="divide-y divide-line">
            {leaves.map((l) => (
              <div key={l.id} className="py-2.5 text-sm">
                <p>
                  {l.from_date} → {l.to_date}
                  {l.reason ? ` · ${l.reason}` : ""} {statusChip(l.status)}
                </p>
                {l.status !== "pending" && (
                  <p className="mt-1 text-xs text-muted">
                    Decided by {l.decider_name ?? "—"}
                    {l.decided_reason ? ` · ${l.decided_reason}` : ""}
                  </p>
                )}
              </div>
            ))}
          </div>
        </Card>
        <Card title="Request an advance">
          <form onSubmit={requestAdvance} className="grid gap-3 sm:grid-cols-4">
            <Field label="Amount (Rs)">
              <input
                className={inputCls}
                value={advanceAmount}
                onChange={(e) => setAdvanceAmount(e.target.value)}
                inputMode="decimal"
                placeholder="e.g. 5000"
                required
              />
            </Field>
            <Field label="Reason">
              <input
                className={inputCls}
                value={advanceReason}
                onChange={(e) => setAdvanceReason(e.target.value)}
                placeholder="e.g. Family emergency"
              />
            </Field>
            <div className="flex items-end">
              <button className={btnCls} disabled={busy}>
                Request advance
              </button>
            </div>
          </form>
          <p className="mt-3 text-xs text-muted">
            An approved advance is deducted from your next finalized
            salary sheet, oldest first — see your advances on My Salary.
          </p>
        </Card>
        <Card title="My advance requests">
          {advanceRequests.length === 0 && (
            <EmptyNote>No advance requests yet.</EmptyNote>
          )}
          <div className="divide-y divide-line">
            {advanceRequests.map((r) => (
              <div key={r.id} className="py-2.5 text-sm">
                <p>
                  <strong className="tnum">{formatPaisa(r.amount_paisa)}</strong>
                  {r.reason ? ` · ${r.reason}` : ""} {statusChip(r.status)}
                </p>
                {r.status !== "pending" && (
                  <p className="mt-1 text-xs text-muted">
                    Decided by {r.decider_name ?? "—"}
                    {r.decided_reason ? ` · ${r.decided_reason}` : ""}
                  </p>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>
    </main>
  );
}
