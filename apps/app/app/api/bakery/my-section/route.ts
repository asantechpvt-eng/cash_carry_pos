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
import { fetchMySection } from "@/lib/bakery-demand-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// My Section (169) — the signed-in karigar's own department: their
// stock balances, running-low lines, open demands and in-progress
// orders. A user with no assigned department gets a plain message
// (ask the owner to assign one) instead of an empty screen.
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "my_section");
}

// GET /api/bakery/my-section
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      fetchMySection(client, session),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ section: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
