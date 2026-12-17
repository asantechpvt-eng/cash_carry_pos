import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  forbidden,
  sessionRole,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseCreateAuditBody } from "@/lib/retail-audit";
import { createAudit, fetchAudits } from "@/lib/retail-audit-store";
import { todayInTenantTz } from "@/lib/retail-report-route";

// /api/retail/stock/audit — Audit Stock sessions (owner Dec 8,
// 2026). Owner + supervisor only, behind retail_catalog.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const branchId = new URL(req.url).searchParams.get("branch_id");
const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, branchId);
  if (branchRefused) return forbidden(branchRefused);
  const audits = await withTenant(session.tenantId, (client) =>
    fetchAudits(client, lockedBranchId(branchLock, branchId)),
  );
  return NextResponse.json({ audits });
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_adjust");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  // Audit date defaults to today (Karachi); past allowed, future
  // refused (the Record Payment Date pattern).
  const parsed = parseCreateAuditBody(body, todayInTenantTz());
  if ("error" in parsed) return badRequest(parsed.error);
const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, parsed.branch_id);
  if (branchRefused) return forbidden(branchRefused);
  // Non-owner audit always audits their own branch.
  const auditInput = branchLock.isOwner ? parsed : { ...parsed, branch_id: branchLock.boundBranchId };
  const outcome = await withTenant(session.tenantId, (client) =>
    createAudit(client, session, auditInput),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ audit: outcome.audit }, { status: 201 });
}
