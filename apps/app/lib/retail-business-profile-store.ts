// DB access for the retail Business Profile (Xona full-parity,
// Nov 2026). Storage is columns that already exist — NO migration:
//   * business name → tenants.name (the receipt's shopName and
//     the shell header read it; the slug is never touched here),
//   * address / phone → the tenant's first active branch
//     (branches.address / branches.phone).
import type { PoolClient } from "pg";
import type {
  BusinessProfilePatch,
  RetailBusinessProfile,
} from "@/lib/retail-business-profile";

export async function fetchBusinessProfile(
  client: PoolClient,
  tenantId: string,
): Promise<RetailBusinessProfile | null> {
  const tenant = await client.query<{ name: string }>(
    "SELECT name FROM tenants WHERE id = $1",
    [tenantId],
  );
  if (tenant.rowCount === 0) return null;
  const branch = await client.query<{
    id: string;
    name: string;
    address: string | null;
    phone: string | null;
  }>(
    `SELECT id, name, address, phone FROM branches
      WHERE tenant_id = $1 AND is_active = true
      ORDER BY created_at LIMIT 1`,
    [tenantId],
  );
  const b = branch.rows[0] ?? null;
  return {
    business_name: tenant.rows[0].name as string,
    branch_id: b?.id ?? null,
    branch_name: b?.name ?? null,
    address: b?.address ?? null,
    phone: b?.phone ?? null,
  };
}

/**
 * Apply a validated patch. Returns the branch the address/phone
 * went to (null when no branch exists — address/phone then have
 * nowhere to land and the caller reports it). The tenant name
 * update never touches the slug.
 */
export async function updateBusinessProfile(
  client: PoolClient,
  tenantId: string,
  patch: BusinessProfilePatch,
): Promise<{ branchId: string | null }> {
  if (patch.businessName !== undefined) {
    await client.query(
      "UPDATE tenants SET name = $2, updated_at = now() WHERE id = $1",
      [tenantId, patch.businessName],
    );
  }
  let branchId: string | null = null;
  if (patch.address !== undefined || patch.phone !== undefined) {
    const branch = await client.query<{ id: string }>(
      `SELECT id FROM branches
        WHERE tenant_id = $1 AND is_active = true
        ORDER BY created_at LIMIT 1`,
      [tenantId],
    );
    branchId = (branch.rows[0]?.id as string) ?? null;
    if (branchId) {
      const sets: string[] = [];
      const values: unknown[] = [branchId];
      if (patch.address !== undefined) {
        values.push(patch.address);
        sets.push(`address = $${values.length}`);
      }
      if (patch.phone !== undefined) {
        values.push(patch.phone);
        sets.push(`phone = $${values.length}`);
      }
      await client.query(
        `UPDATE branches SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`,
        values,
      );
    }
  }
  return { branchId };
}
