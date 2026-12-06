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
import { fetchRawMaterials } from "@/lib/bakery-karkhana-store";
import { fetchDepartmentBreakdown } from "@/lib/bakery-section-stock-store";
import { KARKHANA_READ_ROLES } from "@/lib/bakery-karkhana";

// Raw materials (Phase B/D4.5) — a karkhana-scoped VIEW of the raw
// materials: every product with is_sellable = false, with on-hand
// stock, its FEFO batch list and the low-stock flag. Read-only:
// creating/editing a raw material stays in the existing Products
// flow (/retail/products, Sellable toggle); this route never writes.
// Same gates as the other karkhana routes.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "raw_materials");
}

// GET /api/bakery/raw-materials — with ?breakdown=1, the
// per-department balance of every raw material (169, §7.2): how
// much of each material sits in each department, so the karkhana
// can see at a glance where the stock already is before issuing more.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...KARKHANA_READ_ROLES]);
  if (roleDenied) return roleDenied;
  const breakdown = new URL(req.url).searchParams.get("breakdown") === "1";
  const result = await withTenant(session.tenantId, async (client) => {
    const base = await fetchRawMaterials(client, session.tenantId);
    if (!breakdown) return base;
    return {
      ...base,
      breakdown: await fetchDepartmentBreakdown(client, session.tenantId),
    };
  });
  return NextResponse.json(result);
}
