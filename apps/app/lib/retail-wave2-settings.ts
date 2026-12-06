// Retail Wave 2 settings — pure helpers (061/062/063/064).
// Fixed tenant_settings columns, following the Wave 1 pattern
// (lib/retail-wave1-settings.ts):
//   retail_schemes_enabled            boolean NOT NULL DEFAULT true  (061)
//   retail_blind_close_enabled        boolean NOT NULL DEFAULT false (062)
//   retail_loyalty_enabled            boolean NOT NULL DEFAULT false (063)
//   retail_loyalty_points_per_100rs   integer NOT NULL DEFAULT 1     (063)
//   retail_loyalty_paisa_per_point    integer NOT NULL DEFAULT 100   (063)
//   retail_salesman_recovery_enabled  boolean NOT NULL DEFAULT true  (064)
//   retail_customer_security_on       boolean NOT NULL DEFAULT false (185,
//     Candela completion T2 — hide customer names in counter search)
// Defaults preserve pre-Wave-2 behaviour: schemes and salesman
// recovery are inert without data, blind close and loyalty are
// opt-in (off). Client-safe (no server imports).

export interface RetailWave2Settings {
  retail_schemes_enabled: boolean;
  retail_blind_close_enabled: boolean;
  retail_loyalty_enabled: boolean;
  retail_loyalty_points_per_100rs: number;
  retail_loyalty_paisa_per_point: number;
  retail_salesman_recovery_enabled: boolean;
  retail_customer_security_on: boolean;
}

export interface RetailWave2SettingsRow {
  retail_schemes_enabled?: boolean | null;
  retail_blind_close_enabled?: boolean | null;
  retail_loyalty_enabled?: boolean | null;
  retail_loyalty_points_per_100rs?: string | number | null;
  retail_loyalty_paisa_per_point?: string | number | null;
  retail_salesman_recovery_enabled?: boolean | null;
  retail_customer_security_on?: boolean | null;
}

export const LOYALTY_POINTS_PER_100RS_DEFAULT = 1;
export const LOYALTY_PAISA_PER_POINT_DEFAULT = 100;

function intOr(value: string | number | null | undefined, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}

export function resolveRetailWave2Settings(
  row: RetailWave2SettingsRow | null | undefined,
): RetailWave2Settings {
  return {
    retail_schemes_enabled: row?.retail_schemes_enabled !== false,
    retail_blind_close_enabled: row?.retail_blind_close_enabled === true,
    retail_loyalty_enabled: row?.retail_loyalty_enabled === true,
    retail_loyalty_points_per_100rs: intOr(row?.retail_loyalty_points_per_100rs, LOYALTY_POINTS_PER_100RS_DEFAULT, 0, 10000),
    retail_loyalty_paisa_per_point: intOr(row?.retail_loyalty_paisa_per_point, LOYALTY_PAISA_PER_POINT_DEFAULT, 0, 1000000),
    retail_salesman_recovery_enabled: row?.retail_salesman_recovery_enabled !== false,
    retail_customer_security_on: row?.retail_customer_security_on === true,
  };
}

export type RetailWave2Patch = Partial<RetailWave2Settings>;

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseRetailWave2Patch(
  body: Record<string, unknown>,
): { patch: RetailWave2Patch } | { error: string } {
  const patch: RetailWave2Patch = {};
  const boolFields: [string, string, keyof RetailWave2Settings][] = [
    ["retail_schemes_enabled", "retailSchemesEnabled", "retail_schemes_enabled"],
    ["retail_blind_close_enabled", "retailBlindCloseEnabled", "retail_blind_close_enabled"],
    ["retail_loyalty_enabled", "retailLoyaltyEnabled", "retail_loyalty_enabled"],
    ["retail_salesman_recovery_enabled", "retailSalesmanRecoveryEnabled", "retail_salesman_recovery_enabled"],
    ["retail_customer_security_on", "retailCustomerSecurityOn", "retail_customer_security_on"],
  ];
  for (const [snake, camel, key] of boolFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") return { error: `${snake} must be a boolean` };
    (patch as Record<string, unknown>)[key] = value;
  }
  const intFields: [string, string, keyof RetailWave2Settings, number, number][] = [
    ["retail_loyalty_points_per_100rs", "retailLoyaltyPointsPer100Rs", "retail_loyalty_points_per_100rs", 0, 10000],
    ["retail_loyalty_paisa_per_point", "retailLoyaltyPaisaPerPoint", "retail_loyalty_paisa_per_point", 0, 1000000],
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

export function retailWave2PatchIsEmpty(patch: RetailWave2Patch): boolean {
  return Object.keys(patch).length === 0;
}
