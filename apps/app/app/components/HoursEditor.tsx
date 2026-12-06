// HoursEditor (166, Phase 3 People/Shop) — the seven-day opening
// hours editor, shared by the Branches page (department store) and
// the Retail Settings store-hours card (bakery, single shop).
// One row per day: a Closed checkbox, or opening + closing time
// inputs. Plain words, no arithmetic: the owner types two times per
// day and ticks Closed for the days the shop stays shut.
"use client";

import { WEEKDAYS, type WeekdayHours, type WeekdayKey } from "@/lib/branch-hours";

export default function HoursEditor({
  hours,
  onChange,
}: {
  hours: WeekdayHours;
  onChange: (next: WeekdayHours) => void;
}) {
  function setDay(key: WeekdayKey, day: [string, string] | null) {
    onChange({ ...hours, [key]: day });
  }
  return (
    <div className="space-y-2">
      {WEEKDAYS.map(({ key, label }) => {
        const day = hours[key] ?? null;
        const closed = day === null;
        return (
          <div key={key} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-24 shrink-0 font-medium text-ink2">{label}</span>
            <label className="flex items-center gap-1.5 text-muted">
              <input
                type="checkbox"
                checked={closed}
                onChange={(e) =>
                  setDay(key, e.target.checked ? null : ["09:00", "23:00"])
                }
              />
              Closed
            </label>
            {!closed && (
              <>
                <label className="flex items-center gap-1.5 text-muted">
                  Opens
                  <input
                    type="time"
                    className="rounded-lg border border-line bg-inset px-2 py-1.5 text-sm text-ink"
                    value={day[0]}
                    onChange={(e) => setDay(key, [e.target.value || "09:00", day[1]])}
                  />
                </label>
                <label className="flex items-center gap-1.5 text-muted">
                  Closes
                  <input
                    type="time"
                    className="rounded-lg border border-line bg-inset px-2 py-1.5 text-sm text-ink"
                    value={day[1]}
                    onChange={(e) => setDay(key, [day[0], e.target.value || "23:00"])}
                  />
                </label>
              </>
            )}
          </div>
        );
      })}
      <p className="text-xs text-muted">
        Times are 24-hour. Closing must be after opening on the same day — the shop closes before midnight.
      </p>
    </div>
  );
}
