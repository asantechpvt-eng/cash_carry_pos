// Retail counter settings — pure helpers (187, Candela completion
// T4; 188, T5; 190, T7). Fixed tenant_settings columns, following
// the Wave 1/2/3 pattern (lib/retail-wave2-settings.ts):
//   retail_cashier_price_edit_enabled  boolean NOT NULL DEFAULT true  (187, Candela D5)
//   retail_negative_stock_mode         text    NOT NULL DEFAULT 'block' (187, Candela O5)
//   retail_auto_hold_on_new_enabled    boolean NOT NULL DEFAULT false (187, Candela O1)
//   retail_default_salesperson_id      uuid    NULL (187, Candela I2)
//   retail_item_wise_salesperson_enabled boolean NOT NULL DEFAULT false (188, Candela D3/I3)
//   retail_separate_line_per_scan      boolean NOT NULL DEFAULT false (190, Candela D13)
//   retail_cashier_backdate_enabled    boolean NOT NULL DEFAULT true  (190, Candela O3)
//   retail_negative_stock_popup_enabled boolean NOT NULL DEFAULT false (269, owner Jan 1 2027)
//   (253/254 F8 scope column is dormant since owner Dec 20 press
//    cycle: F8 once = selected item, F8 again = all items.)
// Defaults preserve pre-T4/T5/T7 behaviour exactly: cashiers may
// edit rates (the product's Allow Price Change flag is the only
// gate), negative stock hard-blocks in the sale store, Clear
// discards the bill, the salesperson picker starts on "—", there
// is no SP Code column anywhere (bill-level salesperson only), a
// re-scan merges into the existing line, and every counter role
// may back-date a sale.
// Client-safe (no server imports).

export const NEGATIVE_STOCK_MODES = ["block", "warn", "allow"] as const;
export type NegativeStockMode = (typeof NEGATIVE_STOCK_MODES)[number];

export function isNegativeStockMode(value: unknown): value is NegativeStockMode {
  return typeof value === "string" && (NEGATIVE_STOCK_MODES as readonly string[]).includes(value);
}

export interface RetailCounterSettings {
  retail_cashier_price_edit_enabled: boolean;
  retail_negative_stock_mode: NegativeStockMode;
  retail_auto_hold_on_new_enabled: boolean;
  retail_default_salesperson_id: string | null;
  retail_item_wise_salesperson_enabled: boolean;
  retail_separate_line_per_scan: boolean;
  retail_cashier_backdate_enabled: boolean;
  retail_negative_stock_popup_enabled: boolean;
}

export interface RetailCounterSettingsRow {
  retail_cashier_price_edit_enabled?: boolean | null;
  retail_negative_stock_mode?: string | null;
  retail_auto_hold_on_new_enabled?: boolean | null;
  retail_default_salesperson_id?: string | null;
  retail_item_wise_salesperson_enabled?: boolean | null;
  retail_separate_line_per_scan?: boolean | null;
  retail_cashier_backdate_enabled?: boolean | null;
  retail_negative_stock_popup_enabled?: boolean | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveRetailCounterSettings(
  row: RetailCounterSettingsRow | null | undefined,
): RetailCounterSettings {
  return {
    retail_cashier_price_edit_enabled: row?.retail_cashier_price_edit_enabled !== false,
    retail_negative_stock_mode: isNegativeStockMode(row?.retail_negative_stock_mode)
      ? row.retail_negative_stock_mode
      : "block",
    retail_auto_hold_on_new_enabled: row?.retail_auto_hold_on_new_enabled === true,
    retail_default_salesperson_id:
      typeof row?.retail_default_salesperson_id === "string" &&
      UUID_RE.test(row.retail_default_salesperson_id)
        ? row.retail_default_salesperson_id
        : null,
    retail_item_wise_salesperson_enabled: row?.retail_item_wise_salesperson_enabled === true,
    retail_separate_line_per_scan: row?.retail_separate_line_per_scan === true,
    retail_cashier_backdate_enabled: row?.retail_cashier_backdate_enabled !== false,
    // (269, owner Jan 1 2027) The out-of-stock Yes/No popup is the
    // owner's own switch, OFF by default: an absent column (pre-269
    // row) or an unset value means NO popup — short-stock items add
    // directly. Only an explicit true turns the popup ON.
    retail_negative_stock_popup_enabled:
      row?.retail_negative_stock_popup_enabled === true,
  };
}

/**
 * (187, Candela D5) May this role edit a line rate at the counter?
 * Owner/supervisor always may; a cashier may only while the tenant
 * setting is ON (the default — today's behaviour). An unknown or
 * absent role may not: the counter routes gate to
 * owner/supervisor/cashier before this is ever consulted, and the
 * sale store treats a missing role as ungated ONLY for internal
 * system callers (advance-order delivery), never for HTTP sales.
 * The product's Allow Price Change flag is a separate, additional
 * gate — both must pass (floating-price entry stays exempt from
 * both, per T1).
 */
/**
 * (187, Candela I2; owner Dec 2 2026 "sale person b by deafult
 * lga ho") The salesperson a FRESH bill starts on: the tenant's
 * configured default, provided it is still one of the shop's
 * ACTIVE salespersons. No default set, a default that was
 * deactivated, or an id no longer in the list all resolve to
 * null — the picker starts on "—" exactly as before. The
 * counter applies this on open and at every new-bill reset
 * (sale completed, bill cleared, bill held, offline queued);
 * the cashier can still change the picker per bill, and that
 * never writes back to the tenant default.
 */
export function resolveDefaultSalesperson<
  T extends { id: string; name: string; is_active?: boolean },
>(
  settings: Pick<RetailCounterSettings, "retail_default_salesperson_id">,
  salespersons: readonly T[],
): T | null {
  const id = settings.retail_default_salesperson_id;
  if (!id) return null;
  return salespersons.find((s) => s.id === id && s.is_active !== false) ?? null;
}

export function canRoleEditPrice(
  role: string | null | undefined,
  settings: Pick<RetailCounterSettings, "retail_cashier_price_edit_enabled">,
): boolean {
  if (role === "owner" || role === "supervisor") return true;
  if (role === "cashier" || role === "counter") return settings.retail_cashier_price_edit_enabled;
  return false;
}

/**
 * (190, Candela O3) May this role complete a sale dated before
 * today ("Allow Back Date Sales")? Owner/supervisor always may; a
 * cashier may only while the tenant setting is ON (the default —
 * today's behaviour). An unknown or absent role may not: the
 * counter routes gate to owner/supervisor/cashier before this is
 * ever consulted, and the sale store treats a missing role as
 * ungated ONLY for internal system callers (advance-order
 * delivery), never for HTTP sales — the canRoleEditPrice rule.
 */
export function canRoleBackdate(
  role: string | null | undefined,
  settings: Pick<RetailCounterSettings, "retail_cashier_backdate_enabled">,
): boolean {
  if (role === "owner" || role === "supervisor") return true;
  if (role === "cashier" || role === "counter") return settings.retail_cashier_backdate_enabled;
  return false;
}

export type RetailCounterPatch = Partial<RetailCounterSettings>;

function pick(body: Record<string, unknown>, snake: string, camel: string): { present: boolean; value: unknown } {
  if (body[snake] !== undefined) return { present: true, value: body[snake] };
  if (body[camel] !== undefined) return { present: true, value: body[camel] };
  return { present: false, value: undefined };
}

export function parseRetailCounterPatch(
  body: Record<string, unknown>,
): { patch: RetailCounterPatch } | { error: string } {
  const patch: RetailCounterPatch = {};
  const boolFields: [string, string, keyof RetailCounterSettings][] = [
    ["retail_cashier_price_edit_enabled", "retailCashierPriceEditEnabled", "retail_cashier_price_edit_enabled"],
    ["retail_auto_hold_on_new_enabled", "retailAutoHoldOnNewEnabled", "retail_auto_hold_on_new_enabled"],
    ["retail_item_wise_salesperson_enabled", "retailItemWiseSalespersonEnabled", "retail_item_wise_salesperson_enabled"],
    ["retail_separate_line_per_scan", "retailSeparateLinePerScan", "retail_separate_line_per_scan"],
    ["retail_cashier_backdate_enabled", "retailCashierBackdateEnabled", "retail_cashier_backdate_enabled"],
    ["retail_negative_stock_popup_enabled", "retailNegativeStockPopupEnabled", "retail_negative_stock_popup_enabled"],
  ];
  for (const [snake, camel, key] of boolFields) {
    const { present, value } = pick(body, snake, camel);
    if (!present) continue;
    if (typeof value !== "boolean") return { error: `${snake} must be a boolean` };
    (patch as Record<string, unknown>)[key] = value;
  }
  const mode = pick(body, "retail_negative_stock_mode", "retailNegativeStockMode");
  if (mode.present) {
    if (!isNegativeStockMode(mode.value)) {
      return { error: `retail_negative_stock_mode must be one of ${NEGATIVE_STOCK_MODES.join(", ")}` };
    }
    patch.retail_negative_stock_mode = mode.value;
  }
  const defaultSp = pick(body, "retail_default_salesperson_id", "retailDefaultSalespersonId");
  if (defaultSp.present) {
    if (defaultSp.value !== null && (typeof defaultSp.value !== "string" || !UUID_RE.test(defaultSp.value))) {
      return { error: "retail_default_salesperson_id must be a salesperson id or null" };
    }
    patch.retail_default_salesperson_id = defaultSp.value as string | null;
  }
  return { patch };
}

export function retailCounterPatchIsEmpty(patch: RetailCounterPatch): boolean {
  return Object.keys(patch).length === 0;
}
