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
import { fetchSections } from "@/lib/bakery-demand-store";

// Sections (169) — departments ARE the production sections: the
// list is the departments table with production stats (karigars,
// recipes, stock value, open demands). Same gates as the other
// karkhana routes: bakery tenant, bakery_karkhana feature, then the
// sections module. Reads: owner / supervisor / karigar.
const READ_ROLES = ["owner", "supervisor", "karigar"] as const;

async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "sections");
}

// GET /api/bakery/sections?productionOnly=1 — departments as
// production sections, with karigars, recipe counts, stock value
// and open demand counts.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...READ_ROLES]);
  if (roleDenied) return roleDenied;
  const productionOnly =
    new URL(req.url).searchParams.get("productionOnly") === "1";
  const sections = await withTenant(session.tenantId, (client) =>
    fetchSections(client, session.tenantId, { productionOnly }),
  );
  return NextResponse.json({ sections });
}
