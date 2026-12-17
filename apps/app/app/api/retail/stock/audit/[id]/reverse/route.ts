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
import { requirePermission } from "@/lib/retail-permissions";
import { parseReverseAuditBody } from "@/lib/retail-audit";
import { reverseAuditLine } from "@/lib/retail-audit-store";

// POST /api/retail/stock/audit/[id]/reverse — reverse (void) one
// applied line ({lineId}). The variance is written back with the
// opposite sign through the same adjustment ledger (reason
// audit_variance), and the line returns to pending so it can be
// re-counted or re-applied. A reason is required (owner Dec 12,
// 2026), same as any other apply. Works on draft AND finalized
// audits; the audit itself stays in its status, only the line
// reopens. Reversing a line that is not applied is an error.
const ROLES = ["owner", "supervisor", "cashier", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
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
  const { id } = await params;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseReverseAuditBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, (client) =>
    reverseAuditLine(client, session, id, parsed.line_id, { reason: parsed.reason }),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ audit: outcome.audit, reversed: outcome.reversed });
}
