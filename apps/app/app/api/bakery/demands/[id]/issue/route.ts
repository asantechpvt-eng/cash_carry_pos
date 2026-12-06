import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  error,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { issueDemand } from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Issue an approved demand (169) — the karkhana hands the approved
// quantities to the department, all-or-nothing: a short line
// refuses the whole issue and nothing moves. The requester never
// issues their own demand (the store enforces it).
// Owner / supervisor only.
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "demands");
}

// POST /api/bakery/demands/[id]/issue
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...WRITE_ROLES]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      issueDemand(client, session, id),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ demand: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
