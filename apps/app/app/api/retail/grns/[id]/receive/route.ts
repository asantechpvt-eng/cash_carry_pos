import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { receiveGrn } from "@/lib/retail-stock-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/retail/grns/[id]/receive — record a draft GRN as
// received (180, Candela final Goods Receipts Posting). In ONE
// transaction (withTenant): the GRN flips draft -> received
// (received_by / received_at set) and NOTHING ELSE changes — no
// stock lands, no payable moves. Stock lands and the payable moves
// only when the received GRN is POSTED (POST .../grns/[id]/post).
// Receiving an already-received or already-posted GRN is a 400 and
// changes nothing.
const WRITE_ROLES = ["owner", "supervisor", "purchaser", "stock_keeper"] as const;

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "purchases");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...WRITE_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "purchase");
  if (permDenied) return permDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid GRN id");
  // (180) No body is read: receiving records the delivery only, so
  // there is no receiving location to choose here — the location is
  // chosen at posting (POST .../grns/[id]/post).
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      receiveGrn(client, session, id),
    );
    if ("error" in outcome) {
      return outcome.missing ? notFound(outcome.error) : badRequest(outcome.error);
    }
    return NextResponse.json({ grn: outcome.grn });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
