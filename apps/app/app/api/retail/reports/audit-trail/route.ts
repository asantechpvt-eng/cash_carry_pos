import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchAuditTrail } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/retail/reports/audit-trail?from=YYYY-MM-DD&to=YYYY-MM-DD
//   [&action=<action>][&actor=<user uuid>]
// — B Audit trail: the append-only audit_log for this tenant, newest
// first, capped at the latest 500 rows (the response says how many
// match in total). Tenant isolation is the explicit tenant_id
// filter in the store — the audit_log RLS policy is permissive.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "audit-trail");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const action = params.get("action");
  if (action !== null && (action.length === 0 || action.length > 128)) {
    return badRequest("action must be 1–128 characters");
  }
  const actor = params.get("actor");
  if (actor !== null && !UUID_RE.test(actor)) {
    return badRequest("actor must be a user id");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchAuditTrail(client, session.tenantId, parsed.from, parsed.to, {
      action: action ?? null,
      actorId: actor ?? null,
      branchId: branch.branchId,
    })),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
