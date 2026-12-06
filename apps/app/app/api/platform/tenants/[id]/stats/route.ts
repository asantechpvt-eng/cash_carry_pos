import { NextResponse } from "next/server";
import { platformListTenants, withTenant } from "@asantech/db";
import { isUuid } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";
import { tenantFullStats } from "@/lib/platform-stats";

// GET /api/platform/tenants/[id]/stats — one restaurant's performance
// for the platform console (owner decision, 12 Oct 2026: full
// operator visibility, superseding the Phase-10 counts-only
// boundary). Platform session only. Figures come from the SAME
// canonical report functions the restaurant's own Reports use
// (lib/platform-stats → lib/reports), computed inside the tenant's
// RLS context, so the platform and the restaurant always agree.
// Every view is written into the tenant's platform audit trail
// (platform.stats_viewed) — the access itself stays transparent.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id)) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const tenants = await platformListTenants();
  if (!tenants.some((t) => t.tenant_id === id)) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const stats = await withTenant(id, (client) => tenantFullStats(client));
  // Best-effort transparency: a failed audit write must not break
  // the read, so it is guarded (every other platform WRITE awaits
  // its audit; this is a read).
  try {
    await platformAudit(id, admin, "platform.stats_viewed", id, {});
  } catch {
    /* audit is best-effort on reads */
  }
  return NextResponse.json({ stats });
}
