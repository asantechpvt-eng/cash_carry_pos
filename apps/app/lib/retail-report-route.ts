// Shared gates + date-range parsing for the retail Reports A-suite
// API routes (Candela C6). The A-reports are owner/supervisor only,
// gated on retail_counter (035 business-type gate first) and the
// "reports" module — the same gates as the consolidated report.
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireFeature,
  requireRole,
  sessionRole,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { fetchActorBranchLock } from "@/lib/branch-stock";
import { reportBranchDecision } from "@/lib/retail-report-branch";

export { reportBranchDecision } from "@/lib/retail-report-branch";

const REPORT_ROLES = ["owner", "supervisor"] as const;

export async function requireReportAccess(session: SessionClaims, reportId?: string) {
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, reportId ? `report:${reportId}` : "reports_view");
  if (permDenied) return permDenied;
  return null;
}

/** Resolve the report branch for one request (DB lock read). */
export async function resolveReportBranch(
  session: SessionClaims,
  requestedRaw: string | null | undefined,
): Promise<{ branchId: string | null } | { denied: Response }> {
  const role = await sessionRole(session);
  const lock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, role),
  );
  const decision = reportBranchDecision(lock, requestedRaw);
  if ("error" in decision) {
    return {
      denied:
        decision.status === 400
          ? badRequest(decision.error)
          : forbidden(decision.error),
    };
  }
  return { branchId: decision.branchId };
}

export function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_REPORT_RANGE_DAYS = 366;

export function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Parse ?from&to from a report request. Defaults to the current
 * calendar month in Karachi (the shop's timezone — a Karachi
 * evening is already tomorrow in UTC, so a UTC default would drop
 * same-day sales). Returns an error string for an invalid range.
 */
export function parseReportRange(
  params: URLSearchParams,
): { from: string; to: string } | { error: string } {
  // (231) Report ranges are shift dates; default = this shift month.
  const today = currentShiftDate();
  const from = params.get("from") ?? `${today.slice(0, 8)}01`;
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !isRealDate(from)) {
    return { error: "from must be a valid date in YYYY-MM-DD format" };
  }
  if (!DATE_RE.test(to) || !isRealDate(to)) {
    return { error: "to must be a valid date in YYYY-MM-DD format" };
  }
  if (from > to) return { error: "from must be on or before to" };
  const rangeDays =
    Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
    ) + 1;
  if (rangeDays > MAX_REPORT_RANGE_DAYS) {
    return { error: `Date range must be ${MAX_REPORT_RANGE_DAYS} days or less` };
  }
  return { from, to };
}

/** Parse a single ?asOf date (default: Karachi today). */
export function parseAsOfDate(
  params: URLSearchParams,
): { asOf: string } | { error: string } {
  const asOf = params.get("asOf") ?? todayInTenantTz();
  if (!DATE_RE.test(asOf) || !isRealDate(asOf)) {
    return { error: "asOf must be a valid date in YYYY-MM-DD format" };
  }
  return { asOf };
}

/** The shop's display name for formal report headers (A-01/A-02/
 *  A-05) — the tenant name, the same source the Z slip uses. */
export async function fetchTenantName(
  client: { query: (text: string, values: unknown[]) => Promise<{ rows: { name: string | null }[] }> },
  tenantId: string,
): Promise<string | null> {
  const res = await client.query("SELECT name FROM tenants WHERE id = $1", [tenantId]);
  return res.rows[0]?.name ?? null;
}
