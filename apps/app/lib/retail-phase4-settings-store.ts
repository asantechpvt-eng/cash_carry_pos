// DB access for the Phase 4 retail settings (168) — shared by the
// settings route, the sale store, the counter route and the role
// gate. Queries run inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailPhase4Settings,
  type RetailPhase4Settings,
  type RetailPhase4SettingsRow,
} from "@/lib/retail-phase4-settings";

export const PHASE4_SETTINGS_COLS =
  "retail_branch_pricing_enabled, retail_department_tills_enabled, retail_roles_enabled";

export async function fetchRetailPhase4Settings(client: PoolClient): Promise<RetailPhase4Settings> {
  const res = await client.query(
    `SELECT ${PHASE4_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailPhase4Settings((res.rows[0] ?? null) as RetailPhase4SettingsRow | null);
}

// Fail-safe variant for the HOT paths (sale, counter preview, role
// gate): if the settings query errors — e.g. migration 168 has not
// been applied yet in the code-before-migration window, or a test
// fake that does not answer the query — every Phase 4 feature stays
// OFF, which is today's behaviour (central prices, departments as
// groups, no role restrictions). Selling must never break because a
// settings read failed. The settings page itself keeps the strict
// fetch above, so the owner sees an honest error there instead of
// silent defaults.
export async function fetchRetailPhase4SettingsSafe(
  client: PoolClient,
): Promise<RetailPhase4Settings> {
  try {
    return await fetchRetailPhase4Settings(client);
  } catch {
    return resolveRetailPhase4Settings(null);
  }
}
