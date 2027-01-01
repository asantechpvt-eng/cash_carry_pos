// DB access for the retail counter settings (187, Candela
// completion T4; 190, T7) — shared by the settings route, the
// counter route and the sale store. Queries run inside the
// caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailCounterSettings,
  type RetailCounterSettings,
  type RetailCounterSettingsRow,
} from "@/lib/retail-counter-settings";

export const COUNTER_SETTINGS_COLS =
  "retail_cashier_price_edit_enabled, retail_negative_stock_mode, retail_auto_hold_on_new_enabled, retail_default_salesperson_id, retail_item_wise_salesperson_enabled, retail_separate_line_per_scan, retail_cashier_backdate_enabled, retail_negative_stock_popup_enabled";

export async function fetchRetailCounterSettings(client: PoolClient): Promise<RetailCounterSettings> {
  const res = await client.query(
    `SELECT ${COUNTER_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailCounterSettings((res.rows[0] ?? null) as RetailCounterSettingsRow | null);
}
