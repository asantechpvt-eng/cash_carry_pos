// Server gate for per-user permission ticks (owner Dec 9, 2026 —
// Nimbus copy 3/5). Pure definitions / legacy / preset / grant
// rules live in lib/retail-permissions-core.ts; this file holds
// only the DB-backed checks, so the core stays testable.
//
// requirePermission(session, key): 403 (code PERMISSION_DENIED)
// when the caller's effective ticks do not include the key; null
// when the request may proceed. The owner always passes. A role
// outside the retail matrix (waiter, kitchen, rider, …) always
// passes — their access is governed by the existing gates and
// ticks never restrict them (restaurant tenants are untouched:
// no rows are ever stored for them, and their roles have no
// legacy set here to fall back to).

import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import { withTenant } from "@asantech/db";
import { sessionRole, type SessionClaims } from "@/lib/api";
import { isRetailMatrixRole, normalizeRetailRole } from "@/lib/retail-roles-core";
import {
  effectivePermissions,
  permissionLabel,
  RETAIL_PERMISSION_KEYS,
  type UserPermissionRow,
} from "@/lib/retail-permissions-core";

function forbiddenTick(key: string): NextResponse {
  return NextResponse.json(
    {
      error: `You do not have permission: ${permissionLabel(key)}. Ask the owner to tick it for you in Users.`,
      code: "PERMISSION_DENIED",
      permission: key,
    },
    { status: 403 },
  );
}

export async function fetchUserPermissionRows(
  client: PoolClient,
  userId: string,
): Promise<UserPermissionRow[]> {
  const res = await client.query(
    `SELECT permission, allowed FROM retail_user_permissions
      WHERE user_id = $1`,
    [userId],
  );
  return res.rows as UserPermissionRow[];
}

/** The caller's effective ticks (owner = all). Fail closed
 *  (owner Dec 19, 2026): an unknown / non-matrix role gets NO
 *  ticks, never all — a Counter login must not inherit admin
 *  access from a missing role row. */
export async function fetchMyPermissions(
  session: SessionClaims,
): Promise<string[]> {
  const role = normalizeRetailRole(await sessionRole(session));
  if (role === "owner") return [...RETAIL_PERMISSION_KEYS];
  if (!role || !isRetailMatrixRole(role)) return [];
  return withTenant(session.tenantId, async (client) => {
    const rows = await fetchUserPermissionRows(client, session.userId);
    return effectivePermissions(role, rows);
  });
}

export async function requirePermission(
  session: SessionClaims,
  key: string,
): Promise<NextResponse | null> {
  const role = normalizeRetailRole(await sessionRole(session));
  if (!role) return forbiddenTick(key);
  if (role === "owner" || !isRetailMatrixRole(role)) return null;
  const mine = await fetchMyPermissions(session);
  if (mine.includes(key)) return null;
  return NextResponse.json(
    {
      error: `You do not have permission: ${permissionLabel(key)}. Ask the owner to tick it for you in Users.`,
      code: "PERMISSION_DENIED",
      permission: key,
    },
    { status: 403 },
  );
}

/** Does the caller hold this tick? (Profit/margin field gates.) */
export async function hasPermission(
  session: SessionClaims,
  key: string,
): Promise<boolean> {
  return (await fetchMyPermissions(session)).includes(key);
}

/** First denied tick of a set (sale payloads need several). */
export async function requirePermissions(
  session: SessionClaims,
  keys: readonly string[],
): Promise<NextResponse | null> {
  const role = normalizeRetailRole(await sessionRole(session));
  if (!role) return forbiddenTick(keys[0] ?? "sell");
  if (role === "owner" || !isRetailMatrixRole(role)) return null;
  const mine = new Set(await fetchMyPermissions(session));
  for (const key of keys) {
    if (!mine.has(key)) {
      return NextResponse.json(
        {
          error: `You do not have permission: ${permissionLabel(key)}. Ask the owner to tick it for you in Users.`,
          code: "PERMISSION_DENIED",
          permission: key,
        },
        { status: 403 },
      );
    }
  }
  return null;
}

/** Pass when the caller holds ANY of the ticks (shared read
 *  surfaces: the counter catalog, purchase lists, ledgers). */
export async function requireAnyPermission(
  session: SessionClaims,
  keys: readonly string[],
): Promise<NextResponse | null> {
  const role = normalizeRetailRole(await sessionRole(session));
  if (!role) return forbiddenTick(keys[0] ?? "sell");
  if (role === "owner" || !isRetailMatrixRole(role)) return null;
  const mine = new Set(await fetchMyPermissions(session));
  if (keys.some((k) => mine.has(k))) return null;
  return NextResponse.json(
    {
      error: `You do not have permission: ${keys.map(permissionLabel).join(" / ")}. Ask the owner to tick it for you in Users.`,
      code: "PERMISSION_DENIED",
      permission: keys[0],
    },
    { status: 403 },
  );
}

/** Store a user's full tick set (one row per permission, so an
 *  untick is explicit). Caller validates the grant first and
 *  audit-logs before/after in the same transaction. */
export async function storeUserPermissions(
  client: PoolClient,
  tenantId: string,
  userId: string,
  ticks: readonly string[],
): Promise<void> {
  const ticked = new Set(ticks);
  for (const key of RETAIL_PERMISSION_KEYS) {
    await client.query(
      `INSERT INTO retail_user_permissions (tenant_id, user_id, permission, allowed, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (tenant_id, user_id, permission)
       DO UPDATE SET allowed = EXCLUDED.allowed, updated_at = now()`,
      [tenantId, userId, key, ticked.has(key)],
    );
  }
}
