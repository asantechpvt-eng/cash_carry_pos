import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireSession,
  sessionRole,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { computeSmartAlerts, type AlertAudience } from "@/lib/ai/alerts";

// GET /api/ai/alerts — Smart Alerts for the signed-in user's scope.
// Detection is fully deterministic (lib/ai/alerts): managers get the
// whole set (staff money flags only after the PIN step, exactly like
// Theft Radar), kitchen gets the waiting-tickets alert, riders their
// own unsettled COD, cashiers their own long-open session. Gated by
// the platform "ai" feature switch.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;
  const role = (await sessionRole(session)) ?? "";
  const audience: AlertAudience =
    role === "owner" || role === "supervisor"
      ? {
          kind: "manager",
          isOwner: role === "owner",
          pinVerified: session.pinVerified === true,
        }
      : { kind: "role", role, userId: session.userId };
  const result = await withTenant(session.tenantId, (client) =>
    computeSmartAlerts(client, session.tenantId, audience),
  );
  return NextResponse.json({ ...result, role });
}
