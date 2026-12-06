import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseDemandDecisionBody } from "@/lib/bakery-demands";
import { decideDemand } from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Approve a demand (169) — the approver TRIMS quantities first
// (an approved quantity may never exceed what was requested).
// Nobody approves their own demand (the store enforces it).
// Owner / supervisor only.
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "demands");
}

// POST /api/bakery/demands/[id]/approve
//   { action: "approve", approvedLines: [{ rawMaterialProductId, qtyApproved }] }
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseDemandDecisionBody({ ...body, action: "approve" });
  if (parsed.error) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      decideDemand(client, session, id, parsed.decision),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ demand: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
