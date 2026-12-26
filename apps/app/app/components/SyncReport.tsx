"use client";

// Sync popup clarity (owner Dec 24, 2026): the old popup left
// the owner guessing — "pata hi nahi chalta connection hui ya
// nahi... konsa data idhar udhar gaya clear pata chale".
// This file holds the three clarity pieces of the redesigned
// popup:
//
//   SyncConnectionCard — one big, honest status: Connected or
//     Not connected, the sync server address, when contact
//     last really happened, WHY it is down when it is down,
//     and a Test Connection button that runs a fresh check.
//   SyncProgressBar — while a sync runs, a progress bar with
//     the run's real counts (sent so far of the queued total,
//     then received), fed by the worker's progress file.
//   SyncReport — the data movement report: every recorded
//     run with per-category counts in both directions, with
//     period (Today / Yesterday / Last 7 days / This month /
//     All time / Custom dates), direction and category
//     filters. Counts are the worker's real tallies, recorded
//     per run in sync-history.json.

import { useMemo, useState } from "react";
import { SYNC_CATEGORY_UI } from "./SyncCategories";
import {
  SYNC_PERIOD_UI,
  buildSyncMovementCsv,
  filterSyncHistory,
  syncModeLabel,
  syncPeriodRange,
  type SyncDirection,
  type SyncHistoryEntry,
  type SyncPeriodPreset,
} from "@/lib/sync-report";

export interface SyncProgressView {
  at?: string;
  phase?: string;
  queuedTotal?: number;
  queuedByCategory?: Record<string, number>;
  sentSoFar?: number;
  sent?: Record<string, number>;
  receivedSoFar?: number;
  pendingAfter?: number;
  ok?: boolean;
  error?: string;
  /** Records the presence check proved were already on
   *  the live server — not sent again, not waiting
   *  (owner Dec 27, 2026). */
  alreadyOnLive?: number;
}

export interface SyncTestResult {
  ok: boolean;
  reachable?: boolean;
  message: string;
  ms?: number;
}

const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(
  SYNC_CATEGORY_UI.map((c) => [c.id, c.label]),
);

function fmtTime(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString([], {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function SyncConnectionCard({
  connected,
  configured,
  serverUrl,
  lastSyncAt,
  disconnectReason,
  onTest,
}: {
  connected: boolean | null;
  configured: boolean;
  serverUrl?: string | null;
  lastSyncAt?: string | null;
  disconnectReason?: string | null;
  onTest: () => Promise<SyncTestResult>;
}) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<SyncTestResult | null>(null);
  const isUp = connected === true;
  const checking = connected === null;
  return (
    <div
      className={`rounded-xl px-3 py-2 ring-1 ${
        isUp
          ? "bg-emerald-50 ring-emerald-300"
          : checking
            ? "bg-[#f6f1e9] ring-[#bfa06f]/50"
            : "bg-red-50 ring-red-300"
      }`}
    >
      <div className="flex items-center gap-3">
        <span
          className={`h-3.5 w-3.5 shrink-0 rounded-full ${
            isUp ? "bg-emerald-500" : checking ? "bg-[#bfa06f]" : "bg-red-500"
          } ${checking ? "animate-pulse" : ""}`}
        />
        <p className={`text-sm font-black ${isUp ? "text-emerald-900" : checking ? "text-[#5d3a36]" : "text-red-900"}`}>
          {isUp ? "Connected" : checking ? "Checking connection…" : "Not connected"}
        </p>
        {serverUrl ? (
          <span className="ml-auto truncate text-sm font-extrabold text-[#5d3a36]">
            {serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}
          </span>
        ) : null}
      </div>
      <p className="mt-1 text-xs font-semibold leading-snug text-[#6f5b3e]">
        {isUp
          ? `Connection is live${lastSyncAt ? ` — last sync ${fmtTime(lastSyncAt)}` : ""}. Changes move both ways within seconds while Auto Sync is on.`
          : checking
            ? "Checking the real connection with the sync server…"
            : disconnectReason ||
              (configured
                ? "The sync server is not reachable right now. Check the internet connection."
                : "This main computer is not signed in to the sync server yet.")}
      </p>
      <div className="mt-1.5 flex items-center gap-2">
        <button
          type="button"
          disabled={testing}
          className="rounded-lg bg-white px-3 py-1.5 text-xs font-extrabold text-[#5d3a36] ring-1 ring-[#d8c9a8] transition hover:bg-[#f1eadf] disabled:opacity-50"
          onClick={async () => {
            setTesting(true);
            setResult(null);
            const r = await onTest().catch(() => ({
              ok: false,
              message: "The test could not run. Try again.",
            }));
            setResult(r);
            setTesting(false);
          }}
        >
          {testing ? "Testing…" : "Test Connection to Live Server"}
        </button>
        {result ? (
          <p className={`text-xs font-bold ${result.ok ? "text-emerald-800" : "text-red-800"}`}>
            {result.message}
            {typeof result.ms === "number" ? ` (${result.ms} ms)` : ""}
          </p>
        ) : null}
      </div>
      <p className="mt-1.5 text-[11px] font-semibold text-[#8a6d1f]">
        Sync connects only from the main computer — counters work through it.
      </p>
    </div>
  );
}

export function SyncProgressBar({
  running,
  progress,
  pending,
}: {
  running: boolean;
  progress?: SyncProgressView | null;
  pending?: number | null;
}) {
  // Owner Dec 24, 2026: the progress line is MANDATORY for the
  // whole run — starting, sending, receiving, finished or
  // stopped — with how much went and how much is left. Before,
  // whole phases rendered nothing and the owner saw no line at
  // all while an upload was (or was not) moving.
  if (!running && !progress) return null;
  const queued = Math.max(0, progress?.queuedTotal ?? pending ?? 0);
  const sent = Math.max(0, progress?.sentSoFar ?? 0);
  const received = Math.max(0, progress?.receivedSoFar ?? 0);
  const phase = progress?.phase ?? "sending";
  const remaining = Math.max(0, queued - sent);
  // A run that stopped early still lands in phase "done" (the
  // worker finished its attempt) — it must NEVER render as
  // "Sync finished" (owner Dec 26, 2026: the bar said finished
  // at 100% while 74k records were still waiting). Done only
  // means finished when the worker reported ok.
  const doneBad = phase === "done" && progress?.ok === false;
  const leftAfter = Math.max(
    0,
    progress?.pendingAfter ?? remaining,
  );
  // Per-category live counts (owner Dec 27, 2026): the single
  // overall line was not enough — the owner wants to SEE each
  // category moving, its own Sent and Left figures, while the
  // run is live. The worker's progress file carries the run's
  // queued total per category plus the sent tally per category;
  // this strip renders exactly those real counts, nothing
  // estimated.
  const catRows = SYNC_CATEGORY_UI.map((c) => {
    const q = Math.max(0, progress?.queuedByCategory?.[c.id] ?? 0);
    const s = Math.max(0, progress?.sent?.[c.id] ?? 0);
    return { id: c.id, label: c.label, queued: q, sent: s, left: Math.max(0, q - s) };
  }).filter((r) => r.queued > 0 || r.sent > 0);
  // Already-on-live line (owner Dec 27, 2026): records the
  // presence check proved were already on the live server
  // are shown as their own fact — they are NOT part of the
  // queued total and were NOT sent again, so "waiting" is
  // only ever the real remainder.
  const alreadyOnLive = Math.max(0, progress?.alreadyOnLive ?? 0);
  const alreadyLine = alreadyOnLive > 0 ? (
    <p className="mt-1 text-[11px] font-extrabold text-emerald-700">
      {alreadyOnLive.toLocaleString()} record(s) already on Live — checked, not sent again
    </p>
  ) : null;
  const catStrip =
    catRows.length > 0 && (phase !== "done" || doneBad) ? (
      <div className="mt-2 space-y-1 border-t border-[#ead9b0]/70 pt-1.5">
        {catRows.map((r) => (
          <div key={r.id} className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[11px] font-bold text-[#5d3a36]">
              {r.label}
            </span>
            <span className="shrink-0 text-[11px] font-extrabold tabular-nums text-[#8a6d1f]">
              {r.left > 0
                ? `Sent ${r.sent.toLocaleString()} · ${r.left.toLocaleString()} left`
                : `Sent ${r.sent.toLocaleString()} ✓`}
            </span>
          </div>
        ))}
      </div>
    ) : null;
  const pct =
    phase === "sending" && queued > 0
      ? Math.min(100, Math.round((sent / queued) * 100))
      : phase === "done" && !doneBad
        ? 100
        : phase === "done" && queued > 0
          ? Math.min(100, Math.round((sent / queued) * 100))
          : null;
  if (doneBad) {
    return (
      <div className="rounded-xl bg-red-50 px-3 py-2 ring-1 ring-red-200">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-xs font-black text-red-900">Sync did not finish</p>
          <p className="text-xs font-bold text-red-700">
            {queued > 0
              ? `Sent ${sent.toLocaleString()} of ${queued.toLocaleString()} — ${leftAfter.toLocaleString()} left`
              : `${leftAfter.toLocaleString()} record(s) still waiting`}
          </p>
        </div>
        <p className="mt-0.5 text-xs font-semibold text-red-800">
          {progress?.error ||
            "The sync stopped before everything was sent. Press Send Again — nothing was lost."}
        </p>
        <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-red-100">
          <div
            className="h-full rounded-full bg-red-400 transition-all duration-500"
            style={{ width: `${pct ?? 0}%` }}
          />
        </div>
        {alreadyLine}
        {catStrip}
      </div>
    );
  }
  if (phase === "error") {
    return (
      <div className="rounded-xl bg-red-50 px-3 py-2 ring-1 ring-red-200">
        <p className="text-xs font-black text-red-900">Sync stopped</p>
        <p className="mt-0.5 text-xs font-semibold text-red-800">
          {progress?.error ||
            "The sync did not finish. Press the sync button again — nothing was lost."}
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-[#ead9b0]">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-black text-[#5d3a36]">
          {phase === "done"
            ? "Sync finished"
            : phase === "starting"
              ? "Starting sync…"
              : phase === "receiving"
                ? "Receiving — Live → Offline…"
                : "Sending — Offline → Live…"}
        </p>
        <p className="text-xs font-bold text-[#8a6d1f]">
          {phase === "sending" && queued > 0
            ? `Sent ${sent.toLocaleString()} of ${queued.toLocaleString()} — ${remaining.toLocaleString()} left`
            : phase === "receiving"
              ? `Received ${received.toLocaleString()} so far`
              : phase === "starting"
                ? "Preparing…"
                : ""}
        </p>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#eee4cd]">
        {pct === null ? (
          <div className="h-full w-1/3 animate-pulse rounded-full bg-gradient-to-r from-[#7d423c] to-[#9c554d]" />
        ) : (
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#7d423c] to-[#9c554d] transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        )}
      </div>
      {alreadyLine}
      {catStrip}
    </div>
  );
}

export interface SyncCompareRow {
  key: string;
  label: string;
  offline: number | null;
  live: number | null;
  status: string;
}

export interface SyncCompareView {
  at?: string;
  rows?: SyncCompareRow[];
  same?: boolean;
  missingOnLive?: boolean;
  extraOnLive?: boolean;
}

/** Offline vs Live same-data check (owner Dec 26, 2026): the
 *  worker counts both sides after a run; this table is the
 *  proof the owner asked for — every group, both counts, and
 *  a plain status per group. Nothing here is inferred: a
 *  group that could not be counted says so. */
export function SyncCompareTable({
  compare,
}: {
  compare?: SyncCompareView | null;
}) {
  if (!compare || !Array.isArray(compare.rows) || compare.rows.length === 0) {
    return null;
  }
  const when = compare.at
    ? new Date(compare.at).toLocaleString([], {
        day: "2-digit",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
  const statusText = (row: SyncCompareRow): { text: string; cls: string } => {
    const off = row.offline ?? 0;
    const live = row.live ?? 0;
    switch (row.status) {
      case "same":
        return { text: "Same", cls: "text-emerald-700" };
      case "offline-more":
        return {
          text: `${(off - live).toLocaleString()} missing on Live`,
          cls: "text-red-700",
        };
      case "live-more":
        return {
          text: `${(live - off).toLocaleString()} extra on Live`,
          cls: "text-amber-700",
        };
      case "different":
        return { text: "Totals differ", cls: "text-red-700" };
      default:
        return { text: "Could not check", cls: "text-stone-500" };
    }
  };
  return (
    <div className="rounded-xl bg-white px-3 py-2 ring-1 ring-[#ead9b0]">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-xs font-black text-[#5d3a36]">
          Offline vs Live — is the data the same?
        </p>
        <p
          className={`text-[11px] font-black ${compare.same ? "text-emerald-700" : "text-red-700"}`}
        >
          {compare.same ? "Both sides match" : "Not the same yet"}
          {when ? ` · checked ${when}` : ""}
        </p>
      </div>
      <div className="mt-1.5 divide-y divide-[#f1eadf]">
        {compare.rows.map((row) => {
          const s = statusText(row);
          return (
            <div
              key={row.key}
              className="grid grid-cols-[1fr_auto_auto] items-baseline gap-2 py-1 text-[11px]"
            >
              <span className="font-bold text-[#5d3a36]">{row.label}</span>
              <span className="font-semibold text-[#8a6d1f]">
                Offline {(row.offline ?? 0).toLocaleString()} · Live{" "}
                {(row.live ?? 0).toLocaleString()}
              </span>
              <span className={`font-black ${s.cls}`}>{s.text}</span>
            </div>
          );
        })}
      </div>
      {compare.missingOnLive ? (
        <p className="mt-1.5 text-[11px] font-bold text-red-700">
          Some data is only on this computer — press Send Again to send what
          is missing.
        </p>
      ) : compare.extraOnLive ? (
        <p className="mt-1.5 text-[11px] font-bold text-amber-700">
          Live has records this computer does not — Sync Now brings them
          down.
        </p>
      ) : null}
    </div>
  );
}

export default function SyncReport({
  history,
}: {
  history?: SyncHistoryEntry[] | null;
}) {
  const [period, setPeriod] = useState<SyncPeriodPreset>("today");
  const [direction, setDirection] = useState<SyncDirection>("all");
  const [category, setCategory] = useState<string>("");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  // Owner Dec 24, 2026: a clear button in the popup must open
  // the FULL movement report — every recorded run, not only
  // the latest few — with the same filters.
  const [fullOpen, setFullOpen] = useState(false);
  const report = useMemo(() => {
    const range = syncPeriodRange(period, new Date(), {
      from: customFrom,
      to: customTo,
    });
    return filterSyncHistory(history, {
      direction,
      category: category || null,
      from: range.from,
      to: range.to,
    });
  }, [history, period, direction, category, customFrom, customTo]);

  const chip = (active: boolean) =>
    `rounded-full px-2.5 py-1 text-[11px] font-extrabold ring-1 transition ${
      active
        ? "bg-gradient-to-r from-[#7d423c] to-[#9c554d] text-white ring-[#bfa06f]/70"
        : "bg-white text-[#5d3a36] ring-[#ddd3c4] hover:bg-[#f1eadf]"
    }`;

  const downloadCsv = () => {
    const csv = buildSyncMovementCsv(report.rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "data-movement-report.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const body = (limit: number) => (
    <>
      <div className="flex flex-wrap gap-1.5">
        {SYNC_PERIOD_UI.map((p) => (
          <button
            key={p.id}
            type="button"
            className={chip(period === p.id)}
            onClick={() => setPeriod(p.id)}
          >
            {p.label}
          </button>
        ))}
      </div>
      {period === "custom" ? (
        <div className="flex items-center gap-2">
          <input
            type="date"
            aria-label="From date"
            value={customFrom}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="flex-1 rounded-lg border border-[#ddd3c4] bg-white px-2.5 py-1.5 text-[13px] font-semibold outline-none focus:border-[#9c554d]"
          />
          <span className="text-xs font-bold text-[#8a6d1f]">to</span>
          <input
            type="date"
            aria-label="To date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="flex-1 rounded-lg border border-[#ddd3c4] bg-white px-2.5 py-1.5 text-[13px] font-semibold outline-none focus:border-[#9c554d]"
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" className={chip(direction === "all")} onClick={() => setDirection("all")}>
          Both ways
        </button>
        <button type="button" className={chip(direction === "up")} onClick={() => setDirection("up")}>
          Offline → Live
        </button>
        <button type="button" className={chip(direction === "down")} onClick={() => setDirection("down")}>
          Live → Offline
        </button>
        <select
          aria-label="Category filter"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="ml-auto rounded-full border border-[#ddd3c4] bg-white px-2.5 py-1 text-[11px] font-extrabold text-[#5d3a36]"
        >
          <option value="">All categories</option>
          {SYNC_CATEGORY_UI.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2 text-center">
        <div className="rounded-xl bg-white px-2 py-1.5 ring-1 ring-[#ead9b0]">
          <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">
            Offline → Live
          </p>
          <p className="mt-0.5 text-sm font-black text-[#5d3a36]">
            {report.sentTotal.toLocaleString()} records
          </p>
        </div>
        <div className="rounded-xl bg-white px-2 py-1.5 ring-1 ring-[#ead9b0]">
          <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">
            Live → Offline
          </p>
          <p className="mt-0.5 text-sm font-black text-[#5d3a36]">
            {report.receivedTotal.toLocaleString()} records
          </p>
        </div>
      </div>
      {report.rows.length ? (
        <div className="divide-y divide-[#ead9b0]/70 rounded-2xl bg-white ring-1 ring-[#ead9b0]">
          {report.rows.slice(0, limit).map((row, i) => (
            <div key={`${row.at}-${i}`} className="px-3 py-1.5">
              <p className="flex flex-wrap items-center gap-2 text-[13px] font-extrabold text-[#2b2624]">
                {fmtTime(row.at)}
                <span className="rounded-full bg-[#f6f1e9] px-2 py-0.5 text-[11px] font-black text-[#6f5b3e] ring-1 ring-[#bfa06f]/50">
                  {syncModeLabel(row.mode)}
                </span>
                {!row.ok ? (
                  <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-black text-red-700 ring-1 ring-red-200">
                    Needs attention
                  </span>
                ) : null}
                {row.running ? (
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-black text-amber-700 ring-1 ring-amber-200">
                    In progress
                  </span>
                ) : null}
              </p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {Object.entries(row.sent).map(([cat, n]) => (
                  <span
                    key={`s-${cat}`}
                    className="rounded-full bg-[#f6f1e9] px-2 py-0.5 text-[11px] font-bold text-[#5d3a36] ring-1 ring-[#ead9b0]"
                  >
                    ↑ {CATEGORY_LABEL[cat] ?? cat}: {n.toLocaleString()}
                  </span>
                ))}
                {Object.entries(row.received).map(([cat, n]) => (
                  <span
                    key={`r-${cat}`}
                    className="rounded-full bg-[#f6f1e9] px-2 py-0.5 text-[11px] font-bold text-[#5d3a36] ring-1 ring-[#ead9b0]"
                  >
                    ↓ {CATEGORY_LABEL[cat] ?? cat}: {n.toLocaleString()}
                  </span>
                ))}
                {(row.alreadyOnLive ?? 0) > 0 ? (
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-800 ring-1 ring-emerald-200">
                    ✓ {(row.alreadyOnLive ?? 0).toLocaleString()} already on Live — not sent again
                  </span>
                ) : null}
              </div>
              {row.error ? (
                <p className="mt-1 text-xs font-semibold text-red-700">{row.error}</p>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-xl bg-white px-3 py-2 text-[13px] font-semibold text-[#6f5b3e] ring-1 ring-[#ead9b0]">
          No data movement in this period yet. Press Sync Now and
          the movement will appear here.
        </p>
      )}
    </>
  );

  return (
    <div className="space-y-2.5">
      <div>
        <h3 className="text-[13px] font-black text-[#5d3a36]">Data movement report</h3>
        <p className="text-[11px] font-medium text-[#8a6d1f]">
          What moved, when, which way and how much — recorded from
          every real sync run on this computer.
        </p>
        <button
          type="button"
          aria-expanded={fullOpen}
          onClick={() => setFullOpen(true)}
          className="mt-1.5 w-full rounded-xl bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-3 py-2 text-[13px] font-black text-white shadow ring-1 ring-[#bfa06f]/70 transition hover:brightness-110"
        >
          Open full data movement report (Offline ↔ Live)
        </button>
      </div>
      {body(5)}
      {fullOpen ? (
        <div className="fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-black/50 p-3 sm:p-6">
          <style>{`@media print { body * { visibility: hidden !important; } #sync-movement-print, #sync-movement-print * { visibility: visible !important; } #sync-movement-print { position: absolute !important; inset: 0 !important; max-height: none !important; overflow: visible !important; box-shadow: none !important; } .sync-movement-noprint { display: none !important; } }`}</style>
          <div
            id="sync-movement-print"
            className="w-full max-w-6xl space-y-2.5 rounded-2xl bg-[#fdfaf4] p-4 shadow-2xl ring-1 ring-[#bfa06f]/60"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-black text-[#5d3a36]">
                Data Movement Report — Offline ↔ Live
              </h3>
              <div className="sync-movement-noprint ml-auto flex gap-2">
                <button
                  type="button"
                  onClick={downloadCsv}
                  className="rounded-lg bg-white px-3 py-1.5 text-xs font-extrabold text-[#5d3a36] ring-1 ring-[#d8c9a8] transition hover:bg-[#f1eadf]"
                >
                  Download CSV
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="rounded-lg bg-white px-3 py-1.5 text-xs font-extrabold text-[#5d3a36] ring-1 ring-[#d8c9a8] transition hover:bg-[#f1eadf]"
                >
                  Print
                </button>
                <button
                  type="button"
                  onClick={() => setFullOpen(false)}
                  className="rounded-lg bg-gradient-to-r from-[#7d423c] to-[#9c554d] px-3 py-1.5 text-xs font-extrabold text-white ring-1 ring-[#bfa06f]/70 transition hover:brightness-110"
                >
                  Close
                </button>
              </div>
            </div>
            {body(200)}
          </div>
        </div>
      ) : null}
    </div>
  );
}
