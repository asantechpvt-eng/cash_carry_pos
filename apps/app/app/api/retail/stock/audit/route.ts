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
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseCreateAuditBody } from "@/lib/retail-audit";
import { createAudit, fetchAudits } from "@/lib/retail-audit-store";
import { todayInTenantTz } from "@/lib/retail-report-route";

// /api/retail/stock/audit — Audit Stock sessions (owner Dec 8,
// 2026). Owner + supervisor only, behind retail_catalog.
const ROLES = ["owner", "supervisor"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const branchId = new URL(req.url).searchParams.get("branch_id");
  const audits = await withTenant(session.tenantId, (client) =>
    fetchAudits(client, branchId),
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
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  // Audit date defaults to today (Karachi); past allowed, future
  // refused (the Record Payment Date pattern).
  const parsed = parseCreateAuditBody(body, todayInTenantTz());
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, (client) =>
    createAudit(client, session, parsed),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ audit: outcome.audit }, { status: 201 });
}
