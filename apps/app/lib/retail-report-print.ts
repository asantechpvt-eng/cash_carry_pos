// Retail report printing (Dec 3, 2026 — owner: "hr reports ka
// print nikal skyn") — pure helpers for the ONE shared report
// print mechanism (ReportPrintShell in
// app/retail/components/ReportSections.tsx + the .report-print-area
// rules in app/globals.css).
//
// The print header's period line is read from the report section's
// OWN date/month inputs at print time (beforeprint), so every
// report prints the exact range on screen without each of the 30
// sections wiring its own header. These helpers turn those raw
// input values into the printed words; they never invent a range —
// a section with no date input prints no period line.

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const MONTHS_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * "2026-12-03" -> "3 Dec 2026". Parsed from the string parts (not
 * via Date) so the printed day can never shift with the browser's
 * timezone. Returns null for anything that is not a real calendar
 * date in YYYY-MM-DD form.
 */
export function formatReportPrintDate(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Reject impossible dates (31 Feb) via a UTC round-trip.
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** "2026-12" -> "December 2026"; null when not a real month. */
export function formatReportPrintMonth(value: string): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return `${MONTHS_FULL[month - 1]} ${m[1]}`;
}

export interface ReportPrintInputs {
  /** Values of the section's input[type=date] fields, in DOM order. */
  dates: string[];
  /** Value of the section's input[type=month] field, if it has one. */
  month: string | null;
}

/**
 * The period line for the print header:
 * - a month input wins ("December 2026") — the tax report's period;
 * - two or more dates -> "From 1 Dec 2026 to 31 Dec 2026" (first
 *   and last valid date, in the order the section shows them);
 * - exactly one date -> "As of 3 Dec 2026";
 * - no usable input -> null (the header prints no period line).
 */
export function reportPrintPeriod(inputs: ReportPrintInputs): string | null {
  if (inputs.month) {
    const month = formatReportPrintMonth(inputs.month);
    if (month) return month;
  }
  const valid = inputs.dates
    .map((d) => formatReportPrintDate(d))
    .filter((d): d is string => d !== null);
  if (valid.length >= 2) return `From ${valid[0]} to ${valid[valid.length - 1]}`;
  if (valid.length === 1) return `As of ${valid[0]}`;
  return null;
}

/**
 * "Printed 3 Dec 2026, 4:12 pm" — the generated-at line, in the
 * reader's own clock (the browser's local time, Karachi for the
 * shop). Built from local getters so it matches the wall clock
 * the cashier sees.
 */
export function reportPrintGeneratedAt(now: Date): string {
  const day = now.getDate();
  const month = MONTHS[now.getMonth()];
  const year = now.getFullYear();
  const hours24 = now.getHours();
  const minutes = String(now.getMinutes()).padStart(2, "0");
  const suffix = hours24 < 12 ? "am" : "pm";
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return `Printed ${day} ${month} ${year}, ${hours12}:${minutes} ${suffix}`;
}
