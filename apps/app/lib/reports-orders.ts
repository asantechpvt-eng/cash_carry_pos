// Pure helpers for the per-order report (Reports → Orders) — kept
// dependency-free (like lib/payroll-math.ts) so the unit runner can
// import them without the DB/Next module graph. lib/reports.ts holds
// the read model and composes these with parseReportFilters.

export interface OrdersReportPage {
  page: number;
  pageSize: number;
}

export const ORDERS_REPORT_DEFAULT_PAGE_SIZE = 100;
export const ORDERS_REPORT_MAX_PAGE_SIZE = 200;
/** The CSV export carries the full filtered scope, capped for safety. */
export const ORDERS_REPORT_EXPORT_LIMIT = 5000;

/** Parse + clamp the Orders report's pagination params. Bad values
 *  fall back to the defaults rather than erroring: a hand-typed page
 *  number must never break the report. */
export function parseOrdersPageParams(q: URLSearchParams): OrdersReportPage {
  const pageRaw = Number(q.get("page") ?? 1);
  const sizeRaw = Number(q.get("pageSize") ?? ORDERS_REPORT_DEFAULT_PAGE_SIZE);
  const page = Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
  const pageSize =
    Number.isInteger(sizeRaw) && sizeRaw >= 1
      ? Math.min(sizeRaw, ORDERS_REPORT_MAX_PAGE_SIZE)
      : ORDERS_REPORT_DEFAULT_PAGE_SIZE;
  return { page, pageSize };
}

/** SQL OFFSET for a parsed page (page 1 → 0). */
export function ordersPageOffset(p: OrdersReportPage): number {
  return (p.page - 1) * p.pageSize;
}
