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
import { parseFinalizeAuditBody } from "@/lib/retail-audit";
import { finalizeAudit } from "@/lib/retail-audit-store";

// POST /api/retail/stock/audit/[id]/finalize — apply every
// remaining counted line and close the session. Uncounted lines
// stay uncounted (they were not audited — no adjustment is
// invented for them). A reason is required (owner Dec 12, 2026),
// same as any other apply.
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
  const parsed = parseFinalizeAuditBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, (client) =>
    finalizeAudit(client, session, id, { reason: parsed.reason }),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ audit: outcome.audit });
}
