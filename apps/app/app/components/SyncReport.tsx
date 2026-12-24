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
  sentSoFar?: number;
  receivedSoFar?: number;
  ok?: boolean;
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
      className={`rounded-2xl px-4 py-3.5 ring-1 ${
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
        <p className={`text-base font-black ${isUp ? "text-emerald-900" : checking ? "text-[#5d3a36]" : "text-red-900"}`}>
          {isUp ? "Connected" : checking ? "Checking connection…" : "Not connected"}
        </p>
        {serverUrl ? (
          <span className="ml-auto truncate text-sm font-extrabold text-[#5d3a36]">
            {serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}
          </span>
        ) : null}
      </div>
      <p className="mt-1.5 text-[13px] font-semibold leading-relaxed text-[#6f5b3e]">
        {isUp
          ? `Connection is live${lastSyncAt ? ` — last sync ${fmtTime(lastSyncAt)}` : ""}. Changes move both ways within seconds while Auto Sync is on.`
          : checking
            ? "Checking the real connection with the sync server…"
            : disconnectReason ||
              (configured
                ? "The sync server is not reachable right now. Check the internet connection."
                : "This main computer is not signed in to the sync server yet.")}
      </p>
      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          disabled={testing}
          className="rounded-xl bg-white px-3.5 py-2 text-sm font-extrabold text-[#5d3a36] ring-1 ring-[#d8c9a8] transition hover:bg-[#f1eadf] disabled:opacity-50"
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
          {testing ? "Testing…" : "Test Connection"}
        </button>
        {result ? (
          <p className={`text-[13px] font-bold ${result.ok ? "text-emerald-800" : "text-red-800"}`}>
            {result.message}
            {typeof result.ms === "number" ? ` (${result.ms} ms)` : ""}
          </p>
        ) : null}
      </div>
      <p className="mt-2.5 text-xs font-semibold text-[#8a6d1f]">
        Sync connects only from the main computer — counters never
        connect to the sync server themselves; they work through
        the main computer.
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
  if (!running && progress?.phase !== "done") return null;
  const queued = Math.max(0, progress?.queuedTotal ?? pending ?? 0);
  const sent = Math.max(0, progress?.sentSoFar ?? 0);
  const received = Math.max(0, progress?.receivedSoFar ?? 0);
  const phase = progress?.phase ?? "sending";
  const pct =
    phase === "sending" && queued > 0
      ? Math.min(100, Math.round((sent / queued) * 100))
      : phase === "done"
        ? 100
        : null;
  return (
    <div className="rounded-2xl bg-white px-4 py-3 ring-1 ring-[#ead9b0]">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm font-black text-[#5d3a36]">
          {phase === "done"
            ? "Sync finished"
            : phase === "receiving"
              ? "Receiving from Live…"
              : "Sending to Live…"}
        </p>
        <p className="text-xs font-bold text-[#8a6d1f]">
          {phase === "sending" && queued > 0
            ? `Sent ${sent.toLocaleString()} of ${queued.toLocaleString()}`
            : phase === "receiving"
              ? `Received ${received.toLocaleString()} so far`
              : ""}
        </p>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-[#eee4cd]">
        {pct === null ? (
          <div className="h-full w-1/3 animate-pulse rounded-full bg-gradient-to-r from-[#7d423c] to-[#9c554d]" />
        ) : (
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#7d423c] to-[#9c554d] transition-all duration-500"
            style={{ width: `${pct}%` }}
          />
        )}
      </div>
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
    `rounded-full px-3 py-1.5 text-xs font-extrabold ring-1 transition ${
      active
        ? "bg-gradient-to-r from-[#7d423c] to-[#9c554d] text-white ring-[#bfa06f]/70"
        : "bg-white text-[#5d3a36] ring-[#ddd3c4] hover:bg-[#f1eadf]"
    }`;

  return (
    <div className="space-y-2.5">
      <div>
        <h3 className="text-sm font-black text-[#5d3a36]">Data movement report</h3>
        <p className="text-xs font-medium text-[#8a6d1f]">
          What moved, when, which way and how much — recorded from
          every real sync run on this computer.
        </p>
      </div>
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
            className="flex-1 rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-sm font-semibold outline-none focus:border-[#9c554d]"
          />
          <span className="text-xs font-bold text-[#8a6d1f]">to</span>
          <input
            type="date"
            aria-label="To date"
            value={customTo}
            onChange={(e) => setCustomTo(e.target.value)}
            className="flex-1 rounded-xl border border-[#ddd3c4] bg-white px-3 py-2 text-sm font-semibold outline-none focus:border-[#9c554d]"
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
          className="ml-auto rounded-full border border-[#ddd3c4] bg-white px-3 py-1.5 text-xs font-extrabold text-[#5d3a36]"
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
        <div className="rounded-2xl bg-white px-2 py-2.5 ring-1 ring-[#ead9b0]">
          <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">
            Offline → Live
          </p>
          <p className="mt-0.5 text-base font-black text-[#5d3a36]">
            {report.sentTotal.toLocaleString()} records
          </p>
        </div>
        <div className="rounded-2xl bg-white px-2 py-2.5 ring-1 ring-[#ead9b0]">
          <p className="text-[11px] font-bold uppercase tracking-wide text-[#8a6d1f]">
            Live → Offline
          </p>
          <p className="mt-0.5 text-base font-black text-[#5d3a36]">
            {report.receivedTotal.toLocaleString()} records
          </p>
        </div>
      </div>
      {report.rows.length ? (
        <div className="divide-y divide-[#ead9b0]/70 rounded-2xl bg-white ring-1 ring-[#ead9b0]">
          {report.rows.slice(0, 25).map((row, i) => (
            <div key={`${row.at}-${i}`} className="px-3.5 py-2.5">
              <p className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-[#2b2624]">
                {fmtTime(row.at)}
                <span className="rounded-full bg-[#f6f1e9] px-2 py-0.5 text-[11px] font-black text-[#6f5b3e] ring-1 ring-[#bfa06f]/50">
                  {syncModeLabel(row.mode)}
                </span>
                {!row.ok ? (
                  <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-black text-red-700 ring-1 ring-red-200">
                    Needs attention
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
              </div>
              {row.error ? (
                <p className="mt-1 text-xs font-semibold text-red-700">{row.error}</p>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="rounded-2xl bg-white px-4 py-3 text-sm font-semibold text-[#6f5b3e] ring-1 ring-[#ead9b0]">
          No data movement in this period yet. Press Sync Now and
          the movement will appear here.
        </p>
      )}
    </div>
  );
}
