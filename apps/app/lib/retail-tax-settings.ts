// Retail tax & FBR readiness settings — pure helpers for the
// /api/retail/settings/tax route and the /retail/settings screen
// (Retail POS C3, migration 040).
//
// Storage finding: tenant_settings is a FIXED-COLUMN table (003 and
// its many ALTERs), not a key/value store, so these settings are real
// columns added by 040:
//   retail_tax_inclusive  boolean NOT NULL DEFAULT false
//   retail_gst_rate       numeric(6,3) NULL — NULL means "not set for
//                         retail": the resolved rate falls back to the
//                         tenant's default tax profile rate
//                         (tax_profiles.rate_percent, 003) when one
//                         exists, else 0.
//   fbr_enabled           boolean NOT NULL DEFAULT false
//   fbr_pos_id            text NULL (empty = not registered yet)
//   fbr_invoice_prefix    text NULL
//
// This module is configuration/readiness ONLY. There is no live FBR
// integration for retail in this build: nothing here calls an FBR
// endpoint, no credential is stored (there is deliberately no token
// field), and no code path may claim an invoice was transmitted.
// Client-safe (no server imports) so node --test can cover it and the
// settings screen can share the status wording exactly.

// ---------------------------------------------------------------------------
// Resolved settings — what the API returns and the screen renders.
// ---------------------------------------------------------------------------

export type RetailGstRateSource = "stored" | "tax_profile" | "none";

export type FbrEnvironment = "sandbox" | "production";

export interface RetailTaxSettings {
  retail_tax_inclusive: boolean;
  /** The effective GST rate (percent): the stored retail rate when
   *  one is set, otherwise the default tax profile's rate, else 0. */
  retail_gst_rate: number;
  /** Where retail_gst_rate came from — the screen uses it to tell the
   *  owner whether the rate is retail-specific or inherited. */
  retail_gst_rate_source: RetailGstRateSource;
  fbr_enabled: boolean;
  fbr_pos_id: string | null;
  fbr_invoice_prefix: string | null;
  /** (217) Registration details for FBR/PRA readiness. NTN/STRN
   *  reuse the tenant_settings columns from 010. Recording them
   *  connects nothing — credentials are still owner-owed. */
  ntn: string | null;
  strn: string | null;
  tax_business_name: string | null;
  tax_business_address: string | null;
  /** Placeholder choice only — switches nothing while no FBR
   *  credentials exist. */
  fbr_environment: FbrEnvironment;
  pra_enabled: boolean;
  pra_registration_no: string | null;
}

/** The tenant_settings row as pg serves it (numeric arrives as a
 *  string), or null when the tenant has no settings row yet. */
export interface RetailTaxSettingsRow {
  retail_tax_inclusive?: boolean | null;
  retail_gst_rate?: string | number | null;
  fbr_enabled?: boolean | null;
  fbr_pos_id?: string | null;
  fbr_invoice_prefix?: string | null;
  ntn?: string | null;
  strn?: string | null;
  tax_business_name?: string | null;
  tax_business_address?: string | null;
  fbr_environment?: string | null;
  pra_enabled?: boolean | null;
  pra_registration_no?: string | null;
}

function rateOrNull(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s === "" ? null : s;
}

/**
 * Resolve the effective settings from the stored row plus the
 * tenant's default tax profile rate (rate_percent of the default,
 * active tax profile, or null when the tenant has none).
 */
export function resolveRetailTaxSettings(
  row: RetailTaxSettingsRow | null | undefined,
  defaultTaxProfileRate: string | number | null | undefined,
): RetailTaxSettings {
  const storedRate = rateOrNull(row?.retail_gst_rate);
  const profileRate = rateOrNull(defaultTaxProfileRate);
  return {
    retail_tax_inclusive: row?.retail_tax_inclusive === true,
    retail_gst_rate: storedRate ?? profileRate ?? 0,
    retail_gst_rate_source:
      storedRate !== null ? "stored" : profileRate !== null ? "tax_profile" : "none",
    fbr_enabled: row?.fbr_enabled === true,
    fbr_pos_id: cleanText(row?.fbr_pos_id),
    fbr_invoice_prefix: cleanText(row?.fbr_invoice_prefix),
    ntn: cleanText(row?.ntn),
    strn: cleanText(row?.strn),
    tax_business_name: cleanText(row?.tax_business_name),
    tax_business_address: cleanText(row?.tax_business_address),
    fbr_environment: row?.fbr_environment === "production" ? "production" : "sandbox",
    pra_enabled: row?.pra_enabled === true,
    pra_registration_no: cleanText(row?.pra_registration_no),
  };
}

// ---------------------------------------------------------------------------
// PATCH body parsing — partial updates; an absent key keeps the
// stored value (the codebase's settings convention). Both the
// snake_case column names and the camelCase spellings are accepted
// (the API's other retail bodies are camelCase; the settings are
// named by their columns in the spec). A key present with null
// clears a nullable field (gst rate back to the profile fallback,
// POS ID / prefix back to empty).
// ---------------------------------------------------------------------------

export interface RetailTaxPatch {
  retail_tax_inclusive?: boolean;
  retail_gst_rate?: number | null;
  fbr_enabled?: boolean;
  fbr_pos_id?: string | null;
  fbr_invoice_prefix?: string | null;
  ntn?: string | null;
  strn?: string | null;
  tax_business_name?: string | null;
  tax_business_address?: string | null;
  fbr_environment?: FbrEnvironment;
  pra_enabled?: boolean;
  pra_registration_no?: string | null;
}

export const FBR_POS_ID_MAX = 60;
export const FBR_INVOICE_PREFIX_MAX = 30;
export const TAX_NTN_MAX = 30;
export const TAX_STRN_MAX = 30;
export const TAX_BUSINESS_NAME_MAX = 160;
export const TAX_BUSINESS_ADDRESS_MAX = 500;
export const PRA_REGISTRATION_NO_MAX = 60;

function pick(
  body: Record<string, unknown>,
  snake: string,
  camel: string,
): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

function parseBoolField(
  body: Record<string, unknown>,
  snake: string,
  camel: string,
  label: string,
): { value?: boolean } | { error: string } {
  const { present, value } = pick(body, snake, camel);
  if (!present) return {};
  if (typeof value !== "boolean") return { error: `${label} must be a boolean` };
  return { value };
}

function parseTextField(
  body: Record<string, unknown>,
  snake: string,
  camel: string,
  label: string,
  max: number,
): { value?: string | null } | { error: string } {
  const { present, value } = pick(body, snake, camel);
  if (!present) return {};
  if (value === null) return { value: null };
  if (typeof value !== "string") return { error: `${label} must be a string` };
  const s = value.trim();
  if (s.length > max) return { error: `${label} must be at most ${max} characters` };
  return { value: s === "" ? null : s };
}

export function parseRetailTaxPatch(
  body: Record<string, unknown>,
): { patch: RetailTaxPatch } | { error: string } {
  const patch: RetailTaxPatch = {};

  const inclusive = parseBoolField(
    body, "retail_tax_inclusive", "retailTaxInclusive", "retail_tax_inclusive",
  );
  if ("error" in inclusive) return { error: inclusive.error };
  if (inclusive.value !== undefined) patch.retail_tax_inclusive = inclusive.value;

  const gst = pick(body, "retail_gst_rate", "retailGstRate");
  if (gst.present) {
    if (gst.value === null) {
      patch.retail_gst_rate = null; // explicit clear → profile fallback
    } else if (
      typeof gst.value === "number" &&
      Number.isFinite(gst.value) &&
      gst.value >= 0 &&
      gst.value <= 100 &&
      Math.abs(gst.value * 1000 - Math.round(gst.value * 1000)) <= 1e-6
    ) {
      patch.retail_gst_rate = gst.value;
    } else {
      return {
        error: "retail_gst_rate must be a number between 0 and 100 (up to 3 decimal places)",
      };
    }
  }

  const enabled = parseBoolField(body, "fbr_enabled", "fbrEnabled", "fbr_enabled");
  if ("error" in enabled) return { error: enabled.error };
  if (enabled.value !== undefined) patch.fbr_enabled = enabled.value;

  const posId = parseTextField(body, "fbr_pos_id", "fbrPosId", "fbr_pos_id", FBR_POS_ID_MAX);
  if ("error" in posId) return { error: posId.error };
  if (posId.value !== undefined) patch.fbr_pos_id = posId.value;

  const prefix = parseTextField(
    body, "fbr_invoice_prefix", "fbrInvoicePrefix", "fbr_invoice_prefix", FBR_INVOICE_PREFIX_MAX,
  );
  if ("error" in prefix) return { error: prefix.error };
  if (prefix.value !== undefined) patch.fbr_invoice_prefix = prefix.value;

  // (217) FBR/PRA registration details — recorded for readiness
  // only; saving them connects nothing and sends nothing.
  for (const [snake, camel, max] of [
    ["ntn", "ntn", TAX_NTN_MAX],
    ["strn", "strn", TAX_STRN_MAX],
    ["tax_business_name", "taxBusinessName", TAX_BUSINESS_NAME_MAX],
    ["tax_business_address", "taxBusinessAddress", TAX_BUSINESS_ADDRESS_MAX],
    ["pra_registration_no", "praRegistrationNo", PRA_REGISTRATION_NO_MAX],
  ] as const) {
    const field = parseTextField(body, snake, camel, snake, max);
    if ("error" in field) return { error: field.error };
    if (field.value !== undefined) {
      (patch as Record<string, unknown>)[snake] = field.value;
    }
  }

  const env = pick(body, "fbr_environment", "fbrEnvironment");
  if (env.present) {
    if (env.value !== "sandbox" && env.value !== "production") {
      return { error: "fbr_environment must be sandbox or production" };
    }
    patch.fbr_environment = env.value;
  }

  const pra = parseBoolField(body, "pra_enabled", "praEnabled", "pra_enabled");
  if ("error" in pra) return { error: pra.error };
  if (pra.value !== undefined) patch.pra_enabled = pra.value;

  return { patch };
}

export function retailTaxPatchIsEmpty(patch: RetailTaxPatch): boolean {
  return Object.keys(patch).length === 0;
}

// ---------------------------------------------------------------------------
// FBR readiness status — the exact status wording the settings screen
// shows. "ready" still does NOT mean invoices are transmitted: this
// build stores configuration only, and the message says so.
// ---------------------------------------------------------------------------

export type FbrReadiness = "inactive" | "missing_pos_id" | "ready";

export function fbrReadiness(settings: {
  fbr_enabled: boolean;
  fbr_pos_id: string | null;
}): FbrReadiness {
  if (!settings.fbr_enabled) return "inactive";
  if (!settings.fbr_pos_id) return "missing_pos_id";
  return "ready";
}

export function fbrStatusMessage(settings: {
  fbr_enabled: boolean;
  fbr_pos_id: string | null;
}): string {
  switch (fbrReadiness(settings)) {
    case "inactive":
      return "FBR integration is not active. Your invoices are not being sent to FBR.";
    case "missing_pos_id":
      return "FBR POS ID is required before activation can complete.";
    case "ready":
      return "FBR details are saved and ready for activation. Live FBR submission is not enabled in this build, so invoices are not being sent to FBR yet.";
  }
}
