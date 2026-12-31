// Till order building — the server side of the POS.
//
// Trust model: the client sends item/variant/addon IDS, never trusted
// prices. Every price is re-read from the tenant's own menu tables under
// RLS, totals are computed by @asantech/billing (the single engine), and
// the result is persisted as snapshots. A client that sends its own
// expected total gets it checked — a mismatch is a 400, never a silent
// acceptance (Guarantees #2 and #6).
import type { PoolClient } from "pg";
import {
  computeBill,
  isDealEligible,
  karachiMoment,
  lineUnitPricePaisa,
  type BillInput,
  type BillResult,
  type CampaignInput,
  type CartLineInput,
  type DealChannel,
  type DealMoment,
  type DiscountSelection,
  type RoundingMode,
  type ServiceChargeInput,
} from "@asantech/billing";
import {
  appendLoyaltyEntry,
  getLoyaltySettings,
  loyaltyBalance,
} from "@/lib/loyalty";
import {
  audit,
  isUuid,
  optInt,
  reqString,
  type SessionClaims,
} from "@/lib/api";
import {
  createTicketsForRound,
  fetchOrderTickets,
  rollupKitchenState,
  type KotTicketRow,
} from "@/lib/kot";
import { priceToPaisa } from "@/lib/money";
import {
  chargesApplyForOrder,
  scopeBillingConfig,
  scopeOverridesForOrder,
} from "@/lib/dine-in-charges";
import { allocateTokenNo } from "@/lib/token";
import { verifySupervisorPassword } from "@/lib/approver";
import { featureEnabledInContext } from "@/lib/features";
import { pickWaiterName } from "@/lib/waiter-logic";
import { resolveBaseVariantName } from "@/lib/variant-snapshot";
import {
  campaignCodeBlocker,
  campaignDiscountForOrder,
  findCampaignByCode,
  loadEligibleAutoCampaigns,
  recordCampaignRedemptions,
  rewriteCampaignRedemptions,
  toEngineCampaign,
  type CampaignApplication,
} from "@/lib/campaigns";

// ---------------------------------------------------------------------------
// Structured failures that routes translate straight into HTTP responses.
// ---------------------------------------------------------------------------
export interface ApiFailure {
  failure: true;
  status: number;
  payload: Record<string, unknown>;
}
export function fail(
  status: number,
  payload: Record<string, unknown>,
): ApiFailure {
  return { failure: true, status, payload };
}
export function isFailure(x: unknown): x is ApiFailure {
  return typeof x === "object" && x !== null && (x as ApiFailure).failure === true;
}

// ---------------------------------------------------------------------------
// Billing configuration loaded from the tenant's Phase 1 settings.
// ---------------------------------------------------------------------------
export interface BillingConfig {
  serviceCharges: ServiceChargeInput[];
  rounding: RoundingMode;
  defaultTaxRate: string;
  taxRateByProfileId: Map<string, string>;
  /** Schema 014: per-profile tax-inclusive flags (prices_include_tax),
   *  and the default profile's flag — deal and free lines price under
   *  the default profile, flag included. */
  taxInclusiveByProfileId: Map<string, boolean>;
  defaultTaxInclusive: boolean;
  /** Tenant's flat delivery fee (Phase 6) — charged on delivery orders. */
  deliveryFeePaisa: number;
  /** Schema 068: the tenant prices service charges and tax on
   *  dine-in orders only. loadBillingConfig has ALREADY applied the
   *  scope for the order type it was loaded for (empty charge list,
   *  every tax rate 0 on a non-dine-in order); this flag survives the
   *  scoping so prepareOrder / appendRoundToOrder can also force
   *  any per-bill percent override to 0 (lib/dine-in-charges). */
  chargesDineInOnly: boolean;
  /** Promotions (026): how campaign discounts and a bill-level
   *  discount combine — 'highest' (default) or 'combine'. */
  promotionsStacking: "highest" | "combine";
}

/** The tax treatment of one line: the rate and whether prices on that
 *  profile already include the tax. An item with no (active) profile of
 *  its own falls back to the default profile for BOTH, exactly as the
 *  rate fallback has always worked. */
export function taxForProfile(
  config: BillingConfig,
  profileId: string | null,
): { rate: string; inclusive: boolean } {
  if (profileId && config.taxRateByProfileId.has(profileId)) {
    return {
      rate: config.taxRateByProfileId.get(profileId)!,
      inclusive: config.taxInclusiveByProfileId.get(profileId) ?? false,
    };
  }
  return { rate: config.defaultTaxRate, inclusive: config.defaultTaxInclusive };
}

export async function loadBillingConfig(
  client: PoolClient,
  orderType: string,
): Promise<BillingConfig> {
  const charges = await client.query<{
    name: string;
    charge_type: "percent" | "fixed";
    value_percent: string | null;
    value_paisa: number | null;
  }>(
    `SELECT name, charge_type, value_percent, value_paisa
       FROM service_charges
      WHERE is_active = true AND (applies_to = 'all' OR applies_to = $1)
      ORDER BY sort_order, name`,
    [orderType],
  );
  const settings = await client.query<{
    rounding_rule: string;
    delivery_fee_paisa: number;
    promotions_stacking: string | null;
    charges_dine_in_only: boolean | null;
  }>(
    "SELECT rounding_rule, delivery_fee_paisa, promotions_stacking, charges_dine_in_only FROM tenant_settings",
  );
  const profiles = await client.query<{
    id: string;
    rate_percent: string;
    prices_include_tax: boolean;
    is_default: boolean;
    is_active: boolean;
  }>("SELECT id, rate_percent, prices_include_tax, is_default, is_active FROM tax_profiles");
  const taxRateByProfileId = new Map<string, string>();
  const taxInclusiveByProfileId = new Map<string, boolean>();
  let defaultTaxRate = "0";
  let defaultTaxInclusive = false;
  for (const p of profiles.rows) {
    if (p.is_active) {
      taxRateByProfileId.set(p.id, p.rate_percent);
      taxInclusiveByProfileId.set(p.id, p.prices_include_tax === true);
    }
    if (p.is_default && p.is_active) {
      defaultTaxRate = p.rate_percent;
      defaultTaxInclusive = p.prices_include_tax === true;
    }
  }
  const chargesDineInOnly = settings.rows[0]?.charges_dine_in_only === true;
  const config: BillingConfig = {
    serviceCharges: charges.rows.map((c) => ({
      name: c.name,
      chargeType: c.charge_type,
      valuePercent: c.value_percent,
      valuePaisa: c.value_paisa,
    })),
    rounding: (settings.rows[0]?.rounding_rule ?? "none") as RoundingMode,
    defaultTaxRate,
    taxRateByProfileId,
    taxInclusiveByProfileId,
    defaultTaxInclusive,
    deliveryFeePaisa: settings.rows[0]?.delivery_fee_paisa ?? 0,
    promotionsStacking:
      settings.rows[0]?.promotions_stacking === "combine" ? "combine" : "highest",
    chargesDineInOnly,
  };
  // Schema 068: on a non-dine-in order at a dine-in-only tenant the
  // charge list and every tax rate are scoped to nothing HERE, at the
  // one load every pricing path shares (prepareOrder, appendRound,
  // the offline variance comparison) — no caller can price them back.
  return scopeBillingConfig(config, chargesDineInOnly, orderType);
}

// ---------------------------------------------------------------------------
// Cart resolution: ids -> engine lines + snapshot metadata.
// ---------------------------------------------------------------------------
export interface AddonSnapshot {
  id: string | null;
  name: string;
  price_paisa: number;
  qty: number;
  deal_component?: boolean;
  /** Deal components only (Promotions overview): the component
   *  item's standalone menu price AT THE MOMENT OF SALE, so deal
   *  savings can be computed later from the order itself, never
   *  from whatever the menu price has become since. */
  menu_price_paisa?: number;
}

export interface PreparedLineMeta {
  item_id: string | null;
  deal_id: string | null;
  variant_id: string | null;
  variant_name: string | null;
  addons: AddonSnapshot[];
  kot_round: number;
}

export interface PreparedOrder {
  bill: BillResult;
  lineMeta: PreparedLineMeta[];
  discountRuleId: string | null;
  discountReasonId: string | null;
  discountName: string | null;
  discountApprovedBy: string | null;
  /** Phase 10 (M15): where the order-level discount came from. A
   *  coupon/loyalty discount carries its own traceability (the
   *  redemption row / ledger entry), which is why it needs no discount
   *  reason and no rule id. Promotions (026) adds 'campaign': the
   *  discount came from campaigns (auto, or a campaign promo code)
   *  and its traceability is the campaign_redemptions rows. */
  discountSource: "rule" | "manual" | "loyalty" | "coupon" | "campaign" | null;
  couponId: string | null;
  /** Points a loyalty redemption on this order consumes (0 unless
   *  discountSource === 'loyalty'). The redeem ledger row is written
   *  by persistNewOrder in the same transaction. */
  loyaltyPoints: number;
  /** Campaigns the engine applied to this bill (Promotions) —
   *  persistNewOrder writes one campaign_redemptions row per entry. */
  campaignApplications: CampaignApplication[];
  /** Schema 044 (Desi till): the per-bill percent overrides this
   *  bill was priced with — null when the tenant defaults / per-line
   *  profile rates ruled, which is every non-Desi-till order. */
  servicePercentOverride: number | null;
  taxPercentOverride: number | null;
}

/** The JSON stored in orders.service_breakdown. Byte-identical to
 *  the historic {name, amount_paisa} shape UNLESS this order carried
 *  a service percent override — then each percent charge also
 *  records the rate it was priced at, so the receipt (and any
 *  reprint) can show the applied percent from the stored order. */
export function serviceBreakdownJson(
  bill: BillResult,
  servicePercentOverride: number | null,
): string {
  return JSON.stringify(
    bill.serviceCharges.map((c) => ({
      name: c.name,
      amount_paisa: c.amountPaisa,
      ...(servicePercentOverride !== null && c.ratePercent !== null
        ? { rate_percent: c.ratePercent }
        : {}),
    })),
  );
}

type RawLine = Record<string, unknown>;

/** A cart line the resolver declined to price because its DEAL is not
 *  eligible at the order's moment on the order's channel (schema 019:
 *  switched off, outside its date/weekday/time window, or not offered
 *  on this channel). The order proceeds without the line — the same
 *  shape as a discount rule the engine rejects: never an amount,
 *  never an error. */
export interface SkippedLine {
  skipped: true;
}

/** The deal-eligibility context of one order: its business moment in
 *  Asia/Karachi and the channel it is being rung on. */
export interface DealContext {
  moment: DealMoment;
  channel: DealChannel;
}

async function resolveLine(
  client: PoolClient,
  config: BillingConfig,
  raw: RawLine,
  index: number,
  dealCtx: DealContext,
): Promise<{ engine: CartLineInput; meta: PreparedLineMeta } | SkippedLine | ApiFailure> {
  const at = `Line ${index + 1}`;
  const qty = optInt(raw.qty, -1, 1, 999);
  if (qty === null || qty < 1) {
    return fail(400, { error: `${at}: qty must be an integer between 1 and 999` });
  }
  const kotRound = optInt(raw.kotRound, 1, 1, 99);
  if (kotRound === null) {
    return fail(400, { error: `${at}: kotRound must be a positive integer` });
  }
  const lineDiscount = (() => {
    if (raw.lineDiscountPaisa !== undefined) {
      const v = optInt(raw.lineDiscountPaisa, -1, 0, 100_000_000);
      return v !== null && v >= 0 ? v : null;
    }
    if (raw.lineDiscount !== undefined) return priceToPaisa({ price: raw.lineDiscount });
    return 0;
  })();
  if (lineDiscount === null) {
    return fail(400, { error: `${at}: invalid line discount` });
  }

  const itemId = raw.itemId ?? null;
  const dealId = raw.dealId ?? null;
  if (itemId !== null && !isUuid(itemId)) return fail(400, { error: `${at}: itemId is invalid` });
  if (dealId !== null && !isUuid(dealId)) return fail(400, { error: `${at}: dealId is invalid` });
  if (itemId && dealId) {
    return fail(400, { error: `${at}: give either itemId or dealId, not both` });
  }

  // --- Deal line: fixed deal price; components ride along as snapshots.
  if (dealId) {
    const deal = await client.query<{
      id: string; name: string; price_paisa: number; is_active: boolean;
      valid_from: string | null; valid_to: string | null;
      weekdays: number | null; time_from: string | null;
      time_to: string | null; applies_to: string;
    }>(
      `SELECT id, name, price_paisa, is_active,
              valid_from::text AS valid_from, valid_to::text AS valid_to,
              weekdays, time_from::text AS time_from,
              time_to::text AS time_to, applies_to
         FROM deals WHERE id = $1`,
      [dealId],
    );
    const row = deal.rows[0];
    if (!row) return fail(400, { error: `${at}: deal not found` });
    // Schema 019: eligibility is ONE verdict (@asantech/billing) —
    // active, on this channel, inside the schedule at the order's
    // moment. An ineligible deal does NOT fail the sale: the line is
    // skipped and the order proceeds without it, exactly like a
    // discount rule the engine rejects. The till and storefront
    // surfaces hide ineligible deals, so reaching this branch means a
    // stale cart (the window closed, or the deal was edited, between
    // the cart being built and being rung).
    if (
      !isDealEligible(
        {
          isActive: row.is_active,
          validFrom: row.valid_from,
          validTo: row.valid_to,
          weekdays: row.weekdays,
          timeFrom: row.time_from,
          timeTo: row.time_to,
          appliesTo: row.applies_to,
        },
        dealCtx.moment,
        dealCtx.channel,
      )
    ) {
      return { skipped: true };
    }
    const comps = await client.query<{
      item_id: string; item_name: string; qty: number; item_price: number;
    }>(
      `SELECT di.item_id, mi.name AS item_name, di.qty, mi.price_paisa AS item_price
         FROM deal_items di JOIN menu_items mi ON mi.id = di.item_id
        WHERE di.deal_id = $1 ORDER BY di.sort_order, mi.name`,
      [dealId],
    );
    return {
      engine: {
        name: row.name,
        qty,
        basePricePaisa: row.price_paisa,
        taxRatePercent: config.defaultTaxRate,
        taxInclusive: config.defaultTaxInclusive,
        lineDiscountPaisa: lineDiscount,
        // A deal line is a package price: campaigns never target it.
        isDeal: true,
      },
      meta: {
        item_id: null,
        deal_id: row.id,
        variant_id: null,
        variant_name: null,
        addons: comps.rows.map((c) => ({
          id: c.item_id,
          name: c.item_name,
          price_paisa: 0,
          qty: c.qty,
          deal_component: true,
          // The component's standalone price, snapshotted at sale
          // time for the deals-overview savings figure.
          menu_price_paisa: c.item_price,
        })),
        kot_round: kotRound,
      },
    };
  }

  // --- Menu item line: prices come from the database, never the client.
  if (itemId) {
    const item = await client.query<{
      id: string; name: string; price_paisa: number;
      tax_profile_id: string | null; is_available: boolean;
      category_id: string | null;
    }>(
      "SELECT id, name, price_paisa, tax_profile_id, is_available, category_id FROM menu_items WHERE id = $1",
      [itemId],
    );
    const row = item.rows[0];
    if (!row) return fail(400, { error: `${at}: item not found` });
    if (!row.is_available) {
      return fail(400, { error: `${at}: item "${row.name}" is not available` });
    }

    let basePricePaisa = row.price_paisa;
    let variantDeltaPaisa = 0;
    let variantId: string | null = null;
    let variantName: string | null = null;
    if (raw.variantId !== undefined && raw.variantId !== null) {
      if (!isUuid(raw.variantId)) return fail(400, { error: `${at}: variantId is invalid` });
      const variant = await client.query<{
        id: string; name: string; price_paisa: number | null; price_delta_paisa: number;
      }>(
        "SELECT id, name, price_paisa, price_delta_paisa FROM item_variants WHERE id = $1 AND item_id = $2",
        [raw.variantId, itemId],
      );
      const v = variant.rows[0];
      if (!v) return fail(400, { error: `${at}: variant not found for this item` });
      variantId = v.id;
      variantName = v.name;
      if (v.price_paisa !== null) basePricePaisa = v.price_paisa;
      else variantDeltaPaisa = v.price_delta_paisa;
    }

    // The base price IS the "Regular" way in — both choosers label
    // it so (till + waiter). A line rung at the base price of an
    // item that HAS variants therefore snapshots "Regular", so the
    // kitchen slip names the size instead of printing nothing
    // (owner order, Oct 25 2026: Regular / Half / Full must all
    // show on the slip). Items with no variants keep a null
    // snapshot — no label, exactly as before.
    if (variantId === null) {
      variantName = await resolveBaseVariantName(client, itemId);
    }

    const addons: AddonSnapshot[] = [];
    const engineAddons: { name: string; pricePaisa: number; qty: number }[] = [];
    const rawAddons = raw.addons ?? [];
    if (!Array.isArray(rawAddons)) {
      return fail(400, { error: `${at}: addons must be an array` });
    }
    // Catalogue-integrity gate (audit fix, Oct 2026 — §01 Issue 4):
    // a catalogue addon may ride this line only when its GROUP is
    // attached to this item (item_addon_groups). The till only ever
    // offers attached groups, so an unattached addon id is a
    // hand-built payload; prices still come from the DB either way,
    // but the catalogue's structure is now enforced server-side,
    // not just by the UI. Free addons (name + price, no id) are a
    // separate deliberate path and stay untouched. Fetched once
    // per line, only when a catalogue addon is actually present.
    let attachedGroupIds: Set<string> | null = null;
    if (
      (rawAddons as RawLine[]).some(
        (a) => a && typeof a === "object" && a.id !== undefined && a.id !== null,
      )
    ) {
      const attached = await client.query<{ group_id: string }>(
        "SELECT group_id FROM item_addon_groups WHERE item_id = $1",
        [itemId],
      );
      attachedGroupIds = new Set(attached.rows.map((r) => r.group_id));
    }
    for (const rawAddon of rawAddons as RawLine[]) {
      if (!rawAddon || typeof rawAddon !== "object") {
        return fail(400, { error: `${at}: addon entries must be objects` });
      }
      const addonQty = optInt(rawAddon.qty, 1, 1, 99);
      if (addonQty === null) return fail(400, { error: `${at}: addon qty is invalid` });
      if (rawAddon.id !== undefined && rawAddon.id !== null) {
        if (!isUuid(rawAddon.id)) return fail(400, { error: `${at}: addon id is invalid` });
        const addon = await client.query<{
          id: string; name: string; price_paisa: number; is_active: boolean;
          group_id: string;
        }>(
          "SELECT id, name, price_paisa, is_active, group_id FROM item_addons WHERE id = $1",
          [rawAddon.id],
        );
        const a = addon.rows[0];
        if (!a) return fail(400, { error: `${at}: addon not found` });
        if (!a.is_active) return fail(400, { error: `${at}: addon "${a.name}" is not active` });
        if (!attachedGroupIds || !attachedGroupIds.has(a.group_id)) {
          return fail(400, {
            error: `${at}: addon "${a.name}" is not available for this item`,
          });
        }
        addons.push({ id: a.id, name: a.name, price_paisa: a.price_paisa, qty: addonQty });
        engineAddons.push({ name: a.name, pricePaisa: a.price_paisa, qty: addonQty });
      } else {
        const name = reqString(rawAddon.name, 120);
        const price = priceToPaisa({ price: rawAddon.price, pricePaisa: rawAddon.pricePaisa });
        if (!name || price === null) {
          return fail(400, { error: `${at}: free addons need a name and a price` });
        }
        addons.push({ id: null, name, price_paisa: price, qty: addonQty });
        engineAddons.push({ name, pricePaisa: price, qty: addonQty });
      }
    }

    const tax = taxForProfile(config, row.tax_profile_id);
    return {
      engine: {
        name: row.name,
        qty,
        basePricePaisa,
        variantDeltaPaisa,
        addons: engineAddons,
        taxRatePercent: tax.rate,
        taxInclusive: tax.inclusive,
        lineDiscountPaisa: lineDiscount,
        // Campaign targeting keys (Promotions): the engine matches
        // 'items' / 'categories' campaigns against these.
        itemId: row.id,
        categoryId: row.category_id,
      },
      meta: {
        item_id: row.id,
        deal_id: null,
        variant_id: variantId,
        variant_name: variantName,
        addons,
        kot_round: kotRound,
      },
    };
  }

  // --- Free line (miscellaneous): client names it and prices it.
  const name = reqString(raw.name, 160);
  if (!name) return fail(400, { error: `${at}: free lines need a name` });
  const price = priceToPaisa({ price: raw.price, pricePaisa: raw.pricePaisa });
  if (price === null) {
    return fail(400, { error: `${at}: free lines need a price (rupees) or pricePaisa` });
  }
  return {
    engine: {
      name,
      qty,
      basePricePaisa: price,
      taxRatePercent: config.defaultTaxRate,
      taxInclusive: config.defaultTaxInclusive,
      lineDiscountPaisa: lineDiscount,
    },
    meta: {
      item_id: null,
      deal_id: null,
      variant_id: null,
      variant_name: null,
      addons: [],
      kot_round: kotRound,
    },
  };
}

// ---------------------------------------------------------------------------
// Whole-order preparation: validate refs, resolve the cart, run the engine,
// enforce the discount gates (reason / approval / total check).
// ---------------------------------------------------------------------------
export async function prepareOrder(
  client: PoolClient,
  body: Record<string, unknown>,
  orderType: string,
  opts?: {
    /** The discount on this order was already PIN-approved earlier
     *  (append-round on a live order) — reuse that approval instead of
     *  demanding the PIN again. */
    discountPreApprovedBy?: string | null;
    /** The channel this order is rung on, for deal targeting
     *  (schema 019). 'till' (the default) covers the counter till and
     *  the waiter app; the storefront passes 'storefront'. */
    channel?: DealChannel;
    /**
     * Resume-edit re-validation (Audit #20): the PUT handler is
     * re-deriving the order's own stored promotion against the edited
     * cart. The order's own redemption already exists, so the usage
     * counts must not count it (a usage_limit=1 coupon would
     * otherwise trip on its own order), and the loyalty points are
     * already held by this order, so the balance check must not treat
     * them as still to be spent. Every other gate stays exactly as
     * at create time.
     */
    promotionRevalidation?: { orderId: string };
  },
): Promise<PreparedOrder | ApiFailure> {
  const rawLines = body.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0 || rawLines.length > 100) {
    return fail(400, { error: "lines must be a non-empty array (max 100)" });
  }
  const config = await loadBillingConfig(client, orderType);
  // Deal eligibility is judged ONCE for the whole order, at the
  // order's business moment (server now, in Asia/Karachi terms — the
  // same instant the engine below receives as evaluatedAt).
  const dealCtx: DealContext = {
    moment: karachiMoment(new Date()),
    channel: opts?.channel ?? "till",
  };
  const engineLines: CartLineInput[] = [];
  const lineMeta: PreparedLineMeta[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(400, { error: `Line ${i + 1}: must be an object` });
    }
    const resolved = await resolveLine(client, config, raw as RawLine, i, dealCtx);
    if (isFailure(resolved)) return resolved;
    if ("skipped" in resolved) continue;
    engineLines.push(resolved.engine);
    lineMeta.push(resolved.meta);
  }
  if (engineLines.length === 0) {
    // Every line was a deal that is not eligible here/now. The sale
    // itself is never blocked by a deal (see resolveLine) — but an
    // order with nothing on it cannot exist, so this is the one loud
    // failure, with the reason stated plainly.
    return fail(400, {
      error: "Nothing on this order could be rung — a deal on it may have ended, or may not be available on this channel",
      code: "NO_APPLICABLE_LINES",
    });
  }

  // Discount selection: a Phase 1 rule by id, an ad-hoc manual
  // discount, a Phase 10 coupon code, or a Phase 10 loyalty-points
  // redemption. Exactly ONE order-level discount per order — the four
  // are mutually exclusive, and saying so is loud, never a silent pick.
  let selection: DiscountSelection | null = null;
  let discountRuleId: string | null = null;
  let discountReasonId: string | null = null;
  let discountName: string | null = null;
  let discountSource: PreparedOrder["discountSource"] = null;
  let couponId: string | null = null;
  let loyaltyPoints = 0;

  const ruleIdRaw = body.discountRuleId ?? null;
  const manualRaw = body.discount ?? null;
  const couponRaw = body.couponCode ?? null;
  const loyaltyRaw = body.loyaltyRedeemPoints ?? null;
  const selectionsGiven = [ruleIdRaw, manualRaw, couponRaw, loyaltyRaw].filter(
    (v) => v !== null,
  ).length;
  if (selectionsGiven > 1) {
    return fail(400, {
      error: "Give only one discount: discountRuleId, discount, couponCode or loyaltyRedeemPoints",
      code: "MULTIPLE_DISCOUNTS",
    });
  }

  // Promotions (026): campaigns join the discount story here, inside
  // the one order path. AUTO campaigns (promo_code NULL) that are
  // active and in-window load now and ride into the engine with
  // whatever selection follows; the tenant's stacking rule decides
  // how the two combine. A campaign CODE rides the couponCode field
  // and is resolved here, BEFORE the coupon branch — but only when
  // no loyalty coupon owns the code: an existing coupon keeps its
  // exact historic behaviour, gates and all. A matched campaign code
  // is validated loudly (same error style as coupons) and handed to
  // the engine as codeCampaign; an unmatched code falls through to
  // the coupon branch and its COUPON_NOT_FOUND, unchanged.
  let autoCampaigns: CampaignInput[] = [];
  let codeCampaign: CampaignInput | null = null;
  let campaignCodeConsumed = false;
  if (await featureEnabledInContext(client, "promotions")) {
    autoCampaigns = await loadEligibleAutoCampaigns(client, dealCtx.moment);
    if (typeof couponRaw === "string" && couponRaw.trim().length > 0) {
      const campaignCode = couponRaw.trim().toUpperCase();
      const owned = await client.query(
        "SELECT id FROM coupons WHERE code = $1",
        [campaignCode],
      );
      if (!owned.rows[0]) {
        const campaign = await findCampaignByCode(client, campaignCode);
        if (campaign) {
          const blocker = campaignCodeBlocker(campaign, dealCtx.moment);
          if (blocker) return fail(400, blocker);
          codeCampaign = toEngineCampaign(campaign);
          campaignCodeConsumed = true;
        }
      }
    }
  }
  // The bill after line discounts — coupons judge their min-bill and
  // loyalty judges its bill cap against exactly this figure (it is
  // also the engine's own discount base).
  const afterLinesPaisa = engineLines.reduce((sum, l) => {
    const gross = lineUnitPricePaisa(l) * l.qty;
    return sum + gross - Math.min(l.lineDiscountPaisa ?? 0, gross);
  }, 0);
  if (body.discountReasonId !== undefined && body.discountReasonId !== null) {
    if (!isUuid(body.discountReasonId)) {
      return fail(400, { error: "discountReasonId is invalid" });
    }
    const reason = await client.query(
      "SELECT id FROM discount_reasons WHERE id = $1 AND is_active = true",
      [body.discountReasonId],
    );
    if (reason.rowCount === 0) {
      return fail(400, { error: "Discount reason not found" });
    }
    discountReasonId = body.discountReasonId;
  }

  if (ruleIdRaw !== null) {
    if (!isUuid(ruleIdRaw)) return fail(400, { error: "discountRuleId is invalid" });
    const rule = await client.query<{
      id: string; name: string; discount_type: "percent" | "fixed";
      value_percent: string | null; value_paisa: number | null;
      min_bill_paisa: number; cap_paisa: number | null;
      requires_approval: boolean; reason_id: string | null;
      valid_from: Date | string | null; valid_to: Date | string | null;
      is_active: boolean;
    }>(
      `SELECT id, name, discount_type, value_percent, value_paisa, min_bill_paisa,
              cap_paisa, requires_approval, reason_id, valid_from, valid_to, is_active
         FROM discount_rules WHERE id = $1`,
      [ruleIdRaw],
    );
    const r = rule.rows[0];
    if (!r) return fail(400, { error: "Discount rule not found" });
    discountRuleId = r.id;
    discountName = r.name;
    discountSource = "rule";
    if (discountReasonId === null) discountReasonId = r.reason_id;
    const iso = (v: Date | string | null) =>
      v === null ? null : v instanceof Date ? v.toISOString() : String(v);
    selection = {
      kind: "rule",
      rule: {
        id: r.id,
        name: r.name,
        discountType: r.discount_type,
        valuePercent: r.value_percent,
        valuePaisa: r.value_paisa,
        minBillPaisa: r.min_bill_paisa,
        capPaisa: r.cap_paisa,
        requiresApproval: r.requires_approval,
        isActive: r.is_active,
        validFrom: iso(r.valid_from),
        validTo: iso(r.valid_to),
      },
    };
  } else if (manualRaw !== null) {
    if (typeof manualRaw !== "object" || Array.isArray(manualRaw)) {
      return fail(400, { error: "discount must be an object" });
    }
    const m = manualRaw as RawLine;
    const mType = m.type;
    if (mType !== "percent" && mType !== "fixed") {
      return fail(400, { error: "discount.type must be \"percent\" or \"fixed\"" });
    }
    let valuePercent: string | null = null;
    let valuePaisa: number | null = null;
    if (mType === "percent") {
      const p = m.valuePercent;
      if (typeof p !== "number" || !Number.isFinite(p) || p <= 0 || p > 100) {
        return fail(400, { error: "discount.valuePercent must be between 0 and 100" });
      }
      valuePercent = String(p);
    } else {
      const v = priceToPaisa({ price: m.value, pricePaisa: m.valuePaisa });
      if (v === null || v <= 0) {
        return fail(400, { error: "discount fixed value must be positive" });
      }
      valuePaisa = v;
    }
    discountName = reqString(m.name, 120) ?? "Manual discount";
    discountSource = "manual";
    selection = {
      kind: "manual",
      discountType: mType,
      valuePercent,
      valuePaisa,
      name: discountName,
    };
  } else if (couponRaw !== null && !campaignCodeConsumed) {
    // Phase 10 (M15) coupon: validated HERE, gate by gate, each refusal
    // with its own code — then handed to the engine as an ordinary rule
    // selection, so the amount math (percent/fixed, min-bill, bill cap)
    // is the engine's, identical to every other discount. The usage
    // gates (total + per-customer) live outside the engine: they count
    // coupon_redemptions, which the engine knows nothing about.
    // Platform feature control (013): coupons belong to the Loyalty
    // module — with that feature off, a coupon code is refused loudly.
    if (!(await featureEnabledInContext(client, "loyalty"))) {
      return fail(400, {
        error: "Coupons are part of Loyalty & Coupons, which is not enabled for this restaurant",
        code: "FEATURE_DISABLED",
        feature: "loyalty",
      });
    }
    if (typeof couponRaw !== "string" || couponRaw.trim().length === 0) {
      return fail(400, { error: "couponCode must be a non-empty string", code: "COUPON_INVALID" });
    }
    const code = couponRaw.trim().toUpperCase();
    const couponRes = await client.query<{
      id: string; code: string; kind: "percent" | "fixed";
      value_percent: string | null; value_paisa: number | null;
      min_bill_paisa: number; valid_from: Date | string | null;
      valid_to: Date | string | null; usage_limit: number | null;
      per_customer_limit: number | null; is_active: boolean;
    }>(
      `SELECT id, code, kind, value_percent, value_paisa, min_bill_paisa,
              valid_from, valid_to, usage_limit, per_customer_limit, is_active
         FROM coupons WHERE code = $1`,
      [code],
    );
    const c = couponRes.rows[0];
    if (!c) {
      return fail(400, {
        error: `Coupon "${code}" was not found`,
        code: "COUPON_NOT_FOUND",
      });
    }
    if (!c.is_active) {
      return fail(400, {
        error: `Coupon "${code}" is not active`,
        code: "COUPON_INACTIVE",
      });
    }
    const nowMs = Date.now();
    const fromMs = c.valid_from ? new Date(c.valid_from).getTime() : null;
    const toMs = c.valid_to ? new Date(c.valid_to).getTime() : null;
    if (fromMs !== null && nowMs < fromMs) {
      return fail(400, {
        error: `Coupon "${code}" is not valid yet (starts ${new Date(fromMs).toISOString()})`,
        code: "COUPON_NOT_YET_VALID",
      });
    }
    if (toMs !== null && nowMs > toMs) {
      return fail(400, {
        error: `Coupon "${code}" has expired`,
        code: "COUPON_EXPIRED",
      });
    }
    if (afterLinesPaisa < c.min_bill_paisa) {
      return fail(400, {
        error: `Coupon "${code}" needs a bill of at least ${c.min_bill_paisa} paisa; this bill is ${afterLinesPaisa} paisa`,
        code: "COUPON_MIN_BILL_NOT_MET",
        minBillPaisa: c.min_bill_paisa,
        billPaisa: afterLinesPaisa,
      });
    }
    if (c.usage_limit !== null) {
      // Resume-edit re-validation (Audit #20): exclude this order's
      // own redemption — it already exists and is not a second use.
      const selfExclusion = opts?.promotionRevalidation
        ? " AND order_id <> $2"
        : "";
      const used = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM coupon_redemptions
          WHERE coupon_id = $1 AND reversed_at IS NULL${selfExclusion}`,
        opts?.promotionRevalidation
          ? [c.id, opts.promotionRevalidation.orderId]
          : [c.id],
      );
      if ((used.rows[0]?.n ?? 0) >= c.usage_limit) {
        return fail(400, {
          error: `Coupon "${code}" has reached its usage limit`,
          code: "COUPON_USAGE_EXHAUSTED",
        });
      }
    }
    if (c.per_customer_limit !== null) {
      const customerId = body.customerId ?? null;
      if (customerId === null) {
        return fail(400, {
          error: `Coupon "${code}" is limited per customer — attach a customer to the order first`,
          code: "COUPON_CUSTOMER_REQUIRED",
        });
      }
      if (!isUuid(customerId)) {
        return fail(400, { error: "customerId is invalid" });
      }
      // Resume-edit re-validation (Audit #20): exclude this order's
      // own redemption from the per-customer count, as above.
      const selfExclusion = opts?.promotionRevalidation
        ? " AND order_id <> $3"
        : "";
      const usedBy = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM coupon_redemptions
          WHERE coupon_id = $1 AND customer_id = $2 AND reversed_at IS NULL${selfExclusion}`,
        opts?.promotionRevalidation
          ? [c.id, customerId, opts.promotionRevalidation.orderId]
          : [c.id, customerId],
      );
      if ((usedBy.rows[0]?.n ?? 0) >= c.per_customer_limit) {
        return fail(400, {
          error: `This customer has already used coupon "${code}" the maximum number of times`,
          code: "COUPON_CUSTOMER_LIMIT_REACHED",
        });
      }
    }
    discountName = `Coupon ${c.code}`;
    discountSource = "coupon";
    couponId = c.id;
    selection = {
      kind: "rule",
      rule: {
        id: null,
        name: discountName,
        discountType: c.kind,
        valuePercent: c.value_percent,
        valuePaisa: c.value_paisa,
        minBillPaisa: c.min_bill_paisa,
        capPaisa: null,
        requiresApproval: false,
        isActive: true,
        validFrom: null,
        validTo: null,
      },
    };
  } else if (loyaltyRaw !== null) {
    // Phase 10 (M15) loyalty redemption: points become an engine FIXED
    // discount named "Loyalty points". The gates are all loud: loyalty
    // must be on, a customer must carry the order, the request must
    // meet the minimum and fit the balance, and the bill must be big
    // enough to absorb the redemption. The customer row is locked
    // (FOR UPDATE) so the balance read here and the redeem ledger row
    // written by persistNewOrder are one atomic story; the points
    // actually consumed are capped by the bill and reported on the
    // order (loyalty_points_redeemed) — never a silent shrink.
    if (!Number.isInteger(loyaltyRaw) || (loyaltyRaw as number) <= 0) {
      return fail(400, {
        error: "loyaltyRedeemPoints must be a positive integer",
        code: "LOYALTY_INVALID_POINTS",
      });
    }
    const requestedPoints = loyaltyRaw as number;
    const customerId = body.customerId ?? null;
    if (customerId === null) {
      return fail(400, {
        error: "Loyalty points belong to a customer — attach a customer to the order first",
        code: "LOYALTY_CUSTOMER_REQUIRED",
      });
    }
    if (!isUuid(customerId)) {
      return fail(400, { error: "customerId is invalid" });
    }
    const settings = await getLoyaltySettings(client);
    // Platform feature control (013): the Loyalty feature switched off
    // refuses redemption with the same loud LOYALTY_DISABLED outcome
    // as the module's own switch being off.
    if (
      !settings.enabled ||
      !(await featureEnabledInContext(client, "loyalty"))
    ) {
      return fail(400, {
        error: "Loyalty is not enabled for this restaurant",
        code: "LOYALTY_DISABLED",
      });
    }
    const cust = await client.query(
      `SELECT id FROM customers
        WHERE id = $1 AND is_active = true AND merged_into_id IS NULL
        FOR UPDATE`,
      [customerId],
    );
    if (cust.rowCount === 0) {
      return fail(400, { error: "Customer not found" });
    }
    const balance = await loyaltyBalance(client, customerId);
    if (requestedPoints < settings.min_redeem_points) {
      return fail(400, {
        error: `At least ${settings.min_redeem_points} points must be redeemed at once (you asked for ${requestedPoints})`,
        code: "LOYALTY_MIN_REDEEM",
        balancePoints: balance,
        minRedeemPoints: settings.min_redeem_points,
      });
    }
    if (requestedPoints > balance && !opts?.promotionRevalidation) {
      // Resume-edit re-validation (Audit #20): the balance check is
      // skipped — these points are already held by this order (the
      // redeem ledger row exists), so the live balance no longer
      // contains them. The min-redeem and bill-cap gates below still
      // re-derive normally.
      return fail(400, {
        error: `The customer has ${balance} loyalty points — ${requestedPoints} cannot be redeemed`,
        code: "LOYALTY_INSUFFICIENT_POINTS",
        balancePoints: balance,
        requestedPoints,
      });
    }
    const maxPointsByBill = Math.floor(afterLinesPaisa / settings.point_value_paisa);
    const pointsToUse = Math.min(requestedPoints, maxPointsByBill);
    if (pointsToUse < settings.min_redeem_points) {
      return fail(400, {
        error: `This bill (${afterLinesPaisa} paisa) is too small to redeem the minimum ${settings.min_redeem_points} points`,
        code: "LOYALTY_BILL_TOO_SMALL",
        balancePoints: balance,
      });
    }
    loyaltyPoints = pointsToUse;
    discountName = "Loyalty points";
    discountSource = "loyalty";
    selection = {
      kind: "manual",
      discountType: "fixed",
      valuePaisa: pointsToUse * settings.point_value_paisa,
      name: discountName,
    };
  }

  // Every discount carries a reason (Guarantee #6/#12: no untraceable
  // discounts). The rule's own reason wins; otherwise the request must
  // name one. Coupon and loyalty discounts are exempt BY DESIGN: their
  // traceability is stronger than a reason — the redemption row and
  // the ledger entry name the coupon and the customer.
  if (selection && discountSource !== "coupon" && discountSource !== "loyalty" && discountReasonId === null) {
    return fail(400, {
      error: "A discount reason is required for every discount",
      code: "DISCOUNT_REASON_REQUIRED",
    });
  }

  // Delivery fee (Phase 6): delivery orders only. The body may state
  // the fee explicitly (the till shows it before saving; a waived fee is
  // an explicit 0); otherwise the tenant's configured fee applies.
  let deliveryFeePaisa = 0;
  if (orderType === "delivery") {
    if (body.deliveryFeePaisa !== undefined && body.deliveryFeePaisa !== null) {
      const v = optInt(body.deliveryFeePaisa, -1, 0, 100_000_000);
      if (v === null || v < 0) {
        return fail(400, { error: "deliveryFeePaisa must be a non-negative integer" });
      }
      deliveryFeePaisa = v;
    } else {
      deliveryFeePaisa = config.deliveryFeePaisa;
    }
  }

  // Per-bill percent overrides (schema 044, Desi till only): the
  // cashier may re-price THIS bill's service % / tax % — the tenant
  // defaults rule every other bill. Only a desi_restaurant tenant
  // with the Desi till layout on may send them at all (the same
  // business-type gate the layout itself renders behind); any other
  // caller sending them is refused loudly rather than silently
  // repricing a bill its UI never showed. Absent/null = no override.
  const parsePercentOverride = (
    raw: unknown,
    field: string,
  ): number | null | ApiFailure => {
    if (raw === undefined || raw === null) return null;
    const v =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : NaN;
    if (!Number.isFinite(v) || v < 0 || v > 100) {
      return fail(400, {
        error: `${field} must be a percent between 0 and 100`,
        code: "INVALID_PERCENT_OVERRIDE",
      });
    }
    return v;
  };
  let servicePercentOverride = parsePercentOverride(
    body.servicePercentOverride,
    "servicePercentOverride",
  );
  if (isFailure(servicePercentOverride)) return servicePercentOverride;
  let taxPercentOverride = parsePercentOverride(
    body.taxPercentOverride,
    "taxPercentOverride",
  );
  if (isFailure(taxPercentOverride)) return taxPercentOverride;
  if (
    (servicePercentOverride !== null || taxPercentOverride !== null) &&
    !(await featureEnabledInContext(client, "desi_till_layout"))
  ) {
    return fail(400, {
      error: "Per-bill percent overrides are only available on the Desi till",
      code: "PERCENT_OVERRIDE_NOT_ALLOWED",
    });
  }
  // Schema 068: at a dine-in-only tenant, a non-dine-in order prices
  // with no service charge and no tax — a submitted override can
  // never price them back in, and the % stored on the order reads 0
  // (the engine truth). loadBillingConfig has already emptied the
  // charge list and zeroed the rates; this closes the override door.
  // (An override sent by a non-Desi caller was refused above, exactly
  // as before — the forcing only ever rewrites a Desi till's own
  // values, to the 0 its totals card shows for this order type.)
  {
    const scoped = scopeOverridesForOrder(
      config.chargesDineInOnly,
      orderType,
      servicePercentOverride,
      taxPercentOverride,
    );
    servicePercentOverride = scoped.servicePercentOverride;
    taxPercentOverride = scoped.taxPercentOverride;
  }

  const engineInput: BillInput = {
    lines: engineLines,
    discount: selection,
    campaigns: autoCampaigns,
    codeCampaign,
    promotionsStacking: config.promotionsStacking,
    serviceCharges: config.serviceCharges,
    servicePercentOverride,
    taxPercentOverride,
    deliveryFeePaisa,
    rounding: config.rounding,
    evaluatedAt: new Date().toISOString(),
    discountApprovalGranted: false,
  };
  let bill = computeBill(engineInput);
  let discountApprovedBy: string | null = null;

  if (bill.discount.status === "rejected") {
    return fail(400, { error: bill.discount.message, code: bill.discount.code });
  }
  if (bill.discount.status === "approval_required" && opts?.discountPreApprovedBy) {
    discountApprovedBy = opts.discountPreApprovedBy;
    bill = computeBill({ ...engineInput, discountApprovalGranted: true });
  } else if (bill.discount.status === "approval_required") {
    const password = body.approvalPassword;
    if (typeof password !== "string" || password.length === 0) {
      return fail(402, {
        error: `Discount "${bill.discount.name}" requires supervisor approval`,
        code: "APPROVAL_REQUIRED",
        requiresApproval: true,
        discountPreviewPaisa: bill.discount.amountPaisa,
      });
    }
    const approver = await verifySupervisorPassword(client, password);
    if (!approver) return fail(401, { error: "Incorrect supervisor password" });
    discountApprovedBy = approver.userId;
    bill = computeBill({ ...engineInput, discountApprovalGranted: true });
  }

  // Promotions (026): fold the campaign outcome into the order's
  // discount bookkeeping. When stacking dropped the bill-level
  // selection whole, the discount IS the campaigns' — the rule id,
  // reason and approval that belonged to the dropped selection go
  // with it, and the campaigns' own traceability (the redemption
  // rows persistNewOrder writes) takes over, like coupons/loyalty.
  // When campaigns applied alongside no selection at all (pure auto
  // or a campaign code), they own the source the same way.
  const campaignApplications = bill.campaigns.applications;
  if (bill.campaigns.supersededDiscount) {
    discountRuleId = null;
    discountReasonId = null;
    discountApprovedBy = null;
    // A superseded coupon/loyalty selection leaves NO redemption
    // row and burns NO points — from the customer's side it simply
    // never happened; the campaigns were the better deal.
    couponId = null;
    loyaltyPoints = 0;
    discountSource = "campaign";
    discountName = campaignDiscountName(campaignApplications);
  } else if (discountSource === null && bill.campaigns.totalPaisa > 0) {
    discountSource = "campaign";
    discountName = campaignDiscountName(campaignApplications);
  }

  // Client-sent totals are never trusted: if the client states what it
  // expects the total to be, it must match the engine exactly.
  if (body.expectedTotalPaisa !== undefined) {
    const expected = body.expectedTotalPaisa;
    if (!Number.isInteger(expected) || (expected as number) < 0) {
      return fail(400, { error: "expectedTotalPaisa must be a non-negative integer" });
    }
    if (expected !== bill.grandTotalPaisa) {
      return fail(400, {
        error: `Total mismatch: client expected ${expected} paisa, the billing engine computed ${bill.grandTotalPaisa} paisa`,
        code: "TOTAL_MISMATCH",
        computedTotalPaisa: bill.grandTotalPaisa,
        expectedTotalPaisa: expected,
      });
    }
  }

  return {
    bill, lineMeta, discountRuleId, discountReasonId, discountName,
    discountApprovedBy, discountSource, couponId, loyaltyPoints,
    campaignApplications,
    servicePercentOverride,
    taxPercentOverride,
  };
}

/** The stored discount_name for a campaign-discounted order — what
 *  the receipt and history show ("Campaign: Happy Hour"). */
export function campaignDiscountName(applications: CampaignApplication[]): string {
  if (applications.length === 1) return `Campaign: ${applications[0].name}`;
  return `Campaigns: ${applications.map((a) => a.name).join(", ")}`.slice(0, 160);
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/** The discount figure stored on the order: line + order discounts together,
 *  so subtotal - discount + service + tax = grand total on every report. */
export function storedDiscountTotal(bill: BillResult): number {
  return bill.lineDiscountTotalPaisa + bill.discountTotalPaisa;
}

export async function insertOrderItems(
  client: PoolClient,
  tenantId: string,
  orderId: string,
  prepared: PreparedOrder,
  startIndex = 0,
  sortOffset = 0,
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = startIndex; i < prepared.bill.lines.length; i++) {
    const line = prepared.bill.lines[i];
    const meta = prepared.lineMeta[i];
    const res = await client.query<{ id: string }>(
      `INSERT INTO order_items
         (tenant_id, order_id, item_id, deal_id, name_snapshot, variant_id,
          variant_name_snapshot, qty, unit_price_paisa, line_discount_paisa,
          line_total_paisa, tax_rate_percent, tax_paisa, addons, kot_round, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING id`,
      [
        tenantId,
        orderId,
        meta.item_id,
        meta.deal_id,
        line.name,
        meta.variant_id,
        meta.variant_name,
        line.qty,
        line.unitPricePaisa,
        line.lineDiscountPaisa,
        line.netPaisa,
        line.taxRatePercent,
        line.taxPaisa,
        JSON.stringify(meta.addons),
        meta.kot_round,
        sortOffset + (i - startIndex),
      ],
    );
    ids.push(res.rows[0].id);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Order persistence — the single insert path shared by the till (Phase 2),
// the waiter tablet and delivery creation (Phase 6). Allocates the ONE
// order number, snapshots the engine's totals, writes the lines and the
// round-1 kitchen tickets, all in the caller's transaction.
// ---------------------------------------------------------------------------
export interface PersistOrderArgs {
  branchId: string;
  tillSessionId: string;
  type: string;
  tableId?: string | null;
  customerId?: string | null;
  status?: "open" | "held";
  deliveryAddress?: string | null;
  /** Schema 024: head-count for dine-in / service orders. */
  guests?: number | null;
  /** Schema 024: per-type detail fields (vehicle token/number,
   *  pickup note, handled-by, service type/waiter) — display data,
   *  already validated by the caller via lib/order-context. */
  orderContext?: object | null;
  /** Schema 022: the customer's drop pin, captured on the storefront
   *  (GPS and/or confirmed map pin). Only the storefront passes these;
   *  till/waiter orders leave them null — there is no customer device
   *  at the counter to capture a fix from. */
  deliveryLat?: number | null;
  deliveryLng?: number | null;
  /** Schema 028: the delivery zone the till picked for this order.
   *  Only the till passes it (validated against the tenant's active
   *  zones by the route); waiter and storefront orders leave it null —
   *  the storefront charges the flat tenant fee and picks no zone. The
   *  fee itself is NOT read from the zone here: bill.deliveryFeePaisa
   *  (already resolved by prepareOrder) is the money, the zone is the
   *  area label. */
  deliveryZoneId?: string | null;
  prepared: PreparedOrder;
  /** Phase 8: where the order came from (default 'pos'). */
  source?: "pos" | "waiter" | "waiter_app" | "online";
  /** Phase 8: storefront acceptance state (default 'accepted' — only
   *  online orders are born 'pending'). */
  onlineStatus?: "pending" | "accepted" | "rejected";
  /** Phase 8: online orders get NO kitchen tickets at placement — the
   *  tickets are created by the merchant's Accept action, through
   *  createTicketsForRound, at acceptance time. Till/waiter orders keep
   *  the Phase 2 behaviour (tickets born with the order). */
  deferTickets?: boolean;
  /** Phase 8: the online customer's free-text note ("no onion…"),
   *  stored on the order for the merchant board. */
  onlineNote?: string | null;
}

export async function persistNewOrder(
  client: PoolClient,
  session: SessionClaims,
  args: PersistOrderArgs,
): Promise<{ detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>; tickets: KotTicketRow[] }> {
  const { prepared } = args;
  const { bill } = prepared;
  const status = args.status ?? "open";

  // The ONE order number: per tenant + branch + trading day (the
  // Karachi calendar date — the same trading day reports will use).
  const td = await client.query<{ trading_day: string }>(
    "SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS trading_day",
  );
  const tradingDay = td.rows[0].trading_day;
  const counter = await client.query<{ last_number: number }>(
    `INSERT INTO order_counters (tenant_id, branch_id, trading_day, last_number)
     VALUES ($1, $2, $3, 1)
     ON CONFLICT (tenant_id, branch_id, trading_day)
     DO UPDATE SET last_number = order_counters.last_number + 1
     RETURNING last_number`,
    [session.tenantId, args.branchId, tradingDay],
  );
  const orderNumber = counter.rows[0].last_number;

  // Invoice Studio (027): the counter-pickup token — its OWN sequence
  // over the same (tenant, branch, trading day) key, allocated in this
  // transaction so a rolled-back creation never burns a number the
  // day's customers could have seen.
  const tokenNo = await allocateTokenNo(
    client,
    session.tenantId,
    args.branchId,
    tradingDay,
  );

  const inserted = await client.query(
    `INSERT INTO orders
       (tenant_id, branch_id, till_session_id, order_number, token_no, trading_day,
        type, table_id, status, subtotal_paisa, discount_total_paisa,
        service_total_paisa, tax_total_paisa, grand_total_paisa,
        service_breakdown, tax_breakdown, discount_rule_id,
        discount_reason_id, discount_name, discount_approved_by, created_by,
        customer_id, delivery_fee_paisa, delivery_address,
        source, online_status, online_note,
        discount_source, coupon_id, loyalty_points_redeemed,
        delivery_lat, delivery_lng, delivery_zone_id, guests, order_context,
        service_percent_override, tax_percent_override)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37)
     RETURNING id`,
    [
      session.tenantId,
      args.branchId,
      args.tillSessionId,
      orderNumber,
      tokenNo,
      tradingDay,
      args.type,
      args.tableId ?? null,
      status,
      bill.subtotalPaisa,
      storedDiscountTotal(bill),
      bill.serviceTotalPaisa,
      bill.taxTotalPaisa,
      bill.grandTotalPaisa,
      serviceBreakdownJson(bill, prepared.servicePercentOverride),
      JSON.stringify(bill.taxGroups.map((g) => ({ rate_percent: g.ratePercent, taxable_paisa: g.taxablePaisa, tax_paisa: g.taxPaisa, included_paisa: g.includedPaisa }))),
      prepared.discountRuleId,
      prepared.discountReasonId,
      prepared.discountName,
      prepared.discountApprovedBy,
      session.userId,
      args.customerId ?? null,
      bill.deliveryFeePaisa,
      args.deliveryAddress ?? null,
      args.source ?? "pos",
      args.onlineStatus ?? "accepted",
      args.onlineNote ?? null,
      prepared.discountSource,
      prepared.couponId,
      prepared.loyaltyPoints,
      args.deliveryLat ?? null,
      args.deliveryLng ?? null,
      args.deliveryZoneId ?? null,
      args.guests ?? null,
      args.orderContext ? JSON.stringify(args.orderContext) : null,
      prepared.servicePercentOverride,
      prepared.taxPercentOverride,
    ],
  );
  const orderId = inserted.rows[0].id as string;
  await insertOrderItems(client, session.tenantId, orderId, prepared);
  // Phase 10 (M15): a coupon/loyalty discount leaves its paper trail in
  // the SAME transaction as the order — a saved order's discount can
  // never exist without its redemption row / ledger entry.
  if (prepared.discountSource === "coupon" && prepared.couponId) {
    await client.query(
      `INSERT INTO coupon_redemptions
         (tenant_id, coupon_id, order_id, customer_id, discount_paisa)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        session.tenantId,
        prepared.couponId,
        orderId,
        args.customerId ?? null,
        bill.discountTotalPaisa,
      ],
    );
  }
  if (prepared.campaignApplications.length > 0) {
    // Promotions (026): the campaign attribution lands in the same
    // transaction, one row per applied campaign.
    await recordCampaignRedemptions(client, {
      tenantId: session.tenantId,
      orderId,
      customerId: args.customerId ?? null,
      applications: prepared.campaignApplications,
    });
  }
  if (prepared.discountSource === "loyalty" && prepared.loyaltyPoints > 0) {
    if (!args.customerId) {
      // prepareOrder validated the customer; reaching this means a
      // caller bypassed it — fail the whole transaction, loudly.
      throw new Error("loyalty redemption without a customer on the order");
    }
    await appendLoyaltyEntry(client, {
      tenantId: session.tenantId,
      customerId: args.customerId,
      orderId,
      kind: "redeem",
      points: -prepared.loyaltyPoints,
      note: `Redeemed on order #${orderNumber}`,
      createdBy: session.userId,
    });
  }
  // Kitchen tickets are born WITH the order, in this transaction
  // (Guarantee #7): if this commits, the kitchen has the order.
  // EXCEPTION (Phase 8): online orders defer their tickets until the
  // merchant accepts them — an unconfirmed order must never reach the
  // kitchen. Acceptance calls createTicketsForRound for round 1.
  const tickets = args.deferTickets
    ? []
    : await createTicketsForRound(
        client,
        session.tenantId,
        { id: orderId, branch_id: args.branchId },
        1,
      );
  await audit(client, session, "order.create", "order", orderId, {
    order_number: orderNumber,
    grand_total_paisa: bill.grandTotalPaisa,
    discount_total_paisa: storedDiscountTotal(bill),
    status,
    source: args.source ?? "pos",
    tickets: tickets.length,
  });
  const detail = await fetchOrderDetail(client, orderId);
  return { detail: detail!, tickets };
}

// ---------------------------------------------------------------------------
// Append a KOT round to a live order (Phase 6 waiter flow). Unlike the
// till's PUT recart this NEVER touches the existing lines: earlier rounds
// may already be cooking (acknowledged tickets are normal here). The
// order's totals are recomputed by the engine over the full cart — the
// existing lines enter the computation from their stored snapshots
// (unit_price_paisa is already the composed price, so the recomputation
// is exact), the new lines are priced fresh from the menu.
// ---------------------------------------------------------------------------
export interface AppendRoundResult {
  bill: BillResult;
  /** Line metadata for the NEW lines only. */
  newLineMeta: PreparedLineMeta[];
  /** Index of the first new line inside bill.lines. */
  firstNewIndex: number;
  newRound: number;
  discountRuleId: string | null;
  discountReasonId: string | null;
  discountName: string | null;
  discountApprovedBy: string | null;
  /** Campaigns the re-priced bill carries (Promotions) — the
   *  caller rewrites the order's campaign_redemptions from these. */
  campaignApplications: CampaignApplication[];
  /** Schema 044: the order's stored per-bill percent overrides,
   *  carried through the re-price unchanged. */
  servicePercentOverride: number | null;
  taxPercentOverride: number | null;
}

export async function prepareAppendRound(
  client: PoolClient,
  order: {
    id: string;
    type: string;
    discount_rule_id: string | null;
    discount_reason_id: string | null;
    discount_total_paisa: number;
    discount_approved_by: string | null;
    discount_source?: string | null;
    delivery_fee_paisa: number;
    /** Schema 044: per-bill percent overrides recorded when the
     *  order was rung — a re-price keeps them, so a grown cart is
     *  priced at the rates the table already agreed to. */
    service_percent_override?: string | number | null;
    tax_percent_override?: string | number | null;
  },
  body: Record<string, unknown>,
): Promise<AppendRoundResult | ApiFailure> {
  // Phase 10 (M15): an order carrying a coupon/loyalty discount cannot
  // grow new rounds — the redemption was priced against the original
  // bill, and re-pricing it here would move points/usage silently.
  // Refused loudly, like the manual-discount case below: the cashier
  // settles or re-rings the order.
  if (order.discount_source === "loyalty" || order.discount_source === "coupon") {
    return fail(400, {
      error: `This order carries a ${order.discount_source} discount that only the till can settle — new rounds are blocked until the cashier settles or re-rings it`,
      code: "PROMOTION_DISCOUNT_LOCKED",
    });
  }
  const rawLines = body.lines;
  if (!Array.isArray(rawLines) || rawLines.length === 0 || rawLines.length > 100) {
    return fail(400, { error: "lines must be a non-empty array (max 100)" });
  }
  const config = await loadBillingConfig(client, order.type);
  // Schema 068: at a dine-in-only tenant this order (never dine-in —
  // rounds are a waiter flow, and waiter orders are dine-in — but the
  // rule is stated for every type, so it is enforced for every type)
  // re-prices with no service charge and no tax: the stored overrides
  // are forced to 0 and the existing lines' snapshotted rates are
  // zeroed below, exactly as prepareOrder prices a fresh order. When
  // the setting is off (or the order is dine-in) nothing here moves.
  const chargesScopedOut = !chargesApplyForOrder(
    config.chargesDineInOnly,
    order.type,
  );
  let servicePercentOverride =
    order.service_percent_override != null
      ? Number(order.service_percent_override)
      : null;
  let taxPercentOverride =
    order.tax_percent_override != null
      ? Number(order.tax_percent_override)
      : null;
  {
    const scoped = scopeOverridesForOrder(
      config.chargesDineInOnly,
      order.type,
      servicePercentOverride,
      taxPercentOverride,
    );
    servicePercentOverride = scoped.servicePercentOverride;
    taxPercentOverride = scoped.taxPercentOverride;
  }

  const existing = await client.query<{
    item_id: string | null;
    deal_id: string | null;
    name_snapshot: string;
    qty: number;
    unit_price_paisa: number;
    line_discount_paisa: number;
    tax_rate_percent: string;
    kot_round: number;
  }>(
    `SELECT item_id, deal_id, name_snapshot, qty, unit_price_paisa,
            line_discount_paisa, tax_rate_percent, kot_round
       FROM order_items
      WHERE order_id = $1 AND is_voided = false
      ORDER BY sort_order, created_at`,
    [order.id],
  );
  // Schema 014: order_items snapshot the RATE but not the inclusive
  // flag, so an existing line's flag is re-resolved from its item's
  // CURRENT tax profile (deal and free lines ride the default profile,
  // as at creation). A profile flipped mid-order therefore re-prices
  // the open order's tax on the next round — the same exposure the
  // rate already has through menu edits, and orders are short-lived.
  const existingItemIds = [
    ...new Set(existing.rows.map((r) => r.item_id).filter(Boolean)),
  ] as string[];
  const profileByItemId = new Map<string, string | null>();
  const categoryByItemId = new Map<string, string | null>();
  if (existingItemIds.length) {
    const items = await client.query<{
      id: string;
      tax_profile_id: string | null;
      category_id: string | null;
    }>(
      "SELECT id, tax_profile_id, category_id FROM menu_items WHERE id = ANY($1)",
      [existingItemIds],
    );
    for (const it of items.rows) {
      profileByItemId.set(it.id, it.tax_profile_id);
      categoryByItemId.set(it.id, it.category_id);
    }
  }
  const existingLines: CartLineInput[] = existing.rows.map((r) => ({
    name: r.name_snapshot,
    qty: r.qty,
    basePricePaisa: r.unit_price_paisa,
    // Schema 068: a scoped-out order's stored line rates zero with
    // everything else (see above) — the re-price is the rule's truth.
    taxRatePercent: chargesScopedOut ? 0 : r.tax_rate_percent,
    taxInclusive: r.item_id
      ? taxForProfile(config, profileByItemId.get(r.item_id) ?? null).inclusive
      : config.defaultTaxInclusive,
    lineDiscountPaisa: r.line_discount_paisa,
    // Campaign targeting keys for the re-price (Promotions): the
    // stored item/deal ids, with the category re-resolved from the
    // menu exactly like the tax profile above.
    itemId: r.item_id,
    categoryId: r.item_id ? (categoryByItemId.get(r.item_id) ?? null) : null,
    isDeal: r.deal_id !== null,
  }));
  const newRound =
    existing.rows.reduce((m, r) => Math.max(m, r.kot_round), 0) + 1;

  const engineLines: CartLineInput[] = [...existingLines];
  const newLineMeta: PreparedLineMeta[] = [];
  // Append rounds arrive only from the waiter app, which is part of
  // the 'till' channel for deal targeting (schema 019). Existing
  // lines are NOT re-judged — they were validly rung when they were
  // added; only the NEW lines face the eligibility verdict.
  const dealCtx: DealContext = {
    moment: karachiMoment(new Date()),
    channel: "till",
  };
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(400, { error: `Line ${i + 1}: must be an object` });
    }
    const resolved = await resolveLine(
      client,
      config,
      { ...(raw as RawLine), kotRound: newRound },
      i,
      dealCtx,
    );
    if (isFailure(resolved)) return resolved;
    if ("skipped" in resolved) continue;
    engineLines.push(resolved.engine);
    newLineMeta.push(resolved.meta);
  }
  if (newLineMeta.length === 0) {
    return fail(400, {
      error: "None of the new lines could be added — a deal may have ended, or may not be available on this channel",
      code: "NO_APPLICABLE_LINES",
    });
  }

  // The order's discount carries over — it is part of the bill the table
  // already agreed to. A rule is reloaded and re-evaluated by the
  // engine (its approval, once given, stays given); a MANUAL discount
  // has no stored structure to re-evaluate, so new rounds on such an
  // order are refused loudly instead of silently dropping the discount.
  // discount_total_paisa stores line + order discounts together (see
  // storedDiscountTotal); line_discount_paisa is the whole-line figure,
  // so the order-level part is what remains after the lines' share.
  const storedLineDiscountTotal = existing.rows.reduce(
    (a, r) => a + r.line_discount_paisa,
    0,
  );
  const orderLevelDiscount = order.discount_total_paisa - storedLineDiscountTotal;
  // Promotions (026): the campaign part of the stored order-level
  // discount is NOT a manual discount — campaigns re-evaluate over
  // the grown cart below, so the lock only judges what is left.
  const existingCampaignDiscount = await campaignDiscountForOrder(client, order.id);
  const manualLevelDiscount = orderLevelDiscount - existingCampaignDiscount;

  let selection: DiscountSelection | null = null;
  let discountRuleId: string | null = null;
  let discountReasonId: string | null = order.discount_reason_id;
  let discountName: string | null = null;
  if (order.discount_rule_id) {
    const rule = await client.query<{
      id: string; name: string; discount_type: "percent" | "fixed";
      value_percent: string | null; value_paisa: number | null;
      min_bill_paisa: number; cap_paisa: number | null;
      requires_approval: boolean; reason_id: string | null;
      valid_from: Date | string | null; valid_to: Date | string | null;
      is_active: boolean;
    }>(
      `SELECT id, name, discount_type, value_percent, value_paisa, min_bill_paisa,
              cap_paisa, requires_approval, reason_id, valid_from, valid_to, is_active
         FROM discount_rules WHERE id = $1`,
      [order.discount_rule_id],
    );
    const r = rule.rows[0];
    if (!r) {
      return fail(400, {
        error: "This order's discount rule no longer exists — the cashier must settle it at the till",
        code: "DISCOUNT_RULE_GONE",
      });
    }
    discountRuleId = r.id;
    discountName = r.name;
    if (discountReasonId === null) discountReasonId = r.reason_id;
    const iso = (v: Date | string | null) =>
      v === null ? null : v instanceof Date ? v.toISOString() : String(v);
    selection = {
      kind: "rule",
      rule: {
        id: r.id,
        name: r.name,
        discountType: r.discount_type,
        valuePercent: r.value_percent,
        valuePaisa: r.value_paisa,
        minBillPaisa: r.min_bill_paisa,
        capPaisa: r.cap_paisa,
        requiresApproval: r.requires_approval,
        isActive: r.is_active,
        validFrom: iso(r.valid_from),
        validTo: iso(r.valid_to),
      },
    };
  } else if (manualLevelDiscount > 0) {
    return fail(400, {
      error: "This order carries a manual discount that only the till can adjust — new rounds are blocked until the cashier settles or re-rings it",
      code: "MANUAL_DISCOUNT_LOCKED",
    });
  }

  // Promotions (026): campaigns re-evaluate over the full cart —
  // existing lines carry their targeting keys (above), new lines
  // were resolved with theirs. A campaign that ended mid-order
  // simply stops applying, like a rule going inactive; the waiter
  // flow asserts no totals, so nothing can mismatch.
  const roundCampaigns = (await featureEnabledInContext(client, "promotions"))
    ? await loadEligibleAutoCampaigns(client, dealCtx.moment)
    : [];

  const bill = computeBill({
    lines: engineLines,
    discount: selection,
    campaigns: roundCampaigns,
    promotionsStacking: config.promotionsStacking,
    discountApprovalGranted: order.discount_approved_by !== null,
    serviceCharges: config.serviceCharges,
    servicePercentOverride,
    taxPercentOverride,
    deliveryFeePaisa: order.delivery_fee_paisa ?? 0,
    rounding: config.rounding,
    evaluatedAt: new Date().toISOString(),
  });
  if (bill.discount.status === "rejected") {
    return fail(400, { error: bill.discount.message, code: bill.discount.code });
  }
  if (bill.discount.status === "approval_required") {
    // The rule needs approval and none is on record for this order.
    const password = body.approvalPassword;
    if (typeof password !== "string" || password.length === 0) {
      return fail(402, {
        error: `Discount "${bill.discount.name}" requires supervisor approval`,
        code: "APPROVAL_REQUIRED",
        requiresApproval: true,
        discountPreviewPaisa: bill.discount.amountPaisa,
      });
    }
    const approver = await verifySupervisorPassword(client, password);
    if (!approver) return fail(401, { error: "Incorrect supervisor password" });
    const approved = computeBill({
      lines: engineLines,
      discount: selection,
      campaigns: roundCampaigns,
      promotionsStacking: config.promotionsStacking,
      discountApprovalGranted: true,
      serviceCharges: config.serviceCharges,
      servicePercentOverride,
      taxPercentOverride,
      deliveryFeePaisa: order.delivery_fee_paisa ?? 0,
      rounding: config.rounding,
      evaluatedAt: new Date().toISOString(),
    });
    return {
      bill: approved,
      newLineMeta,
      firstNewIndex: existingLines.length,
      newRound,
      discountRuleId,
      discountReasonId,
      discountName,
      discountApprovedBy: approver.userId,
      campaignApplications: approved.campaigns.applications,
      servicePercentOverride,
      taxPercentOverride,
    };
  }

  return {
    bill,
    newLineMeta,
    firstNewIndex: existingLines.length,
    newRound,
    discountRuleId,
    discountReasonId,
    discountName,
    discountApprovedBy:
      bill.discount.status === "applied" ? order.discount_approved_by : null,
    campaignApplications: bill.campaigns.applications,
    servicePercentOverride,
    taxPercentOverride,
  };
}

/**
 * Append one kitchen round to a live order — the transaction the
 * waiter rounds route runs, extracted verbatim so the waiter
 * OFFLINE sync (POST /api/waiter/orders/sync) appends rounds the
 * same way: existing lines are NEVER rewritten, the new lines are
 * appended at the next round number, the order's totals are
 * recomputed by the engine over the whole cart, and the new
 * round's tickets are created in this transaction.
 *
 * The caller owns the gates (order open/held, the order's till
 * session open, the lines already validated) and the realtime
 * events after commit — this only does the append. `opts.clientRef`
 * stamps the round's tickets (migration 086) so a replayed offline
 * round is recognised instead of appended twice; `opts.offline`
 * marks the audit row as a synced offline round.
 */
export async function appendRoundToOrder(
  client: PoolClient,
  session: SessionClaims,
  order: {
    id: string;
    type: string;
    order_number: number;
    branch_id: string;
    customer_id: string | null;
    discount_rule_id: string | null;
    discount_reason_id: string | null;
    discount_total_paisa: number;
    discount_approved_by: string | null;
    discount_source?: string | null;
    delivery_fee_paisa: number;
    service_percent_override?: string | number | null;
    tax_percent_override?: string | number | null;
  },
  lines: unknown,
  opts?: { clientRef?: string | null; offline?: boolean },
): Promise<
  | { detail: NonNullable<Awaited<ReturnType<typeof fetchOrderDetail>>>; tickets: KotTicketRow[]; round: number }
  | ApiFailure
> {
  const body = { lines };
  const prepared = await prepareAppendRound(client, order, body);
  if (isFailure(prepared)) return prepared;
  const { bill } = prepared;

  // Insert ONLY the new lines. lineMeta is padded with placeholders
  // for the existing lines — insertOrderItems skips them by index.
  const countRes = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM order_items WHERE order_id = $1",
    [order.id],
  );
  const placeholder: PreparedLineMeta = {
    item_id: null,
    deal_id: null,
    variant_id: null,
    variant_name: null,
    addons: [],
    kot_round: 1,
  };
  const lineMeta: PreparedLineMeta[] = [
    ...Array.from({ length: prepared.firstNewIndex }, () => placeholder),
    ...prepared.newLineMeta,
  ];
  const newLineIds = await insertOrderItems(
    client,
    session.tenantId,
    order.id,
    {
      bill,
      lineMeta,
      discountRuleId: prepared.discountRuleId,
      discountReasonId: prepared.discountReasonId,
      discountName: prepared.discountName,
      discountApprovedBy: prepared.discountApprovedBy,
      discountSource: prepared.discountRuleId ? "rule" : null,
      couponId: null,
      loyaltyPoints: 0,
      campaignApplications: prepared.campaignApplications,
      servicePercentOverride: prepared.servicePercentOverride,
      taxPercentOverride: prepared.taxPercentOverride,
    },
    prepared.firstNewIndex,
    countRes.rows[0].n,
  );

  // Promotions (026): the re-priced bill's campaign attribution
  // replaces the order's live redemption rows, in this transaction.
  await rewriteCampaignRedemptions(client, {
    tenantId: session.tenantId,
    orderId: order.id,
    customerId: (order.customer_id as string | null) ?? null,
    applications: prepared.campaignApplications,
  });

  await client.query(
    `UPDATE orders SET
       subtotal_paisa = $2, discount_total_paisa = $3,
       service_total_paisa = $4, tax_total_paisa = $5,
       grand_total_paisa = $6, service_breakdown = $7, tax_breakdown = $8,
       discount_rule_id = $9, discount_reason_id = $10,
       discount_name = $11, discount_approved_by = $12,
       updated_at = now()
     WHERE id = $1`,
    [
      order.id,
      bill.subtotalPaisa,
      storedDiscountTotal(bill),
      bill.serviceTotalPaisa,
      bill.taxTotalPaisa,
      bill.grandTotalPaisa,
      serviceBreakdownJson(bill, prepared.servicePercentOverride),
      JSON.stringify(bill.taxGroups.map((g) => ({ rate_percent: g.ratePercent, taxable_paisa: g.taxablePaisa, tax_paisa: g.taxPaisa, included_paisa: g.includedPaisa }))),
      prepared.discountRuleId,
      prepared.discountReasonId,
      prepared.discountName,
      prepared.discountApprovedBy,
    ],
  );

  const tickets = await createTicketsForRound(
    client,
    session.tenantId,
    { id: order.id, branch_id: order.branch_id as string },
    prepared.newRound,
    newLineIds,
    opts?.clientRef ? { clientRef: opts.clientRef } : undefined,
  );
  await audit(client, session, "order.round_add", "order", order.id, {
    order_number: order.order_number,
    round: prepared.newRound,
    lines: newLineIds.length,
    grand_total_paisa: bill.grandTotalPaisa,
    tickets: tickets.length,
    ...(opts?.clientRef ? { client_ref: opts.clientRef } : {}),
    ...(opts?.offline ? { offline: true } : {}),
  });
  const detail = await fetchOrderDetail(client, order.id);
  return { detail, tickets, round: prepared.newRound };
}

/** The branch's open drawer, if any — waiter and delivery orders attach
 *  to it, because payment is always settled against a till session.
 *  The earliest-opened session wins when several cashiers are on. */
export async function findBranchOpenSession(
  client: PoolClient,
  branchId: string,
) {
  const res = await client.query(
    `SELECT * FROM till_sessions
      WHERE branch_id = $1 AND status = 'open'
      ORDER BY opened_at ASC LIMIT 1`,
    [branchId],
  );
  return res.rows[0] ?? null;
}

export async function fetchOrderDetail(client: PoolClient, orderId: string) {
  const order = await client.query("SELECT * FROM orders WHERE id = $1", [orderId]);
  if (order.rowCount === 0) return null;
  const items = await client.query(
    "SELECT * FROM order_items WHERE order_id = $1 ORDER BY sort_order, created_at",
    [orderId],
  );
  const payments = await client.query(
    "SELECT * FROM order_payments WHERE order_id = $1 ORDER BY created_at",
    [orderId],
  );
  const voids = await client.query(
    "SELECT * FROM order_voids WHERE order_id = $1 ORDER BY created_at",
    [orderId],
  );
  // Phase 3: the shared customer record + kitchen tickets ride along so
  // the till, the board and the receipt all show the same truth.
  let customer = null;
  if (order.rows[0].customer_id) {
    const c = await client.query(
      "SELECT id, name, phone, phone2, email, address, is_owner_khata FROM customers WHERE id = $1",
      [order.rows[0].customer_id],
    );
    customer = c.rows[0] ?? null;
  }
  const tickets = await fetchOrderTickets(client, orderId);
  // Phase 6: the current delivery assignment (latest wins), if any.
  const assignment = await client.query(
    `SELECT a.*, u.full_name AS rider_name
       FROM delivery_assignments a
       JOIN users u ON u.id = a.rider_user_id
      WHERE a.order_id = $1
      ORDER BY a.created_at DESC LIMIT 1`,
    [orderId],
  );
  // Schema 024: resolve the context's staff references to names so the
  // Orders detail can show "Handled by …" / the service waiter without
  // a second round-trip. IDs were validated at capture; a since-removed
  // user simply resolves to null.
  const ctx = (order.rows[0].order_context ?? null) as {
    handled_by_user_id?: string;
    waiter_user_id?: string;
  } | null;
  let handledByName: string | null = null;
  let contextWaiterName: string | null = null;
  const ctxUserIds = [
    ctx?.handled_by_user_id,
    ctx?.waiter_user_id,
  ].filter((v): v is string => typeof v === "string" && v.length > 0);
  if (ctxUserIds.length > 0) {
    const names = await client.query<{ id: string; full_name: string }>(
      "SELECT id, full_name FROM users WHERE id = ANY($1)",
      [ctxUserIds],
    );
    const byId = new Map(names.rows.map((r) => [r.id, r.full_name]));
    handledByName = ctx?.handled_by_user_id ? (byId.get(ctx.handled_by_user_id) ?? null) : null;
    contextWaiterName = ctx?.waiter_user_id ? (byId.get(ctx.waiter_user_id) ?? null) : null;
  }
  // Table-QR / dine-in: resolve the table's name so the Orders detail
  // can name it exactly like the board row and the KDS ticket do (the
  // raw order row carries only table_id). A removed table → null.
  let tableName: string | null = null;
  if (order.rows[0].table_id) {
    const t = await client.query<{ name: string }>(
      "SELECT name FROM dining_tables WHERE id = $1",
      [order.rows[0].table_id],
    );
    tableName = t.rows[0]?.name ?? null;
  }
  // Who rang the order, by name (additive): detail views show the
  // creator — for waiter orders that IS the waiter. A removed user
  // simply resolves to null.
  let createdByName: string | null = null;
  let createdByIsWaiter = false;
  if (order.rows[0].created_by) {
    const u = await client.query<{ full_name: string; role_name: string | null }>(
      `SELECT u.full_name, r.name AS role_name FROM users u
         LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`,
      [order.rows[0].created_by],
    );
    createdByName = u.rows[0]?.full_name ?? null;
    createdByIsWaiter = u.rows[0]?.role_name === "waiter";
  }
  return {
    ...order.rows[0],
    items: items.rows,
    payments: payments.rows,
    voids: voids.rows,
    customer,
    tickets,
    kitchen: rollupKitchenState(tickets),
    delivery_assignment: assignment.rows[0] ?? null,
    // Handled by = the order's CREATOR (Train 29 semantics — the
    // History surface's "Handled by" column is created_by_name).
    // The detail used to carry ONLY the order_context handler,
    // which is null on orders whose context never stamped one
    // (e.g. a waiter-rung order the cashier later paid), so the
    // same order showed a handler in History and none in its
    // detail (audit fix, Oct 2026). The context handler remains
    // as the fallback for a row whose creator no longer resolves.
    handled_by_name: createdByName ?? handledByName,
    context_waiter_name: contextWaiterName,
    // Waiter attribution (owner order, Oct 24 2026): picked waiter
    // first, else the creator when the creator is a waiter —
    // lib/waiter-logic pickWaiterName. Every slip builder reads
    // this field, so a waiter-originated order's slips always
    // carry its waiter.
    waiter_name: pickWaiterName(contextWaiterName, createdByName, createdByIsWaiter),
    table_name: tableName,
    created_by_name: createdByName,
  };
}

// ---------------------------------------------------------------------------
// Session summary — the drawer's own arithmetic, from paid orders only.
// Refunded orders drop out of 'paid', so their cash leaves the expected
// figure on its own; the refund total is still reported for the Z trail.
// ---------------------------------------------------------------------------
export interface SessionSummary {
  paid_orders: number;
  open_orders: number;
  held_orders: number;
  voided_orders: number;
  gross_paisa: number;
  cash_paisa: number;
  refunds_paisa: number;
  refunds: number;
  expected_paisa: number;
  payments_by_method: { name: string; type: string; amount_paisa: number; payments: number }[];
}

export async function sessionSummary(
  client: PoolClient,
  sessionRow: { id: string; opening_float_paisa: number },
): Promise<SessionSummary> {
  const byStatus = await client.query<{ status: string; n: number; gross: number }>(
    `SELECT status, count(*)::int AS n, COALESCE(sum(grand_total_paisa), 0)::int AS gross
       FROM orders WHERE till_session_id = $1 GROUP BY status`,
    [sessionRow.id],
  );
  const count = (s: string) => byStatus.rows.find((r) => r.status === s)?.n ?? 0;
  const gross = byStatus.rows.find((r) => r.status === "paid")?.gross ?? 0;

  const methods = await client.query<{
    name: string; type: string; amount_paisa: number; payments: number;
  }>(
    `SELECT p.method_name_snapshot AS name, p.method_type_snapshot AS type,
            sum(p.amount_paisa)::int AS amount_paisa, count(*)::int AS payments
       FROM order_payments p
       JOIN orders o ON o.id = p.order_id
      WHERE o.till_session_id = $1 AND o.status = 'paid'
      GROUP BY 1, 2 ORDER BY 3 DESC`,
    [sessionRow.id],
  );
  const cash = methods.rows
    .filter((m) => m.type === "cash")
    .reduce((a, m) => a + m.amount_paisa, 0);

  const refunds = await client.query<{ total: number; n: number }>(
    `SELECT COALESCE(sum(v.amount_paisa), 0)::int AS total, count(*)::int AS n
       FROM order_voids v
       JOIN orders o ON o.id = v.order_id
      WHERE o.till_session_id = $1 AND v.kind = 'refund'`,
    [sessionRow.id],
  );

  return {
    paid_orders: count("paid"),
    open_orders: count("open"),
    held_orders: count("held"),
    voided_orders: count("voided"),
    gross_paisa: gross,
    cash_paisa: cash,
    refunds_paisa: refunds.rows[0]?.total ?? 0,
    refunds: refunds.rows[0]?.n ?? 0,
    expected_paisa: sessionRow.opening_float_paisa + cash,
    payments_by_method: methods.rows,
  };
}
