// Cake Matrix — pure rules (164, Bakery P1, research B3/B4).
// Client-safe (no server imports).
//
// A custom cake is priced from the choices, never typed by hand:
//   total = size base price
//         + tiers (each extra tier is a flat option price)
//         + fillings (flat, or per kg × the size's weight)
//         + decorations (flat, or per kg × the size's weight)
// The pricing basis setting (per_kg | per_serving) decides how the
// builder QUOTES the price — per kg (total ÷ weight) or per serving
// (total ÷ servings). The total itself is always the same.
// The server computes the price from the matrix tables (the client
// never sends a price); the computed price is stored on the advance
// order as the item's unit-price snapshot, so the delivery sale
// charges exactly what was quoted.
// Daily cake limit (0 = no limit) + per-slot capacity are enforced
// in the store at order time; the helpers here only count.

export type CakeOptionKind = "tier" | "filling" | "decoration";

export const CAKE_OPTION_KINDS: readonly CakeOptionKind[] = [
  "tier",
  "filling",
  "decoration",
];

export function isCakeOptionKind(value: unknown): value is CakeOptionKind {
  return (
    value === "tier" || value === "filling" || value === "decoration"
  );
}

export type CakeOptionPriceMode = "flat" | "per_kg";

export function isCakeOptionPriceMode(
  value: unknown,
): value is CakeOptionPriceMode {
  return value === "flat" || value === "per_kg";
}

export interface CakeSizeInput {
  id: string;
  name: string;
  weightKg: number;
  servings: number;
  basePricePaisa: number;
}

export interface CakeOptionInput {
  id: string;
  kind: CakeOptionKind;
  name: string;
  pricePaisa: number;
  priceMode: CakeOptionPriceMode;
}

export interface CakeConfigInput {
  sizeId: string;
  tierOptionIds: string[];
  fillingOptionIds: string[];
  decorationOptionIds: string[];
}

export interface CakePriceBreakdown {
  sizeName: string;
  weightKg: number;
  servings: number;
  basePricePaisa: number;
  tierPricePaisa: number;
  fillingPricePaisa: number;
  decorationPricePaisa: number;
  totalPaisa: number;
  /** Quoted unit price under the tenant's pricing basis. */
  perUnitPaisa: number;
  perUnitLabel: string;
}

/**
 * Price a custom cake from the matrix. Throws a plain Error naming
 * the missing choice (the route turns it into a 400) — the screen
 * shows the message, never a code.
 */
export function priceCustomCake(args: {
  size: CakeSizeInput;
  tiers: CakeOptionInput[];
  fillings: CakeOptionInput[];
  decorations: CakeOptionInput[];
  pricingBasis: "per_kg" | "per_serving";
}): CakePriceBreakdown {
  const optionTotal = (
    options: CakeOptionInput[],
    weightKg: number,
  ): number =>
    options.reduce(
      (sum, o) =>
        sum + (o.priceMode === "per_kg" ? Math.round(o.pricePaisa * weightKg) : o.pricePaisa),
      0,
    );
  const tierPricePaisa = optionTotal(args.tiers, args.size.weightKg);
  const fillingPricePaisa = optionTotal(args.fillings, args.size.weightKg);
  const decorationPricePaisa = optionTotal(args.decorations, args.size.weightKg);
  const totalPaisa =
    args.size.basePricePaisa + tierPricePaisa + fillingPricePaisa + decorationPricePaisa;
  const perUnitPaisa =
    args.pricingBasis === "per_kg"
      ? Math.round(totalPaisa / args.size.weightKg)
      : Math.round(totalPaisa / args.size.servings);
  return {
    sizeName: args.size.name,
    weightKg: args.size.weightKg,
    servings: args.size.servings,
    basePricePaisa: args.size.basePricePaisa,
    tierPricePaisa,
    fillingPricePaisa,
    decorationPricePaisa,
    totalPaisa,
    perUnitPaisa,
    perUnitLabel:
      args.pricingBasis === "per_kg" ? "per kg" : "per serving",
  };
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

function parseIdList(value: unknown): string[] | string {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return "Option choices must be a list";
  const out: string[] = [];
  for (const id of value) {
    if (!isUuid(id)) return "Each option choice must be a valid id";
    if (out.includes(id)) return "Each option can be picked only once";
    out.push(id);
  }
  return out;
}

export type ParsedCakeConfig =
  | { config: CakeConfigInput }
  | { error: string };

/** Parse a cake-config body: { sizeId, tierOptionIds?, fillingOptionIds?,
 *  decorationOptionIds? }. Option lists are optional (a plain cake has
 *  none); the size is always required. */
export function parseCakeConfig(
  body: Record<string, unknown>,
): ParsedCakeConfig {
  const sizeId =
    typeof body.sizeId === "string"
      ? body.sizeId
      : typeof body.size_id === "string"
        ? body.size_id
        : null;
  if (!sizeId || !isUuid(sizeId)) {
    return { error: "A custom cake needs a cake size — pick one from the Cake Matrix" };
  }
  const tiers = parseIdList(body.tierOptionIds ?? body.tier_option_ids);
  if (typeof tiers === "string") return { error: tiers };
  const fillings = parseIdList(body.fillingOptionIds ?? body.filling_option_ids);
  if (typeof fillings === "string") return { error: fillings };
  const decorations = parseIdList(
    body.decorationOptionIds ?? body.decoration_option_ids,
  );
  if (typeof decorations === "string") return { error: decorations };
  return {
    config: {
      sizeId,
      tierOptionIds: tiers,
      fillingOptionIds: fillings,
      decorationOptionIds: decorations,
    },
  };
}

/** Daily cake limit: 0 means no limit; otherwise the day is full at
 *  the limit. */
export function isDailyCakeLimitReached(
  customCakesToday: number,
  dailyLimit: number,
): boolean {
  if (dailyLimit <= 0) return false;
  return customCakesToday >= dailyLimit;
}

/** Slot capacity: the slot is full when its booked count reaches
 *  its max orders. */
export function isPickupSlotFull(booked: number, maxOrders: number): boolean {
  return booked >= maxOrders;
}

/** Plain refusal when the day is full of custom cakes. */
export function dailyCakeLimitRefusal(
  deliveryDate: string,
  dailyLimit: number,
): string {
  return (
    `No more custom cakes can be booked for ${deliveryDate} — the daily limit is ${dailyLimit}. ` +
    `Pick another day, or raise the daily cake limit in Bakery Settings.`
  );
}

/** Plain refusal when a pickup slot is full. */
export function pickupSlotFullRefusal(
  slotLabel: string,
  deliveryDate: string,
): string {
  return (
    `The ${slotLabel} pickup slot is full on ${deliveryDate} — pick another slot or another day.`
  );
}

function reqName(value: unknown, max = 100): string | null {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

export interface CakeSizeCreateInput {
  name: string;
  weightKg: number;
  servings: number;
  basePricePaisa: number;
}

export type ParsedCakeSizeBody =
  | { size: CakeSizeCreateInput }
  | { error: string };

/** Parse a cake-size body: { name, weightKg, servings, basePricePaisa }.
 *  The price is the price of ONE cake of this size, in paisa. */
export function parseCakeSizeBody(
  body: Record<string, unknown>,
): ParsedCakeSizeBody {
  const name = reqName(body.name);
  if (!name) return { error: "A cake size needs a name (for example “2 kg”)" };
  const weightKg = body.weightKg ?? body.weight_kg;
  if (
    typeof weightKg !== "number" ||
    !Number.isFinite(weightKg) ||
    weightKg <= 0 ||
    Math.round(weightKg * 1000) !== weightKg * 1000
  ) {
    return { error: "weightKg must be a weight in kg greater than zero" };
  }
  const servings = body.servings;
  if (
    typeof servings !== "number" ||
    !Number.isInteger(servings) ||
    servings <= 0 ||
    servings > 10000
  ) {
    return { error: "servings must be a whole number of servings greater than zero" };
  }
  const basePricePaisa = body.basePricePaisa ?? body.base_price_paisa;
  if (
    typeof basePricePaisa !== "number" ||
    !Number.isInteger(basePricePaisa) ||
    basePricePaisa < 0
  ) {
    return { error: "basePricePaisa must be a whole number of paisa, 0 or more" };
  }
  return { size: { name, weightKg, servings, basePricePaisa } };
}

export interface CakeOptionCreateInput {
  kind: CakeOptionKind;
  name: string;
  pricePaisa: number;
  priceMode: CakeOptionPriceMode;
}

export type ParsedCakeOptionBody =
  | { option: CakeOptionCreateInput }
  | { error: string };

/** Parse a cake-option body: { kind: tier|filling|decoration, name,
 *  pricePaisa, priceMode: flat|per_kg }. */
export function parseCakeOptionBody(
  body: Record<string, unknown>,
): ParsedCakeOptionBody {
  if (!isCakeOptionKind(body.kind)) {
    return { error: 'kind must be "tier", "filling" or "decoration"' };
  }
  const name = reqName(body.name);
  if (!name) return { error: "A cake option needs a name" };
  const pricePaisa = body.pricePaisa ?? body.price_paisa;
  if (
    typeof pricePaisa !== "number" ||
    !Number.isInteger(pricePaisa) ||
    pricePaisa < 0
  ) {
    return { error: "pricePaisa must be a whole number of paisa, 0 or more" };
  }
  const priceMode = body.priceMode ?? body.price_mode ?? "flat";
  if (!isCakeOptionPriceMode(priceMode)) {
    return { error: 'priceMode must be "flat" or "per_kg"' };
  }
  return {
    option: { kind: body.kind, name, pricePaisa, priceMode },
  };
}

export interface PickupSlotCreateInput {
  label: string;
  startTime: string;
  endTime: string;
  maxOrders: number;
}

export type ParsedPickupSlotBody =
  | { slot: PickupSlotCreateInput }
  | { error: string };

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Parse a pickup-slot body: { label, startTime: "HH:MM", endTime:
 *  "HH:MM", maxOrders }. */
export function parsePickupSlotBody(
  body: Record<string, unknown>,
): ParsedPickupSlotBody {
  const label = reqName(body.label);
  if (!label) return { error: "A pickup slot needs a label (for example “4–5 pm”)" };
  const startTime =
    typeof body.startTime === "string"
      ? body.startTime
      : typeof body.start_time === "string"
        ? body.start_time
        : null;
  const endTime =
    typeof body.endTime === "string"
      ? body.endTime
      : typeof body.end_time === "string"
        ? body.end_time
        : null;
  if (!startTime || !TIME_RE.test(startTime)) {
    return { error: "startTime must be a time in HH:MM format" };
  }
  if (!endTime || !TIME_RE.test(endTime)) {
    return { error: "endTime must be a time in HH:MM format" };
  }
  if (endTime <= startTime) {
    return { error: "endTime must be after startTime" };
  }
  const maxOrders = body.maxOrders ?? body.max_orders;
  if (
    typeof maxOrders !== "number" ||
    !Number.isInteger(maxOrders) ||
    maxOrders <= 0 ||
    maxOrders > 1000
  ) {
    return { error: "maxOrders must be a whole number greater than zero" };
  }
  return { slot: { label, startTime, endTime, maxOrders } };
}

// ---------------------------------------------------------------------------
// Update (PATCH) bodies — every field optional, at least one required.
// ---------------------------------------------------------------------------

export interface CakeSizePatch {
  name?: string;
  weightKg?: number;
  servings?: number;
  basePricePaisa?: number;
  isActive?: boolean;
}

export type ParsedCakeSizePatch = { patch: CakeSizePatch } | { error: string };

export function parseCakeSizePatch(
  body: Record<string, unknown>,
): ParsedCakeSizePatch {
  const patch: CakeSizePatch = {};
  if (body.name !== undefined) {
    const name = reqName(body.name);
    if (!name) return { error: "A cake size needs a name" };
    patch.name = name;
  }
  if (body.weightKg !== undefined || body.weight_kg !== undefined) {
    const v = body.weightKg ?? body.weight_kg;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      return { error: "weightKg must be a weight in kg greater than zero" };
    }
    patch.weightKg = v;
  }
  if (body.servings !== undefined) {
    const v = body.servings;
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0 || v > 10000) {
      return { error: "servings must be a whole number of servings greater than zero" };
    }
    patch.servings = v;
  }
  if (body.basePricePaisa !== undefined || body.base_price_paisa !== undefined) {
    const v = body.basePricePaisa ?? body.base_price_paisa;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
      return { error: "basePricePaisa must be a whole number of paisa, 0 or more" };
    }
    patch.basePricePaisa = v;
  }
  if (body.isActive !== undefined || body.is_active !== undefined) {
    const v = body.isActive ?? body.is_active;
    if (typeof v !== "boolean") return { error: "isActive must be true or false" };
    patch.isActive = v;
  }
  if (Object.keys(patch).length === 0) {
    return { error: "Provide at least one field to update" };
  }
  return { patch };
}

export interface CakeOptionPatch {
  name?: string;
  pricePaisa?: number;
  priceMode?: CakeOptionPriceMode;
  isActive?: boolean;
}

export type ParsedCakeOptionPatch =
  | { patch: CakeOptionPatch }
  | { error: string };

export function parseCakeOptionPatch(
  body: Record<string, unknown>,
): ParsedCakeOptionPatch {
  const patch: CakeOptionPatch = {};
  if (body.name !== undefined) {
    const name = reqName(body.name);
    if (!name) return { error: "A cake option needs a name" };
    patch.name = name;
  }
  if (body.pricePaisa !== undefined || body.price_paisa !== undefined) {
    const v = body.pricePaisa ?? body.price_paisa;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
      return { error: "pricePaisa must be a whole number of paisa, 0 or more" };
    }
    patch.pricePaisa = v;
  }
  if (body.priceMode !== undefined || body.price_mode !== undefined) {
    const v = body.priceMode ?? body.price_mode;
    if (!isCakeOptionPriceMode(v)) {
      return { error: 'priceMode must be "flat" or "per_kg"' };
    }
    patch.priceMode = v;
  }
  if (body.isActive !== undefined || body.is_active !== undefined) {
    const v = body.isActive ?? body.is_active;
    if (typeof v !== "boolean") return { error: "isActive must be true or false" };
    patch.isActive = v;
  }
  if (Object.keys(patch).length === 0) {
    return { error: "Provide at least one field to update" };
  }
  return { patch };
}

export interface PickupSlotPatch {
  label?: string;
  startTime?: string;
  endTime?: string;
  maxOrders?: number;
  isActive?: boolean;
}

export type ParsedPickupSlotPatch =
  | { patch: PickupSlotPatch }
  | { error: string };

export function parsePickupSlotPatch(
  body: Record<string, unknown>,
): ParsedPickupSlotPatch {
  const patch: PickupSlotPatch = {};
  if (body.label !== undefined) {
    const label = reqName(body.label);
    if (!label) return { error: "A pickup slot needs a label" };
    patch.label = label;
  }
  if (body.startTime !== undefined || body.start_time !== undefined) {
    const v = body.startTime ?? body.start_time;
    if (typeof v !== "string" || !TIME_RE.test(v)) {
      return { error: "startTime must be a time in HH:MM format" };
    }
    patch.startTime = v;
  }
  if (body.endTime !== undefined || body.end_time !== undefined) {
    const v = body.endTime ?? body.end_time;
    if (typeof v !== "string" || !TIME_RE.test(v)) {
      return { error: "endTime must be a time in HH:MM format" };
    }
    patch.endTime = v;
  }
  if (patch.startTime !== undefined && patch.endTime !== undefined) {
    if (patch.endTime <= patch.startTime) {
      return { error: "endTime must be after startTime" };
    }
  }
  if (body.maxOrders !== undefined || body.max_orders !== undefined) {
    const v = body.maxOrders ?? body.max_orders;
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0 || v > 1000) {
      return { error: "maxOrders must be a whole number greater than zero" };
    }
    patch.maxOrders = v;
  }
  if (body.isActive !== undefined || body.is_active !== undefined) {
    const v = body.isActive ?? body.is_active;
    if (typeof v !== "boolean") return { error: "isActive must be true or false" };
    patch.isActive = v;
  }
  if (Object.keys(patch).length === 0) {
    return { error: "Provide at least one field to update" };
  }
  return { patch };
}
