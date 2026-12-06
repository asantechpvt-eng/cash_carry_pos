// Karachi calendar dates — pure helpers (DoE Train B, Nov 2026).
// The shop runs on Asia/Karachi: a Karachi evening is already
// tomorrow in UTC, so any "today" or "this month" default built
// from toISOString() drops same-day sales made after midnight PKT.
// Every month-range default in the retail suite goes through here,
// so the Reports sections, the older Sales/Consolidated/Expenses
// sections and the Sales page can never disagree about the month.
// No DB, no server imports.
export function karachiDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** First day of the Karachi month through Karachi today. */
export function karachiMonthRange(now: Date = new Date()): {
  from: string;
  to: string;
} {
  const to = karachiDateString(now);
  return { from: `${to.slice(0, 8)}01`, to };
}
