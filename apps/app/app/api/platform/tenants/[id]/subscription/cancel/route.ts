import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { isUuid } from "@/lib/api";
import { platformAudit, readPlatformSession } from "@/lib/platform";
import { platformTenantExists } from "@/lib/platform-staff";
import { getSubscriptionState } from "@/lib/subscriptions";

// POST /api/platform/tenants/[id]/subscription/cancel — explicitly
// cancel the tenant's CURRENT subscription record (016). The row
// stays current (the page shows "Cancelled" until a new subscription
// supersedes it) and keeps its history. Like every subscription
// action this is bookkeeping only — it changes nothing for the
// restaurant itself. Platform session only; audited.

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const { id } = await params;
  if (!isUuid(id) || !(await platformTenantExists(id))) {
    return NextResponse.json({ error: "Tenant not found" }, { status: 404 });
  }
  const outcome = await withTenant(id, async (client) => {
    const current = await client.query<{
      id: string;
      cancelled_at: string | null;
    }>(
      `SELECT id, cancelled_at FROM subscriptions
        WHERE tenant_id = $1 AND is_current`,
      [id],
    );
    const row = current.rows[0];
    if (!row) return { kind: "none" as const };
    if (row.cancelled_at) return { kind: "already" as const, subId: row.id };
    await client.query(
      `UPDATE subscriptions
          SET cancelled_at = now(), cancelled_by = $2
        WHERE id = $1`,
      [row.id, admin.email || null],
    );
    const state = await getSubscriptionState(client, id);
    return { kind: "ok" as const, subId: row.id, state };
  });
  if (outcome.kind === "none") {
    return NextResponse.json(
      { error: "This restaurant has no current subscription to cancel" },
      { status: 404 },
    );
  }
  if (outcome.kind === "already") {
    return NextResponse.json(
      { error: "The current subscription is already cancelled" },
      { status: 409 },
    );
  }
  await platformAudit(
    id,
    admin,
    "platform.subscription_cancelled",
    outcome.subId,
    {},
    "subscription",
  );
  return NextResponse.json(outcome.state);
}
