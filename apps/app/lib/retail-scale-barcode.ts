// Weight-embedded barcode parsing (Wave 3 g2a, setting 065) — pure.
//
// LAYOUT (the documented standard this build implements): a
// weighing scale prints a 13-digit EAN-style barcode
//
//     PP PPPPP WWWWW C
//     │  │     │     └─ check digit (1) — IGNORED, never validated:
//     │  │     │        scales in the field print it inconsistently
//     │  │     │        and the weight + item code are what matter;
//     │  │     │        rejecting a sale over a check digit would
//     │  │     │        block a real customer. Documented choice.
//     │  │     └─────── weight in GRAMS (5 digits, zero-padded)
//     │  └───────────── item code (5 digits, zero-padded) — matched
//     │                  against the product's barcode / SKU
//     └──────────────── prefix (2 digits) — CONFIGURABLE per tenant
//                        (retail_scale_barcode_prefix, default "22")
//
// The item-code and weight digit counts are FIXED by this layout;
// only the prefix is configurable. A code parses only when the
// feature is enabled, the code is exactly 13 digits, and it starts
// with the tenant's prefix — anything else is treated as an ordinary
// barcode / search text by the counter, exactly as before.
// Client-safe (no server imports).

export interface ScaleBarcode {
  /** The 5-digit item code as printed (zero-padded). */
  itemCode: string;
  /** Weight in grams, as printed. */
  weightGrams: number;
  /** Weight in kilograms — the bill line quantity (3dp). */
  weightKg: number;
}

export function parseScaleBarcode(
  code: unknown,
  settings: { enabled: boolean; prefix: string },
): ScaleBarcode | null {
  if (!settings.enabled) return null;
  if (typeof code !== "string") return null;
  const c = code.trim();
  if (!/^\d{13}$/.test(c)) return null;
  if (!/^\d{2}$/.test(settings.prefix) || !c.startsWith(settings.prefix)) return null;
  const itemCode = c.slice(2, 7);
  const weightGrams = Number(c.slice(7, 12));
  if (!Number.isFinite(weightGrams) || weightGrams <= 0) return null;
  return { itemCode, weightGrams, weightKg: weightGrams / 1000 };
}

/** Digits-only comparison key: "00123" and "123" are the same item
 *  code (scales zero-pad; catalog codes often are not padded). */
function digitKey(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const digits = value.replace(/\D/g, "");
  if (!digits) return null;
  return digits.replace(/^0+(?=\d)/, "");
}

/**
 * Find the product a parsed scale barcode refers to: the item code
 * matched against the product's barcode or SKU (exact first, then
 * zero-padding-insensitive for all-digit codes).
 */
export function findScaleBarcodeProduct<T extends { barcode?: string | null; sku?: string | null }>(
  products: readonly T[],
  parsed: ScaleBarcode,
): T | null {
  for (const p of products) {
    if (p.barcode === parsed.itemCode || p.sku === parsed.itemCode) return p;
  }
  const wanted = digitKey(parsed.itemCode);
  if (!wanted) return null;
  for (const p of products) {
    if (digitKey(p.barcode) === wanted || digitKey(p.sku) === wanted) return p;
  }
  return null;
}
