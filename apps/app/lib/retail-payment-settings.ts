// Retail counter payment settings — pure helpers (Xona parity,
// Phase 2, migration 139). Fixed tenant_settings columns,
// following the Wave 1/2/3 pattern (lib/retail-wave1-settings.ts):
//   retail_card_payments_enabled  boolean NOT NULL DEFAULT true
//   retail_jazzcash_enabled       boolean NOT NULL DEFAULT false
//   retail_easypaisa_enabled      boolean NOT NULL DEFAULT false
// Card defaults ON: it was always available on the counter before
// Phase 2 (method "cash" | "card"), so gating it OFF by default
// would take a working tender away from existing tenants. JazzCash
// and EasyPaisa are new, so they default OFF until the owner
// switches them on in Retail Settings. The sale transaction
// enforces the same toggles server-side — the counter preview is
// never trusted.
// Client-safe (no server imports).

export interface RetailPaymentSettings {
  retail_card_payments_enabled: boolean;
  retail_jazzcash_enabled: boolean;
  retail_easypaisa_enabled: boolean;
}

export interface RetailPaymentSettingsRow {
  retail_card_payments_enabled?: boolean | null;
  retail_jazzcash_enabled?: boolean | null;
  retail_easypaisa_enabled?: boolean | null;
}

export function resolveRetailPaymentSettings(
  row: RetailPaymentSettingsRow | null | undefined,
): RetailPaymentSettings {
  return {
    // Card is ON unless explicitly switched off (it pre-existed on
    // the counter); JazzCash/EasyPaisa are ON only when switched on.
    retail_card_payments_enabled: row?.retail_card_payments_enabled !== false,
    retail_jazzcash_enabled: row?.retail_jazzcash_enabled === true,
    retail_easypaisa_enabled: row?.retail_easypaisa_enabled === true,
  };
}

export type RetailPaymentPatch = Partial<RetailPaymentSettings>;

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseRetailPaymentPatch(
  body: Record<string, unknown>,
): { patch: RetailPaymentPatch } | { error: string } {
  const patch: RetailPaymentPatch = {};
  const boolFields: [string, string, keyof RetailPaymentSettings][] = [
    ["retail_card_payments_enabled", "retailCardPaymentsEnabled", "retail_card_payments_enabled"],
    ["retail_jazzcash_enabled", "retailJazzcashEnabled", "retail_jazzcash_enabled"],
    ["retail_easypaisa_enabled", "retailEasypaisaEnabled", "retail_easypaisa_enabled"],
  ];
  for (const [snake, camel, key] of boolFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") return { error: `${snake} must be a boolean` };
    (patch as Record<string, unknown>)[key] = value;
  }
  return { patch };
}

export function retailPaymentPatchIsEmpty(patch: RetailPaymentPatch): boolean {
  return Object.keys(patch).length === 0;
}
