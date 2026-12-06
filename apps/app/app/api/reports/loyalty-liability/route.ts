import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { loyaltyLiability } from "@/lib/loyalty";

// GET /api/reports/loyalty-liability — the paisa value of every
// unspent loyalty point: discounts the house owes its customers.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const liability = await withTenant(session.tenantId, (client) =>
    loyaltyLiability(client),
  );
  return NextResponse.json(liability);
}
