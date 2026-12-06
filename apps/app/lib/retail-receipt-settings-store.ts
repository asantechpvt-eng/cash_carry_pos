// DB access for the retail receipt customisation settings (143) —
// shared by the settings route and the counter route. Queries run
// inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveRetailReceiptSettings,
  type RetailReceiptSettings,
  type RetailReceiptSettingsRow,
} from "@/lib/retail-receipt-settings";

export const RECEIPT_SETTINGS_COLS =
  "receipt_logo_url, retail_receipt_thank_you_note, retail_receipt_qr_title, retail_receipt_qr_image_url, retail_receipt_shop_name";

export async function fetchRetailReceiptSettings(
  client: PoolClient,
): Promise<RetailReceiptSettings> {
  const res = await client.query(
    `SELECT ${RECEIPT_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
  );
  return resolveRetailReceiptSettings(
    (res.rows[0] ?? null) as RetailReceiptSettingsRow | null,
  );
}
