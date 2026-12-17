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
import { parseAuditEntriesBody } from "@/lib/retail-audit";
import { saveAuditEntries } from "@/lib/retail-audit-store";

// POST /api/retail/stock/audit/[id]/entries — save physical
// counts on audit lines. Only the count itself is required;
// remarks are optional and never block a save.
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
  const parsed = parseAuditEntriesBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, (client) =>
    saveAuditEntries(client, session, id, parsed.lines),
  );
  if ("error" in outcome) return error(400, outcome.error);
  return NextResponse.json({ audit: outcome.audit });
}
