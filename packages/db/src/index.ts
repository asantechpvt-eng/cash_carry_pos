// @asantech/db — the ONLY database entry point for the app.
//
// Tenant isolation model (Blueprint §3):
//   * The app connects as the low-privilege role `pos_app`
//     (NOSUPERUSER, NOBYPASSRLS) via DATABASE_URL_APP.
//   * Every tenant-scoped read/write runs inside `withTenant(...)`, which
//     opens a transaction and sets `app.tenant_id` (SET LOCAL semantics via
//     set_config(..., true)). PostgreSQL Row Level Security policies compare
//     each row's tenant_id against that setting, so a query physically
//     cannot return another tenant's rows.
//   * Login is the one chicken-and-egg case (tenant unknown until the user
//     is found): it goes through the SECURITY DEFINER function
//     `auth_lookup(email)` created in infra/db/init/002_*.sql, which is the
//     single sanctioned cross-tenant read, returning only the credential
//     row for one exact email address.

import { Pool, type PoolClient } from "pg";

let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    const connectionString =
      process.env.DATABASE_URL_APP || process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL_APP (or DATABASE_URL) is not set");
    }
    // Pool size is deployment tuning, not code: PG_POOL_MAX lets the
    // operator widen it (Phase 5 load testing runs 50 concurrent tills
    // through this pool) without a rebuild. Clamped to a sane range —
    // PostgreSQL's own connection budget is the outer wall.
    const max = Number(process.env.PG_POOL_MAX);
    pool = new Pool({
      connectionString,
      max: Number.isFinite(max) && max >= 1 ? Math.min(Math.trunc(max), 50) : 10,
    });
  }
  return pool;
}

/**
 * Run `fn` inside a transaction with the RLS tenant context set.
 * The setting is transaction-local: it can never leak onto a pooled
 * connection used by the next request.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      tenantId,
    ]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface AuthLookupRow {
  user_id: string;
  tenant_id: string;
  full_name: string;
  email: string | null;
  is_active: boolean;
  password_hash: string | null;
  /** Phase 10 (M16): the tenant's platform status — login refuses a
   *  suspended/closed tenant AFTER the password check. */
  tenant_status: string;
  /** Migration 268: the Server account (owner Dec 31, 2026) — login
   *  refuses it everywhere except the offline app on the main
   *  computer itself. Absent on pre-268 databases (undefined =
   *  normal account). */
  is_server_account?: boolean;
}

/** Find the credential row for one email (login only — see header note). */
export async function authLookup(email: string): Promise<AuthLookupRow | null> {
  const { rows } = await getPool().query<AuthLookupRow>(
    "SELECT * FROM auth_lookup($1)",
    [email],
  );
  return rows[0] ?? null;
}

export interface StorefrontLookupRow {
  tenant_id: string;
  tenant_name: string;
}

/**
 * Resolve a public storefront slug to its tenant (Phase 8 — see
 * storefront_lookup() in infra/db/init/009_*.sql). This is the public
 * surface's ONLY cross-tenant read: one exact slug of an active tenant
 * returns just its id + display name; everything after this runs inside
 * withTenant(...) under RLS like any back-office query.
 */
export async function storefrontLookup(
  slug: string,
): Promise<StorefrontLookupRow | null> {
  const { rows } = await getPool().query<StorefrontLookupRow>(
    "SELECT * FROM storefront_lookup($1)",
    [slug],
  );
  return rows[0] ?? null;
}

export interface DeviceLookupRow {
  device_id: string;
  tenant_id: string;
  name: string;
  key_hash: string;
  is_active: boolean;
}

/**
 * Resolve a biometric attendance device by its serial (051 — see
 * device_lookup() in infra/db/init/051_*.sql). The ADMS/iclock push
 * endpoints are the third session-less surface: one exact serial
 * returns just that device's tenant + key hash; callers MUST verify
 * the device key against the hash before running anything inside
 * withTenant(tenant_id).
 */
export async function deviceLookup(
  serial: string,
): Promise<DeviceLookupRow | null> {
  const { rows } = await getPool().query<DeviceLookupRow>(
    "SELECT * FROM device_lookup($1)",
    [serial],
  );
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Platform Admin (Phase 10, M16) — AsanTech's own back office. Like login
// and the storefront, this surface has no tenant context: every call
// goes through a SECURITY DEFINER function created in
// infra/db/init/011_*.sql, and the platform_admins table itself is never
// granted to the app role. Callers MUST hold a verified platform
// session (lib/platform.ts) before touching any of these.
// ---------------------------------------------------------------------------

export interface PlatformLookupRow {
  admin_id: string;
  email: string;
  name: string;
  password_hash: string;
}

/** Find one platform admin's credential row (platform login only). */
export async function platformLookup(
  email: string,
): Promise<PlatformLookupRow | null> {
  const { rows } = await getPool().query<PlatformLookupRow>(
    "SELECT * FROM platform_lookup($1)",
    [email],
  );
  return rows[0] ?? null;
}

export interface PlatformTenantRow {
  tenant_id: string;
  name: string;
  slug: string;
  status: string;
  /** Business type (035; desi 042; bakery + department_store 144):
   *  "restaurant", "retail", "desi_restaurant", "bakery" or
   *  "department_store". */
  business_type: string;
  /**
   * Onboarding template stamp (084): "desi_restaurant" when the
   * tenant was created with the Desi Restaurant template, null for
   * every other tenant (including pre-template desi tenants).
   */
  template: string | null;
  plan_name: string | null;
  monthly_fee_paisa: number;
  created_at: string;
  branches_count: number;
  users_count: number;
  paid_orders_count: number;
}

/** Dashboard aggregates for every tenant (counts, never tenant data). */
export async function platformListTenants(): Promise<PlatformTenantRow[]> {
  const { rows } = await getPool().query<PlatformTenantRow>(
    "SELECT * FROM platform_list_tenants()",
  );
  return rows;
}

export interface PlatformSubscriptionRow {
  tenant_id: string;
  subscription_id: string;
  plan_name: string;
  starts_on: string;
  ends_on: string | null;
  amount_paisa: number | null;
  cancelled: boolean;
  days_remaining: number | null;
}

interface PlatformSubscriptionRawRow
  extends Omit<PlatformSubscriptionRow, "amount_paisa"> {
  // node-pg returns BIGINT as a string.
  amount_paisa: string | number | null;
}

/**
 * Every tenant's CURRENT subscription record (016) for the platform
 * tenants list — AsanTech's own bookkeeping fields only, via the
 * SECURITY DEFINER platform_list_current_subscriptions(). Tenants
 * with no record simply have no row here.
 */
export async function platformListSubscriptions(): Promise<
  PlatformSubscriptionRow[]
> {
  const { rows } = await getPool().query<PlatformSubscriptionRawRow>(
    "SELECT * FROM platform_list_current_subscriptions()",
  );
  return rows.map((r) => ({
    ...r,
    amount_paisa: r.amount_paisa === null ? null : Number(r.amount_paisa),
  }));
}

export interface ProvisionTenantInput {
  name: string;
  slug: string;
  planName: string | null;
  monthlyFeePaisa: number;
  ownerName: string;
  ownerEmail: string;
  /** bcrypt hash — the plaintext password never reaches the database layer. */
  ownerPasswordHash: string;
  /**
   * Legacy onboarding field (015): the PIN system was removed on
   * Dec 31, 2026, so callers pass null and the value is stored as
   * NULL — the provision_tenant parameter itself is unchanged (no
   * destructive migration).
   */
  ownerPinHash?: string | null;
  /**
   * Business type (035; desi 042; bakery + department_store 144):
   * "restaurant" (default), "retail", "desi_restaurant", "bakery"
   * or "department_store". The business-type gate keys off this —
   * see lib/business-type.ts in the app.
   */
  businessType?: string | null;
}

export interface ProvisionTenantResult {
  tenant_id: string;
  branch_id: string;
  owner_user_id: string;
}

/**
 * Create a tenant end-to-end through the Phase 0 provisioning path
 * (one transaction in the database: tenant, default branch, owner role,
 * owner user + credentials, default tenant settings, storefront
 * settings). A duplicate slug raises the tenants.slug unique violation.
 */
export async function provisionTenant(
  input: ProvisionTenantInput,
): Promise<ProvisionTenantResult> {
  const { rows } = await getPool().query<ProvisionTenantResult>(
    "SELECT * FROM provision_tenant($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [
      input.name,
      input.slug,
      input.planName,
      input.monthlyFeePaisa,
      input.ownerName,
      input.ownerEmail,
      input.ownerPasswordHash,
      input.ownerPinHash ?? null,
      input.businessType ?? "restaurant",
    ],
  );
  return rows[0];
}

/** Set a tenant's business type (035; desi 042; bakery + department_store 144). Returns null when not found. */
export async function platformSetTenantBusinessType(
  tenantId: string,
  businessType: "restaurant" | "retail" | "desi_restaurant" | "bakery" | "department_store",
): Promise<{ tenant_id: string; business_type: string } | null> {
  const { rows } = await getPool().query<{
    tenant_id: string;
    business_type: string;
  }>("SELECT * FROM platform_set_tenant_business_type($1,$2)", [
    tenantId,
    businessType,
  ]);
  return rows[0] ?? null;
}

/** Suspend / activate / close a tenant. Returns null when not found. */
export async function platformSetTenantStatus(
  tenantId: string,
  status: "active" | "suspended" | "closed",
): Promise<{ tenant_id: string; status: string } | null> {
  const { rows } = await getPool().query<{ tenant_id: string; status: string }>(
    "SELECT * FROM platform_set_tenant_status($1,$2)",
    [tenantId, status],
  );
  return rows[0] ?? null;
}
