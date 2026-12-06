import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  forbidden,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { getAdvancesView } from "@/lib/payroll";

// GET /api/payroll/advances/mine — MY salary advances, view-only.
//
// Self-scoped sibling of leaves/mine and attendance/mine (owner
// addition, Oct 19 2026): a staff member sees their OWN advances —
// what they took, what the last salary settled, what is still owed —
// so a deduction never surprises them. Advances are money, and the
// payroll family is owner-only + PIN, but a member reading their OWN
// ledger follows the established self-service carve-out (own data
// only, bound to session.userId in SQL). Naming another member is a
// loud 403; there is no write verb on this route at all — advances
// are managed in Payroll & HR / Accounting as before.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "payroll");
  if (featureDenied) return featureDenied;

  const askedFor = new URL(req.url).searchParams.get("userId");
  if (askedFor !== null && askedFor !== session.userId) {
    return forbidden("You can only view your own advances");
  }

  const view = await withTenant(session.tenantId, (client) =>
    getAdvancesView(client, session.userId),
  );
  return NextResponse.json(view);
}
