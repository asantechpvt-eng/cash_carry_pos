import { redirect } from "next/navigation";
import { withTenant } from "@asantech/db";
import { readSession, type SessionClaims } from "@/lib/auth";
import { getTenantBusinessType } from "@/lib/features";
import {
  restaurantSuiteAllowed,
  type BusinessType,
} from "@/lib/business-type";

// Admin pages require the same full session as the home page:
// signed in AND PIN-verified.
export async function requireAdminSession(): Promise<SessionClaims> {
  const session = await readSession();
  if (!session) redirect("/login");
  if (!session.pinVerified) redirect("/pin");
  return session;
}

/** The session tenant's business type (035 gate). Server pages that
 *  render suite-specific surfaces read it through here so the
 *  business-type dimension is decided in exactly one way. */
export async function sessionBusinessType(
  session: SessionClaims,
): Promise<BusinessType> {
  return withTenant(session.tenantId, (client) =>
    getTenantBusinessType(client, session.tenantId),
  );
}

/** Admin page guard for RESTAURANT-SUITE pages — the settings
 *  subpages (Kitchen & KDS, Service Charges, Delivery Zones,
 *  Storefront, Table QR, the restaurant Receipt studio) and the
 *  suite screens themselves (till, waiter, KDS, rider, orders,
 *  menu, reservations, loyalty, customers, reports, accounting,
 *  expenses, owner dashboard, demands, warehouse, self-orders,
 *  my-section, delivery board): a retail-family tenant (retail /
 *  bakery / department_store) has no such surface — its screens
 *  live under /retail/* — so it is sent back to the Settings home
 *  instead of meeting a restaurant screen by direct URL (owner
 *  Dec 5, 2026: no restaurant mention or mixing in the Cash &
 *  Carry POS). Restaurant and desi_restaurant tenants pass
 *  through untouched. */
export async function requireRestaurantSuitePage(): Promise<SessionClaims> {
  const session = await requireAdminSession();
  const businessType = await sessionBusinessType(session);
  if (!restaurantSuiteAllowed(businessType)) redirect("/settings");
  return session;
}
