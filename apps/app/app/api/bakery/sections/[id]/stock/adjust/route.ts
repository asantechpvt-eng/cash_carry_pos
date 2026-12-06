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
import { parseSectionStockMovementBody } from "@/lib/bakery-section-stock";
import { adjustDepartmentStock } from "@/lib/bakery-section-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Adjust a section's stock (169) — a counted quantity: the owner
// counts what is really there and the ledger is corrected by the
// signed delta, with a reason. Owner / supervisor only.
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "section_stock");
}

// POST /api/bakery/sections/[id]/stock/adjust — { productId, countedQty, note? }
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
  const parsed = parseSectionStockMovementBody(body, "adjust");
  if (parsed.error) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      adjustDepartmentStock(client, session, id, parsed.movement.productId, parsed.movement.qty, parsed.movement.note),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ adjusted: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
