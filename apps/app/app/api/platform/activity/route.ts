import { NextResponse } from "next/server";
import { platformListTenants, withTenant } from "@asantech/db";
import { readPlatformSession } from "@/lib/platform";

// GET /api/platform/activity — the platform's own recent actions
// across all tenants (restaurant onboarded, suspend/reactivate,
// feature changes, staff changes, subscription changes, stats
// views), for the Overview activity feed. This is PLATFORM-owned
// data: the platform.* rows AsanTech itself wrote into each
// tenant's audit_log. Read per tenant inside that tenant's RLS
// context (the same door the tenant-detail audit trail uses),
// merged newest-first. Platform session only.
export async function GET() {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const tenants = await platformListTenants();
  const nameById = new Map(tenants.map((t) => [t.tenant_id, t.name]));
  const merged: {
    tenant_id: string;
    tenant_name: string;
    action: string;
    details: Record<string, unknown>;
    created_at: string;
  }[] = [];
  for (const t of tenants) {
    const rows = await withTenant(t.tenant_id, async (client) => {
      const res = await client.query(
        `SELECT action, details, created_at
           FROM audit_log
          WHERE action LIKE 'platform.%'
          ORDER BY created_at DESC LIMIT 12`,
      );
      return res.rows as {
        action: string;
        details: Record<string, unknown>;
        created_at: string | Date;
      }[];
    });
    for (const r of rows) {
      merged.push({
        tenant_id: t.tenant_id,
        tenant_name: nameById.get(t.tenant_id) ?? t.tenant_id,
        action: r.action,
        details: r.details ?? {},
        created_at:
          r.created_at instanceof Date
            ? r.created_at.toISOString()
            : String(r.created_at),
      });
    }
  }
  merged.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return NextResponse.json({ activity: merged.slice(0, 25) });
}
