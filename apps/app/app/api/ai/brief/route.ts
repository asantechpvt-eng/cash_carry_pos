import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireSession,
  sessionRole,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { buildRoleBrief } from "@/lib/ai/facts";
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
  const [brief, modelAvailable] = await Promise.all([
    withTenant(session.tenantId, (client) =>
      buildRoleBrief(client, session, role),
    ),
    aiModelAvailable(),
  ]);
  return NextResponse.json({
    role,
    cards: brief.cards,
    suggestions: brief.suggestions,
    pin_required: brief.pinRequired,
    model_available: modelAvailable,
  });
}
