// Reports URL period params (audit fix, Oct 2026 — §06 I-5).
//
// The Reports page used to ignore ?from=/?to= entirely — it always
// opened on blank dates (the current trading day), so a shared or
// bookmarked report link silently lost its period. These pure
// helpers parse the two params into the page's initial filter
// state: each value is honoured only when it is a REAL calendar
// date in YYYY-MM-DD form (the shape the page's date inputs use);
// anything else falls back to "" — the page's existing default —
// for that field only, and the picker stays fully editable after.

export interface ReportPeriod {
  from: string;
  to: string;
}

const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

/** A real YYYY-MM-DD calendar date, or "" when the value is
 *  missing, misshapen, or not a real date (2019-02-30 & friends). */
export function validReportDate(value: string | null | undefined): string {
  if (typeof value !== "string" || !DATE_SHAPE.test(value)) return "";
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return "";
  }
  return value;
}

/** The initial { from, to } for the Reports page from a query
 *  string ("?from=…&to=…", with or without the leading "?") or a
 *  URLSearchParams. Each side validates independently. */
export function initialReportPeriod(
  search: string | URLSearchParams,
): ReportPeriod {
  const params =
    typeof search === "string"
      ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
      : search;
  return {
    from: validReportDate(params.get("from")),
    to: validReportDate(params.get("to")),
  };
}
