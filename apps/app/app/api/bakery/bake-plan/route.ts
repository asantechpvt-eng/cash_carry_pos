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
import { parseBakePlanBody } from "@/lib/bakery-bake-plan";
import {
  createBakePlan,
  fetchBakePlans,
  fetchP1Settings,
  suggestBakePlanData,
} from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// Bakery bake plan (164, Bakery P1) — "kal kitna banana hai": the
// suggestion comes from the last N days of sales minus what is
// already on the shelf; one tap creates the production orders.
// Gated on requireBakeryTenant first, then bakery_karkhana.
// Full access for now (owner decision Nov 10 2026) — module gate via requireRetailModule (roles OFF today = full access);
// roles come later, separately.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

// GET /api/bakery/bake-plan — all plans, newest first.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const plans = await withTenant(session.tenantId, (client) =>
    fetchBakePlans(client),
  );
  return NextResponse.json({ plans });
}

// POST /api/bakery/bake-plan — create a draft plan from the
// suggestion: { planDate, lines: [{ recipeId, plannedQty }] }.
// The suggestion is recomputed server-side here, so a stale
// client suggestion can never create a plan.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBakePlanBody(body);
  if ("error" in parsed) return badRequest(parsed.error);
  try {
    const outcome = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchP1Settings(client, session.tenantId);
      const suggestions = await suggestBakePlanData(
        client,
        session.tenantId,
        parsed.plan.planDate,
        settings.bakery_bake_plan_lookback_days,
      );
      return createBakePlan(
        client,
        session,
        parsed.plan.planDate,
        parsed.plan.lines,
        suggestions,
      );
    });
    if ("error" in outcome) return error(outcome.status, outcome.error);
    return NextResponse.json({ plan: outcome.value }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
