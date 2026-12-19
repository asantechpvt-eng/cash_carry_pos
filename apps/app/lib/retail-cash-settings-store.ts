// DB access for the cash-truth retail settings (165, Phase 2) —
// shared by the settings route, the counter route and the
// stock-count finalize route. Queries run inside the caller's
// withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailCashSettings,
  type RetailCashSettings,
  type RetailCashSettingsRow,
} from "@/lib/retail-cash-settings";

export const CASH_SETTINGS_COLS =
  "retail_cash_drawer_enabled, retail_idle_lock_minutes, retail_count_variance_threshold_paisa, retail_default_float_paisa, retail_opening_float_from_last_close, retail_block_close_with_held_bills";

export async function fetchRetailCashSettings(client: PoolClient): Promise<RetailCashSettings> {
  const res = await client.query(
    `SELECT ${CASH_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailCashSettings((res.rows[0] ?? null) as RetailCashSettingsRow | null);
}
