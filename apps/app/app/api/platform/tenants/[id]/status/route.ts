import { NextResponse } from "next/server";
import { platformSetTenantStatus } from "@asantech/db";
import { isUuid } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";

// POST /api/platform/tenants/[id]/status — { status }.
// Suspending is immediate and total: new logins are refused with a
// clear ACCOUNT_SUSPENDED message, the public storefront goes dark
// (storefront_lookup resolves active tenants only), and /api/me for an
// existing session reports the suspended state. Activating restores
// everything — no data is ever touched by a status change.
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
  const body = (await req.json().catch(() => null)) as { status?: unknown } | null;
  const status = body?.status;
  if (status !== "active" && status !== "suspended" && status !== "closed") {
    return NextResponse.json(
      { error: "status must be active, suspended or closed" },
      { status: 400 },
    );
  }
  const updated = await platformSetTenantStatus(id, status);
  if (!updated) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  await platformAudit(id, admin, `platform.tenant_${status}`, id, { status });
  return NextResponse.json({ tenant: updated });
}
