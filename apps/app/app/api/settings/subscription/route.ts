import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, requireSession, unauthorized } from "@/lib/api";
import { getSubscriptionState } from "@/lib/subscriptions";

// GET /api/settings/subscription — the restaurant OWNER's read-only
// view of their own current subscription record (016): plan, period
// and the derived status AsanTech sees on the platform. The record
// is AsanTech's bookkeeping: tenants can look, never edit (there is
// deliberately no tenant-side write route). Owner role only — every
// other role gets a 403 here and the Settings card hides itself.

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const gate = await requireRole(session, ["owner"]);
  if (gate) return gate;
  const state = await withTenant(session.tenantId, (client) =>
    getSubscriptionState(client, session.tenantId),
  );
  return NextResponse.json({ subscription: state.current });
}
