import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchKarkhanaDashboard } from "@/lib/bakery-karkhana-store";
import { KARKHANA_READ_ROLES, todayString } from "@/lib/bakery-karkhana";

// Karkhana dashboard (Phase B/D4.5) — read-only visibility over the
// real production tables. Same gates as the production routes:
// requireBakeryTenant first, then bakery_karkhana, then the read
// roles (owner / supervisor / karigar). A karigar sees the
// karkhana-wide figures plus only their OWN in-progress orders
// (the store scopes that list); a department_store / retail /
// restaurant tenant gets a 403 from requireBakeryTenant.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "karkhana");
}

// GET /api/bakery/karkhana?date=YYYY-MM-DD (default: today, UTC)
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...KARKHANA_READ_ROLES]);
  if (roleDenied) return roleDenied;
  const date =
    new URL(req.url).searchParams.get("date") ?? todayString();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      { error: `Invalid date: ${date}` },
      { status: 400 },
    );
  }
  const dashboard = await withTenant(session.tenantId, (client) =>
    fetchKarkhanaDashboard(client, session, date),
  );
  return NextResponse.json({ dashboard });
}
