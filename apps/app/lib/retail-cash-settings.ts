// Retail cash-truth settings — pure helpers (165, Phase 2).
// Fixed tenant_settings columns:
//   retail_cash_drawer_enabled            boolean NOT NULL DEFAULT false (165)
//   retail_idle_lock_minutes              integer NOT NULL DEFAULT 0     (165)
//   retail_count_variance_threshold_paisa bigint  NOT NULL DEFAULT 100000 (165)
//   retail_default_float_paisa            bigint  NOT NULL DEFAULT 0     (165)
//   retail_opening_float_from_last_close  boolean NOT NULL DEFAULT true  (235)
//   retail_block_close_with_held_bills    boolean DEFAULT false         (255)
// Defaults preserve pre-Phase-2 behaviour: the drawer never kicks
// unless the owner switches it on (most shops have no drawer), the
// till never auto-locks, and a stock count needs a supervisor password
// only when its largest line variance is worth more than Rs 1,000.
// (235) The opening float comes from the last close by default —
// the next session opens only with the cash kept from the close.
// The owner can switch that off in Settings; the default is ON.
// (255, owner Dec 21) Pending held bills do NOT block Shift/Day
// Close by default: the shift closes and the held bills stay
// pending and safe, clearable any later day with Alt+T. The
// owner can switch the block ON in Settings if wanted.

export interface RetailCashSettings {
  retail_cash_drawer_enabled: boolean;
  retail_idle_lock_minutes: number;
  retail_count_variance_threshold_paisa: number;
  retail_default_float_paisa: number;
  retail_opening_float_from_last_close: boolean;
  retail_block_close_with_held_bills: boolean;
}

export interface RetailCashSettingsRow {
  retail_cash_drawer_enabled?: boolean | null;
  retail_idle_lock_minutes?: string | number | null;
  retail_count_variance_threshold_paisa?: string | number | null;
  retail_default_float_paisa?: string | number | null;
  retail_opening_float_from_last_close?: boolean | null;
  retail_block_close_with_held_bills?: boolean | null;
}

export const IDLE_LOCK_MINUTES_DEFAULT = 0;
export const COUNT_VARIANCE_THRESHOLD_PAISA_DEFAULT = 100000; // Rs 1,000
export const DEFAULT_FLOAT_PAISA_DEFAULT = 0;
export const OPENING_FLOAT_FROM_LAST_CLOSE_DEFAULT = true;
export const BLOCK_CLOSE_WITH_HELD_BILLS_DEFAULT = false;

function intOr(value: string | number | null | undefined, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function resolveRetailCashSettings(
  row: RetailCashSettingsRow | null | undefined,
): RetailCashSettings {
  return {
    retail_cash_drawer_enabled: row?.retail_cash_drawer_enabled === true,
    retail_idle_lock_minutes: intOr(row?.retail_idle_lock_minutes, IDLE_LOCK_MINUTES_DEFAULT, 0, 480),
    retail_count_variance_threshold_paisa: intOr(
      row?.retail_count_variance_threshold_paisa,
      COUNT_VARIANCE_THRESHOLD_PAISA_DEFAULT,
      0,
      100000000,
    ),
    retail_default_float_paisa: intOr(row?.retail_default_float_paisa, DEFAULT_FLOAT_PAISA_DEFAULT, 0, 100000000),
    // (235) A NULL (pre-migration row) reads as ON — the DB column
    // defaults true and the owner's rule is opt-out, never opt-in.
    retail_opening_float_from_last_close:
      row?.retail_opening_float_from_last_close === undefined ||
      row?.retail_opening_float_from_last_close === null
        ? OPENING_FLOAT_FROM_LAST_CLOSE_DEFAULT
        : row.retail_opening_float_from_last_close === true,
    // (255) NULL (never set) reads OFF — close is allowed.
    retail_block_close_with_held_bills:
      row?.retail_block_close_with_held_bills === undefined ||
      row?.retail_block_close_with_held_bills === null
        ? BLOCK_CLOSE_WITH_HELD_BILLS_DEFAULT
        : row.retail_block_close_with_held_bills === true,
  };
}

/** (235) The opening float the next session MUST open with, or
 *  null when the float is free: setting OFF, or no previous close
 *  to carry from (first ever session). `suggestedPaisa` is the cash
 *  kept from the last close for this counter+branch
 *  (next_float_paisa = counted − deposit). */
export function openingFloatLockedPaisa(
  settings: Pick<RetailCashSettings, "retail_opening_float_from_last_close">,
  suggestedPaisa: number | null | undefined,
): number | null {
  if (!settings.retail_opening_float_from_last_close) return null;
  if (suggestedPaisa === null || suggestedPaisa === undefined) return null;
  return suggestedPaisa;
}

export type RetailCashPatch = Partial<RetailCashSettings>;

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseRetailCashPatch(
  body: Record<string, unknown>,
): { patch: RetailCashPatch } | { error: string } {
  const patch: RetailCashPatch = {};
  const boolFields: [string, string, keyof RetailCashSettings][] = [
    ["retail_cash_drawer_enabled", "retailCashDrawerEnabled", "retail_cash_drawer_enabled"],
    ["retail_opening_float_from_last_close", "retailOpeningFloatFromLastClose", "retail_opening_float_from_last_close"],
    ["retail_block_close_with_held_bills", "retailBlockCloseWithHeldBills", "retail_block_close_with_held_bills"],
  ];
  for (const [snake, camel, key] of boolFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") return { error: `${snake} must be a boolean` };
    (patch as Record<string, unknown>)[key] = value;
  }
  const intFields: [string, string, keyof RetailCashSettings, number, number][] = [
    ["retail_idle_lock_minutes", "retailIdleLockMinutes", "retail_idle_lock_minutes", 0, 480],
    ["retail_count_variance_threshold_paisa", "retailCountVarianceThresholdPaisa", "retail_count_variance_threshold_paisa", 0, 100000000],
    ["retail_default_float_paisa", "retailDefaultFloatPaisa", "retail_default_float_paisa", 0, 100000000],
  ];
  for (const [snake, camel, key, min, max] of intFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      return { error: `${snake} must be a whole number between ${min} and ${max}` };
    }
    (patch as Record<string, unknown>)[key] = value;
  }
  return { patch };
}

export function retailCashPatchIsEmpty(patch: RetailCashPatch): boolean {
  return Object.keys(patch).length === 0;
}
