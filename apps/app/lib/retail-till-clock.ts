// Retail till live clock (owner Dec 22, 2026): the till header
// shows the current date and time, updating every second, in
// both Classic and Cards. Plain format, e.g.
// "Tue 22 Dec 2026, 6:18:05 PM".
//
// Always Asia/Karachi (the shop's timezone), never the device
// timezone or UTC: a counter PC with a wrong timezone setting
// must still show the shop's date and time, matching the
// Karachi business day the rest of the till uses
// (todayInKarachi in lib/retail-sale.ts).

const tillClockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Karachi",
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

/** Format one instant for the till header clock, in Karachi
 *  time: "Tue 22 Dec 2026, 6:18:05 PM". */
export function formatTillClock(now: Date): string {
  const parts = Object.fromEntries(
    tillClockFormat
      .formatToParts(now)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, p.value]),
  );
  // en-GB gives the day period as "am"/"pm"; the header reads
  // clearer in capitals.
  const dayPeriod = (parts.dayPeriod ?? "").toUpperCase();
  return `${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}:${parts.second} ${dayPeriod}`;
}
