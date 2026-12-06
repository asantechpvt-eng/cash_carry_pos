// DB access for the Wave 3 retail settings (065) — shared by the
// settings route, the counter route and the sale store. Queries run
// inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailWave3Settings,
  type RetailWave3Settings,
  type RetailWave3SettingsRow,
} from "@/lib/retail-wave3-settings";

export const WAVE3_SETTINGS_COLS =
  "retail_scale_barcode_enabled, retail_scale_barcode_prefix, retail_gst_on_bills_enabled, retail_tax_authority";

export async function fetchRetailWave3Settings(client: PoolClient): Promise<RetailWave3Settings> {
  const res = await client.query(
    `SELECT ${WAVE3_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailWave3Settings((res.rows[0] ?? null) as RetailWave3SettingsRow | null);
}
