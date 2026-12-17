import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchCashierExceptions } from "@/lib/retail-exceptions-store";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { resolveReportBranch } from "@/lib/retail-report-route";

// GET /api/retail/reports/exceptions?from=YYYY-MM-DD&to=YYYY-MM-DD&cashier=<id>
// — the cashier exception report (165, Phase 2): per cashier per
// day, voids (count + amount), discounts given (count + amount) and
// supervisor overrides (PIN voids, count + amount). Owner and
// supervisor only — a cashier must never see another cashier's
// voids. Range defaults to today; at most 93 days per request.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 93;


export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "report:cashier-exceptions");
  if (permDenied) return permDenied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;

  const params = new URL(req.url).searchParams;
  const to = params.get("to") ?? currentShiftDate();
  const from = params.get("from") ?? to;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return badRequest("from and to must be in YYYY-MM-DD format");
  }
  const fromMs = new Date(`${from}T00:00:00Z`).getTime();
  const toMs = new Date(`${to}T00:00:00Z`).getTime();
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || fromMs > toMs) {
    return badRequest("from must be a valid date on or before to");
  }
  if ((toMs - fromMs) / 86_400_000 > MAX_RANGE_DAYS) {
    return badRequest(`The exception report covers at most ${MAX_RANGE_DAYS} days at a time`);
  }
  const cashierParam = params.get("cashier");
  const cashierId =
    cashierParam === null || cashierParam === "" || cashierParam === "all" ? null : cashierParam;
  if (cashierId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cashierId)) {
    return badRequest("cashier must be a valid id");
  }

  const rows = await withTenant(session.tenantId, (client) =>
    fetchCashierExceptions(client, from, to, cashierId, branch.branchId),
  );
  return NextResponse.json({ from, to, rows });
}
