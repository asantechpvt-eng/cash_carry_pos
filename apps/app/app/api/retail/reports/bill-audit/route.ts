import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";
import { isBillAuditType } from "@/lib/retail-bill-audit";
import {
  fetchBillAudit,
  type BillAuditFilters,
} from "@/lib/retail-bill-audit-store";

// GET /api/retail/reports/bill-audit — Deleted / Edited Bill
// Audit (owner Dec 9, 2026 "han bna do", Nimbus copy 4/5). Every
// bill that was voided, return-adjusted, deleted or edited: bill
// no., original date, cashier, who changed it and when, before →
// after amount, difference, reason, branch, customer. Bills here
// are never edited or deleted after completion — void (PIN +
// reason) and line return are the only changes, and both land in
// this report. Gate: See reports tick (requireReportAccess);
// the report carries no profit figure, so See profit does not
// apply. Branch lock: staff bound to their own branch server-side.
//
// Params: from/to (change date, Karachi), branch=<id|all>,
// cashier_id, actor_id (changed by), type=voided|return_adjusted|
// deleted|edited, q=<bill no. / customer / return no.>, page,
// page_size.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "bill-audit");
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);

  const cashierId = params.get("cashier_id");
  if (cashierId !== null && !isUuid(cashierId)) {
    return badRequest("cashier_id must be a valid id");
  }
  const actorId = params.get("actor_id");
  if (actorId !== null && !isUuid(actorId)) {
    return badRequest("actor_id must be a valid id");
  }
  const typeRaw = params.get("type");
  if (typeRaw !== null && typeRaw !== "" && !isBillAuditType(typeRaw)) {
    return badRequest("type must be voided, return_adjusted, deleted or edited");
  }
  const q = params.get("q");
  if (q !== null && q.length > 80) return badRequest("q is too long");

  const pageRaw = params.get("page") ?? "1";
  const pageSizeRaw = params.get("page_size") ?? "50";
  const page = Number(pageRaw);
  const pageSize = Number(pageSizeRaw);
  if (!Number.isInteger(page) || page < 1) {
    return badRequest("page must be a positive number");
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    return badRequest("page_size must be between 1 and 200");
  }

  const branchParam = params.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const role = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, role),
  );
  const branchRefused = branchLockRefused(branchLock, branchParam);
  if (branchRefused) return forbidden(branchRefused);
  const requestedBranchId = lockedBranchId(branchLock, branchParam);

  const filters: BillAuditFilters = {
    tenantId: session.tenantId,
    from: parsed.from,
    to: parsed.to,
    branchId: requestedBranchId,
    cashierId,
    actorId,
    type: typeRaw && isBillAuditType(typeRaw) ? typeRaw : null,
    q,
    page,
    pageSize,
  };

  const result = await withTenant(session.tenantId, async (client) => {
    const branchesRes = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
    );
    if (
      requestedBranchId !== null &&
      !branchesRes.rows.some((b) => b.id === requestedBranchId)
    ) {
      return null;
    }
    return {
      business_name: await fetchTenantName(client, session.tenantId),
      branches: branchesRes.rows,
      branch_filter: requestedBranchId ?? "all",
      ...(await fetchBillAudit(client, filters)),
    };
  });
  if (result === null) return badRequest("Unknown branch");
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...result });
}
