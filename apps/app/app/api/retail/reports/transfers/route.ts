// Branch transfers report — GET /api/retail/reports/transfers
// (Dec 8, 2026, owner order: Branch 1 → Branch 2 transfer record
// with a report in Reports AND in Stock, category-wise). Item-level
// rows from fetchTransferReport so the screen, the Stock tab and the
// export can never disagree. Date is OPTIONAL: no from/to = all
// time. Branch: the requested branch is honoured here — a
// transfer genuinely belongs to its two branches through its
// locations, so the report must be able to show Branch 1 only /
// Branch 2 only. (Retail became branch-scoped Dec 8, 2026 with
// the branch-switcher, so this now agrees with the transfers
// list route exactly; the cashier refusal still comes from
// resolveReportScope.)
import { NextResponse, type NextRequest } from "next/server";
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
import { requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  fetchTransferReport,
  type TransferReportRow,
} from "@/lib/retail-transfer-store";
import { summarizeTransferRows } from "@/lib/retail-transfer";

export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = ["draft", "in_transit", "received", "cancelled"];

export async function GET(req: NextRequest): Promise<NextResponse> {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "report:branch-transfers");
  if (permDenied) return permDenied;

  const params = req.nextUrl.searchParams;
  const from = params.get("from") ?? null;
  const to = params.get("to") ?? null;
  if (from !== null && !DATE_RE.test(from)) {
    return badRequest("from must be in YYYY-MM-DD format");
  }
  if (to !== null && !DATE_RE.test(to)) {
    return badRequest("to must be in YYYY-MM-DD format");
  }
  if (from !== null && to !== null && from > to) {
    return badRequest("from must be on or before to");
  }
  const status = params.get("status") ?? "all";
  if (status !== "all" && !STATUSES.includes(status)) {
    return badRequest("status must be one of: all, draft, in_transit, received, cancelled");
  }
  const category = params.get("category") ?? "all";
  if (category.length > 120) return badRequest("category is too long");
  const q = params.get("q") ?? "";
  if (q.length > 120) return badRequest("q is too long");
  const parsedBranch = parseRetailBranchParam(params.get("branch"));
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);

  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    parsedBranch.branchId !== null &&
    !meta.branches.some((b) => b.id === parsedBranch.branchId)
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
    requestedBranchId: parsedBranch.branchId,
    requestedAll: params.get("branch") === "all",
  });
  if ("error" in scoped) return forbidden(scoped.error);
  // Branch lock (owner Dec 8 ~14:46): resolveReportScope refuses
  // any non-owner asking for another branch or "all", and binds
  // staff to their own branch; only the owner gets the requested
  // branch (or null = all).
  const branchId = scoped.scope.branchId;

  const result = await withTenant(session.tenantId, (client) =>
    fetchTransferReport(client, {
      branchId,
      from,
      to,
      status,
      category,
      q,
    }),
  );
  return NextResponse.json({
    from,
    to,
    status,
    category,
    q,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
    rows: result.rows as TransferReportRow[],
    categories: result.categories,
    totals: summarizeTransferRows(result.rows),
  });
}
