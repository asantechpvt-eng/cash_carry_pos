// Server-side tenant feature reads (013) — the enforcement side of
// lib/feature-keys.ts. Every read runs under withTenant(...) RLS, so a
// tenant's rows are only ever visible inside that tenant's context —
// including platform reads/writes, which open the AFFECTED tenant's
// context exactly like platformAudit does.

import { withTenant } from "@asantech/db";
import type { PoolClient } from "pg";
import {
  featureSetFromRows,
  type FeatureKey,
  type FeatureSet,
} from "@/lib/feature-keys";
import {
  applyBusinessTypeGate,
  coerceBusinessType,
  gateFeatureKey,
  offRowsForBusinessType,
  restaurantSuiteAllowed,
  type BusinessType,
} from "@/lib/business-type";

export {
  FEATURE_KEYS,
  FEATURE_LABELS,
  isFeatureKey,
  allFeaturesEnabled,
  featureSetFromRows,
  type FeatureKey,
  type FeatureSet,
} from "@/lib/feature-keys";

export {
  BUSINESS_TYPES,
  BUSINESS_TYPE_LABELS,
  isBusinessType,
  coerceBusinessType,
  RETAIL_FEATURE_KEYS,
  RESTAURANT_ONLY_FEATURE_KEYS,
  DESI_FEATURE_KEYS,
  DESI_PHASE2_OFF_KEYS,
  BAKERY_FEATURE_KEYS,
  DEPARTMENT_FEATURE_KEYS,
  RETAIL_FAMILY_BUSINESS_TYPES,
  isRetailFamilyBusinessType,
  isBakeryFeatureKey,
  isDepartmentFeatureKey,
  isDesiFeatureKey,
  RESTAURANT_SUITE_API_PREFIXES,
  RESTAURANT_SUITE_API_SUBPATHS,
  isRestaurantSuiteApiPath,
  restaurantSuiteAllowed,
  applyBusinessTypeGate,
  gateFeatureKey,
  offRowsForBusinessType,
  type BusinessType,
} from "@/lib/business-type";

/**
 * The tenant's business type (035; desi added 042), inside an open
 * RLS context — the tenants policy confines the read to the
 * context's own row. Unknown/missing values coerce to "restaurant",
 * so retail and desi can never appear by accident.
 */
export async function getTenantBusinessType(
  client: PoolClient,
  tenantId: string,
): Promise<BusinessType> {
  const res = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [tenantId],
  );
  return coerceBusinessType(res.rows[0]?.business_type);
}

/**
 * The tenant's full effective feature set, inside an open RLS
 * context — the stored rows overlaid on the all-enabled default,
 * then passed through the business-type gate (035; desi 042): a
 * restaurant's retail and desi keys, a retail tenant's
 * restaurant-only and desi keys, and a desi tenant's retail keys
 * come back OFF whatever the rows say; a desi tenant's desi keys
 * pass through to their stored rows.
 */
export async function getTenantFeatures(
  client: PoolClient,
  tenantId: string,
): Promise<FeatureSet> {
  const res = await client.query<{ feature_key: string; enabled: boolean }>(
    "SELECT feature_key, enabled FROM tenant_features WHERE tenant_id = $1",
    [tenantId],
  );
  const businessType = await getTenantBusinessType(client, tenantId);
  return applyBusinessTypeGate(featureSetFromRows(res.rows), businessType);
}

/** One feature's effective state, inside an open RLS context. */
export async function featureEnabledWithClient(
  client: PoolClient,
  tenantId: string,
  key: FeatureKey,
): Promise<boolean> {
  const res = await client.query<{ enabled: boolean }>(
    "SELECT enabled FROM tenant_features WHERE tenant_id = $1 AND feature_key = $2",
    [tenantId, key],
  );
  // Absence-means-enabled: no override row = the feature is ON —
  // but the business-type gate runs FIRST (035), so an absent row
  // can never switch the other business family's modules on.
  const stored = res.rows[0]?.enabled ?? true;
  const businessType = await getTenantBusinessType(client, tenantId);
  return gateFeatureKey(key, stored, businessType);
}

/**
 * One feature's effective state using the client's EXISTING RLS
 * context — no tenant id needed because RLS confines the read to the
 * context's tenant. For code that already runs inside withTenant
 * without a session at hand (e.g. lib/till.ts prepareOrder).
 */
export async function featureEnabledInContext(
  client: PoolClient,
  key: FeatureKey,
): Promise<boolean> {
  const res = await client.query<{ enabled: boolean }>(
    "SELECT enabled FROM tenant_features WHERE feature_key = $1",
    [key],
  );
  const stored = res.rows[0]?.enabled ?? true;
  // The business-type gate applies here too (035): RLS confines
  // the tenants read to the context's own row.
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants",
  );
  return gateFeatureKey(
    key,
    stored,
    coerceBusinessType(bt.rows[0]?.business_type),
  );
}

/**
 * Seed the explicit OFF rows for the OTHER business families' keys
 * (035; desi 042) — written when the platform creates a tenant or
 * switches its business type, through the same tenant_features
 * upsert the platform features route uses. The gate in this module
 * already forces these keys off; the rows make the stored state
 * (and the platform Features card) tell the same truth on their
 * own. For a desi tenant the seeded rows are the retail keys plus
 * the Phase 2 desi keys only (see offRowsForBusinessType).
 */
export async function seedBusinessTypeOffRows(
  client: PoolClient,
  tenantId: string,
  businessType: BusinessType,
): Promise<void> {
  for (const row of offRowsForBusinessType(businessType)) {
    await client.query(
      `INSERT INTO tenant_features (tenant_id, feature_key, enabled, updated_at)
       VALUES ($1, $2, false, now())
       ON CONFLICT (tenant_id, feature_key)
       DO UPDATE SET enabled = false, updated_at = now()`,
      [tenantId, row.feature_key],
    );
  }
}

/** One feature's effective state, opening the tenant's RLS context. */
export async function tenantFeatureEnabled(
  tenantId: string,
  key: FeatureKey,
): Promise<boolean> {
  return withTenant(tenantId, (client) =>
    featureEnabledWithClient(client, tenantId, key),
  );
}

/** The tenant's business type, opening the tenant's RLS context. */
export async function tenantBusinessType(
  tenantId: string,
): Promise<BusinessType> {
  return withTenant(tenantId, (client) =>
    getTenantBusinessType(client, tenantId),
  );
}

/**
 * May this tenant use the restaurant suite at all? The business-type
 * dimension of the gate — unlike features it is not absence-means-
 * enabled and has no stored row: business_type alone decides. Used
 * by requireRestaurantTenant (lib/api.ts) for the restaurant-suite
 * API families that have no feature key (menu / till / orders and
 * the other families classified in lib/business-type.ts).
 */
export async function tenantRestaurantSuiteAllowed(
  tenantId: string,
): Promise<boolean> {
  return restaurantSuiteAllowed(await tenantBusinessType(tenantId));
}

/**
 * Is this tenant a bakery? (144, Phase B/D1.) Used by
 * requireBakeryTenant (lib/api.ts) for the /api/bakery/* families
 * that ship in D4 — the karkhana module runs only for bakery
 * tenants, behind the bakery_karkhana feature key as well.
 */
export async function tenantBakeryAllowed(
  tenantId: string,
): Promise<boolean> {
  return (await tenantBusinessType(tenantId)) === "bakery";
}

/**
 * Is this tenant a department store? (144, Phase B/D1.) Used by
 * requireDepartmentStoreTenant (lib/api.ts) for chain-only
 * endpoints — consolidated / multi-branch behaviour runs only for
 * department_store tenants, behind the multi_branch feature key
 * as well.
 */
export async function tenantDepartmentStoreAllowed(
  tenantId: string,
): Promise<boolean> {
  return (await tenantBusinessType(tenantId)) === "department_store";
}
