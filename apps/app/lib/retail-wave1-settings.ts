// Retail Wave 1 settings — pure helpers (056/057/060, 089).
// tenant_settings is a FIXED-COLUMN table, so the Wave 1 settings are
// real columns:
//   retail_tier_pricing_enabled  boolean NOT NULL DEFAULT true  (056)
//   retail_blind_counts_enabled  boolean NOT NULL DEFAULT false (057)
//   retail_dead_stock_days       integer NOT NULL DEFAULT 90    (060)
//   retail_forecast_lead_days    integer NOT NULL DEFAULT 7     (060)
//   retail_low_stock_threshold   integer NOT NULL DEFAULT 5     (089, Xona parity P3)
//   retail_negative_stock_mode   text    NOT NULL DEFAULT 'block' (Dec 8 2026, sell without stock:
//                                    the Operations card's "Sell without stock" toggle writes
//                                    allow/block onto the same column the Counter Behaviour
//                                    card's 3-way "When stock is short" owns; migration 187)
// Defaults preserve pre-Wave-1 behaviour for tenants that never open
// the settings: tier pricing is inert without tiers, blind counts are
// off, and the report windows match the documented defaults.
// Client-safe (no server imports).

import { LOW_STOCK_THRESHOLD } from "./retail-stock.ts";
import {
  isNegativeStockMode,
  type NegativeStockMode,
} from "./retail-counter-settings.ts";

export interface RetailWave1Settings {
  retail_tier_pricing_enabled: boolean;
  retail_blind_counts_enabled: boolean;
  retail_dead_stock_days: number;
  retail_forecast_lead_days: number;
  retail_low_stock_threshold: number;
  retail_negative_stock_mode: NegativeStockMode;
}

export interface RetailWave1SettingsRow {
  retail_tier_pricing_enabled?: boolean | null;
  retail_blind_counts_enabled?: boolean | null;
  retail_dead_stock_days?: string | number | null;
  retail_forecast_lead_days?: string | number | null;
  retail_low_stock_threshold?: string | number | null;
  retail_negative_stock_mode?: string | null;
}

export const DEAD_STOCK_DAYS_DEFAULT = 90;
export const FORECAST_LEAD_DAYS_DEFAULT = 7;
/** The low-stock alert level default — the same constant the stock
 *  screen has always classified against (Xona's default too). */
export const LOW_STOCK_THRESHOLD_DEFAULT = LOW_STOCK_THRESHOLD;

function intOr(value: string | number | null | undefined, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function resolveRetailWave1Settings(
  row: RetailWave1SettingsRow | null | undefined,
): RetailWave1Settings {
  return {
    retail_tier_pricing_enabled: row?.retail_tier_pricing_enabled !== false,
    retail_blind_counts_enabled: row?.retail_blind_counts_enabled === true,
    retail_dead_stock_days: intOr(row?.retail_dead_stock_days, DEAD_STOCK_DAYS_DEFAULT, 1, 3650),
    retail_forecast_lead_days: intOr(row?.retail_forecast_lead_days, FORECAST_LEAD_DAYS_DEFAULT, 0, 365),
    retail_low_stock_threshold: intOr(row?.retail_low_stock_threshold, LOW_STOCK_THRESHOLD_DEFAULT, 0, 100000),
    retail_negative_stock_mode: isNegativeStockMode(row?.retail_negative_stock_mode)
      ? row.retail_negative_stock_mode
      : "block",
  };
}

export interface RetailWave1Patch {
  retail_tier_pricing_enabled?: boolean;
  retail_blind_counts_enabled?: boolean;
  retail_dead_stock_days?: number;
  retail_forecast_lead_days?: number;
  retail_low_stock_threshold?: number;
  retail_negative_stock_mode?: NegativeStockMode;
}

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseRetailWave1Patch(
  body: Record<string, unknown>,
): { patch: RetailWave1Patch } | { error: string } {
  const patch: RetailWave1Patch = {};
  const boolFields: [string, string, keyof RetailWave1Patch][] = [
    ["retail_tier_pricing_enabled", "retailTierPricingEnabled", "retail_tier_pricing_enabled"],
    ["retail_blind_counts_enabled", "retailBlindCountsEnabled", "retail_blind_counts_enabled"],
  ];
  for (const [snake, camel, key] of boolFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") return { error: `${snake} must be a boolean` };
    (patch as Record<string, unknown>)[key] = value;
  }
  const intFields: [string, string, keyof RetailWave1Patch, number, number][] = [
    ["retail_dead_stock_days", "retailDeadStockDays", "retail_dead_stock_days", 1, 3650],
    ["retail_forecast_lead_days", "retailForecastLeadDays", "retail_forecast_lead_days", 0, 365],
    ["retail_low_stock_threshold", "retailLowStockThreshold", "retail_low_stock_threshold", 0, 100000],
  ];
  for (const [snake, camel, key, min, max] of intFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
      return { error: `${snake} must be a whole number between ${min} and ${max}` };
    }
    (patch as Record<string, unknown>)[key] = value;
  }
  // (Dec 8 2026, sell without stock) The Operations card's toggle
  // writes allow/block onto the same negative-stock mode the
  // Counter Behaviour card owns as a 3-way choice — same column,
  // same validation, never a second setting.
  {
    const { present, value } = pick(body, "retail_negative_stock_mode", "retailNegativeStockMode");
    if (present) {
      if (!isNegativeStockMode(value)) {
        return { error: "retail_negative_stock_mode must be one of block, warn, allow" };
      }
      patch.retail_negative_stock_mode = value;
    }
  }
  return { patch };
}

export function retailWave1PatchIsEmpty(patch: RetailWave1Patch): boolean {
  return Object.keys(patch).length === 0;
}
