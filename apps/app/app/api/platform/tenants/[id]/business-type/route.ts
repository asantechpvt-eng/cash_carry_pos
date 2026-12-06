import { NextResponse } from "next/server";
import { platformSetTenantBusinessType, withTenant } from "@asantech/db";
import { isUuid } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";
import { seedBusinessTypeOffRows } from "@/lib/features";
import { isBusinessType, isRetailFamilyBusinessType } from "@/lib/business-type";
import { ensureMainStoreOnMainBranch } from "@/lib/provision-main-store";

// POST /api/platform/tenants/[id]/business-type — { businessType }.
// Switches the tenant between the restaurant suite, the retail
// pack and the Desi Restaurant pack (035; desi 042). The
// business_type column is the PRIMARY module gate
// (lib/business-type.ts): the switch takes effect in the tenant's
// shell and APIs on their next load, ahead of any feature rows.
// The other families' keys are ALSO seeded as explicit OFF rows
// here (the same upsert the features route uses), so the stored
// state and the gate agree. No tenant data is touched.
export async function POST(
  req: Request,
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
  const body = (await req.json().catch(() => null)) as {
    businessType?: unknown;
  } | null;
  const businessType = body?.businessType;
  if (!isBusinessType(businessType)) {
    return NextResponse.json(
      { error: "businessType must be restaurant, retail or desi_restaurant" },
      { status: 400 },
    );
  }
  const updated = await platformSetTenantBusinessType(id, businessType);
  if (!updated) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  await withTenant(id, (client) =>
    seedBusinessTypeOffRows(client, id, businessType),
  );
  // (162) Switching INTO the retail family must not birth a
  // location-less tenant (the D6 failure, via the switch): ensure
  // the Main Branch has its "Main Store". platform_set_tenant_
  // business_type does this atomically when 152 is applied; this
  // call is the same defence-in-depth as the tenants route for a
  // code/schema skew window, and a no-op once 152 has run.
  // Switching away from the retail family, or between restaurant
  // and desi, touches no locations.
  if (isRetailFamilyBusinessType(businessType)) {
    await withTenant(id, (client) => ensureMainStoreOnMainBranch(client, id));
  }
  await platformAudit(id, admin, "platform.tenant_business_type_updated", id, {
    business_type: businessType,
  });
  return NextResponse.json({ tenant: updated });
}
