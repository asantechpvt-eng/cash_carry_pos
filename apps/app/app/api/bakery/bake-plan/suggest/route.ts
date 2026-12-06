import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchP1Settings, suggestBakePlanData } from "@/lib/bakery-p1-store";
import { pgErrorResponse } from "@/lib/pg-errors";

// GET /api/bakery/bake-plan/suggest?planDate=YYYY-MM-DD — the
// suggestion for one bake day (tomorrow by default, Karachi).
// Same gates as the bake plan. When the bake plan is switched off
// in settings the suggestion is empty, with bakePlanEnabled false
// so the page can say so plainly.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "production");
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const raw = params.get("planDate") ?? params.get("plan_date");
  let planDate: string;
  if (raw === null) {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    planDate = tomorrow.toISOString().slice(0, 10);
  } else if (DATE_RE.test(raw)) {
    planDate = raw;
  } else {
    return badRequest("planDate must be a date in YYYY-MM-DD format");
  }
  try {
    const data = await withTenant(session.tenantId, async (client) => {
      const settings = await fetchP1Settings(client, session.tenantId);
      const suggestions = settings.bakery_bake_plan_enabled
        ? await suggestBakePlanData(
            client,
            session.tenantId,
            planDate,
            settings.bakery_bake_plan_lookback_days,
          )
        : [];
      return {
        planDate,
        bakePlanEnabled: settings.bakery_bake_plan_enabled,
        lookbackDays: settings.bakery_bake_plan_lookback_days,
        suggestions,
      };
    });
    return NextResponse.json(data);
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
