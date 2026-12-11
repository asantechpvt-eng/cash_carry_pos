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

import { useCallback, useEffect, useState } from "react";
import { apiGet } from "@/lib/client";
import { formatPaisa } from "@/lib/money";
import { DayClosePopup } from "./EasyDayClose";

interface PendingDay {
  date: string;
  bills: number;
  total_sale_paisa: number;
  cash_sale_paisa: number;
  expenses_paisa: number;
  float_paisa: number;
  cash_expected_paisa: number;
  settleable: boolean;
}

interface PendingData {
  today: string;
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

export function PendingDayCloses({
  branch,
  onSettled,
  title = "Pending Shift Closes",
}: {
  /** Branch id or "all" (page picker value). */
  branch: string;
  onSettled?: () => void;
  /** Banner title — cashier "Pending Shift Closes", owner "Pending Day Closes". */
  title?: string;
}) {
  const [data, setData] = useState<PendingData | null>(null);
  const [settleDate, setSettleDate] = useState<string | null>(null);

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

  if (!data || data.pending_count === 0) return null;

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
      </div>

      <div className="mt-4 flex flex-col gap-2.5">
        {data.pending.map((d) => (
          <div
            key={d.date}
            className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-line bg-panel px-4 py-3"
          >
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
            <div className="ml-auto">
              {d.settleable ? (
                <button
                  type="button"
                  onClick={() => setSettleDate(d.date)}
                  className="inline-flex h-10 items-center rounded-xl bg-emerald-600 px-5 text-sm font-bold text-white shadow-sm transition hover:bg-emerald-700"
                >
                  Settle this shift
                </button>
              ) : (
                <span className="text-xs font-semibold text-muted">
                  Settle the oldest day first
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      {settleDate ? (
        <DayClosePopup
          mode="close"
          counterNo={1}
          branchId={branch}
          date={settleDate}
          onClose={() => {
            setSettleDate(null);
            void load();
            onSettled?.();
          }}
        />
      ) : null}
    </div>
  );
}
