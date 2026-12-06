import { NextResponse } from "next/server";
import { platformListTenants, withTenant } from "@asantech/db";
import { isUuid } from "@/lib/api";
import { readPlatformSession } from "@/lib/platform";

// GET /api/platform/tenants/[id] — one tenant's dashboard detail: the
// list aggregates plus its PLATFORM audit trail (the actions AsanTech
// took on this tenant — create / suspend / activate — read from the
// tenant's own audit_log under its RLS context).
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
  const tenant = tenants.find((t) => t.tenant_id === id);
  if (!tenant) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const auditTrail = await withTenant(id, async (client) => {
    const res = await client.query(
      `SELECT id, action, entity_id, details, created_at
         FROM audit_log
        WHERE action LIKE 'platform.%'
        ORDER BY created_at DESC LIMIT 100`,
    );
    return res.rows;
  });
  return NextResponse.json({ tenant, auditTrail });
}
