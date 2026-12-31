import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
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
import { startProductionOrder } from "@/lib/bakery-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/production/[id]/start — draft → in_progress.
// Locks the recipe lines (snapshots them onto the order) and checks
// raw stock at the karkhana covers planned_qty x BOM. Short stock
// refuses 400 RAW_SHORT naming the ingredient — unless the body
// carries { approvalPassword } from an owner/supervisor, which overrides
// the start (the shortfall must be covered by a GRN before the
// order can complete). No stock is deducted here.
const WRITE_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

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
  const body = (await readJson(req)) ?? {};
  const approvalPassword =
    typeof body.approvalPassword === "string" ? body.approvalPassword : null;
  const { id } = await params;
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      startProductionOrder(client, session, id, { approvalPassword }),
    );
    if ("error" in outcome) {
      if (outcome.code) {
        return NextResponse.json(
          { error: outcome.error, code: outcome.code },
          { status: outcome.status },
        );
      }
      return error(outcome.status, outcome.error);
    }
    return NextResponse.json({ order: outcome.value });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
