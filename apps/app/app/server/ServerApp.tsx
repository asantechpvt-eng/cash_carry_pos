"use client";

// Server page (owner Dec 31, 2026; migration 268) — the Server
// account's only screen. Three read-only blocks:
//   1. Server status — running, since when, this system's role
//      and name (GET /api/server/status).
//   2. Connected counters — the accounts currently signed in on
//      the counter systems (same presence data as the status API).
//   3. Session History — the last 30 days of counter sessions
//      (GET /api/server/sessions), read-only: no buttons, no
//      actions, nothing here can change any figure.
// (Owner Dec 31, 2026) The page keeps ITSELF fresh — the owner
// never reloads it by hand: all three blocks re-read every 5
// seconds, again the moment the window/tab comes back into
// view, and a "Live · Updated <time>" line under the header
// shows the last successful refresh, so a new session or a
// close at any counter appears here on its own within seconds.

import { useCallback, useEffect, useRef, useState } from "react";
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
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const inFlight = useRef(false);
  const hasData = useRef(false);

  const load = useCallback(async () => {
    // Never stack two refreshes: a slow read simply skips this
    // tick and the next one lands a few seconds later.
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const [statusRes, sessionsRes] = await Promise.all([
        fetch("/api/server/status"),
        fetch("/api/server/sessions"),
      ]);
      if (!statusRes.ok || !sessionsRes.ok) {
        // A single failed tick never blanks good data or flashes
        // an error over it — the next tick retries on its own.
        if (!hasData.current) {
          setError("Could not load the server status. It will try again shortly.");
        }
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
      hasData.current = true;
      setUpdatedAt(new Date());
    } catch {
      if (!hasData.current) {
        setError("Could not load the server status. It will try again shortly.");
      }
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    // Coming back to this window/tab refreshes at once instead
    // of waiting out the rest of the interval (background timers
    // are throttled by the browser).
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    const onFocus = () => void load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  return (
    <main className="w-full min-w-0">
      <header className="panel-sheen relative overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-raised/60 via-panel/95 to-panel px-5 py-5 shadow-xl sm:px-7 sm:py-6">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-500">
          Server
        </p>
        <h1 className="mt-1.5 break-words text-2xl font-bold leading-tight tracking-tight text-ink sm:text-[27px]">
          {tenantName || "Server"}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
          This account only keeps the server running and shows its status.
          Nothing on this page can change any sale, setting or figure.
        </p>
        <p className="mt-3 flex items-center gap-2 text-xs font-semibold text-muted" aria-live="polite">
          <span className="h-2 w-2 shrink-0 rounded-full bg-[#22c55e]" />
          {updatedAt
            ? `Live — updated ${updatedAt.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", second: "2-digit" })} · refreshes by itself every few seconds`
            : "Live — refreshes by itself every few seconds"}
        </p>
      </header>

      {error && (
        <p className="mt-4 rounded-xl border border-line bg-panel px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}

      {/* 1 — Server status */}
      <section className="panel-sheen mt-5 min-w-0 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl sm:p-6">
        <h2 className="text-base font-semibold tracking-tight text-ink">Server status</h2>
        {loading && !server ? (
          <p className="mt-3 text-sm text-muted">Loading…</p>
        ) : server ? (
          <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-4 min-[520px]:grid-cols-2 xl:grid-cols-4">
            <div className="min-w-0">
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">Status</dt>
              <dd className="mt-1 flex items-center gap-2 text-sm font-medium text-ink2">
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${server.running ? "bg-[#22c55e]" : "bg-[#dc2626]"}`} />
                {server.running ? "Running" : "Not running"}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">Running since</dt>
              <dd className="mt-1 break-words text-sm font-medium text-ink2">
                {formatWhen(server.startedAt)} ({formatUptime(server.uptimeSeconds)})
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">This system</dt>
              <dd className="mt-1 break-words text-sm font-medium text-ink2">{server.systemName}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-semibold uppercase tracking-wide text-faint">Role</dt>
              <dd className="mt-1 break-words text-sm font-medium text-ink2">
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
      <section className="panel-sheen mt-5 min-w-0 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl sm:p-6">
        <h2 className="text-base font-semibold tracking-tight text-ink">Connected counters</h2>
        {counters.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No counter is signed in right now.</p>
        ) : (
          <ul className="mt-2 divide-y divide-line">
            {counters.map((c) => (
              <li key={c.user_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                <span className="flex min-w-0 items-center gap-2.5">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${c.connected ? "bg-[#22c55e]" : "bg-[#dc2626]"}`} />
                  <span className="font-medium text-ink2">{c.full_name}</span>
                  {c.username && <span className="break-all text-xs text-faint">{c.username}</span>}
                </span>
                <span className="text-xs text-muted min-[520px]:ml-auto">
                  {c.connected ? "Connected" : "Not connected"} · Last seen {formatWhen(c.last_seen_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 3 — Session History (read-only). The table keeps a fixed
          minimum width and every cell is nowrap: on a screen too
          narrow for all ten columns the card scrolls sideways
          cleanly instead of crushing columns into each other
          (owner video Dec 31, 2026). */}
      <section className="panel-sheen mt-5 min-w-0 rounded-2xl border border-line bg-gradient-to-b from-raised/45 via-panel/95 to-panel p-5 shadow-xl sm:p-6">
        <h2 className="text-base font-semibold tracking-tight text-ink">Session History</h2>
        <p className="mt-1 text-sm text-muted">Last 30 days. Read-only — sessions are opened and closed at the counters.</p>
        {sessions.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No sessions in the last 30 days.</p>
        ) : (
          <>
            <div className="mt-4 max-w-full overflow-x-auto rounded-xl border border-line [scrollbar-width:thin]">
              <table className="w-full min-w-[920px] border-collapse text-left text-[13px] leading-snug">
                <thead>
                  <tr className="bg-raised/50 text-xs uppercase tracking-wide text-faint">
                    <th className="whitespace-nowrap py-2.5 pl-4 pr-3 font-semibold">Date</th>
                    <th className="whitespace-nowrap py-2.5 px-2 font-semibold">Branch</th>
                    <th className="whitespace-nowrap py-2.5 px-2 font-semibold">Counter</th>
                    <th className="whitespace-nowrap py-2.5 px-2 font-semibold">Opened by</th>
                    <th className="whitespace-nowrap py-2.5 px-2 font-semibold">Opened / Closed</th>
                    <th className="py-2.5 px-2 text-right font-semibold leading-tight">Opening float</th>
                    <th className="py-2.5 px-2 text-right font-semibold leading-tight">Counted cash</th>
                    <th className="py-2.5 px-2 text-right font-semibold leading-tight">Expected cash</th>
                    <th className="py-2.5 px-2 text-right font-semibold leading-tight">Difference</th>
                    <th className="whitespace-nowrap py-2.5 pl-3 pr-4 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id} className="border-t border-line text-ink2 transition-colors hover:bg-raised/30">
                      <td className="whitespace-nowrap py-2.5 pl-4 pr-3">{s.business_date}</td>
                      <td className="whitespace-nowrap py-2.5 px-2">{s.branch_name ?? "—"}</td>
                      <td className="whitespace-nowrap py-2.5 px-2">{s.counter_no}</td>
                      <td className="whitespace-nowrap py-2.5 px-2">{s.opened_by_name ?? "—"}</td>
                      <td className="whitespace-nowrap py-2.5 px-2">
                        <span className="block">
                          <span className="text-faint">Opened</span> {formatWhen(s.opened_at)}
                        </span>
                        <span className="block">
                          <span className="text-faint">Closed</span> {formatWhen(s.closed_at)}
                        </span>
                      </td>
                      <td className="whitespace-nowrap py-2.5 px-2 text-right font-medium tabular-nums">{formatPaisa(s.float_paisa)}</td>
                      <td className="whitespace-nowrap py-2.5 px-2 text-right font-medium tabular-nums">
                        {s.counted_cash_paisa === null ? "—" : formatPaisa(s.counted_cash_paisa)}
                      </td>
                      <td className="whitespace-nowrap py-2.5 px-2 text-right font-medium tabular-nums">
                        {s.expected_cash_paisa === null ? "—" : formatPaisa(s.expected_cash_paisa)}
                      </td>
                      <td
                        className={`whitespace-nowrap py-2.5 px-2 text-right font-medium tabular-nums ${
                          s.variance_paisa === null || s.variance_paisa === 0
                            ? ""
                            : s.variance_paisa > 0
                              ? "text-emerald-600"
                              : "text-red-500"
                        }`}
                      >
                        {s.variance_paisa === null ? "—" : formatPaisa(s.variance_paisa)}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pl-3 pr-4">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${
                            s.status === "Closed"
                              ? "bg-emerald-500/15 text-emerald-600"
                              : "bg-amber-500/15 text-amber-600"
                          }`}
                        >
                          {s.status}
                        </span>
                        {s.auto_closed && <span className="mt-1 block text-xs text-faint">Auto closed</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {truncated && (
              <p className="mt-3 text-xs text-faint">Showing the most recent sessions only.</p>
            )}
          </>
        )}
      </section>
    </main>
  );
}
