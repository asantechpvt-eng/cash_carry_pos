// DB access for shift-time settings (231, owner Dec 10, 2026).
// Queries run inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  resolveShiftSettings,
  type ShiftSettings,
} from "@/lib/retail-shift-time";

export const SHIFT_SETTINGS_COLS =
  "retail_shift_start_time, retail_shift_end_time";

export async function fetchShiftSettings(
  client: PoolClient,
): Promise<ShiftSettings> {
  try {
    const res = await client.query(
      `SELECT ${SHIFT_SETTINGS_COLS} FROM tenant_settings LIMIT 1`,
    );
    return resolveShiftSettings(res.rows[0] ?? null);
  } catch {
    // Pre-231 database or unreadable settings: owner defaults.
    return resolveShiftSettings(null);
  }
}
