// DB access for the Phase 1 stock-truth settings (167) — shared
// by the settings route, the counter route (markdown rule) and the
// purchase-order routes (approval rule). Queries run inside the
// caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailPhase1Settings,
  type RetailPhase1Settings,
  type RetailPhase1SettingsRow,
} from "@/lib/retail-phase1-settings";

export const PHASE1_SETTINGS_COLS =
  "retail_po_approval_required, retail_reorder_enabled, retail_reorder_lead_days, retail_markdown_enabled, retail_markdown_percent, retail_markdown_hours_before_expiry, retail_expiry_warning_days";

export async function fetchRetailPhase1Settings(
  client: PoolClient,
): Promise<RetailPhase1Settings> {
  const res = await client.query(
    `SELECT ${PHASE1_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailPhase1Settings(
    (res.rows[0] ?? null) as RetailPhase1SettingsRow | null,
  );
}
