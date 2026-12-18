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
 * ONLY the owner is never branch-bound (owner order, Dec 8, 2026
 * ~14:46 PKT: "cashier k pas to just branch 1 ya branch 2 e ani
 * chahye wo change na kr sky … ye haq to sirf owner ko jona chahye
 * tha" — branch switching is the owner's right only). Every other
 * role — supervisor/manager, cashier, all staff — is bound to
 * their own branch and cannot switch, not even by mistake. The
 * owner row may still carry a branch_id — ignore it, never refuse
 * on it.
 */
export function isHeadOfficeRole(role: string | null | undefined): boolean {
  return (role ?? "").toLowerCase() === "owner";
}

/** True when this user may switch branches — the owner by
 *  default; another role only with the "Change branch"
 *  (branch_switch) tick (owner Dec 16, 2026). */
export function canSwitchBranch(
  role: string | null | undefined,
  permissions?: ReadonlySet<string> | readonly string[] | null,
): boolean {
  if (isHeadOfficeRole(role)) return true;
  if (!permissions) return false;
  const ticked = Array.isArray(permissions)
    ? permissions.includes("branch_switch")
    : (permissions as ReadonlySet<string>).has("branch_switch");
  return ticked && ["supervisor","cashier","counter","salesman","stock_keeper","karigar","accountant","purchaser"].includes((role ?? "").toLowerCase());
}

/**
 * The effective branch binding for one actor: the owner resolves
 * to null (unbound — may work any branch); everyone else keeps
 * their user-row branch, and a non-owner with NO branch on their
 * row defaults to the main branch (Branch 1 — "branch 1 bydefault
 * ho") and is bound there until the owner assigns them a branch
 * in Users. Every store that reads `users.branch_id` for an actor
 * passes it through here first.
 */
export function effectiveActorBranchId(
  role: string | null | undefined,
  userBranchId: string | null,
  mainBranchId: string | null = null,
): string | null {
  if (isHeadOfficeRole(role)) return null;
  return userBranchId ?? mainBranchId;
}

/** The branch lock for one actor, resolved from DB facts. */
export interface ActorBranchLock {
  isOwner: boolean;
  /** May switch branches: owner, or branch_switch ticked. */
  canSwitch: boolean;
  /** The branch a non-owner is bound to; null for the owner (and
   *  when the tenant has no branches at all). */
  boundBranchId: string | null;
  mainBranchId: string | null;
  userBranchId: string | null;
  branches: { id: string; name: string; is_active: boolean }[];
}

/**
 * Pure refusal for an explicit branch request under the lock:
 * absent (null/undefined/"") is never a refusal — it means the
 * actor's own branch; "all" and any other branch are refused for
 * a non-owner. The owner is never refused here (unknown-branch
 * validation stays with each route).
 */
export function branchLockRefused(
  lock: Pick<ActorBranchLock, "isOwner" | "boundBranchId"> &
    Partial<Pick<ActorBranchLock, "canSwitch">>,
  requestedRaw: string | null | undefined,
): string | null {
  if (lock.canSwitch ?? lock.isOwner) return null;
  const requested = (requestedRaw ?? "").trim();
  if (requested === "") return null;
  if (requested === "all" || (lock.boundBranchId !== null && requested !== lock.boundBranchId)) {
    return "Only the owner can switch branches — you can only work in your own branch";
  }
  return null;
}

/** The effective branch filter under the lock: owner absent/"all"
 *  = every branch (null); non-owner always their bound branch. */
export function lockedBranchId(
  lock: Pick<ActorBranchLock, "isOwner" | "boundBranchId"> &
    Partial<Pick<ActorBranchLock, "mainBranchId" | "branches" | "canSwitch">>,
  requestedRaw: string | null | undefined,
): string | null {
  if (!(lock.canSwitch ?? lock.isOwner)) return lock.boundBranchId;
  const requested = (requestedRaw ?? "").trim();
  if (requested === "" || requested === "all") return null;
  // Stale branch id (owner Dec 16: after live-data import the
  // device still held the archived seed branch id — every screen
  // said "Branch not found" and showed empty). An unknown or
  // inactive requested branch falls back to Branch 1, never an
  // empty screen. A real other branch still resolves as asked.
  if (lock.branches && !lock.branches.some((b) => b.id === requested && b.is_active)) {
    return lock.mainBranchId ?? null;
  }
  return requested;
}

/**
 * The branch a money ENTRY (supplier payment, customer receipt,
 * manual return) is stamped with (mixfix A2, Dec 17): an explicit
 * / bound branch wins; else the branch of the actor's open till
 * session that day; else the actor's user-row branch; else the
 * main branch. Never NULL while a branch exists — an owner page
 * payment stamped NULL vanished from every branch drawer (the
 * cash-movements fix, applied to the ledger pages). Pure.
 */
export function resolveEntryBranchId(input: {
  lockedBranchId?: string | null;
  sessionBranchId?: string | null;
  userBranchId?: string | null;
  mainBranchId?: string | null;
}): string | null {
  return (
    input.lockedBranchId ??
    input.sessionBranchId ??
    input.userBranchId ??
    input.mainBranchId ??
    null
  );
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
 * Cross-branch sale rule (spec §3.1 + owner Dec 8 ~14:46): only
 * the owner may sell for any branch. Every other role may only
 * sell for their own branch (their user-row branch, or the main
 * branch when their row carries none). A missing explicit branch
 * means "their own branch" and is never a refusal. Pure — the
 * sale store calls it before any stock moves.
 */
export function crossBranchSaleRefused(args: {
  businessType: string | null;
  requestedBranchId: string | null;
  cashierBranchId: string | null;
  /** The actor's role (lowercase); only the owner is never
   *  refused, even when their user row carries a branch_id. */
  role?: string | null;
  /** Main branch (Branch 1) — the bound branch for a non-owner
   *  whose user row carries no branch. */
  mainBranchId?: string | null;
  /** Loaded ticks — branch_switch grants cross-branch work. */
  permissions?: ReadonlySet<string> | readonly string[] | null;
}): string | null {
  if (!isBranchScopedBusinessType(args.businessType)) return null;
  if (canSwitchBranch(args.role ?? null, args.permissions)) return null;
  if (!args.requestedBranchId) return null;
  const bound = args.cashierBranchId ?? args.mainBranchId ?? null;
  if (!bound) return null;
  if (args.requestedBranchId === bound) return null;
  return "This sale belongs to another branch — staff can only sell stock from their own branch. Only the owner can switch branches";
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
    `SELECT id FROM branches WHERE tenant_id = $1 AND is_active = true
      ORDER BY (name = 'Branch 1') DESC, (code = 'MAIN') DESC, created_at, name
      LIMIT 1`,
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

/** The tenant's main branch id (oldest branch = Branch 1), or null. */
export async function fetchMainBranchId(
  client: PoolClient,
  tenantId: string,
): Promise<string | null> {
  const res = await client.query<{ id: string }>(
    `SELECT id FROM branches WHERE tenant_id = $1 AND is_active = true
      ORDER BY (name = 'Branch 1') DESC, (code = 'MAIN') DESC, created_at, name
      LIMIT 1`,
    [tenantId],
  );
  return res.rows[0]?.id ?? null;
}

/**
 * Resolve one actor's branch lock from the DB (inside the caller's
 * withTenant transaction): the owner is unbound; every other role
 * is bound to their user-row branch, defaulting to the main branch
 * (Branch 1) when their row carries none.
 */
export async function fetchActorBranchLock(
  client: PoolClient,
  tenantId: string,
  userId: string,
  role: string | null | undefined,
): Promise<ActorBranchLock> {
  const user = await client.query<{ branch_id: string | null }>(
    "SELECT branch_id FROM users WHERE id = $1",
    [userId],
  );
  const branches = await client.query<{
    id: string;
    name: string;
    is_active: boolean;
  }>(
    "SELECT id, name, is_active FROM branches WHERE tenant_id = $1 ORDER BY created_at, name",
    [tenantId],
  );
  const activeBranches = branches.rows.filter((b) => b.is_active);
  const mainBranchId =
    activeBranches.find((b) => b.name === "Branch 1")?.id ??
    activeBranches[0]?.id ??
    null;
  const userBranchId = user.rows[0]?.branch_id ?? null;
  const isOwner = isHeadOfficeRole(role);
  // Branch change tick (owner Dec 16): explicit allowed row only;
  // no row = owner-only default, counter bilkul nahi.
  let canSwitch = isOwner;
  if (!isOwner) {
    const tick = await client.query<{ allowed: boolean }>(
      `SELECT allowed FROM retail_user_permissions
        WHERE user_id = $1 AND permission = 'branch_switch'`,
      [userId],
    ).catch(() => ({ rows: [] as { allowed: boolean }[] }));
    canSwitch = canSwitchBranch(
      role,
      tick.rows[0]?.allowed === true ? ["branch_switch"] : [],
    );
  }
  // User-branch fallback (owner Dec 16): a user row pointing at an
  // inactive/missing branch (archived seed branch after import)
  // binds to Branch 1 — never an empty screen.
  const boundBranchId = canSwitch
    ? null
    : userBranchId && activeBranches.some((b) => b.id === userBranchId)
      ? userBranchId
      : mainBranchId;
  return {
    isOwner,
    canSwitch,
    boundBranchId,
    mainBranchId,
    userBranchId,
    branches: branches.rows,
  };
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
 * (speed slice 4, Dec 18) The multi-product twin of
 * fetchBranchFefoBatches for the sale store: ONE locked query for
 * every product on the bill instead of one query (plus an oversell
 * re-query) per product. Differences from the single-product read,
 * both deliberate:
 *   * rows with qty_on_hand <= 0 are INCLUDED and locked too — the
 *     caller filters > 0 for FEFO allocation (the exact pool the
 *     single-product query returned) and reads the full group for
 *     the oversell carrier (last FEFO row) and the true on-hand,
 *     which is what the old oversell re-query fetched separately;
 *   * ORDER BY product_id first makes the lock acquisition order
 *     deterministic across concurrent multi-product bills (the old
 *     per-product loop locked in bill order, so two bills listing
 *     the same products in opposite orders could deadlock).
 * Within each product the FEFO order is unchanged
 * (expiry NULLS LAST, received_at, id), so allocation figures are
 * identical. Products with no batch in scope are absent from the
 * map. An empty product list runs no query.
 */
export async function fetchBranchFefoBatchesForProducts(
  client: PoolClient,
  productIds: readonly string[],
  scope: BranchStockScope,
): Promise<Map<string, { id: string; qty_on_hand: number }[]>> {
  const byProduct = new Map<string, { id: string; qty_on_hand: number }[]>();
  if (productIds.length === 0) return byProduct;
  const clause = branchBatchWhereClause(scope, 2);
  const res = await client.query(
    `SELECT product_id, id, qty_on_hand FROM stock_batches
      WHERE product_id = ANY($1)${clause.sql}
      ORDER BY product_id, expiry_date NULLS LAST, received_at, id
      FOR UPDATE`,
    [productIds, ...clause.params],
  );
  for (const b of res.rows) {
    const productId = b.product_id as string;
    const list = byProduct.get(productId) ?? [];
    list.push({
      id: b.id as string,
      qty_on_hand:
        typeof b.qty_on_hand === "string"
          ? Number(b.qty_on_hand)
          : (b.qty_on_hand as number),
    });
    byProduct.set(productId, list);
  }
  return byProduct;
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
      `SELECT id FROM branches WHERE tenant_id = $1 AND is_active = true
      ORDER BY (name = 'Branch 1') DESC, (code = 'MAIN') DESC, created_at, name
      LIMIT 1`,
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
    `SELECT id FROM branches WHERE tenant_id = $1 AND is_active = true
      ORDER BY (name = 'Branch 1') DESC, (code = 'MAIN') DESC, created_at, name
      LIMIT 1`,
    [tenantId],
  );
  return main.rows[0]?.id ?? null;
}

/** Is this tenant's business type one of the retail family? (Re-export
 *  for store modules that already import from here.) */
export { isRetailFamilyBusinessType };
