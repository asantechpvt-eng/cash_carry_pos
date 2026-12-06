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
import { parseCakeOptionBody } from "@/lib/bakery-cake-matrix";
import { createCakeOption } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/bakery/cake-matrix/options — add a tier / filling /
// decoration: { kind: tier|filling|decoration, name, pricePaisa,
// priceMode: flat|per_kg }
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_advance_orders");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "advance_orders");
}

export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseCakeOptionBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, (client) =>
      createCakeOption(client, session, parsed.option),
    );
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ option: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
