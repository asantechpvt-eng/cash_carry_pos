import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireSession,
  sessionRole,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { buildRoleBrief } from "@/lib/ai/facts";
import { fetchBusinessType } from "@/lib/ai/retail-facts";
import { aiModelAvailable } from "@/lib/ai/provider";

// GET /api/ai/brief — the signed-in role's assistant home: its own
// data cards (canonical figures only, role-filtered server-side) plus
// whether the phrasing model is reachable. This endpoint MUST stay
// fast and useful with the model down: the cards are the product, the
// model is only the narrator.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;
  const role = (await sessionRole(session)) ?? "";
  const [brief, modelAvailable, businessType] = await Promise.all([
    withTenant(session.tenantId, (client) =>
      buildRoleBrief(client, session, role),
    ),
    aiModelAvailable(),
    // The chat chips are business-type specific (retail chips for a
    // shop, restaurant chips for a restaurant) — the client picks
    // them from this value; it is not a secret.
    withTenant(session.tenantId, (client) =>
      fetchBusinessType(client, session.tenantId),
    ),
  ]);
  return NextResponse.json({
    role,
    cards: brief.cards,
    suggestions: brief.suggestions,
    pin_required: brief.pinRequired,
    model_available: modelAvailable,
    business_type: businessType,
  });
}
