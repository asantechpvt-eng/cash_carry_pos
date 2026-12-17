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
import { parseApplyAuditBody } from "@/lib/retail-audit";
import { applyAuditLine, applyAuditRemaining } from "@/lib/retail-audit-store";

// POST /api/retail/stock/audit/[id]/apply — apply one line's
// variance ({lineId}), a chosen set of lines ({lineIds}), or every
// counted pending line ({all:true}). Applying a line twice is a
// no-op (alreadyApplied), never a double count. A reason is
// required for every apply (owner Dec 12, 2026) — it is stored on
// the adjustment note.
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
  const parsed = parseApplyAuditBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  if ("all" in parsed) {
    const outcome = await withTenant(session.tenantId, (client) =>
      applyAuditRemaining(client, session, id, { reason: parsed.reason }),
    );
    if ("error" in outcome) return error(400, outcome.error);
    return NextResponse.json({ audit: outcome.audit, applied: outcome.applied });
  }
  if ("line_ids" in parsed) {
    const outcome = await withTenant(session.tenantId, (client) =>
      applyAuditRemaining(client, session, id, { reason: parsed.reason, lineIds: parsed.line_ids }),
    );
    if ("error" in outcome) return error(400, outcome.error);
    return NextResponse.json({ audit: outcome.audit, applied: outcome.applied });
  }
  const outcome = await withTenant(session.tenantId, (client) =>
    applyAuditLine(client, session, id, parsed.line_id, { reason: parsed.reason }),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ audit: outcome.audit, alreadyApplied: outcome.alreadyApplied });
}
