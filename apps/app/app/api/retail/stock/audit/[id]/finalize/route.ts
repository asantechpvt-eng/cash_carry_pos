import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  error,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { finalizeAudit } from "@/lib/retail-audit-store";

// POST /api/retail/stock/audit/[id]/finalize — apply every
// remaining counted line and close the session. Uncounted lines
// stay uncounted (they were not audited — no adjustment is
// invented for them).
const ROLES = ["owner", "supervisor"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, { params }: Ctx) {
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
  const outcome = await withTenant(session.tenantId, (client) =>
    finalizeAudit(client, session, id),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ audit: outcome.audit });
}
