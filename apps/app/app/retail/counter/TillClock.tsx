"use client";

// Retail till live clock (owner Dec 22, 2026): date + time in
// the till header, updating every second. ONE shared component
// for both till views — Classic renders it at the right end of
// the Bill header strip's Customer/Member row, Cards renders it
// as the toolbar date chip — so owner and counter accounts see
// the same clock in either view. Karachi time, plain format
// ("Tue 22 Dec 2026, 6:18:05 PM"); see lib/retail-till-clock.ts.
import { useEffect, useState } from "react";
import { formatTillClock } from "@/lib/retail-till-clock";

export default function TillClock({ className = "" }: { className?: string }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 1000);
    // A hidden tab's interval is throttled; refresh at once when
    // the till comes back to the front so the clock is never
    // stale on return.
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return (
    <time
      // tnum: tabular figures, so the seconds tick without the
      // text width jittering. whitespace-nowrap + shrink-0: the
      // clock never wraps or squeezes the header at 1366.
      className={`tnum shrink-0 whitespace-nowrap font-bold text-ink ${className}`}
      dateTime={now.toISOString()}
      title="Current date and time"
      suppressHydrationWarning
    >
      {formatTillClock(now)}
    </time>
  );
}
