// Bakery P1 settings — pure helpers (164, Bakery P1).
// tenant_settings is a FIXED-COLUMN table, so the P1 settings are real
// columns (migration 164). Every P1 feature is switchable + tuned per
// tenant — nothing is hard-coded for one bakery:
//   bakery_bake_plan_enabled       boolean, default true
//   bakery_bake_plan_lookback_days integer, default 7 (1–30)
//   bakery_cake_matrix_enabled     boolean, default true
//   bakery_cake_pricing_basis      text per_kg|per_serving, default per_kg
//   bakery_daily_cake_limit        integer, default 5 (0 = no limit)
//   bakery_delivery_enabled        boolean, default true
//   bakery_labour_rate_paisa_per_hour bigint, default 0
//   bakery_overhead_percent        numeric, default 0 (0–100)
//   bakery_leftover_enabled        boolean, default true
// Defaults preserve behaviour for tenants that never open the settings:
// the bake plan looks back 7 days, cakes are priced per kg with a daily
// limit of 5, delivery and leftover write-off are on, and true cost
// starts ingredient-only (rate 0 / overhead 0) until the owner sets them.
// Client-safe (no server imports).

export type CakePricingBasis = "per_kg" | "per_serving";

export function isCakePricingBasis(value: unknown): value is CakePricingBasis {
  return value === "per_kg" || value === "per_serving";
}

export interface BakeryP1Settings {
  bakery_bake_plan_enabled: boolean;
  bakery_bake_plan_lookback_days: number;
  bakery_cake_matrix_enabled: boolean;
  bakery_cake_pricing_basis: CakePricingBasis;
  bakery_daily_cake_limit: number;
  bakery_delivery_enabled: boolean;
  bakery_labour_rate_paisa_per_hour: number;
  bakery_overhead_percent: number;
  bakery_leftover_enabled: boolean;
}

export interface BakeryP1SettingsRow {
  bakery_bake_plan_enabled?: boolean | null;
  bakery_bake_plan_lookback_days?: string | number | null;
  bakery_cake_matrix_enabled?: boolean | null;
  bakery_cake_pricing_basis?: string | null;
  bakery_daily_cake_limit?: string | number | null;
  bakery_delivery_enabled?: boolean | null;
  bakery_labour_rate_paisa_per_hour?: string | number | null;
  bakery_overhead_percent?: string | number | null;
  bakery_leftover_enabled?: boolean | null;
}

export const BAKERY_BAKE_PLAN_LOOKBACK_DAYS_DEFAULT = 7;
export const BAKERY_DAILY_CAKE_LIMIT_DEFAULT = 5;

function intOr(
  value: string | number | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max)
    return fallback;
  return n;
}

function numOr(
  value: string | number | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === null || value === undefined) return fallback;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

export function resolveBakeryP1Settings(
  row: BakeryP1SettingsRow | null | undefined,
): BakeryP1Settings {
  return {
    bakery_bake_plan_enabled: row?.bakery_bake_plan_enabled !== false,
    bakery_bake_plan_lookback_days: intOr(
      row?.bakery_bake_plan_lookback_days,
      BAKERY_BAKE_PLAN_LOOKBACK_DAYS_DEFAULT,
      1,
      30,
    ),
    bakery_cake_matrix_enabled: row?.bakery_cake_matrix_enabled !== false,
    bakery_cake_pricing_basis: isCakePricingBasis(
      row?.bakery_cake_pricing_basis,
    )
      ? (row?.bakery_cake_pricing_basis as CakePricingBasis)
      : "per_kg",
    bakery_daily_cake_limit: intOr(
      row?.bakery_daily_cake_limit,
      BAKERY_DAILY_CAKE_LIMIT_DEFAULT,
      0,
      1000,
    ),
    bakery_delivery_enabled: row?.bakery_delivery_enabled !== false,
    bakery_labour_rate_paisa_per_hour: intOr(
      row?.bakery_labour_rate_paisa_per_hour,
      0,
      0,
      100000000,
    ),
    bakery_overhead_percent: numOr(row?.bakery_overhead_percent, 0, 0, 100),
    bakery_leftover_enabled: row?.bakery_leftover_enabled !== false,
  };
}

export interface BakeryP1SettingsPatch {
  bakery_bake_plan_enabled?: boolean;
  bakery_bake_plan_lookback_days?: number;
  bakery_cake_matrix_enabled?: boolean;
  bakery_cake_pricing_basis?: CakePricingBasis;
  bakery_daily_cake_limit?: number;
  bakery_delivery_enabled?: boolean;
  bakery_labour_rate_paisa_per_hour?: number;
  bakery_overhead_percent?: number;
  bakery_leftover_enabled?: boolean;
}

function pick(
  body: Record<string, unknown>,
  snake: string,
  camel: string,
): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

/** Parse a P1 settings PATCH body — every field optional, both
 *  snake_case and camelCase keys accepted. */
export function parseBakeryP1SettingsPatch(
  body: Record<string, unknown>,
): { patch: BakeryP1SettingsPatch } | { error: string } {
  const patch: BakeryP1SettingsPatch = {};
  for (const [snake, camel] of [
    ["bakery_bake_plan_enabled", "bakeryBakePlanEnabled"],
    ["bakery_cake_matrix_enabled", "bakeryCakeMatrixEnabled"],
    ["bakery_delivery_enabled", "bakeryDeliveryEnabled"],
    ["bakery_leftover_enabled", "bakeryLeftoverEnabled"],
  ] as const) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") {
      return { error: `${snake} must be true or false` };
    }
    (patch as Record<string, unknown>)[snake] = value;
  }
  const lookback = pick(
    body,
    "bakery_bake_plan_lookback_days",
    "bakeryBakePlanLookbackDays",
  );
  if (lookback.present) {
    if (
      typeof lookback.value !== "number" ||
      !Number.isInteger(lookback.value) ||
      lookback.value < 1 ||
      lookback.value > 30
    ) {
      return {
        error: "bakery_bake_plan_lookback_days must be a whole number of days between 1 and 30",
      };
    }
    patch.bakery_bake_plan_lookback_days = lookback.value;
  }
  const basis = pick(
    body,
    "bakery_cake_pricing_basis",
    "bakeryCakePricingBasis",
  );
  if (basis.present) {
    if (!isCakePricingBasis(basis.value)) {
      return { error: 'bakery_cake_pricing_basis must be "per_kg" or "per_serving"' };
    }
    patch.bakery_cake_pricing_basis = basis.value;
  }
  const limit = pick(body, "bakery_daily_cake_limit", "bakeryDailyCakeLimit");
  if (limit.present) {
    if (
      typeof limit.value !== "number" ||
      !Number.isInteger(limit.value) ||
      limit.value < 0 ||
      limit.value > 1000
    ) {
      return {
        error: "bakery_daily_cake_limit must be a whole number between 0 and 1000 (0 = no limit)",
      };
    }
    patch.bakery_daily_cake_limit = limit.value;
  }
  const rate = pick(
    body,
    "bakery_labour_rate_paisa_per_hour",
    "bakeryLabourRatePaisaPerHour",
  );
  if (rate.present) {
    if (
      typeof rate.value !== "number" ||
      !Number.isInteger(rate.value) ||
      rate.value < 0 ||
      rate.value > 100000000
    ) {
      return {
        error: "bakery_labour_rate_paisa_per_hour must be a whole number of paisa per hour, 0 or more",
      };
    }
    patch.bakery_labour_rate_paisa_per_hour = rate.value;
  }
  const overhead = pick(
    body,
    "bakery_overhead_percent",
    "bakeryOverheadPercent",
  );
  if (overhead.present) {
    if (
      typeof overhead.value !== "number" ||
      !Number.isFinite(overhead.value) ||
      overhead.value < 0 ||
      overhead.value > 100
    ) {
      return { error: "bakery_overhead_percent must be a number between 0 and 100" };
    }
    patch.bakery_overhead_percent = overhead.value;
  }
  return { patch };
}

export function bakeryP1SettingsPatchIsEmpty(
  patch: BakeryP1SettingsPatch,
): boolean {
  return Object.keys(patch).length === 0;
}
