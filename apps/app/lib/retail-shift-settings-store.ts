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

/** (Owner Dec 31, 2026 — migration 267) Auto Close is ON by
 *  default: ON unless the owner himself turned it OFF in
 *  Settings. A stored value decides only when it is a real
 *  boolean: an explicit false is the owner's own OFF and stays
 *  OFF; true is ON; a missing row, a NULL, or any non-boolean
 *  value means the owner never chose — and the default is ON.
 *  Pure, so the route, the store and the tests share one rule. */
export function resolveAutoCloseEnabled(value: unknown): boolean {
  return value !== false;
}

/** (Owner Dec 31, 2026 — migrations 266 + 267) Shift Auto Close,
 *  the owner's own Settings choice, default ON (267). When ON, a
 *  shift left open past its shift window — and a past day left
 *  pending — closes by itself at its "Cash you should have"
 *  figure, tagged Auto closed. No settings row at all reads as
 *  ON (the owner never chose); only an explicit OFF stored by
 *  the owner reads as OFF. A pre-267 database (column missing)
 *  also reads as ON — 267 is the owner's standing order. */
export async function fetchShiftAutoCloseEnabled(
  client: PoolClient,
): Promise<boolean> {
  try {
    const res = await client.query(
      `SELECT retail_shift_auto_close_enabled FROM tenant_settings LIMIT 1`,
    );
    return resolveAutoCloseEnabled(
      res.rows[0]?.retail_shift_auto_close_enabled,
    );
  } catch {
    return true;
  }
}
