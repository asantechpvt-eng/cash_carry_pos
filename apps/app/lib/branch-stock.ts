// Branch-scoped stock (144/147, Phase B/D1, spec §3.1) — the one
// hard change of the pack. Until 041, sales sold pooled stock across
// ALL locations and GRN receive landed in the main store (NULL
// location). A chain cannot run on pooled stock, so for bakery,
// department_store AND retail tenants (Dec 8, 2026 — owner order:
// Cash & Carry runs two branches, Branch 1 / Branch 2):
//   * every stock_locations row belongs to exactly one branch
//     (147 backfilled a "Main Store" location per branch and mapped
//     the legacy NULL-location pool onto the Main Branch's store);
//   * counter FEFO deducts ONLY from the cashier's branch locations
//     (users.branch_id); a cross-branch sale is refused with a plain
//     403, never a silent pool;
//   * GRN receive lands in a location of the receiving branch.
// Plain retail was UNCHANGED until Dec 8, 2026: its FEFO stayed
// pooled and its GRN receive stayed location-free. That changes
// with the branch switcher — retail is now branch-scoped exactly
// like bakery / department_store. Single-branch retail tenants
// are unaffected in practice: their one branch IS the Main Branch,
// whose scope includes the legacy NULL pool (see below).
//
// This file holds the pure scope rules plus the small DB readers the
// stores use. The pure parts are unit-testable without a database
// (lib/branch-stock.test.ts drives them through a fake client);
// the stores (retail-sale-store, retail-stock-store,
// retail-transfer-store) call resolveBranchStockScope and then use
// the scope in their SQL.

import type { PoolClient } from "pg";
import { isRetailFamilyBusinessType } from "./business-type.ts";

/** Business types whose stock is branch-scoped (never pooled). */
export function isBranchScopedBusinessType(value: unknown): boolean {
  return (
    value === "bakery" || value === "department_store" || value === "retail"
  );
}

/**
 * Head-office roles are never branch-bound: owner / supervisor see
 * and work ALL branches (owner order, Dec 8, 2026 — the owner sees
 * Branch 1, Branch 2 and the consolidated view). Branch binding
 * applies to branch staff (cashiers and other limited roles).
 * The user row may still carry a branch_id for a head-office user
 * (the live owner row does) — the binding rules below must ignore
 * it, never refuse on it.
 */
export function isHeadOfficeRole(role: string | null | undefined): boolean {
  const r = (role ?? "").toLowerCase();
  return r === "owner" || r === "supervisor";
}

/**
 * The effective branch binding for one actor: head-office roles
 * resolve to null (unbound — may work any branch); everyone else
 * keeps their user-row branch. Every store that reads
 * `users.branch_id` for an actor passes it through here first.
 */
export function effectiveActorBranchId(
  role: string | null | undefined,
  userBranchId: string | null,
): string | null {
  return isHeadOfficeRole(role) ? null : userBranchId;
}

/** A batch row as the FEFO queries return it. */
export interface BranchBatchRow {
  id: string;
  qty_on_hand: number;
  location_id: string | null;
}

/**
 * The resolved scope for one branch's stock: the location ids that
 * belong to the branch, plus whether the legacy NULL-location pool
 * counts as this branch's stock. The NULL pool belongs to the Main
 * Branch ONLY (147 mapped every NULL batch onto the Main Branch's
 * Main Store location, so after the migration no NULL batch should
 * exist — includeNullPool is the belt for rows created before the
 * migration ran or by a legacy retail receive).
 */
export interface BranchStockScope {
  scoped: boolean;
  branchId: string | null;
  locationIds: string[];
  includeNullPool: boolean;
}

/**
 * Pure scope resolution from already-fetched facts: the tenant's
 * business type, the branch being sold/received into, the tenant's
 * Main Branch id, and every (location, branch) pair. Retail (and
 * any non-scoped type) resolves to scoped:false — the caller then
 * runs its pooled query exactly as before.
 */
export function resolveBranchStockScopePure(args: {
  businessType: string | null;
  branchId: string | null;
  mainBranchId: string | null;
  locations: { id: string; branch_id: string | null }[];
}): BranchStockScope {
  const scoped = isBranchScopedBusinessType(args.businessType);
  if (!scoped || !args.branchId) {
    return { scoped: false, branchId: args.branchId, locationIds: [], includeNullPool: false };
  }
  const locationIds = args.locations
    .filter((l) => l.branch_id === args.branchId)
    .map((l) => l.id);
  return {
    scoped: true,
    branchId: args.branchId,
    locationIds,
    // The NULL pool is the Main Branch's pool only.
    includeNullPool: args.mainBranchId !== null && args.branchId === args.mainBranchId,
  };
}

/**
 * Pure in-memory filter: which of these batches may a branch sell?
 * The FEFO SQL applies the same rule (see branchBatchWhereClause);
 * this is the testable twin that proves Branch A never touches
 * Branch B's stock, and the guard the sale store applies to a
 * batch pool it already holds.
 */
export function filterBatchesToBranch(
  batches: BranchBatchRow[],
  scope: BranchStockScope,
): BranchBatchRow[] {
  if (!scope.scoped) return batches;
  const ids = new Set(scope.locationIds);
  return batches.filter(
    (b) =>
      (b.location_id !== null && ids.has(b.location_id)) ||
      (b.location_id === null && scope.includeNullPool),
  );
}

/**
 * The SQL fragment a batch query appends for a scoped branch
 * (parameterised — the caller binds locationIds as a Postgres array
 * at $start). Unscoped callers get an empty fragment and run their
 * pooled query unchanged.
 *   scoped, locations [L1, L2], NULL pool in:  AND (location_id = ANY($n) OR location_id IS NULL)
 *   scoped, locations [L1], NULL pool out:    AND location_id = ANY($n)
 *   scoped, no locations at all:              AND FALSE (the branch has no store yet — it sells nothing)
 */
export function branchBatchWhereClause(
  scope: BranchStockScope,
  paramStart: number,
): { sql: string; params: unknown[] } {
  if (!scope.scoped) return { sql: "", params: [] };
  if (scope.locationIds.length === 0 && !scope.includeNullPool) {
    return { sql: " AND FALSE", params: [] };
  }
  if (scope.includeNullPool) {
    return {
      sql: ` AND (location_id = ANY($${paramStart}) OR location_id IS NULL)`,
      params: [scope.locationIds],
    };
  }
  return {
    sql: ` AND location_id = ANY($${paramStart})`,
    params: [scope.locationIds],
  };
}

/**
 * Cross-branch sale rule (spec §3.1): a cashier whose user row
 * carries a branch may only sell for THAT branch. Head-office staff
 * (owner/supervisor — `role`, or no branch on their user row) may
 * sell for any branch. A missing explicit branch means "the
 * cashier's own branch" and is never a refusal. Pure — the sale
 * store calls it before any stock moves.
 */
export function crossBranchSaleRefused(args: {
  businessType: string | null;
  requestedBranchId: string | null;
  cashierBranchId: string | null;
  /** The actor's role (lowercase); owner/supervisor are never
   *  refused even when their user row carries a branch_id. */
  role?: string | null;
}): string | null {
  if (!isBranchScopedBusinessType(args.businessType)) return null;
  if (isHeadOfficeRole(args.role ?? null)) return null;
  if (!args.requestedBranchId) return null;
  if (!args.cashierBranchId) return null;
  if (args.requestedBranchId === args.cashierBranchId) return null;
  return "This sale belongs to another branch — a cashier can only sell stock from their own branch";
}

// ---------------------------------------------------------------------------
// DB readers (run inside the caller's withTenant transaction).
// ---------------------------------------------------------------------------

/** The tenant's business type + Main Branch + location map, in one
 *  round of reads — everything resolveBranchStockScopePure needs. */
export async function resolveBranchStockScope(
  client: PoolClient,
  tenantId: string,
  branchId: string | null,
): Promise<BranchStockScope> {
  const bt = await client.query<{ business_type: string | null }>(
    "SELECT business_type FROM tenants WHERE id = $1",
    [tenantId],
  );
  const businessType = bt.rows[0]?.business_type ?? null;
  if (!isBranchScopedBusinessType(businessType) || !branchId) {
    return {
      scoped: false,
      branchId,
      locationIds: [],
      includeNullPool: false,
    };
  }
  const main = await client.query<{ id: string }>(
    "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1",
    [tenantId],
  );
  const locations = await client.query<{ id: string; branch_id: string | null }>(
    "SELECT id, branch_id FROM stock_locations WHERE tenant_id = $1",
    [tenantId],
  );
  return resolveBranchStockScopePure({
    businessType,
    branchId,
    mainBranchId: main.rows[0]?.id ?? null,
    locations: locations.rows,
  });
}

/**
 * A product's FEFO batch pool for one branch, locked FOR UPDATE in
 * expiry order — the branch-scoped twin of the pooled query in
 * retail-sale-store.createRetailSale. For an unscoped tenant (or a
 * null branch) this is exactly the pooled query, so retail
 * behaviour is byte-identical.
 */
export async function fetchBranchFefoBatches(
  client: PoolClient,
  productId: string,
  scope: BranchStockScope,
): Promise<{ id: string; qty_on_hand: number }[]> {
  const clause = branchBatchWhereClause(scope, 2);
  const res = await client.query(
    `SELECT id, qty_on_hand FROM stock_batches
      WHERE product_id = $1 AND qty_on_hand > 0${clause.sql}
      ORDER BY expiry_date NULLS LAST, received_at, id
      FOR UPDATE`,
    [productId, ...clause.params],
  );
  return res.rows.map((b) => ({
    id: b.id as string,
    qty_on_hand: typeof b.qty_on_hand === "string" ? Number(b.qty_on_hand) : (b.qty_on_hand as number),
  }));
}

/**
 * The branch a location belongs to: NULL location = the Main Store
 * pool, which is the Main Branch's (157). Returns null when the
 * location does not exist or the tenant has no branches.
 */
export async function branchOfLocation(
  client: PoolClient,
  tenantId: string,
  locationId: string | null,
): Promise<string | null> {
  if (locationId === null) {
    const main = await client.query<{ id: string }>(
      "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1",
      [tenantId],
    );
    return main.rows[0]?.id ?? null;
  }
  const res = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM stock_locations WHERE id = $1 AND tenant_id = $2",
    [locationId, tenantId],
  );
  if (res.rowCount === 0) return null;
  if (res.rows[0].branch_id) return res.rows[0].branch_id;
  // A legacy NULL-branch location is the Main Branch's store.
  const main = await client.query<{ id: string }>(
    "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1",
    [tenantId],
  );
  return main.rows[0]?.id ?? null;
}

/** Is this tenant's business type one of the retail family? (Re-export
 *  for store modules that already import from here.) */
export { isRetailFamilyBusinessType };
