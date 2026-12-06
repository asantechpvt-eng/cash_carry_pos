// Provision-time Main Store (migration 162, Bakery + Department
// Store pack D6 provision fix).
//
// The D6 seed found tenants onboarded AFTER migration 157 have ZERO
// stock_locations rows: 157's backfill is one-time, so a fresh
// bakery / department-store / retail tenant is born with nowhere
// for GRN receive / counter FEFO to land. The authoritative fix is
// inside provision_tenant itself (162 recreates the function with
// the guarded insert, atomic with the tenant), plus the same guard
// in platform_set_tenant_business_type for a switch INTO the retail
// family. This module is the testable TS seam for that rule and the
// defence-in-depth call the platform routes make after provisioning:
// if the code ever runs against a DB that has not applied 162 yet
// (a code/schema skew window — the Xona parity deploy proved those
// happen), the tenant still gets its Main Store here. Once 162 has
// run, the call is a no-op: the NOT EXISTS guard + the 041 UNIQUE
// (tenant_id, name) make a repeat insert impossible.
//
// Restaurant / desi_restaurant tenants are out of scope and
// untouched: they never use stock_locations (an 041 retail
// construct; the locations API is retail_catalog-gated, 403 for
// restaurant, and no restaurant/desi flow reads the table), so
// shouldCreateMainStoreOnProvision is false for them and the routes
// never call the ensure helpers for them.
import type { PoolClient } from "pg";
import { isRetailFamilyBusinessType } from "./business-type.ts";

/** The Main Store name (157's backfill, the branches API, and the
 *  D6 seed workaround all use this exact name). */
export const MAIN_STORE_LOCATION_NAME = "Main Store";

/**
 * Pure decision: does a tenant of this business type get a Main
 * Store at provisioning? Exactly the retail family — retail,
 * bakery, department_store. Restaurant / desi / unknown: false.
 */
export function shouldCreateMainStoreOnProvision(
  businessType: unknown,
): boolean {
  return isRetailFamilyBusinessType(businessType);
}

/**
 * Guarded Main Store insert on a KNOWN branch (the platform route
 * passes provision_tenant's returned branch_id — the Main Branch).
 * Inserts kind='store' "Main Store" only when no row of that name
 * exists on the branch yet, and ON CONFLICT (tenant_id, name) DO
 * NOTHING covers the race. Returns true when a row was created,
 * false when one already existed (re-running provisioning, or a
 * 162-created store, never duplicates).
 */
export async function ensureMainStoreLocation(
  client: PoolClient,
  tenantId: string,
  branchId: string,
): Promise<boolean> {
  const res = await client.query(
    `INSERT INTO stock_locations (tenant_id, name, kind, branch_id)
     SELECT $1, $2, 'store', $3
      WHERE NOT EXISTS (
        SELECT 1 FROM stock_locations
         WHERE tenant_id = $1 AND branch_id = $3 AND name = $2
      )
     ON CONFLICT (tenant_id, name) DO NOTHING
     RETURNING id`,
    [tenantId, MAIN_STORE_LOCATION_NAME, branchId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Main-Branch variant for the business-type switch route, which
 * does not know the branch id: resolves the Main Branch (earliest
 * branch, 157's definition) and ensures its Main Store. Returns
 * false when the tenant has no branch at all.
 */
export async function ensureMainStoreOnMainBranch(
  client: PoolClient,
  tenantId: string,
): Promise<boolean> {
  const branch = await client.query(
    `SELECT id FROM branches
      WHERE tenant_id = $1
      ORDER BY created_at, name
      LIMIT 1`,
    [tenantId],
  );
  const branchId = branch.rows[0]?.id;
  if (typeof branchId !== "string") return false;
  return ensureMainStoreLocation(client, tenantId, branchId);
}
