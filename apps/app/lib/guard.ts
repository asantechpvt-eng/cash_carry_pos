import { redirect } from "next/navigation";
import { withTenant } from "@asantech/db";
import { readSession, type SessionClaims } from "@/lib/auth";
import { getTenantBusinessType, tenantFeatureEnabled } from "@/lib/features";
import {
  restaurantSuiteAllowed,
  type BusinessType,
} from "@/lib/business-type";

// Admin pages require the same full session as the home page:
// signed in with username + password (the only sign-in step since
// the PIN system was removed on Dec 31, 2026).
export async function requireAdminSession(): Promise<SessionClaims> {
  const session = await readSession();
  if (!session) redirect("/login");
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

/** Admin page guard for BAKERY pages (no-bakery sweep, owner Dec 7
 *  2026): every /bakery/* screen (karkhana, raw materials, recipes,
 *  production, advance orders, bake plan, cakes, deliveries,
 *  leftovers, settings, sections, demands, my section,
 *  performance). A non-bakery tenant has no such surface — its
 *  screens live under /retail/* — so it is sent back Home instead
 *  of meeting a bakery screen (or its bakery-named API 403) by
 *  direct URL. Bakery tenants pass through untouched (role gates
 *  still apply inside the pages / APIs). */
export async function requireBakeryPage(): Promise<SessionClaims> {
  const session = await requireAdminSession();
  const businessType = await sessionBusinessType(session);
  if (businessType !== "bakery") redirect("/");
  return session;
}

/** Admin page guard for BAKERY-OR-DEPARTMENT pages (no-bakery
 *  sweep): /staff/roster. A plain retail (or restaurant) tenant
 *  has no roster surface, so it is sent back Home by direct URL.
 *  Bakery and department_store tenants pass through untouched.
 *  NOTE: /retail/departments used to share this guard — it no
 *  longer does; see requireDepartmentsPage below (Dec 8, 2026,
 *  parent decision A: departments are a retail concept, not
 *  bakery). */
export async function requireBakeryOrDepartmentPage(): Promise<SessionClaims> {
  const session = await requireAdminSession();
  const businessType = await sessionBusinessType(session);
  if (businessType !== "bakery" && businessType !== "department_store")
    redirect("/");
  return session;
}

/** Admin page guard for the DEPARTMENTS page (Dec 8, 2026 —
 *  parent decision A, superseding the Dec 7 no-bakery sweep on
 *  this one page: departments are a RETAIL concept, not bakery —
 *  the owner creates departments for department-wise reports and
 *  the Nimbus filter dropdown, and the Departments page carries
 *  no bakery wording). A department_store passes through as
 *  before, AND a bakery passes through, AND a retail tenant
 *  passes through when its `departments` feature is effectively
 *  enabled (the business-type gate lets the key through for
 *  retail; the stored row decides; absence-means-enabled, so a
 *  tenant with no row passes). The Dec 7 sweep sent every
 *  non-bakery / non-department_store tenant Home from
 *  /retail/departments, which left the sidebar link dead and the
 *  report dropdown empty — the later Dec 7 Nimbus order and the
 *  Dec 8 parent decision make Departments a retail feature.
 *  Restaurant tenants still go Home. */
export async function requireDepartmentsPage(): Promise<SessionClaims> {
  const session = await requireAdminSession();
  const businessType = await sessionBusinessType(session);
  if (businessType === "department_store") return session;
  if (businessType === "bakery") return session;
  if (businessType === "retail") {
    const departments = await tenantFeatureEnabled(
      session.tenantId,
      "departments",
    );
    if (departments) return session;
  }
  redirect("/");
}

/** Admin page guard for the DEPARTMENT-STORE-only page (no-bakery
 *  sweep): /retail/branches. A bakery is single-shop
 *  (multi_branch OFF) and a plain retail tenant has no branches, so
 *  both are sent back Home by direct URL. Only department_store
 *  passes through. NOTE: /retail/branches no longer uses this guard
 *  — see requireBranchesPage below (Dec 8 branch order). */
export async function requireDepartmentStorePage(): Promise<SessionClaims> {
  const session = await requireAdminSession();
  const businessType = await sessionBusinessType(session);
  if (businessType !== "department_store") redirect("/");
  return session;
}

/** Admin page guard for the BRANCHES page (Dec 8, 2026 — owner
 *  order: Cash & Carry runs two branches). A department_store
 *  passes through as before, AND a retail tenant passes through
 *  when its `multi_branch` feature is effectively enabled (the
 *  business-type gate lets the key through for retail; the stored
 *  row decides). The Dec 7 no-bakery sweep sent every
 *  non-department_store tenant Home from /retail/branches, but the
 *  later Dec 8 branch order makes Branches a retail feature for a
 *  multi-branch retail tenant. A bakery stays single-shop
 *  (multi_branch forced OFF) and a plain single-branch retail
 *  tenant still goes Home. (Departments were exempted the same
 *  way by the Dec 8 parent decision A — see
 *  requireDepartmentsPage.) */
export async function requireBranchesPage(): Promise<SessionClaims> {
  const session = await requireAdminSession();
  const businessType = await sessionBusinessType(session);
  if (businessType === "department_store") return session;
  if (businessType === "retail") {
    const multiBranch = await tenantFeatureEnabled(
      session.tenantId,
      "multi_branch",
    );
    if (multiBranch) return session;
  }
  redirect("/");
}
