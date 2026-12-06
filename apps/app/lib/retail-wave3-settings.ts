// Retail Wave 3 settings — pure helpers (065).
// Fixed tenant_settings columns, following the Wave 1/2 pattern:
//   retail_scale_barcode_enabled  boolean NOT NULL DEFAULT false (065)
//   retail_scale_barcode_prefix   text    NOT NULL DEFAULT '22'  (065)
//   retail_gst_on_bills_enabled   boolean NOT NULL DEFAULT false (065)
//   retail_tax_authority          text    NOT NULL DEFAULT 'FBR' (065)
// Defaults preserve pre-Wave-3 behaviour exactly: scale barcodes
// off, GST not computed on bills, authority label FBR.
// Client-safe (no server imports).

export const TAX_AUTHORITIES = ["FBR", "PRA", "SRB", "KPRA", "BRA"] as const;
export type RetailTaxAuthority = (typeof TAX_AUTHORITIES)[number];

export function isTaxAuthority(value: unknown): value is RetailTaxAuthority {
  return typeof value === "string" && (TAX_AUTHORITIES as readonly string[]).includes(value);
}

export interface RetailWave3Settings {
  retail_scale_barcode_enabled: boolean;
  retail_scale_barcode_prefix: string;
  retail_gst_on_bills_enabled: boolean;
  retail_tax_authority: RetailTaxAuthority;
}

export interface RetailWave3SettingsRow {
  retail_scale_barcode_enabled?: boolean | null;
  retail_scale_barcode_prefix?: string | null;
  retail_gst_on_bills_enabled?: boolean | null;
  retail_tax_authority?: string | null;
}

export const SCALE_BARCODE_PREFIX_DEFAULT = "22";

/** A usable prefix is exactly 2 digits — the documented scale
 *  barcode layout (lib/retail-scale-barcode.ts) has a 2-digit
 *  prefix; anything else falls back to the default. */
export function cleanScalePrefix(value: unknown): string {
  return typeof value === "string" && /^\d{2}$/.test(value.trim())
    ? value.trim()
    : SCALE_BARCODE_PREFIX_DEFAULT;
}

export function resolveRetailWave3Settings(
  row: RetailWave3SettingsRow | null | undefined,
): RetailWave3Settings {
  return {
    retail_scale_barcode_enabled: row?.retail_scale_barcode_enabled === true,
    retail_scale_barcode_prefix: cleanScalePrefix(row?.retail_scale_barcode_prefix),
    retail_gst_on_bills_enabled: row?.retail_gst_on_bills_enabled === true,
    retail_tax_authority: isTaxAuthority(row?.retail_tax_authority)
      ? row.retail_tax_authority
      : "FBR",
  };
}

export type RetailWave3Patch = Partial<RetailWave3Settings>;

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseRetailWave3Patch(
  body: Record<string, unknown>,
): { patch: RetailWave3Patch } | { error: string } {
  const patch: RetailWave3Patch = {};
  const boolFields: [string, string, keyof RetailWave3Settings][] = [
    ["retail_scale_barcode_enabled", "retailScaleBarcodeEnabled", "retail_scale_barcode_enabled"],
    ["retail_gst_on_bills_enabled", "retailGstOnBillsEnabled", "retail_gst_on_bills_enabled"],
  ];
  for (const [snake, camel, key] of boolFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") return { error: `${snake} must be a boolean` };
    (patch as Record<string, unknown>)[key] = value;
  }
  const prefix = pick(body, "retail_scale_barcode_prefix", "retailScaleBarcodePrefix");
  if (prefix.present) {
    if (typeof prefix.value !== "string" || !/^\d{2}$/.test(prefix.value.trim())) {
      return { error: "retail_scale_barcode_prefix must be exactly 2 digits" };
    }
    patch.retail_scale_barcode_prefix = prefix.value.trim();
  }
  const authority = pick(body, "retail_tax_authority", "retailTaxAuthority");
  if (authority.present) {
    if (!isTaxAuthority(authority.value)) {
      return { error: `retail_tax_authority must be one of ${TAX_AUTHORITIES.join(", ")}` };
    }
    patch.retail_tax_authority = authority.value;
  }
  return { patch };
}

export function retailWave3PatchIsEmpty(patch: RetailWave3Patch): boolean {
  return Object.keys(patch).length === 0;
}
