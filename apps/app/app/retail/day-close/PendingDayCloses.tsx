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
  canForce = false,
  forceState = "idle",
  onForceAsk,
  onForceConfirm,
  onForceCancel,
}: {
  d: PendingDay;
  onSettle: (d: PendingDay) => void;
  /** Owner only: the special force clear for this one day
   *  (owner Dec 28, 2026) — the road that always works when
   *  the normal close is blocked for a technical reason. */
  canForce?: boolean;
  forceState?: "idle" | "confirm" | "busy";
  onForceAsk?: (d: PendingDay) => void;
  onForceConfirm?: (d: PendingDay) => void;
  onForceCancel?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-line bg-panel px-4 py-3">
      <div className="min-w-[150px]">
        <div className="font-bold text-ink">{dateLabel(d.date)}</div>
        <div className="text-xs font-semibold text-amber-600 dark:text-amber-400">
          Not settled
        </div>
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
        <Money paisa={d.cash_expected_paisa} strong />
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
        {canForce ? (
          forceState === "confirm" ? (
            <span className="inline-flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onForceConfirm?.(d)}
                className="inline-flex h-7 items-center rounded-lg bg-red-600 px-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-red-700"
              >
                Yes, force clear this day
              </button>
              <button
                type="button"
                onClick={() => onForceCancel?.()}
                className="inline-flex h-7 items-center rounded-lg border border-line bg-panel px-2.5 text-xs font-bold text-ink shadow-sm transition hover:bg-amber-500/10"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={forceState === "busy"}
              onClick={() => onForceAsk?.(d)}
              className="inline-flex h-7 items-center rounded-lg border border-red-400/60 bg-panel px-2.5 text-xs font-bold text-red-600 shadow-sm transition hover:bg-red-500/10 disabled:opacity-60"
            >
              {forceState === "busy" ? "Clearing…" : "Force clear (owner)"}
            </button>
          )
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
  // Owner force clear for ONE day (owner Dec 28, 2026): the
  // special road when a day is stuck for a technical reason.
  const [forceConfirmDate, setForceConfirmDate] = useState<string | null>(null);
  const [forceBusyDate, setForceBusyDate] = useState<string | null>(null);
  const [forceMsg, setForceMsg] = useState<string | null>(null);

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

  const forceClear = useCallback(
    async (d: PendingDay) => {
      setForceBusyDate(d.date);
      setForceConfirmDate(null);
      setForceMsg(null);
      setClearError(null);
      try {
        const q = new URLSearchParams({ branch });
        const res = await apiPost<{
          cleared?: boolean;
          error?: string;
          buckets?: { via?: string; reason?: string }[];
        }>(`/api/retail/day-close/pending?${q.toString()}`, {
          forceClearDate: d.date,
        });
        await load();
        onSettled?.();
        if (res?.cleared) {
          const forced = (res.buckets ?? []).filter((b) => b.via === "force");
          if (forced.length > 0) {
            setForceMsg(
              `Force cleared ${dateLabel(d.date)} — the normal close was blocked (${forced
                .map((b) => b.reason)
                .filter(Boolean)
                .join(" · ")}) so the day was closed directly at the cash it should have.`,
            );
          } else {
            setForceMsg(`Cleared ${dateLabel(d.date)}.`);
          }
        } else {
          setClearError(
            res?.error ?? `${dateLabel(d.date)} could not be cleared.`,
          );
        }
      } catch (err) {
        setClearError(
          err instanceof Error ? err.message : "Could not clear that day.",
        );
      } finally {
        setForceBusyDate(null);
      }
    },
    [branch, load, onSettled],
  );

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
      {forceMsg ? (
        <p className="mt-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
          {forceMsg}
        </p>
      ) : null}

      <div className="mt-4 flex flex-col gap-2.5">
        {visible.map((d) => (
          <PendingDayRow
            key={d.date}
            d={d}
            canForce={canClearAll}
            forceState={
              forceBusyDate === d.date
                ? "busy"
                : forceConfirmDate === d.date
                  ? "confirm"
                  : "idle"
            }
            onForceAsk={(day) => setForceConfirmDate(day.date)}
            onForceConfirm={(day) => void forceClear(day)}
            onForceCancel={() => setForceConfirmDate(null)}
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
