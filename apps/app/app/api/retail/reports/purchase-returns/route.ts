import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchPurchaseReturnReport } from "@/lib/retail-purchase-return-report-store";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { currentShiftDate } from "@/lib/retail-shift-time";

// GET /api/retail/reports/purchase-returns — the Purchase Return
// Report (owner Dec 13, 2026: "iski report kaha h ? or iski
// report ka shorcut link ku ni h idr"). Every RTV in the period
// with its status — draft, sent and cancelled kept apart in the
// totals, only sent claim has moved stock/payable. Defaults to
// the current shift month; ?all_time=1 drops the date bounds.
// ?supplier_id, ?status=draft|sent|cancelled, ?q, ?branch and
// ?page (100/page) narrow it. Owner/supervisor only, same gates
// as the purchases report.
const ROLES = ["owner", "supervisor", "cashier", "accountant"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "report:purchase-returns");
  if (permDenied) return permDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const allTime = params.get("all_time") === "1";
  const today = currentShiftDate();
  const from = allTime ? null : (params.get("from") ?? today.slice(0, 8) + "01");
  const to = allTime ? null : (params.get("to") ?? today);
  if (from !== null && (!DATE_RE.test(from) || !isRealDate(from))) {
    return badRequest("from must be a valid date in YYYY-MM-DD format");
  }
  if (to !== null && (!DATE_RE.test(to) || !isRealDate(to))) {
    return badRequest("to must be a valid date in YYYY-MM-DD format");
  }
  if (from !== null && to !== null && from > to) {
    return badRequest("from must be on or before to");
  }

  const supplierId = params.get("supplier_id");
  if (supplierId !== null && !/^[0-9a-f-]{36}$/i.test(supplierId)) {
    return badRequest("supplier_id must be a valid id");
  }
  const status = params.get("status") ?? "all";
  if (!["all", "draft", "sent", "cancelled"].includes(status)) {
    return badRequest("status must be one of: all, draft, sent, cancelled");
  }
  const q = (params.get("q") ?? "").trim();
  if (q.length > 120) return badRequest("q is too long");
  const pageRaw = params.get("page") ?? "1";
  const page = Number(pageRaw);
  if (!Number.isInteger(page) || page < 1 || page > 100000) {
    return badRequest("page must be a positive whole number");
  }

  const parsedBranch = parseRetailBranchParam(params.get("branch"));
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
  ) {
    return badRequest("Unknown branch");
  }
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: params.get("branch") === "all",
  });
  if ("error" in scoped) {
    return NextResponse.json({ error: scoped.error }, { status: 403 });
  }
  const branchId = effectiveListBranchId({
    businessType: meta.businessType,
    scope: scoped.scope,
  });

  const report = await withTenant(session.tenantId, (client) =>
    fetchPurchaseReturnReport(client, {
      from,
      to,
      supplierId,
      status,
      q,
      branchId,
      mainBranchId: meta.mainBranchId,
      page,
      pageSize: 100,
    }),
  );

  return NextResponse.json({
    from,
    to,
    ...report,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}
