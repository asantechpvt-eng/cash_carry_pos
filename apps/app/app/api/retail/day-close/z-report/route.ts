import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { fetchZReport } from "@/lib/retail-z-report-store";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { currentShiftDate } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { pickTillCounterNo } from "@/lib/retail-device-counter";

// GET /api/retail/day-close/z-report?date=YYYY-MM-DD&branch=<id|all>&counter=<n>
// — the printed Z slip (165, Phase 2): the day-close summary plus
// the cash chain per counter (float, cash sales, safe drops,
// expected, counted, variance, bank deposit, cash retained). The
// screen already exists on the day-close page; this is the
// dedicated printable slip the screen was missing. Roles + scope
// mirror GET /api/retail/day-close exactly: owner/supervisor all;
// cashier only bakery / department_store, own branch + own sales.

const ROLES = ["owner", "supervisor"] as const;
const CHAIN_ROLES = ["owner", "supervisor", "cashier"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;


export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "day_close");
  if (moduleDenied) return moduleDenied;

  const params = new URL(req.url).searchParams;
  const dateParam = params.get("date");
  if (dateParam !== null && !DATE_RE.test(dateParam)) {
    return badRequest("date must be in YYYY-MM-DD format");
  }
  const date = dateParam ?? (await withTenant(session.tenantId, async (client) => currentShiftDate(new Date(), await fetchShiftSettings(client))));
  const branchParam = params.get("branch");
  const counterParam = params.get("counter");
  if (counterParam !== null && !/^\d+$/.test(counterParam)) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const requestedCounterNo = counterParam === null ? null : Number(counterParam);
  if (requestedCounterNo !== null && (requestedCounterNo < 1 || requestedCounterNo > 99)) {
    return badRequest("Counter number must be a whole number between 1 and 99 — Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99.");
  }
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;

  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  const isChain = meta.businessType === "bakery" || meta.businessType === "department_store";
  const denied = await requireRole(session, isChain ? [...CHAIN_ROLES] : [...ROLES]);
  if (denied) {
    // Hub Z Reports tick holder (counter/accountant) may read it
    // too — the tick is the owner's explicit grant (Dec 21 audit).
    const tickDenied = await requirePermission(session, "report:z-reports");
    if (tickDenied) return denied;
  }
  const permDenied = await requireAnyPermission(session, ["day_close", "report:z-reports"]);
  if (permDenied) return permDenied;
  if (requestedBranchId !== null && !meta.branches.some((b) => b.id === requestedBranchId)) {
    return badRequest("Unknown branch");
  }

  const role = await sessionRole(session);
  const identity = await withTenant(session.tenantId, (client) =>
    ensureTillCounterNo(client, session.tenantId, session.userId),
  );
  // (Mix audit Dec 17, B5) Raw ?counter= opened any till's Z
  // slip. Cashier: own till only (identity wins). Owner /
  // supervisor: another counter only with explicit manage=1.
  const isCashier = (role ?? "").toLowerCase() === "cashier" || (role ?? "").toLowerCase() === "counter";
  const effectiveCounterNo =
    requestedCounterNo === null
      ? isCashier
        ? identity
        : null
      : pickTillCounterNo({
          identityCounterNo: identity,
          requestedCounterNo,
          role,
          manageCounter: params.get("manage") === "1",
        });
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: effectiveCounterNo,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;

  const report = await withTenant(session.tenantId, (client) =>
    fetchZReport(client, session.tenantId, date, {
      branchId: scope.branchId,
      counterNo: scope.counterNo,
      cashierUserId: scope.cashierUserId,
    }),
  );
  return NextResponse.json(report);
}
