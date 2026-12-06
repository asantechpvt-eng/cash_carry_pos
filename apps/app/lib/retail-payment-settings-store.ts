// DB access for the retail counter payment settings (139) —
// shared by the settings route, the counter route and the sale
// store. Queries run inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailPaymentSettings,
  type RetailPaymentSettings,
  type RetailPaymentSettingsRow,
} from "@/lib/retail-payment-settings";

export const PAYMENT_SETTINGS_COLS =
  "retail_card_payments_enabled, retail_jazzcash_enabled, retail_easypaisa_enabled";

export async function fetchRetailPaymentSettings(client: PoolClient): Promise<RetailPaymentSettings> {
  const res = await client.query(
    `SELECT ${PAYMENT_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailPaymentSettings((res.rows[0] ?? null) as RetailPaymentSettingsRow | null);
}
