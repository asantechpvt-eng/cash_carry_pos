// ============================================================================
// Bakery locations — the karkhana godown (169, Nov 2026)
// ============================================================================
// Moved out of lib/bakery-store.ts (unchanged logic): the section-stock
// store and the demand store both need the karkhana location, and the
// bakery store itself needs the section-stock store for department
// consumption — keeping the location helper here keeps the dependency
// graph acyclic (no store imports another store that imports it back).
// ============================================================================

import type { PoolClient } from "pg";

export interface KarkhanaLocation {
  id: string;
  name: string;
  kind: string;
}

/**
 * The production store: the Main Branch's store-room location
 * named "Production" first (the legacy name "Karkhana" still
 * matches, so an older tenant keeps working), then any store
 * room on the Main Branch, then any store room at all.
 * Returns null when the tenant has no godown — production then
 * refuses with a plain message instead of guessing a location.
 */
export async function fetchKarkhanaLocation(
  client: PoolClient,
  tenantId: string,
): Promise<KarkhanaLocation | null> {
  const main = await client.query<{ id: string }>(
    "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1",
    [tenantId],
  );
  const mainBranchId = main.rows[0]?.id ?? null;
  if (!mainBranchId) return null;
  const locs = await client.query<{
    id: string;
    name: string;
    kind: string;
    branch_id: string | null;
  }>(
    `SELECT id, name, kind, branch_id FROM stock_locations
      WHERE tenant_id = $1 AND is_active = true ORDER BY name`,
    [tenantId],
  );
  const rows = locs.rows;
  const named =
    rows.find(
      (l) =>
        l.kind === "godown" &&
        l.branch_id === mainBranchId &&
        ["production", "karkhana"].includes(l.name.toLowerCase()),
    ) ??
    rows.find((l) => l.kind === "godown" && l.branch_id === mainBranchId) ??
    rows.find((l) => l.kind === "godown");
  if (!named) return null;
  return { id: named.id, name: named.name, kind: named.kind };
}
