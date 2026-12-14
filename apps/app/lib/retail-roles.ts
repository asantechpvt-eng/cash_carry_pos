// Server gate for the retail-family role / permission matrix
// (Phase 4, migration 168) — the pure core lives in
// lib/retail-roles-core.ts; this file holds only the DB-backed
// checks, so the core stays testable with node --test.

import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { sessionRole, type SessionClaims } from "@/lib/api";
import { fetchRetailPhase4SettingsSafe } from "@/lib/retail-phase4-settings-store";
import {
  isRetailMatrixRole,
  normalizeRetailRole,
  retailModuleLabel,
  type RetailModuleKey,
  type RolePermissionRow,
} from "@/lib/retail-roles-core";

// ---------------------------------------------------------------------------
// Server gate — call after requireFeature in every /api/retail/* and
// /api/bakery/* route. Returns a 403 (code ROLE_DENIED) when the
// tenant has roles enabled and the caller's role is denied this
// module; null when the request may proceed.
// ---------------------------------------------------------------------------

export async function requireRetailModule(
  session: SessionClaims,
  module: RetailModuleKey,
): Promise<NextResponse | null> {
  const role = normalizeRetailRole(await sessionRole(session));
  if (!role || role === "owner") return null;
  if (!isRetailMatrixRole(role)) return null;
  const denied = await withTenant(session.tenantId, async (client) => {
    const settings = await fetchRetailPhase4SettingsSafe(client);
    if (!settings.retail_roles_enabled) return null;
    const res = await client.query(
      `SELECT role, module, allowed FROM retail_role_permissions
        WHERE role = $1 AND module = $2`,
      [role, module],
    );
    const row = res.rows[0] as RolePermissionRow | undefined;
    if (!row || row.allowed !== false) return null;
    return new Set([`${role}:${module}`]);
  });
  if (!denied) return null;
  return NextResponse.json(
    {
      error: `You do not have access to ${retailModuleLabel(module)}`,
      code: "ROLE_DENIED",
      module,
    },
    { status: 403 },
  );
}

/** The caller's denied modules, for the sidebar (GET
 *  /api/retail/roles/my-permissions). Empty when roles are off, the
 *  caller is the owner, or nothing is denied. */
export async function fetchMyDeniedModules(
  session: SessionClaims,
): Promise<string[]> {
  const role = normalizeRetailRole(await sessionRole(session));
  if (!role || role === "owner") return [];
  if (!isRetailMatrixRole(role)) return [];
  return withTenant(session.tenantId, async (client) => {
    const settings = await fetchRetailPhase4SettingsSafe(client);
    if (!settings.retail_roles_enabled) return [];
    const res = await client.query(
      `SELECT module FROM retail_role_permissions
        WHERE role = $1 AND allowed = false`,
      [role],
    );
    return (res.rows as { module: string }[]).map((r) => r.module);
  });
}
