// Per-order-type prep estimates (schema 024) — the till panel's EST
// strip. Stored as tenant_settings.est_prep_by_type jsonb:
//   { "dine_in": { "min": 20, "max": 25 }, "takeaway": { "min": 15,
//     "max": null }, ... }
// A missing column / missing type falls back to the defaults below. A
// type with BOTH values null shows no strip. Display only — the
// estimate never touches a bill or a printed slip.

import { ORDER_TYPES, type OrderType } from "./order-types";

export interface PrepEstimate {
  min: number | null;
  max: number | null;
}

export type PrepEstimates = Record<OrderType, PrepEstimate>;

export const DEFAULT_PREP_ESTIMATES: PrepEstimates = {
  dine_in: { min: 20, max: 25 },
  takeaway: { min: 15, max: null },
  delivery: { min: 40, max: null },
  service: { min: 20, max: 25 },
  drive_thru: { min: 15, max: null },
};

const MIN_MINUTES = 0;
const MAX_MINUTES = 240;

function cleanMinutes(v: unknown): number | null | undefined {
  if (v === null) return null;
  if (typeof v === "number" && Number.isInteger(v) && v >= MIN_MINUTES && v <= MAX_MINUTES) {
    return v;
  }
  return undefined;
}

function cleanEstimate(raw: unknown, fallback: PrepEstimate): PrepEstimate {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...fallback };
  const r = raw as Record<string, unknown>;
  const min = cleanMinutes(r.min);
  const max = cleanMinutes(r.max);
  const est: PrepEstimate = {
    min: min === undefined ? fallback.min : min,
    max: max === undefined ? fallback.max : max,
  };
  // A range that runs backwards reads as its floor on both ends.
  if (est.min !== null && est.max !== null && est.max < est.min) est.max = est.min;
  return est;
}

/** Normalize a stored value (or null) into a full per-type map. */
export function normalizePrepEstimates(raw: unknown): PrepEstimates {
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out = {} as PrepEstimates;
  for (const t of ORDER_TYPES) {
    out[t] = cleanEstimate(src[t], DEFAULT_PREP_ESTIMATES[t]);
  }
  return out;
}

/** Strict validation for estimates being SAVED via settings. */
export function validatePrepEstimatesInput(
  raw: unknown,
): { estimates: PrepEstimates } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "estPrepByType must be an object keyed by order type" };
  }
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r)) {
    if (!(ORDER_TYPES as readonly string[]).includes(key)) {
      return { error: `estPrepByType has an unknown order type: ${key}` };
    }
    const entry = r[key];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { error: `estPrepByType.${key} must be an object { min, max }` };
    }
    const e = entry as Record<string, unknown>;
    for (const field of ["min", "max"] as const) {
      if (cleanMinutes(e[field]) === undefined) {
        return {
          error: `estPrepByType.${key}.${field} must be null or an integer ${MIN_MINUTES}–${MAX_MINUTES}`,
        };
      }
    }
  }
  return { estimates: normalizePrepEstimates(r) };
}

/** The strip text for one type, or null when the strip hides. */
export function prepEstimateLabel(est: PrepEstimate): string | null {
  if (est.min === null && est.max === null) return null;
  if (est.min !== null && est.max !== null && est.max !== est.min) {
    return `EST. ${est.min} – ${est.max} min`;
  }
  const single = est.min ?? est.max;
  return `EST. ${single} min`;
}
