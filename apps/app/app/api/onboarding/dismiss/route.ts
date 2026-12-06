import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { audit, requireRole, requireSession, unauthorized } from "@/lib/api";

// POST /api/onboarding/dismiss — the owner finished the first-run
// wizard or pressed "Skip setup": persist setup_dismissed (schema 021)
// so the wizard never appears again. Owner-only; the wizard itself is
// an owner surface. Upserts ONLY the flag — every other settings
// column keeps its stored value (or its column default on a first
// row), the same keep-current care the general settings PUT takes.
export async function POST() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireRole(session, ["owner"]);
  if (denied) return denied;
  await withTenant(session.tenantId, async (client) => {
    await client.query(
      `INSERT INTO tenant_settings (tenant_id, setup_dismissed)
       VALUES ($1, true)
       ON CONFLICT (tenant_id) DO UPDATE
         SET setup_dismissed = true, updated_at = now()`,
      [session.tenantId],
    );
    await audit(client, session, "onboarding.dismiss", "tenant_settings", session.tenantId, {});
  });
  return NextResponse.json({ ok: true });
}
