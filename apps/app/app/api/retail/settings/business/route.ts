import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  error,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { parseBusinessProfilePatch } from "@/lib/retail-business-profile";
import {
  fetchBusinessProfile,
  updateBusinessProfile,
} from "@/lib/retail-business-profile-store";
import { demoGuard } from "@/lib/demo-guard";

// /api/retail/settings/business (Xona full-parity, Nov 2026) —
// the Business Settings fields the retail suite was missing:
// Business Name, Address, Phone. Owner only, behind
// requireFeature("retail_catalog") (which runs the 035
// business-type gate first, so a restaurant tenant is a 403).
//
// Storage is columns that already exist — NO migration:
// Business Name is tenants.name (the receipt's shopName; the
// slug is never touched), Address/Phone are the first active
// branch's branches.address/branches.phone. Logo, Thank You Note
// and the Scan-to-Pay QR already live on the receipt settings
// route (143) and are NOT duplicated here. A default Sales Person
// name is deliberately NOT stored: the checkout already captures
// Sales Person per sale (145), and a stored default would need a
// new tenant_settings column.
const ROLES = ["owner"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const profile = await withTenant(session.tenantId, (client) =>
    fetchBusinessProfile(client, session.tenantId),
  );
  if (!profile) return error(404, "This shop could not be found.");
  return NextResponse.json({ profile });
}

export async function PATCH(req: Request) {
  const demoBlockedRes = demoGuard();
  if (demoBlockedRes) return demoBlockedRes;
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "settings");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "settings_manage");
  if (permDenied) return permDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const parsed = parseBusinessProfilePatch(body);
  if ("error" in parsed) return badRequest(parsed.error);
  const outcome = await withTenant(session.tenantId, async (client) => {
    const before = await fetchBusinessProfile(client, session.tenantId);
    if (!before) return { profile: null, branchMissing: false };
    const updated = await updateBusinessProfile(client, session.tenantId, parsed.patch);
    const branchMissing =
      (parsed.patch.address !== undefined || parsed.patch.phone !== undefined) &&
      updated.branchId === null;
    const profile = await fetchBusinessProfile(client, session.tenantId);
    await audit(client, session, "retail.business_profile.update", "tenant", session.tenantId, {
      business_name: parsed.patch.businessName ?? before.business_name,
      address_changed: parsed.patch.address !== undefined,
      phone_changed: parsed.patch.phone !== undefined,
    });
    return { profile, branchMissing };
  });
  if (!outcome.profile) return error(404, "This shop could not be found.");
  return NextResponse.json({
    profile: outcome.profile,
    ...(outcome.branchMissing
      ? {
          warning:
            "Business name saved, but the address and phone had no branch to save to — add a branch first.",
        }
      : {}),
  });
}
