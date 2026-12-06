// DB access for the Wave 2 retail settings (061–064) — shared by
// the settings route, the sale store, the counter route and the
// day-close / credit routes. Queries run inside the caller's
// withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailWave2Settings,
  type RetailWave2Settings,
  type RetailWave2SettingsRow,
} from "@/lib/retail-wave2-settings";

export const WAVE2_SETTINGS_COLS =
  "retail_schemes_enabled, retail_blind_close_enabled, retail_loyalty_enabled, retail_loyalty_points_per_100rs, retail_loyalty_paisa_per_point, retail_salesman_recovery_enabled, retail_customer_security_on";

export async function fetchRetailWave2Settings(client: PoolClient): Promise<RetailWave2Settings> {
  const res = await client.query(
    `SELECT ${WAVE2_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailWave2Settings((res.rows[0] ?? null) as RetailWave2SettingsRow | null);
}
