// Shared queries for PLATFORM staff management (the /api/platform
// staff routes). Everything runs through the platform doors: tenant
// existence via platform_list_tenants(), row work inside
// withTenant(tenant) so RLS scopes every read/write to the tenant in
// the URL — a platform caller can never touch another tenant's staff
// through these helpers, and hashes are never selected: pin_set is a
// boolean derived in SQL, password material never leaves the DB.

import { platformListTenants, withTenant } from "@asantech/db";
import type { PoolClient } from "pg";

export interface StaffRow {
  id: string;
  name: string;
  email: string | null;
  role: string | null;
  is_active: boolean;
  pin_set: boolean;
  created_at: string;
}

export async function platformTenantExists(id: string): Promise<boolean> {
  const tenants = await platformListTenants();
  return tenants.some((t) => t.tenant_id === id);
}

const STAFF_SELECT = `
  SELECT u.id, u.full_name AS name, u.email,
         lower(r.name) AS role, u.is_active,
         (c.pin_hash IS NOT NULL) AS pin_set, u.created_at
    FROM users u
    LEFT JOIN roles r ON r.id = u.role_id
    LEFT JOIN user_credentials c ON c.user_id = u.id`;

export async function listStaff(tenantId: string): Promise<StaffRow[]> {
  return withTenant(tenantId, async (client) => {
    const { rows } = await client.query<StaffRow>(
      `${STAFF_SELECT} ORDER BY u.created_at ASC, u.full_name ASC`,
    );
    return rows;
  });
}

export async function fetchStaffRow(
  client: PoolClient,
  userId: string,
): Promise<StaffRow | null> {
  const { rows } = await client.query<StaffRow>(
    `${STAFF_SELECT} WHERE u.id = $1`,
    [userId],
  );
  return rows[0] ?? null;
}
