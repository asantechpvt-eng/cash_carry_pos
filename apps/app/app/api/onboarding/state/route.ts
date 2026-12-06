import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireSession, sessionRole, unauthorized } from "@/lib/api";
import { getSetupState, shouldShowWizard } from "@/lib/onboarding";

// GET /api/onboarding/state — the first-run wizard's facts for the
// caller's own tenant: menu size, whether setup was finished/skipped,
// and the business basics the wizard's first step confirms. Counts and
// flags only — any signed-in role may read it (the wizard UI gates
// itself by role; the write endpoints carry the real gates).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const role = await sessionRole(session);
  const state = await withTenant(session.tenantId, (client) =>
    getSetupState(client, session.tenantId),
  );
  return NextResponse.json({
    role,
    menuItemCount: state.menuItemCount,
    setupDismissed: state.setupDismissed,
    tenantName: state.tenantName,
    branches: state.branches,
    showWizard: shouldShowWizard(role, state),
  });
}
