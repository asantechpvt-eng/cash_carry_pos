import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireFeature, requireSession, unauthorized } from "@/lib/api";
import { listActiveAutoCampaigns } from "@/lib/campaigns";

// GET /api/promotions/active — the till-facing payload, mirroring
// GET /api/menu/deals' openness: any signed-in session, behind the
// promotions feature switch. Returns the tenant's ACTIVE AUTO
// campaigns (coded campaigns are never listed — a code is typed by
// the customer, and the server validates it at order time) plus the
// stacking rule. Clients judge schedule eligibility themselves with
// the billing helper at the moment of sale, exactly like deals, so
// an offline till keeps the rules it sold under.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "promotions");
  if (featureDenied) return featureDenied;
  const data = await withTenant(session.tenantId, async (client) => {
    const campaigns = await listActiveAutoCampaigns(client);
    const { rows } = await client.query(
      "SELECT promotions_stacking FROM tenant_settings WHERE tenant_id = $1",
      [session.tenantId],
    );
    return {
      campaigns,
      stacking: rows[0]?.promotions_stacking === "combine" ? "combine" : "highest",
    };
  });
  return NextResponse.json(data);
}
