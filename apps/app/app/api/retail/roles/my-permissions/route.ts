import { NextResponse } from "next/server";
import {
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchMyDeniedModules } from "@/lib/retail-roles";
import { fetchMyPermissions } from "@/lib/retail-permissions";
import { RETAIL_PERMISSION_KEYS } from "@/lib/retail-permissions-core";

// GET /api/retail/roles/my-permissions — the caller's denied
// modules, for the sidebar (AppShell hides denied entries). Empty
// when roles are off, the caller is the owner, or nothing is denied.
// This route is deliberately NOT module-gated: it reports the
// caller's own denials, and gating it would be circular. The
// feature gate is retail_catalog (the retail pack) — a restaurant
// session gets the same empty answer through its own 403, never a
// leak.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const deniedModules = await fetchMyDeniedModules(session);
  // Per-user ticks (Dec 9): the sidebar + counter hide what the
  // caller cannot do. Server gates enforce regardless.
  const permissions = await fetchMyPermissions(session);
  const deniedPermissions = RETAIL_PERMISSION_KEYS.filter(
    (k) => !permissions.includes(k),
  );
  return NextResponse.json({ deniedModules, permissions, deniedPermissions });
}
