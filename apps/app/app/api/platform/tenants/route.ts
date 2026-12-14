import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import {
  platformListSubscriptions,
  platformListTenants,
  provisionTenant,
  withTenant,
} from "@asantech/db";
import {
  SLUG_RE,
  platformAudit,
  readPlatformSession,
} from "@/lib/platform";
import { seedBusinessTypeOffRows } from "@/lib/features";
import { parseBakeryOnboarding } from "@/lib/bakery-settings";
import {
  isBusinessType,
  isRetailFamilyBusinessType,
  type BusinessType,
} from "@/lib/business-type";
import { ensureMainStoreLocation } from "@/lib/provision-main-store";
import { isValidPinFormat } from "@/lib/pin";
import {
  deriveSubscriptionStatus,
  type SubscriptionBadge,
} from "@/lib/subscriptions";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// GET /api/platform/tenants — the dashboard list: every tenant with
// its subscription fields and counts (aggregates only, via the
// SECURITY DEFINER platform_list_tenants()), plus each tenant's
// CURRENT subscription record (016) as a badge — plan, derived status
// and days remaining; null when the tenant has no record yet.
export async function GET() {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const [tenants, subscriptions] = await Promise.all([
    platformListTenants(),
    platformListSubscriptions(),
  ]);
  const byTenant = new Map<string, SubscriptionBadge>(
    subscriptions.map((s) => [
      s.tenant_id,
      {
        planName: s.plan_name,
        status: deriveSubscriptionStatus({
          endsOn: s.ends_on,
          daysRemaining: s.days_remaining,
          cancelled: s.cancelled,
        }),
        daysRemaining: s.days_remaining,
        endsOn: s.ends_on,
      },
    ]),
  );
  return NextResponse.json({
    tenants: tenants.map((t) => ({
      ...t,
      subscription: byTenant.get(t.tenant_id) ?? null,
    })),
  });
}

// POST /api/platform/tenants — onboard a business end-to-end.
// Body: { name, slug, planName?, monthlyFeePaisa?, ownerName,
//         ownerEmail, ownerPassword, ownerPin?, businessType?,
//         bakeryKarkhanaEnabled?, bakeryShelfLifeDefaultDays? }
// businessType (035; desi 042; bakery + department_store 144) is
// "restaurant" (the default), "retail", "desi_restaurant",
// "bakery" or "department_store"; it is the tenant's PRIMARY module
// gate (lib/business-type.ts), and the other families' feature
// keys are seeded OFF below. A bakery tenant also stores its
// karkhana on/off (default ON) and default shelf-life days
// (default 7) in tenant_settings, used by the karkhana module
// (D4); the fields are ignored for every other business type.
// ownerPin is OPTIONAL (015): when given (4–6 digits) the new owner
// can unlock PIN-gated areas from their first sign-in; when omitted
// the owner sets their own PIN via /api/auth/pin/set. Either way only
// the bcrypt hash ever leaves this handler.
// Provisioning runs the Phase 0 path in ONE database transaction
// (tenant, Main Branch, owner role + user, default settings,
// storefront settings). The owner's password is bcrypt-hashed here
// and never stored or logged in plaintext. Every refusal is loud:
// bad slug format, weak password, duplicate slug (409), duplicate
// owner email inside the new tenant is impossible (fresh tenant).
export async function POST(req: Request) {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const slug = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
  const ownerName = typeof body.ownerName === "string" ? body.ownerName.trim() : "";
  const ownerEmail = typeof body.ownerEmail === "string" ? body.ownerEmail.trim() : "";
  const ownerPassword = typeof body.ownerPassword === "string" ? body.ownerPassword : "";
  const ownerPin = typeof body.ownerPin === "string" ? body.ownerPin : "";
  const planName =
    typeof body.planName === "string" && body.planName.trim()
      ? body.planName.trim()
      : null;
  const businessType: BusinessType =
    body.businessType === undefined
      ? "restaurant"
      : (body.businessType as BusinessType);
  if (!isBusinessType(businessType)) {
    return NextResponse.json(
      { error: "businessType must be restaurant, retail, desi_restaurant, bakery or department_store", code: "BUSINESS_TYPE_INVALID" },
      { status: 400 },
    );
  }
  // (154) Bakery-only onboarding fields: karkhana on/off +
  // default shelf-life days (1–365). Parsed here so a bad value
  // fails the whole onboard with a plain 400, never a half-made
  // tenant; ignored for every other business type.
  const bakeryOnboarding =
    businessType === "bakery" ? parseBakeryOnboarding(body) : null;
  if (bakeryOnboarding && "error" in bakeryOnboarding) {
    return NextResponse.json({ error: bakeryOnboarding.error }, { status: 400 });
  }
  const monthlyFeePaisa = body.monthlyFeePaisa ?? 0;
  if (!name || name.length > 160) {
    return NextResponse.json({ error: "Restaurant name is required" }, { status: 400 });
  }
  if (!SLUG_RE.test(slug)) {
    return NextResponse.json(
      {
        error:
          "Slug must be 3–40 characters of lowercase letters, digits and hyphens, starting and ending with a letter or digit",
        code: "SLUG_INVALID",
      },
      { status: 400 },
    );
  }
  if (!ownerName) {
    return NextResponse.json({ error: "Owner name is required" }, { status: 400 });
  }
  if (!EMAIL_RE.test(ownerEmail)) {
    return NextResponse.json({ error: "Owner email is invalid" }, { status: 400 });
  }
  if (ownerPassword.length < 4) {
    return NextResponse.json(
      { error: "Owner password must be at least 4 characters", code: "PASSWORD_WEAK" },
      { status: 400 },
    );
  }
  if (ownerPin && !isValidPinFormat(ownerPin)) {
    return NextResponse.json(
      { error: "Owner PIN must be 4–6 digits", code: "PIN_INVALID" },
      { status: 400 },
    );
  }
  if (!Number.isInteger(monthlyFeePaisa) || (monthlyFeePaisa as number) < 0) {
    return NextResponse.json(
      { error: "monthlyFeePaisa must be a non-negative integer" },
      { status: 400 },
    );
  }

  const passwordHash = await bcrypt.hash(ownerPassword, 10);
  const pinHash = ownerPin ? await bcrypt.hash(ownerPin, 10) : null;
  let created;
  try {
    created = await provisionTenant({
      name,
      slug,
      planName,
      monthlyFeePaisa: monthlyFeePaisa as number,
      ownerName,
      ownerEmail,
      ownerPasswordHash: passwordHash,
      ownerPinHash: pinHash,
      businessType,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/tenants_slug_key|slug/i.test(message) && /unique|duplicate/i.test(message)) {
      return NextResponse.json(
        {
          error: `The slug "${slug}" is already taken — pick another one`,
          code: "SLUG_TAKEN",
        },
        { status: 409 },
      );
    }
    throw err;
  }
  // Business-type seeding (035; desi 042; template 084): the OTHER
  // families' feature keys get explicit OFF rows, so the stored state
  // matches the gate — a retail tenant starts with the restaurant-only
  // and desi keys OFF, a restaurant with the retail and desi keys OFF.
  // A desi tenant SKIPS this step: provision_tenant already wrote
  // the full 24-row Desi template inside the same transaction
  // (migration 084), and this seeder would flip the template's
  // desi_special_orders + desi_buffet ON rows back OFF. Written
  // inside the new tenant's RLS context, the same door the features
  // route uses.
  if (businessType !== "desi_restaurant") {
    await withTenant(created.tenant_id, (client) =>
      seedBusinessTypeOffRows(client, created.tenant_id, businessType),
    );
  }
  // (162) Defence-in-depth for the Main Store: provision_tenant
  // creates it atomically, but if this code ever runs against a DB
  // that has not applied 152 yet (a code/schema skew window), the
  // tenant would still be born with nowhere to receive stock. The
  // guarded insert is a no-op once 152 has run (NOT EXISTS + the
  // 041 UNIQUE), so repeating it here is safe. Restaurant / desi
  // tenants never use stock_locations and skip this entirely.
  if (isRetailFamilyBusinessType(businessType)) {
    await withTenant(created.tenant_id, (client) =>
      ensureMainStoreLocation(client, created.tenant_id, created.branch_id),
    );
  }
  // (154) Bakery settings: karkhana on/off + default shelf-life
  // days, written inside the new tenant's RLS context next to the
  // off-rows above. provision_tenant already created the
  // tenant_settings row, so this is a plain upsert of the two
  // columns; a bakery's defaults are ON / 7 days when the caller
  // sent nothing (the parse above supplies them).
  if (bakeryOnboarding && !("error" in bakeryOnboarding)) {
    await withTenant(created.tenant_id, (client) =>
      client.query(
        `INSERT INTO tenant_settings
           (tenant_id, bakery_karkhana_enabled, bakery_shelf_life_default_days)
         VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE SET
           bakery_karkhana_enabled = EXCLUDED.bakery_karkhana_enabled,
           bakery_shelf_life_default_days = EXCLUDED.bakery_shelf_life_default_days`,
        [
          created.tenant_id,
          bakeryOnboarding.karkhanaEnabled,
          bakeryOnboarding.shelfLifeDefaultDays,
        ],
      ),
    );
  }
  await platformAudit(created.tenant_id, admin, "platform.tenant_create", created.tenant_id, {
    name, slug, plan_name: planName, monthly_fee_paisa: monthlyFeePaisa,
    business_type: businessType,
    owner_email: ownerEmail, owner_pin_set: Boolean(pinHash),
  });
  const tenants = await platformListTenants();
  const tenant = tenants.find((t) => t.tenant_id === created.tenant_id) ?? null;
  return NextResponse.json({ tenant, created }, { status: 201 });
}
