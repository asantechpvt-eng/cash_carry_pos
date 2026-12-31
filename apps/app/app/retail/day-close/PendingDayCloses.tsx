"use client";

// Pending Day Closes / Pending Shift Closes banner (owner Dec 10
// ~14:00: kal day close miss ho gaya — kitne din pending hain, har
// din ka hisaab kya tha, confusion khatam). Shown on Day Close +
// Shift Close whenever a past day with money activity has no
// counted close. Each pending day lists its sale, cash expenses
// and the cash that should be in the drawer; settle oldest first
// with the normal Shift Close popup for that date. No pending days
// = no banner at all. The title is a prop: the cashier screen
// says "Pending Shift Closes", the owner Day Close screen says
// "Pending Day Closes" (owner Dec 11 ~10:11).
//
// Collapse (owner Dec 12 ~05:07: "collapse lgao ta k view thk rhy"):
// with many pending days the list pushes the rest of the page down,
// so the list is collapsed by default once there are more than 3
// pending days. Collapsed, the oldest day stays visible with its
// Settle button, so the oldest-first rule needs no expanding; one
// tap on "Show all N days" expands the full list.

import { useCallback, useEffect, useState } from "react";
import { apiGet, apiPost } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { DayClosePopup } from "./EasyDayClose";
import { pendingSettleScope } from "@/lib/retail-pending-day-close";

interface PendingDay {
  date: string;
  bills: number;
  total_sale_paisa: number;
  cash_sale_paisa: number;
  expenses_paisa: number;
  float_paisa: number;
  cash_expected_paisa: number;
  /** (Owner Dec 31, 2026) The figure the list SHOWS — never
   *  below Rs 0 — plus the plain reason when the raw day
   *  figure had to be floored. */
  cash_expected_display_paisa?: number;
  cash_expected_note?: string | null;
  settleable: boolean;
  /** (Owner Dec 26) The bucket this day's Settle popup must
   *  open for — the counter that actually sold that day, not
   *  the viewer's own till. Null = fall back to the viewer's
   *  till counter (activity-only day with no open session). */
  settle_counter_no?: number | null;
  settle_branch_id?: string | null;
  /** (Owner Dec 29, 2026) The still-open session row the
   *  Settle popup must close, when the target is one. */
  settle_count_id?: string | null;
  /** Selling buckets still unsettled (owner Dec 26). Empty +
   *  no settle counter = activity-only day (Dec 27 fix). */
  unsettled_counters?: { branch_id: string | null; counter_no: number }[];
  /** (Owner Dec 29, 2026) Session rows of this day still OPEN
   *  — a stuck shift on its counter, even when a counted row
   *  sits in the same bucket. */
  stuck_sessions?: { branch_id: string | null; counter_no: number; count_id?: string | null }[];
  /** The buckets the owner's clear popup settles, with each
   *  drawer's own figure. */
  clear_buckets?: {
    counter_no: number;
    branch_id: string | null;
    count_id: string | null;
    expected_paisa: number;
    float_paisa: number;
    total_sale_paisa?: number;
    cash_sale_paisa?: number;
    card_sale_paisa?: number;
  }[];
}

interface PendingData {
  today: string;
  till_counter_no?: number | null;
  pending_count: number;
  pending: PendingDay[];
}

function dateLabel(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function Money({ paisa, strong }: { paisa: number; strong?: boolean }) {
  return (
    <span
      className={`${strong ? "font-bold" : "font-semibold"} ${
        paisa < 0 ? "text-red-500" : "text-ink"
      }`}
    >
      {formatPaisa(paisa)}
    </span>
  );
}

function PendingDayRow({
  d,
  onSettle,
  canClear = false,
  onClearAsk,
}: {
  d: PendingDay;
  onSettle: (d: PendingDay) => void;
  /** Owner only: the ONE simple clear for this day (owner
   *  Dec 29, 2026) — one popup, the counted cash per counter
   *  or a reason, and the stuck rows settle wherever they sit.
   *  It replaces the old separate force-clear button: the
   *  popup itself tries the normal close first and writes
   *  directly only when that is blocked, so the owner needs
   *  exactly one road, not two. */
  canClear?: boolean;
  onClearAsk?: (d: PendingDay) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-line bg-panel px-4 py-3">
      <div className="min-w-[150px]">
        <div className="font-bold text-ink">{dateLabel(d.date)}</div>
        <div className="text-xs font-semibold text-amber-600 dark:text-amber-400">
          Not settled
        </div>
        {(d.stuck_sessions ?? []).length > 0 ? (
          <div className="text-xs font-semibold text-red-500">
            Shift still open on{" "}
            {(d.stuck_sessions ?? [])
              .map((s) => `Counter ${s.counter_no}`)
              .join(", ")}
          </div>
        ) : null}
      </div>
      <div className="text-sm">
        <span className="text-muted">Sale </span>
        <Money paisa={d.total_sale_paisa} />
        <span className="text-muted"> · {d.bills} bills</span>
      </div>
      <div className="text-sm">
        <span className="text-muted">Cash expenses </span>
        <Money paisa={d.expenses_paisa} />
      </div>
      <div className="text-sm">
        <span className="text-muted">Cash you should have </span>
        <Money paisa={d.cash_expected_display_paisa ?? d.cash_expected_paisa} strong />
        {d.cash_expected_note ? (
          <div className="mt-0.5 max-w-[340px] text-xs font-medium text-muted">
            {d.cash_expected_note}
          </div>
        ) : null}
      </div>
      <div className="ml-auto flex flex-col items-end gap-1.5">
        {d.settleable ? (
          <button
            type="button"
            onClick={() => onSettle(d)}
            className="inline-flex h-10 items-center rounded-xl bg-emerald-600 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700"
          >
            Settle this shift
          </button>
        ) : (
          <span className="text-xs font-semibold text-muted">
            Settle the oldest day first
          </span>
        )}
        {canClear ? (
          <button
            type="button"
            onClick={() => onClearAsk?.(d)}
            className="inline-flex h-8 items-center rounded-lg border border-red-400/60 bg-panel px-3 text-xs font-bold text-red-600 shadow-sm transition hover:bg-red-500/10"
          >
            Clear this day (owner)
          </button>
        ) : null}
      </div>
    </div>
  );
}

// More than this many pending days and the list starts collapsed so
// the Day Close view stays tidy.
const COLLAPSE_AFTER = 3;

export function PendingDayCloses({
  branch,
  onSettled,
  title = "Pending Shift Closes",
  canClearAll = false,
}: {
  /** Branch id or "all" (page picker value). */
  branch: string;
  onSettled?: () => void;
  /** Banner title — cashier "Pending Shift Closes", owner "Pending Day Closes". */
  title?: string;
  /** Owner only: show the one-click "Clear all pending days"
   *  button (owner Dec 26, 2026 — testing days clear in one
   *  go). The server enforces the owner role regardless. */
  canClearAll?: boolean;
}) {
  const [data, setData] = useState<PendingData | null>(null);
  // The settle target: the day PLUS the bucket that must be
  // closed (owner Dec 26 — the popup used to open on the
  // viewer's own till counter, showed that empty drawer and
  // settled nothing).
  const [settle, setSettle] = useState<{
    date: string;
    counterNo: number;
    branchId: string;
    countId: string | null;
  } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  // The owner's ONE simple clear (owner Dec 29, 2026): one
  // popup per stuck day — counted cash per counter (prefilled
  // with what each drawer should have) and one optional reason.
  const [clearDay, setClearDay] = useState<PendingDay | null>(null);
  const [clearCounted, setClearCounted] = useState<Record<string, string>>({});
  const [clearReason, setClearReason] = useState("");
  const [clearBusy, setClearBusy] = useState(false);
  const [clearMsg, setClearMsg] = useState<string | null>(null);

  // Default open/closed is decided once, from the first load only, so
  // a reload after settling a day never flips the user's choice.
  const [defaultDecided, setDefaultDecided] = useState(false);

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams({ branch });
      const d = await apiGet<PendingData>(
        `/api/retail/day-close/pending?${q.toString()}`,
      );
      setData(d);
    } catch {
      // Cashier / no permission: the banner simply does not show.
      setData(null);
    }
  }, [branch]);

  useEffect(() => {
    void load();
  }, [load]);

  const clearAll = useCallback(async () => {
    setClearing(true);
    setClearError(null);
    try {
      const q = new URLSearchParams({ branch });
      const res = await apiPost<{
        failures?: { date: string; counter_no: number; error: string }[];
      }>(
        `/api/retail/day-close/pending?${q.toString()}`,
        { clearAll: true },
      );
      setConfirmClear(false);
      await load();
      onSettled?.();
      // Days that could not clear are named with their reason
      // (owner Dec 27, 2026) — a part-failed clear never reads
      // as a silent success.
      if (res?.failures && res.failures.length > 0) {
        setClearError(
          `Could not clear: ${res.failures
            .map((f) => `${f.date} — ${f.error}`)
            .join("  ·  ")}`,
        );
      }
    } catch (err) {
      setClearError(
        err instanceof Error ? err.message : "Could not clear the pending days.",
      );
    } finally {
      setClearing(false);
    }
  }, [branch, load, onSettled]);

  const openClear = useCallback((d: PendingDay) => {
    const prefill: Record<string, string> = {};
    for (const b of d.clear_buckets ?? []) {
      prefill[`${b.branch_id ?? ""}::${b.counter_no}`] =
        Math.max(b.expected_paisa, 0) % 100 === 0
          ? String(Math.max(b.expected_paisa, 0) / 100)
          : (Math.max(b.expected_paisa, 0) / 100).toFixed(2);
    }
    setClearCounted(prefill);
    setClearReason("");
    setClearError(null);
    setClearDay(d);
  }, []);

  const submitClear = useCallback(async () => {
    if (!clearDay) return;
    setClearBusy(true);
    setClearError(null);
    try {
      const q = new URLSearchParams({ branch });
      const counted = (clearDay.clear_buckets ?? []).map((b) => {
        const raw = clearCounted[`${b.branch_id ?? ""}::${b.counter_no}`] ?? "";
        const rupees = Number(raw);
        return {
          counter_no: b.counter_no,
          branch_id: b.branch_id,
          counted_paisa: Number.isFinite(rupees) ? Math.round(rupees * 100) : b.expected_paisa,
        };
      });
      const res = await apiPost<{
        cleared?: boolean;
        error?: string;
        buckets?: { via?: string; reason?: string }[];
      }>(`/api/retail/day-close/pending?${q.toString()}`, {
        clearDay: clearDay.date,
        counted,
        reason: clearReason.trim() || null,
      });
      const label = dateLabel(clearDay.date);
      setClearDay(null);
      await load();
      onSettled?.();
      if (res?.cleared) {
        const forced = (res.buckets ?? []).filter((b) => b.via === "force");
        setClearMsg(
          forced.length > 0
            ? `Cleared ${label} — the normal close was blocked (${forced
                .map((b) => b.reason)
                .filter(Boolean)
                .join(" · ")}), so the day was closed directly at the counted cash.`
            : `Cleared ${label}.`,
        );
      } else {
        setClearError(res?.error ?? `${label} could not be cleared.`);
      }
    } catch (err) {
      setClearError(
        err instanceof Error ? err.message : "Could not clear that day.",
      );
    } finally {
      setClearBusy(false);
    }
  }, [branch, clearDay, clearCounted, clearReason, load, onSettled]);

  useEffect(() => {
    if (data && !defaultDecided) {
      setExpanded(data.pending_count <= COLLAPSE_AFTER);
      setDefaultDecided(true);
    }
  }, [data, defaultDecided]);

  if (!data || data.pending_count === 0) return null;

  // Pending days come oldest first; the oldest day is the only
  // settleable one and stays visible even while collapsed.
  const oldest = data.pending[0];
  const collapsible = data.pending_count > COLLAPSE_AFTER;
  const visible =
    expanded || !collapsible ? data.pending : oldest ? [oldest] : [];

  return (
    <div className="mb-5 rounded-3xl border border-amber-400/50 bg-amber-500/[0.07] p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex h-8 items-center rounded-full bg-amber-500 px-3.5 text-sm font-bold text-white shadow-sm">
          {data.pending_count}{" "}
          {data.pending_count === 1 ? "day" : "days"} pending
        </span>
        <h2 className="text-lg font-bold tracking-tight text-ink">
          {title}
        </h2>
        <span className="text-sm text-muted">
          These days were not closed. Settle the oldest day first, one by one.
        </span>
        {collapsible ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-xl border border-amber-400/60 bg-panel px-3.5 text-sm font-bold text-ink shadow-sm transition hover:bg-amber-500/10"
          >
            {expanded
              ? "Hide days"
              : `Show all ${data.pending_count} days`}
            <span aria-hidden="true">{expanded ? "▴" : "▾"}</span>
          </button>
        ) : null}
        {canClearAll ? (
          confirmClear ? (
            <span className="inline-flex items-center gap-2">
              <button
                type="button"
                disabled={clearing}
                onClick={() => void clearAll()}
                className="inline-flex h-9 items-center rounded-xl bg-red-600 px-3.5 text-sm font-bold text-white shadow-sm transition hover:bg-red-700 disabled:opacity-60"
              >
                {clearing
                  ? "Clearing…"
                  : `Yes, clear all ${data.pending_count} days`}
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => setConfirmClear(false)}
                className="inline-flex h-9 items-center rounded-xl border border-line bg-panel px-3.5 text-sm font-bold text-ink shadow-sm transition hover:bg-amber-500/10 disabled:opacity-60"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex h-9 items-center rounded-xl border border-red-400/60 bg-panel px-3.5 text-sm font-bold text-red-600 shadow-sm transition hover:bg-red-500/10"
            >
              Clear all pending days
            </button>
          )
        ) : null}
      </div>
      {clearError ? (
        <p className="mt-3 rounded-xl border border-red-400/50 bg-red-500/10 px-3.5 py-2.5 text-sm font-semibold text-red-600">
          {clearError}
        </p>
      ) : null}
      {clearMsg ? (
        <p className="mt-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
          {clearMsg}
        </p>
      ) : null}

      <div className="mt-4 flex flex-col gap-2.5">
        {visible.map((d) => (
          <PendingDayRow
            key={d.date}
            d={d}
            canClear={canClearAll}
            onClearAsk={(day) => openClear(day)}
            onSettle={(day) =>
              setSettle({
                date: day.date,
                countId: day.settle_count_id ?? null,
                ...pendingSettleScope({
                  settle_counter_no: day.settle_counter_no,
                  settle_branch_id: day.settle_branch_id,
                  till_counter_no: data.till_counter_no,
                  page_branch: branch,
                  activity_only:
                    day.settle_counter_no == null &&
                    (day.unsettled_counters ?? []).length === 0,
                }),
              })
            }
          />
        ))}
      </div>
      {!expanded && collapsible ? (
        <p className="mt-3 text-xs font-semibold text-muted">
          Oldest day shown above — settle it first, then the next day
          appears.
        </p>
      ) : null}

      {clearDay ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-3xl border border-line bg-panel p-5 shadow-xl">
            <h3 className="text-lg font-bold text-ink">
              Clear {dateLabel(clearDay.date)} — owner
            </h3>
            <p className="mt-1 text-sm text-muted">
              This settles the stuck shift right here — no need to go to
              the counter machine. Check the counted cash for each
              counter, or leave it as shown.
            </p>
            <div className="mt-4 flex flex-col gap-3">
              {(clearDay.clear_buckets ?? []).length > 0 ? (
                (clearDay.clear_buckets ?? []).map((b) => {
                  const key = `${b.branch_id ?? ""}::${b.counter_no}`;
                  return (
                    <div
                      key={key}
                      className="rounded-2xl border border-line px-4 py-3"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-bold text-ink">
                          Counter {b.counter_no}
                          {b.count_id ? (
                            <span className="ml-2 text-xs font-semibold text-red-500">
                              shift still open
                            </span>
                          ) : null}
                        </span>
                        <span className="text-sm text-muted">
                          Cash you should have{" "}
                          <Money paisa={b.expected_paisa} strong />
                        </span>
                      </div>
                      {(b.total_sale_paisa ?? 0) > 0 ? (
                        <p className="mt-1 text-xs font-semibold text-muted">
                          Sale <Money paisa={b.total_sale_paisa ?? 0} /> ·
                          Cash <Money paisa={b.cash_sale_paisa ?? 0} /> ·
                          Card/Bank <Money paisa={b.card_sale_paisa ?? 0} />
                          {(b.card_sale_paisa ?? 0) > 0
                            ? " — card/bank money is not drawer cash, do not count it as cash."
                            : ""}
                        </p>
                      ) : null}
                      <label className="mt-2 flex items-center gap-2 text-sm font-semibold text-ink">
                        Counted cash (Rs)
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={clearCounted[key] ?? ""}
                          onChange={(e) =>
                            setClearCounted((prev) => ({
                              ...prev,
                              [key]: e.target.value,
                            }))
                          }
                          className="h-10 w-36 rounded-xl border border-line bg-panel px-3 text-right font-bold text-ink"
                        />
                      </label>
                    </div>
                  );
                })
              ) : (
                <p className="text-sm text-muted">
                  Cash you should have{" "}
                  <Money paisa={clearDay.cash_expected_display_paisa ?? clearDay.cash_expected_paisa} strong /> — this
                  day is cleared at that figure.
                </p>
              )}
              <label className="flex flex-col gap-1 text-sm font-semibold text-ink">
                Reason (optional)
                <input
                  type="text"
                  value={clearReason}
                  onChange={(e) => setClearReason(e.target.value)}
                  placeholder="Why is this day being cleared?"
                  className="h-10 rounded-xl border border-line bg-panel px-3 font-normal text-ink"
                />
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={clearBusy}
                onClick={() => setClearDay(null)}
                className="inline-flex h-10 items-center rounded-xl border border-line bg-panel px-4 text-sm font-bold text-ink shadow-sm transition hover:bg-amber-500/10 disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearBusy}
                onClick={() => void submitClear()}
                className="inline-flex h-10 items-center rounded-xl bg-red-600 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-red-700 disabled:opacity-60"
              >
                {clearBusy ? "Clearing…" : "Clear this day"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {settle ? (
        <DayClosePopup
          mode="close"
          counterNo={settle.counterNo}
          manageCounter
          branchId={settle.branchId}
          countId={settle.countId}
          date={settle.date}
          onClose={() => {
            setSettle(null);
            void load();
            onSettled?.();
          }}
        />
      ) : null}
    </div>
  );
}
