"use client";

// Server page (owner Dec 31, 2026; migration 268) — the Server
// account's only screen. Three read-only blocks, refreshed every
// 20 seconds:
//   1. Server status — running, since when, this system's role
//      and name (GET /api/server/status).
//   2. Connected counters — the accounts currently signed in on
//      the counter systems (same presence data as the status API).
//   3. Session History — the last 30 days of counter sessions
//      (GET /api/server/sessions), read-only: no buttons, no
//      actions, nothing here can change any figure.

import { useCallback, useEffect, useState } from "react";
import { formatPaisa } from "@/lib/money";

interface ServerStatus {
  running: boolean;
  startedAt: string;
  uptimeSeconds: number;
  roleLabel: string;
  systemName: string;
  version: string | null;
}

interface ConnectedCounter {
  user_id: string;
  full_name: string;
  username: string | null;
  device_label: string | null;
  source: string;
  signed_in_at: string;
  last_seen_at: string;
  connected: boolean;
}

interface SessionRow {
  id: string;
  branch_name: string | null;
  counter_no: number;
  origin: string;
  business_date: string;
  opened_by_name: string | null;
  opened_by_username: string | null;
  counted_by_name: string | null;
  float_paisa: number;
  counted_cash_paisa: number | null;
  expected_cash_paisa: number | null;
  variance_paisa: number | null;
  opened_at: string | null;
  closed_at: string | null;
  auto_closed: boolean;
  status: "Open" | "Closed";
}

function formatWhen(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export default function ServerApp() {
  const [server, setServer] = useState<ServerStatus | null>(null);
  const [tenantName, setTenantName] = useState("");
  const [counters, setCounters] = useState<ConnectedCounter[]>([]);
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [statusRes, sessionsRes] = await Promise.all([
        fetch("/api/server/status"),
        fetch("/api/server/sessions"),
      ]);
      if (!statusRes.ok || !sessionsRes.ok) {
        setError("Could not load the server status. It will try again shortly.");
        return;
      }
      const status = await statusRes.json();
      const sess = await sessionsRes.json();
      setServer(status.server ?? null);
      setTenantName(status.tenantName ?? "");
      setCounters(Array.isArray(status.counters) ? status.counters : []);
      setSessions(Array.isArray(sess.sessions) ? sess.sessions : []);
      setTruncated(sess.truncated === true);
      setError("");
    } catch {
      setError("Could not load the server status. It will try again shortly.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 20000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <main className="w-full">
      <header className="panel-sheen relative overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-raised/60 via-panel/95 to-panel px-6 py-5 shadow-xl sm:px-7">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400">
          Server
        </p>
        <h1 className="mt-1.5 text-[27px] font-bold leading-tight tracking-tight text-ink">
          {tenantName || "Server"}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
          This account only keeps the server running and shows its status.
          Nothing on this page can change any sale, setting or figure.
        </p>
      </header>

      {error && (
        <p className="mt-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}

      {/* 1 — Server status */}
      <section className="panel-sheen mt-5 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-6 shadow-xl">
        <h2 className="text-base font-semibold tracking-tight text-ink">Server status</h2>
        {loading && !server ? (
          <p className="mt-3 text-sm text-muted">Loading…</p>
        ) : server ? (
          <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">Status</dt>
              <dd className="mt-1 flex items-center gap-2 text-sm font-medium text-ink2">
                <span className={`h-2.5 w-2.5 rounded-full ${server.running ? "bg-[#22c55e]" : "bg-[#dc2626]"}`} />
                {server.running ? "Running" : "Not running"}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">Running since</dt>
              <dd className="mt-1 text-sm font-medium text-ink2">
                {formatWhen(server.startedAt)} ({formatUptime(server.uptimeSeconds)})
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">This system</dt>
              <dd className="mt-1 text-sm font-medium text-ink2">{server.systemName}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">Role</dt>
              <dd className="mt-1 text-sm font-medium text-ink2">
                {server.roleLabel}
                {server.version ? ` · v${server.version}` : ""}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-3 text-sm text-muted">Status is not available right now.</p>
        )}
      </section>

      {/* 2 — Connected counters */}
      <section className="panel-sheen mt-5 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-6 shadow-xl">
        <h2 className="text-base font-semibold tracking-tight text-ink">Connected counters</h2>
        {counters.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No counter is signed in right now.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {counters.map((c) => (
              <li key={c.user_id} className="flex items-center justify-between gap-3 py-2.5">
                <span className="flex items-center gap-2.5">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${c.connected ? "bg-[#22c55e]" : "bg-[#dc2626]"}`} />
                  <span className="font-medium text-ink2">{c.full_name}</span>
                  {c.username && <span className="text-xs text-faint">{c.username}</span>}
                </span>
                <span className="text-xs text-muted">
                  {c.connected ? "Connected" : "Not connected"} · Last seen {formatWhen(c.last_seen_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 3 — Session History (read-only) */}
      <section className="panel-sheen mt-5 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-6 shadow-xl">
        <h2 className="text-base font-semibold tracking-tight text-ink">Session History</h2>
        <p className="mt-1 text-sm text-muted">Last 30 days. Read-only — sessions are opened and closed at the counters.</p>
        {sessions.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No sessions in the last 30 days.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-line text-xs uppercase tracking-wide text-faint">
                  <th className="py-2 pr-3 font-semibold">Date</th>
                  <th className="py-2 pr-3 font-semibold">Branch</th>
                  <th className="py-2 pr-3 font-semibold">Counter</th>
                  <th className="py-2 pr-3 font-semibold">Opened by</th>
                  <th className="py-2 pr-3 font-semibold">Opened</th>
                  <th className="py-2 pr-3 font-semibold">Closed</th>
                  <th className="py-2 pr-3 text-right font-semibold">Opening float</th>
                  <th className="py-2 pr-3 text-right font-semibold">Counted cash</th>
                  <th className="py-2 pr-3 text-right font-semibold">Expected cash</th>
                  <th className="py-2 pr-3 text-right font-semibold">Difference</th>
                  <th className="py-2 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {sessions.map((s) => (
                  <tr key={s.id} className="text-ink2">
                    <td className="py-2 pr-3 whitespace-nowrap">{s.business_date}</td>
                    <td className="py-2 pr-3">{s.branch_name ?? "—"}</td>
                    <td className="py-2 pr-3">{s.counter_no}</td>
                    <td className="py-2 pr-3">{s.opened_by_name ?? "—"}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{formatWhen(s.opened_at)}</td>
                    <td className="py-2 pr-3 whitespace-nowrap">{formatWhen(s.closed_at)}</td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap">{formatPaisa(s.float_paisa)}</td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap">
                      {s.counted_cash_paisa === null ? "—" : formatPaisa(s.counted_cash_paisa)}
                    </td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap">
                      {s.expected_cash_paisa === null ? "—" : formatPaisa(s.expected_cash_paisa)}
                    </td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap">
                      {s.variance_paisa === null ? "—" : formatPaisa(s.variance_paisa)}
                    </td>
                    <td className="py-2 whitespace-nowrap">
                      {s.status}
                      {s.auto_closed ? " (Auto closed)" : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {truncated && (
              <p className="mt-3 text-xs text-faint">Showing the most recent sessions only.</p>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
