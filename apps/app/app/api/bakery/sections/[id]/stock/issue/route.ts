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
import { issueToDepartment } from "@/lib/bakery-section-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Issue stock to a section (169) — karkhana godown → department,
// FEFO from the godown batches. Owner / supervisor only (the
// karkhana hands the stock out; the karigar receives it).
const WRITE_ROLES = ["owner", "supervisor"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "section_stock");
}

// POST /api/bakery/sections/[id]/stock/issue — { productId, qty, note? }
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
  const parsed = parseSectionStockMovementBody(body, "issue");
  if (parsed.error) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      issueToDepartment(client, session, id, parsed.movement.productId, parsed.movement.qty, {
        refType: "manual",
        note: parsed.movement.note,
      }),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ issued: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
