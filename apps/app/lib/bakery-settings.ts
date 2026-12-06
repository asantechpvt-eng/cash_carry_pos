// Bakery settings — pure helpers (144, Phase B/D1).
// tenant_settings is a FIXED-COLUMN table, so the bakery settings
// are real columns (migration 154 — pulled forward from the D5 settings step (file 161)
// so onboarding can store them in D1; D5 adds the remaining three):
//   bakery_karkhana_enabled       boolean NOT NULL DEFAULT true
//   bakery_shelf_life_default_days integer NOT NULL DEFAULT 7
// Defaults preserve behaviour for tenants that never open the
// settings: the karkhana is on, and finished goods auto-expire 7
// days after production (used by karkhana production in D4).
// Client-safe (no server imports).

export interface BakerySettings {
  bakery_karkhana_enabled: boolean;
  bakery_shelf_life_default_days: number;
}

export interface BakerySettingsRow {
  bakery_karkhana_enabled?: boolean | null;
  bakery_shelf_life_default_days?: string | number | null;
}

/** Default shelf life for finished bakery goods, in days (spec §7
 *  Q5 default: 7 days, editable per product via shelf_life_days). */
export const BAKERY_SHELF_LIFE_DEFAULT_DAYS = 7;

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

export function resolveBakerySettings(
  row: BakerySettingsRow | null | undefined,
): BakerySettings {
  return {
    bakery_karkhana_enabled: row?.bakery_karkhana_enabled !== false,
    bakery_shelf_life_default_days: intOr(
      row?.bakery_shelf_life_default_days,
      BAKERY_SHELF_LIFE_DEFAULT_DAYS,
      1,
      365,
    ),
  };
}

/** Validate the two onboarding fields (OnboardApp + the platform
 *  tenants POST): karkhana on/off defaults ON, shelf-life days
 *  defaults to 7 and must be a whole number of days, 1–365. */
export function parseBakeryOnboarding(
  body: Record<string, unknown>,
): { karkhanaEnabled: boolean; shelfLifeDefaultDays: number } | { error: string } {
  const karkhanaRaw = body.bakeryKarkhanaEnabled ?? body.bakery_karkhana_enabled;
  if (karkhanaRaw !== undefined && karkhanaRaw !== null && typeof karkhanaRaw !== "boolean") {
    return { error: "bakeryKarkhanaEnabled must be a boolean" };
  }
  const shelfRaw = body.bakeryShelfLifeDefaultDays ?? body.bakery_shelf_life_default_days;
  if (shelfRaw === undefined || shelfRaw === null) {
    return {
      karkhanaEnabled: karkhanaRaw !== false,
      shelfLifeDefaultDays: BAKERY_SHELF_LIFE_DEFAULT_DAYS,
    };
  }
  if (
    typeof shelfRaw !== "number" ||
    !Number.isInteger(shelfRaw) ||
    shelfRaw < 1 ||
    shelfRaw > 365
  ) {
    return {
      error: "bakeryShelfLifeDefaultDays must be a whole number of days between 1 and 365",
    };
  }
  return {
    karkhanaEnabled: karkhanaRaw !== false,
    shelfLifeDefaultDays: shelfRaw,
  };
}
