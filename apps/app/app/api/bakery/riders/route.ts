import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  error,
  readJson,
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parseRiderBody } from "@/lib/bakery-deliveries";
import { createRider, fetchRiders } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Bakery riders (164, Bakery P1) — the bakery's own delivery
// riders. Gated on requireBakeryTenant first, then
// bakery_advance_orders. Full access for now (owner decision
// Nov 10 2026) — module gate via requireRetailModule (roles OFF today = full access); roles come later, separately.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

// GET /api/bakery/riders?includeInactive=true — all riders.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const includeInactive =
    new URL(req.url).searchParams.get("includeInactive") === "true";
  const riders = await withTenant(session.tenantId, (client) =>
    fetchRiders(client, { includeInactive }),
  );
  return NextResponse.json({ riders });
}

// POST /api/bakery/riders — add a rider: { name, phone? }
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseRiderBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createRider(client, session, parsed.rider),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ rider: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
