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

/** (Owner Dec 31, 2026 — migration 266) Shift Auto Close, the
 *  owner's own Settings choice, default OFF. When ON, a shift
 *  left open past its shift window closes by itself at its
 *  "Cash you should have" figure, tagged Auto closed. A pre-266
 *  database (column missing) reads as OFF — the standing rule
 *  (a forgotten shift is never closed by the system) holds
 *  until the owner himself turns the option ON. */
export async function fetchShiftAutoCloseEnabled(
  client: PoolClient,
): Promise<boolean> {
  try {
    const res = await client.query(
      `SELECT retail_shift_auto_close_enabled FROM tenant_settings LIMIT 1`,
    );
    return res.rows[0]?.retail_shift_auto_close_enabled === true;
  } catch {
    return false;
  }
}
