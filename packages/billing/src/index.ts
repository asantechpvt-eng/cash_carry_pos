// @asantech/billing — the single billing engine.
//
// EVERY total in AsanTech POS is computed here and nowhere else: the till,
// the receipt, order history, reports and refunds all show the numbers this
// module produced, so they can never disagree (the verified failure mode of
// both competitor systems studied — see README.md).
//
// Rules baked in:
//   * Integer paisa only (Rs 1 = 100 paisa). Percentages travel as decimal
//     values (18, 12.5, "16.000" as returned by pg) and are converted ONCE
//     to integer milli-percent; all percent math is exact integer math with
//     round-half-up at the paisa step.
//   * One calculation order, always: line items -> line discounts -> order
//     discount (min-bill / cap / approval evaluated HERE, never silently)
//     -> service charges -> tax per rate group -> grand total.
//   * Service charges are part of the taxable base (the acceptance case:
//     GST is charged on discounted subtotal + service).
//   * Tax-INCLUSIVE lines (CartLineInput.taxInclusive — the item's tax
//     profile has prices_include_tax on): the menu price is what the
//     customer pays, tax already inside it. The engine EXTRACTS the tax
//     per line — net = round_half_up(gross * 100 / (100 + rate)),
//     tax = gross - net, computed on the line's discounted amount
//     (discounts reduce the amount first, tax derives from what is
//     left) — and the order tax is the sum of the line taxes. The
//     extracted tax is NOT added to the grand total (it is already in
//     the price); BillResult.includedTaxPaisa reports it, and
//     BillResult.subtotalPaisa stays the NET (tax-exclusive) subtotal,
//     so the stored identity subtotal - discount + service + delivery
//     + tax = grand holds in both modes. Service charges are NOT menu
//     prices: they keep their current treatment — tax on the service
//     portion is computed and added on top, even for inclusive lines.
//     A basket may mix inclusive and exclusive lines (different tax
//     profiles); each line follows its own profile.
//   * Tenant rounding (tenant_settings.rounding_rule) rounds the computed
//     percentage amounts — order discount, percent service charges and tax —
//     to the configured granularity ('none' = exact paisa). This reproduces
//     the reference sale exactly: 12% of Rs 560 = Rs 67.20 -> Rs 67;
//     18% of Rs 510 = Rs 91.80 -> Rs 92. Fixed amounts are never rounded.
//   * Pure: no DB, no network, no clock. Rule validity windows are checked
//     against `evaluatedAt`, which the caller supplies — same input always
//     produces the same output.

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** A percentage rate: 18, 12.5, or a pg numeric string like "18.000". */
export type RateValue = number | string;

export type RoundingMode = "none" | "nearest_rupee" | "nearest_5" | "nearest_10";

export interface CartAddonInput {
  name: string;
  pricePaisa: number;
  /** How many of this addon per unit of the line (default 1). */
  qty?: number;
}

export interface CartLineInput {
  name: string;
  qty: number;
  /**
   * Base unit price in paisa: the item price, the variant's absolute price,
   * or a deal's fixed price (deal lines price as one unit at the deal price).
   */
  basePricePaisa: number;
  /** When the variant is priced as base + delta, the delta in paisa. */
  variantDeltaPaisa?: number;
  addons?: CartAddonInput[];
  /** Tax profile rate for this line (RateValue); default 0 (exempt). */
  taxRatePercent?: RateValue;
  /**
   * True when this line's prices already INCLUDE the tax (the tax
   * profile's prices_include_tax): the engine extracts the tax from
   * the price instead of adding it on top. Default false (exclusive).
   */
  taxInclusive?: boolean;
  /** Fixed discount on this whole line, in paisa (default 0). */
  lineDiscountPaisa?: number;
  /**
   * Campaign targeting keys (Promotions): the menu item this line
   * sells and its category. A line with no itemId (a free line) is
   * never campaign-targeted; a deal line (isDeal) is never targeted
   * either — a deal is already a package price, not a discountable
   * line.
   */
  itemId?: string | null;
  categoryId?: string | null;
  /** True when this line is a deal (package) line. */
  isDeal?: boolean;
}

/**
 * One promotion campaign (Promotions module), as the engine sees it.
 * The CALLER decides eligibility (active + schedule window — see
 * isCampaignEligible) and passes only campaigns that may apply to
 * this bill; the engine does the targeting and the money. A campaign
 * with promo_code NULL auto-applies (BillInput.campaigns); a coded
 * campaign arrives via BillInput.codeCampaign once the server has
 * validated the typed code — the engine cannot tell the difference,
 * which is the point.
 */
export interface CampaignInput {
  id: string;
  name: string;
  kind: "percent" | "fixed";
  /** kind 'percent': the rate (18, 12.5, "16.000"). */
  valuePercent?: RateValue | null;
  /** kind 'fixed': paisa off PER TARGETED LINE. */
  valuePaisa?: number | null;
  targetType: "all" | "categories" | "items";
  /** Category ids (targetType 'categories') or item ids ('items'). */
  targetIds?: string[];
}

export interface DiscountRuleInput {
  id?: string | null;
  name: string;
  discountType: "percent" | "fixed";
  valuePercent?: RateValue | null;
  valuePaisa?: number | null;
  minBillPaisa?: number;
  capPaisa?: number | null;
  requiresApproval?: boolean;
  isActive?: boolean;
  validFrom?: string | null;
  validTo?: string | null;
}

export type DiscountSelection =
  | { kind: "rule"; rule: DiscountRuleInput }
  | {
      kind: "manual";
      discountType: "percent" | "fixed";
      valuePercent?: RateValue | null;
      valuePaisa?: number | null;
      name?: string;
    };

export interface ServiceChargeInput {
  name: string;
  chargeType: "percent" | "fixed";
  valuePercent?: RateValue | null;
  valuePaisa?: number | null;
}

export interface BillInput {
  lines: CartLineInput[];
  discount?: DiscountSelection | null;
  /** True only after a supervisor PIN has been verified by the caller. */
  discountApprovalGranted?: boolean;
  /**
   * Auto-apply campaigns eligible for this bill (Promotions). Each
   * targeted line receives its SINGLE BEST campaign — never two on
   * one line.
   */
  campaigns?: CampaignInput[];
  /** A campaign unlocked by a promo code on this bill. Evaluated
   *  exactly like an auto campaign, and wins ties against them (the
   *  customer presented the code). */
  codeCampaign?: CampaignInput | null;
  /**
   * How campaign discounts and the bill-level discount combine
   * (tenant_settings.promotions_stacking):
   *   'highest' (default) — only the larger of the two applies;
   *   'combine' — campaigns apply first, the bill-level discount is
   *   then evaluated against the remainder.
   */
  promotionsStacking?: "highest" | "combine";
  serviceCharges?: ServiceChargeInput[];
  /**
   * Per-bill rate overrides (Desi till, schema 044). When set (a
   * number — 0 is a real override that waives the charge/tax), EVERY
   * percent-type service charge is priced at this rate instead of
   * its configured rate. Fixed charges are untouched. Absent/null =
   * the configured rates, exactly as before. Only the Desi till
   * sends this; the order path persists it on the order so the
   * receipt and any reprint show the rate that was actually applied.
   */
  servicePercentOverride?: RateValue | null;
  /**
   * Per-bill tax rate override (Desi till, schema 044). When set,
   * EVERY line's tax rate is replaced by this rate for this bill.
   * Each line's tax-INCLUSIVE flag is untouched — the override
   * changes the RATE, never the mode: on an inclusive line the
   * entered percent is the included rate and is extracted as usual.
   * Absent/null = each line's own profile rate, exactly as before.
   */
  taxPercentOverride?: RateValue | null;
  /**
   * Flat delivery fee in paisa (Phase 6, M9). Added to the grand total
   * AFTER tax — a delivery fee is a pass-through charge, never part of
   * the taxable base and never allocated to lines. Default 0, so every
   * non-delivery bill is computed exactly as before.
   */
  deliveryFeePaisa?: number;
  rounding?: RoundingMode;
  /** ISO timestamp used to evaluate rule validity windows. */
  evaluatedAt?: string;
}

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

export interface BillLineResult {
  name: string;
  qty: number;
  unitPricePaisa: number;
  grossPaisa: number;
  lineDiscountPaisa: number;
  netPaisa: number;
  /** This line's exact share of the applied order discount
   *  (campaign share + bill-level share, combined). */
  orderDiscountPaisa: number;
  /** The part of orderDiscountPaisa that came from a campaign
   *  (0 when no campaign targeted this line, or campaigns lost the
   *  stacking comparison). */
  campaignDiscountPaisa: number;
  /** This line's exact share of the service charges. */
  servicePaisa: number;
  /** The NET taxable base: for an inclusive line, the item part after
   *  the included tax has been extracted out of it, plus the service
   *  share; for an exclusive line, the full (discounted base + service
   *  share), exactly as before. */
  taxablePaisa: number;
  taxRatePercent: number;
  taxPaisa: number;
  /** True when this line's prices include their tax. */
  taxInclusive: boolean;
  /** The part of taxPaisa that was EXTRACTED from the line's price
   *  (0 for exclusive lines). The rest of taxPaisa — tax on the
   *  service share — was added on top. */
  includedTaxPaisa: number;
}

export type DiscountOutcome =
  | { status: "none" }
  | {
      status: "applied";
      amountPaisa: number;
      /** Amount before the cap was applied (equals amountPaisa unless capped). */
      uncappedPaisa: number;
      capped: boolean;
      name: string;
      ruleId: string | null;
      approvalUsed: boolean;
    }
  | {
      status: "approval_required";
      /** The discount that WOULD apply once a supervisor approves. */
      amountPaisa: number;
      uncappedPaisa: number;
      capped: boolean;
      name: string;
      ruleId: string | null;
    }
  | {
      status: "rejected";
      code:
        | "MIN_BILL_NOT_MET"
        | "RULE_INACTIVE"
        | "NOT_YET_VALID"
        | "EXPIRED"
        | "INVALID_DISCOUNT";
      message: string;
      name: string;
      ruleId: string | null;
    };

export interface BillResult {
  lines: BillLineResult[];
  subtotalPaisa: number;
  lineDiscountTotalPaisa: number;
  discount: DiscountOutcome;
  /** The discount actually applied in the totals: campaign discount
   *  + bill-level discount, after stacking (0 unless applied). */
  discountTotalPaisa: number;
  /** The bill-level part of discountTotalPaisa (the DiscountOutcome's
   *  amount) — discountTotalPaisa minus campaigns.totalPaisa. */
  billDiscountPaisa: number;
  /** Promotions outcome: what the campaigns contributed. */
  campaigns: {
    /** Campaign discount actually applied (after stacking). */
    totalPaisa: number;
    /** Per-campaign applied amounts (only campaigns that won at
     *  least one line and survived stacking), in input order. */
    applications: { campaignId: string; name: string; amountPaisa: number }[];
    /** Stacking 'highest': a bill-level discount was dropped whole
     *  because the campaign total was at least as large. */
    supersededDiscount: boolean;
    /** Stacking 'highest': the campaigns were dropped whole because
     *  the bill-level discount was larger. */
    supersededCampaigns: boolean;
  };
  serviceCharges: {
    name: string;
    amountPaisa: number;
    /** The rate a percent charge was actually priced at (the
     *  override when one was applied, else its configured rate);
     *  null for fixed charges. */
    ratePercent: number | null;
  }[];
  serviceTotalPaisa: number;
  taxGroups: {
    ratePercent: number;
    taxablePaisa: number;
    taxPaisa: number;
    /** The part of taxPaisa extracted from tax-inclusive prices
     *  (0 when every line in the group is exclusive). */
    includedPaisa: number;
  }[];
  taxTotalPaisa: number;
  /** Total tax that was EXTRACTED from tax-inclusive prices — already
   *  inside the prices, never added to the grand total on top. The
   *  remainder (taxTotalPaisa - includedTaxPaisa) is tax added on top:
   *  exclusive lines' tax plus tax on service charges. */
  includedTaxPaisa: number;
  /** The delivery fee charged on this bill (0 unless a delivery order). */
  deliveryFeePaisa: number;
  grandTotalPaisa: number;
}

// ---------------------------------------------------------------------------
// Exact percent math
// ---------------------------------------------------------------------------

/** Convert a rate (18 / 12.5 / "18.000") to integer milli-percent (18000). */
export function toMilliPercent(rate: RateValue): number {
  if (typeof rate === "number") {
    if (!Number.isFinite(rate)) throw new Error(`Invalid rate: ${rate}`);
    return Math.round(rate * 1000);
  }
  const s = rate.trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new Error(`Invalid rate: ${rate}`);
  const whole = parseInt(m[2], 10) * 1000;
  const frac = parseInt((m[3] ?? "").padEnd(3, "0").slice(0, 3) || "0", 10);
  const milli = whole + frac;
  return m[1] === "-" ? -milli : milli;
}

/** Exact percent of an amount in paisa, rounded half-up to the paisa. */
export function percentOfPaisa(amountPaisa: number, rate: RateValue): number {
  const milli = toMilliPercent(rate);
  return Math.floor((amountPaisa * milli + 50000) / 100000);
}

const ROUNDING_GRANULARITY: Record<RoundingMode, number> = {
  none: 1,
  nearest_rupee: 100,
  nearest_5: 500,
  nearest_10: 1000,
};

/** Round a paisa amount to the tenant rounding granularity (half-up). */
export function roundMoney(paisa: number, mode: RoundingMode): number {
  const g = ROUNDING_GRANULARITY[mode] ?? 1;
  if (g <= 1) return paisa;
  return Math.floor((paisa + g / 2) / g) * g;
}

/**
 * Split `total` across buckets proportionally to `weights`, exactly:
 * largest-remainder allocation, so the shares always sum to `total`.
 */
export function allocateProRata(total: number, weights: number[]): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (total === 0) return weights.map(() => 0);
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum <= 0) {
    const out = weights.map(() => 0);
    out[0] = total;
    return out;
  }
  const exact = weights.map((w) => (total * w) / weightSum);
  const shares = exact.map((x) => Math.floor(x));
  let remainder = total - shares.reduce((a, b) => a + b, 0);
  const byFraction = exact
    .map((x, i) => ({ i, frac: x - Math.floor(x) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; k < byFraction.length && remainder > 0; k++, remainder--) {
    shares[byFraction[k].i] += 1;
  }
  return shares;
}

/**
 * The NET (tax-exclusive) part of a tax-INCLUSIVE amount:
 * net = round_half_up(gross * 100 / (100 + rate)), in exact integer
 * math (milli-percent rate, doubled numerator so the half-up step is
 * exact for every rate). A zero rate returns the amount unchanged.
 */
export function netOfInclusivePaisa(grossPaisa: number, rate: RateValue): number {
  const milli = toMilliPercent(rate);
  if (milli <= 0) return grossPaisa;
  const divisor = 100000 + milli;
  return Math.floor((grossPaisa * 200000 + divisor) / (2 * divisor));
}

/** The tax EXTRACTED from a tax-inclusive amount: gross - net, so the
 *  two always sum back to the gross to the paisa. */
export function includedTaxOfPaisa(grossPaisa: number, rate: RateValue): number {
  return grossPaisa - netOfInclusivePaisa(grossPaisa, rate);
}

/** Compose a line's unit price: base + variant delta + per-unit addons. */
export function lineUnitPricePaisa(line: CartLineInput): number {
  const addons = (line.addons ?? []).reduce(
    (sum, a) => sum + a.pricePaisa * (a.qty ?? 1),
    0,
  );
  return line.basePricePaisa + (line.variantDeltaPaisa ?? 0) + addons;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

interface DiscountEval {
  outcome: DiscountOutcome;
  appliedPaisa: number;
}

function evaluateDiscount(
  input: BillInput,
  afterLinesPaisa: number,
  rounding: RoundingMode,
): DiscountEval {
  const sel = input.discount ?? null;
  if (!sel) return { outcome: { status: "none" }, appliedPaisa: 0 };

  const isRule = sel.kind === "rule";
  const rule = sel.kind === "rule" ? sel.rule : null;
  const name = sel.kind === "rule" ? sel.rule.name : (sel.name ?? "Discount");
  const ruleId = sel.kind === "rule" ? (sel.rule.id ?? null) : null;
  const discountType = sel.kind === "rule" ? sel.rule.discountType : sel.discountType;
  const valuePercent = sel.kind === "rule" ? sel.rule.valuePercent : sel.valuePercent;
  const valuePaisa = sel.kind === "rule" ? sel.rule.valuePaisa : sel.valuePaisa;

  const rejected = (
    code: Extract<DiscountOutcome, { status: "rejected" }>["code"],
    message: string,
  ): DiscountEval => ({
    outcome: { status: "rejected", code, message, name, ruleId },
    appliedPaisa: 0,
  });

  if (isRule && rule) {
    if (rule.isActive === false) {
      return rejected("RULE_INACTIVE", `Discount "${name}" is not active`);
    }
    if (input.evaluatedAt) {
      const at = Date.parse(input.evaluatedAt);
      if (rule.validFrom && at < Date.parse(rule.validFrom)) {
        return rejected(
          "NOT_YET_VALID",
          `Discount "${name}" is not valid yet`,
        );
      }
      if (rule.validTo && at > Date.parse(rule.validTo)) {
        return rejected("EXPIRED", `Discount "${name}" has expired`);
      }
    }
    const minBill = rule.minBillPaisa ?? 0;
    if (afterLinesPaisa < minBill) {
      return rejected(
        "MIN_BILL_NOT_MET",
        `Discount "${name}" needs a bill of at least ${minBill} paisa; this bill is ${afterLinesPaisa} paisa`,
      );
    }
  }

  // Raw discount amount (exact paisa), then cap, then tenant rounding.
  let raw: number;
  if (discountType === "percent") {
    if (valuePercent === null || valuePercent === undefined) {
      return rejected("INVALID_DISCOUNT", `Discount "${name}" has no percent value`);
    }
    raw = percentOfPaisa(afterLinesPaisa, valuePercent);
  } else {
    if (valuePaisa === null || valuePaisa === undefined) {
      return rejected("INVALID_DISCOUNT", `Discount "${name}" has no fixed value`);
    }
    raw = valuePaisa;
  }
  const uncapped = raw;
  let capped = false;
  const cap = isRule ? (rule!.capPaisa ?? null) : null;
  if (cap !== null && raw > cap) {
    raw = cap;
    capped = true;
  }
  if (raw > afterLinesPaisa) {
    raw = afterLinesPaisa;
    capped = true;
  }
  const amount = Math.min(roundMoney(raw, rounding), afterLinesPaisa);

  const requiresApproval = isRule ? rule!.requiresApproval === true : false;
  if (requiresApproval && !input.discountApprovalGranted) {
    return {
      outcome: {
        status: "approval_required",
        amountPaisa: amount,
        uncappedPaisa: uncapped,
        capped,
        name,
        ruleId,
      },
      appliedPaisa: 0,
    };
  }
  return {
    outcome: {
      status: "applied",
      amountPaisa: amount,
      uncappedPaisa: uncapped,
      capped,
      name,
      ruleId,
      approvalUsed: requiresApproval,
    },
    appliedPaisa: amount,
  };
}

// ---------------------------------------------------------------------------
// Campaigns (Promotions)
// ---------------------------------------------------------------------------

/** Does this campaign target this line? Deal lines are NEVER
 *  targeted (a deal is a package price, not a discount), and neither
 *  are free lines (no item id — a campaign speaks about menu items).
 *  'all' means every menu item; 'categories' / 'items' match the
 *  line's category / item id against the campaign's target list. */
export function campaignTargetsLine(
  c: CampaignInput,
  line: CartLineInput,
): boolean {
  if (line.isDeal === true) return false;
  if (line.itemId === null || line.itemId === undefined) return false;
  if (c.targetType === "all") return true;
  if (c.targetType === "categories") {
    return (
      line.categoryId !== null &&
      line.categoryId !== undefined &&
      (c.targetIds ?? []).includes(line.categoryId)
    );
  }
  return (c.targetIds ?? []).includes(line.itemId);
}

/** The raw campaign amount for one line, BEFORE the cap: percent of
 *  the line gross (exact, via percentOfPaisa), or the fixed paisa
 *  value (per line, not per unit). */
export function campaignLineAmount(c: CampaignInput, lineGrossPaisa: number): number {
  if (c.kind === "percent") {
    if (c.valuePercent === null || c.valuePercent === undefined) return 0;
    return percentOfPaisa(lineGrossPaisa, c.valuePercent);
  }
  return c.valuePaisa ?? 0;
}

interface CampaignEval {
  /** Winning campaign discount per line (already capped at the
   *  line's net of its own line discount). */
  perLine: number[];
  total: number;
  applications: { campaignId: string; name: string; amountPaisa: number }[];
}

/** Evaluate every campaign against every line: a line keeps only
 *  its single best campaign. The code campaign is considered first,
 *  so it wins ties — the customer presented that code deliberately. */
function evaluateCampaigns(
  input: BillInput,
  prelim: { input: CartLineInput; gross: number; net: number }[],
): CampaignEval {
  const all: CampaignInput[] = [
    ...(input.codeCampaign ? [input.codeCampaign] : []),
    ...(input.campaigns ?? []),
  ];
  const perLine = prelim.map(() => 0);
  const winnerIdx = prelim.map(() => -1);
  prelim.forEach((l, i) => {
    let best = 0;
    let bestIdx = -1;
    for (let ci = 0; ci < all.length; ci++) {
      if (!campaignTargetsLine(all[ci], l.input)) continue;
      const amt = Math.min(campaignLineAmount(all[ci], l.gross), l.net);
      if (amt > best) {
        best = amt;
        bestIdx = ci;
      }
    }
    perLine[i] = best;
    winnerIdx[i] = bestIdx;
  });
  const byCampaign = new Map<number, number>();
  winnerIdx.forEach((ci, i) => {
    if (ci >= 0 && perLine[i] > 0) {
      byCampaign.set(ci, (byCampaign.get(ci) ?? 0) + perLine[i]);
    }
  });
  const applications = [...byCampaign.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ci, amountPaisa]) => ({
      campaignId: all[ci].id,
      name: all[ci].name,
      amountPaisa,
    }));
  return {
    perLine,
    total: perLine.reduce((a, b) => a + b, 0),
    applications,
  };
}

export function computeBill(input: BillInput): BillResult {
  const rounding = input.rounding ?? "none";

  // 0. Per-bill rate overrides (schema 044): validated loudly like
  // every other money input — an out-of-range percent is a bug, not
  // a silent 0. The service override substitutes the rate of every
  // percent charge below; the tax override substitutes every line's
  // rate (flags untouched), so the rest of the engine — grouping,
  // extraction, allocation — runs exactly as it does without them.
  const serviceOverride = input.servicePercentOverride ?? null;
  const taxOverride = input.taxPercentOverride ?? null;
  for (const [label, override] of [
    ["servicePercentOverride", serviceOverride],
    ["taxPercentOverride", taxOverride],
  ] as const) {
    if (override !== null) {
      const milli = toMilliPercent(override);
      if (milli < 0 || milli > 100_000) {
        throw new Error(`${label} must be between 0 and 100, got ${override}`);
      }
    }
  }
  const effectiveLines =
    taxOverride !== null
      ? input.lines.map((l) => ({ ...l, taxRatePercent: taxOverride }))
      : input.lines;

  // 1. Lines: compose unit prices, apply line discounts.
  const prelim = effectiveLines.map((line) => {
    const unit = lineUnitPricePaisa(line);
    const gross = unit * line.qty;
    const lineDiscount = Math.min(line.lineDiscountPaisa ?? 0, gross);
    return {
      input: line,
      unit,
      gross,
      lineDiscount,
      net: gross - lineDiscount,
    };
  });
  const subtotal = prelim.reduce((a, l) => a + l.gross, 0);
  const lineDiscountTotal = prelim.reduce((a, l) => a + l.lineDiscount, 0);
  const afterLines = subtotal - lineDiscountTotal;

  // 2. Campaigns (Promotions): per targeted line the single best
  // campaign wins, capped at the line's own net. Amounts are exact
  // paisa — line-level money is never tenant-rounded.
  const campaignEval = evaluateCampaigns(input, prelim);
  let campaignPerLine = campaignEval.perLine;
  let campaignTotal = campaignEval.total;
  let campaignApplications = campaignEval.applications;

  // 3. Order discount (min-bill / cap / approval — never silent),
  // combined with the campaigns under the tenant's stacking rule:
  //   'combine' — the bill-level discount is evaluated against what
  //     remains after campaigns (its min-bill, percent base and cap
  //     ceiling all judge that remainder);
  //   'highest' — it is evaluated exactly as before, and then only
  //     the larger of (campaign total, bill-level discount) applies;
  //     the loser is dropped WHOLE (a rejected discount still rejects
  //     — campaigns never rescue an explicit bad pick).
  const stacking = input.promotionsStacking ?? "highest";
  const discountBase =
    stacking === "combine" ? afterLines - campaignTotal : afterLines;
  let { outcome, appliedPaisa: billApplied } = evaluateDiscount(
    input,
    discountBase,
    rounding,
  );
  let supersededDiscount = false;
  let supersededCampaigns = false;
  if (stacking === "highest" && campaignTotal > 0) {
    const wouldBeBill =
      outcome.status === "applied" || outcome.status === "approval_required"
        ? outcome.amountPaisa
        : 0;
    if (wouldBeBill > 0) {
      if (campaignTotal >= wouldBeBill) {
        billApplied = 0;
        outcome = { status: "none" };
        supersededDiscount = true;
      } else {
        campaignPerLine = prelim.map(() => 0);
        campaignTotal = 0;
        campaignApplications = [];
        supersededCampaigns = true;
      }
    }
  }
  const discountTotal = billApplied + campaignTotal;
  // One combined per-line share drives service allocation and tax,
  // exactly as the single discount share did before campaigns: the
  // campaign part is already per-line; the bill-level part spreads
  // pro-rata over what campaigns left of each line.
  const billShares = allocateProRata(
    billApplied,
    prelim.map((l, i) => l.net - campaignPerLine[i]),
  );
  const discountShares = prelim.map((l, i) => campaignPerLine[i] + billShares[i]);

  // 3. Service charges — percent charges apply to the discounted subtotal.
  const discountedSubtotal = afterLines - discountTotal;
  const serviceCharges = (input.serviceCharges ?? []).map((charge) => {
    if (charge.chargeType === "percent") {
      const appliedRate = serviceOverride ?? charge.valuePercent ?? 0;
      return {
        name: charge.name,
        amountPaisa: roundMoney(
          percentOfPaisa(discountedSubtotal, appliedRate),
          rounding,
        ),
        ratePercent: toMilliPercent(appliedRate) / 1000,
      };
    }
    return {
      name: charge.name,
      amountPaisa: charge.valuePaisa ?? 0,
      ratePercent: null,
    };
  });
  const serviceTotal = serviceCharges.reduce((a, c) => a + c.amountPaisa, 0);
  const serviceShares = allocateProRata(
    serviceTotal,
    prelim.map((l, i) => l.net - discountShares[i]),
  );

  // 4. Tax per rate group. A line's tax base splits into the ITEM part
  // (the discounted line amount) and the SERVICE part (its share of the
  // service charges):
  //   * exclusive line — tax is percentOf(item + service), added on
  //     top, computed once per group and allocated back (the original
  //     path; an all-exclusive group is computed EXACTLY as before);
  //   * inclusive line — the tax inside the item part is EXTRACTED per
  //     line (tax = part - round_half_up(part * 100 / (100 + rate));
  //     the order tax is the sum of the line taxes), while tax on the
  //     service part is computed per group and added on top, because a
  //     service charge is not a menu price.
  const itemPart = prelim.map((l, i) => l.net - discountShares[i]);
  const servicePart = serviceShares;
  const inclusive = prelim.map((l) => l.input.taxInclusive === true);
  const lineExtracted = prelim.map((l, i) =>
    inclusive[i]
      ? includedTaxOfPaisa(itemPart[i], l.input.taxRatePercent ?? 0)
      : 0,
  );
  const lineTaxable = prelim.map((l, i) =>
    inclusive[i]
      ? itemPart[i] - lineExtracted[i] + servicePart[i]
      : itemPart[i] + servicePart[i],
  );
  const groups = new Map<number, { indexes: number[]; taxable: number }>();
  prelim.forEach((l, i) => {
    const milli = toMilliPercent(l.input.taxRatePercent ?? 0);
    const g = groups.get(milli) ?? { indexes: [], taxable: 0 };
    g.indexes.push(i);
    g.taxable += lineTaxable[i];
    groups.set(milli, g);
  });
  const lineTax = prelim.map(() => 0);
  const taxGroups: BillResult["taxGroups"] = [];
  let taxTotal = 0;
  let includedTaxTotal = 0;
  for (const milli of [...groups.keys()].sort((a, b) => a - b)) {
    const g = groups.get(milli)!;
    const rate = milli / 1000;
    const exclIdx = g.indexes.filter((i) => !inclusive[i]);
    const inclIdx = g.indexes.filter((i) => inclusive[i]);
    // Exclusive lines in the group: one group computation over the
    // full (item + service) base, allocated back pro-rata.
    const exclTaxable = exclIdx.reduce(
      (a, i) => a + itemPart[i] + servicePart[i],
      0,
    );
    const exclTax = roundMoney(percentOfPaisa(exclTaxable, rate), rounding);
    const exclShares = allocateProRata(
      exclTax,
      exclIdx.map((i) => itemPart[i] + servicePart[i]),
    );
    exclIdx.forEach((lineIdx, k) => {
      lineTax[lineIdx] = exclShares[k];
    });
    // Inclusive lines in the group: extracted tax is per line by
    // definition; the service parts are taxed as one group amount
    // (same rounding discipline as exclusive tax) and allocated back
    // by service part.
    const extracted = inclIdx.reduce((a, i) => a + lineExtracted[i], 0);
    const inclServiceTaxable = inclIdx.reduce((a, i) => a + servicePart[i], 0);
    const inclServiceTax = roundMoney(
      percentOfPaisa(inclServiceTaxable, rate),
      rounding,
    );
    const svcShares = allocateProRata(
      inclServiceTax,
      inclIdx.map((i) => servicePart[i]),
    );
    inclIdx.forEach((lineIdx, k) => {
      lineTax[lineIdx] = lineExtracted[lineIdx] + svcShares[k];
    });
    const groupTax = exclTax + inclServiceTax + extracted;
    taxGroups.push({
      ratePercent: rate,
      taxablePaisa: g.taxable,
      taxPaisa: groupTax,
      includedPaisa: extracted,
    });
    taxTotal += groupTax;
    includedTaxTotal += extracted;
  }

  const lines: BillLineResult[] = prelim.map((l, i) => ({
    name: l.input.name,
    qty: l.input.qty,
    unitPricePaisa: l.unit,
    grossPaisa: l.gross,
    lineDiscountPaisa: l.lineDiscount,
    netPaisa: l.net,
    orderDiscountPaisa: discountShares[i],
    campaignDiscountPaisa: campaignPerLine[i],
    servicePaisa: serviceShares[i],
    taxablePaisa: lineTaxable[i],
    taxRatePercent: toMilliPercent(l.input.taxRatePercent ?? 0) / 1000,
    taxPaisa: lineTax[i],
    taxInclusive: inclusive[i],
    includedTaxPaisa: lineExtracted[i],
  }));

  // 5. Delivery fee — flat, untaxed, added last (Phase 6). Validated
  // loudly like every other money input: a bad fee is a bug, not a 0.
  const deliveryFee = input.deliveryFeePaisa ?? 0;
  if (!Number.isInteger(deliveryFee) || deliveryFee < 0) {
    throw new Error(
      `deliveryFeePaisa must be a non-negative integer paisa amount, got ${input.deliveryFeePaisa}`,
    );
  }

  // The extracted tax is already inside the prices: it is reported
  // (taxTotalPaisa, for FBR and the tax ledger) but never added to the
  // grand total. Only the ADDED tax (exclusive lines + service parts)
  // goes on top. The reported subtotal is the NET (tax-exclusive)
  // subtotal in both modes — gross minus the extracted tax — so the
  // stored identity subtotal - discount + service + delivery + tax =
  // grand survives the mode switch unchanged.
  const addedTaxTotal = taxTotal - includedTaxTotal;
  return {
    lines,
    subtotalPaisa: subtotal - includedTaxTotal,
    lineDiscountTotalPaisa: lineDiscountTotal,
    discount: outcome,
    discountTotalPaisa: discountTotal,
    billDiscountPaisa: billApplied,
    campaigns: {
      totalPaisa: campaignTotal,
      applications: campaignApplications,
      supersededDiscount,
      supersededCampaigns,
    },
    serviceCharges,
    serviceTotalPaisa: serviceTotal,
    taxGroups,
    taxTotalPaisa: taxTotal,
    includedTaxPaisa: includedTaxTotal,
    deliveryFeePaisa: deliveryFee,
    grandTotalPaisa:
      discountedSubtotal + serviceTotal + addedTaxTotal + deliveryFee,
  };
}

// ---------------------------------------------------------------------------
// Deal schedules (schema 019)
// ---------------------------------------------------------------------------
// A deal (a fixed-price bundle line) may carry a schedule and a
// channel. Eligibility is decided HERE, as pure functions, so the
// server order path (lib/till.ts resolveLine), the storefront menu,
// and the till client all reach the SAME verdict from the same
// inputs — a deal can never be addable on one surface and priced
// differently on another.
//
// The moment is always the order's business moment expressed in
// Asia/Karachi (the tenant's trading timezone): a Karachi calendar
// DATE ('YYYY-MM-DD'), a weekday bit, and minutes since Karachi
// midnight. karachiMoment() derives it from an instant; the helpers
// themselves never read a clock.

/** Where an order is being rung: the counter till + waiter app, or
 *  the online store. */
export type DealChannel = "till" | "storefront";

export type DealAppliesTo = "all" | "till" | "storefront";

export interface DealScheduleInput {
  isActive?: boolean;
  /** First valid day, 'YYYY-MM-DD' (inclusive); null = no start. */
  validFrom?: string | null;
  /** Last valid day, 'YYYY-MM-DD' (inclusive); null = no end. */
  validTo?: string | null;
  /** Weekday bitmask: Mon=1 Tue=2 Wed=4 Thu=8 Fri=16 Sat=32 Sun=64;
   *  null = every day. */
  weekdays?: number | null;
  /** Daily window start, 'HH:MM' or 'HH:MM:SS'; null = from midnight. */
  timeFrom?: string | null;
  /** Daily window end (inclusive at minute precision); null = to
   *  midnight. Same-day windows only. */
  timeTo?: string | null;
  appliesTo?: DealAppliesTo | string | null;
}

export interface DealMoment {
  /** 'YYYY-MM-DD' in Asia/Karachi. */
  date: string;
  /** Weekday bit, same numbering as DealScheduleInput.weekdays. */
  weekdayBit: number;
  /** Minutes since Karachi midnight (0–1439). */
  minutes: number;
}

const WEEKDAY_BIT_BY_SHORT: Record<string, number> = {
  Mon: 1, Tue: 2, Wed: 4, Thu: 8, Fri: 16, Sat: 32, Sun: 64,
};

const KARACHI_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Karachi",
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** The business moment of an instant, in Asia/Karachi terms. */
export function karachiMoment(at: Date): DealMoment {
  const parts = KARACHI_FORMAT.formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hour = parseInt(get("hour"), 10) % 24;
  const minute = parseInt(get("minute"), 10);
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    weekdayBit: WEEKDAY_BIT_BY_SHORT[get("weekday")] ?? 0,
    minutes: hour * 60 + minute,
  };
}

function timeToMinutes(t: string): number {
  const [h, m] = t.split(":");
  return parseInt(h, 10) * 60 + parseInt(m ?? "0", 10);
}

/** True when the deal carries any schedule restriction at all. */
export function dealHasSchedule(d: DealScheduleInput): boolean {
  return (
    d.validFrom != null ||
    d.validTo != null ||
    d.weekdays != null ||
    d.timeFrom != null ||
    d.timeTo != null
  );
}

/** The window verdict only (dates + weekdays + daily times) at a
 *  moment — channel and is_active are separate gates. */
export function dealWindowOpen(d: DealScheduleInput, m: DealMoment): boolean {
  // 'YYYY-MM-DD' strings sort chronologically, so plain string
  // comparison IS date comparison here.
  if (d.validFrom && m.date < d.validFrom) return false;
  if (d.validTo && m.date > d.validTo) return false;
  if (d.weekdays != null && (d.weekdays & m.weekdayBit) === 0) return false;
  if (d.timeFrom && m.minutes < timeToMinutes(d.timeFrom)) return false;
  if (d.timeTo && m.minutes > timeToMinutes(d.timeTo)) return false;
  return true;
}

/** Channel gate: 'till' covers the counter till AND the waiter app;
 *  'storefront' is the online store only; 'all' (the default) is
 *  both. */
export function dealChannelMatches(
  d: DealScheduleInput,
  channel: DealChannel,
): boolean {
  const a = d.appliesTo ?? "all";
  return a === "all" || a === channel;
}

/** The full eligibility verdict used by every order path: active,
 *  on this channel, inside its schedule at the order's moment. A
 *  deal with no schedule and no channel restriction is eligible
 *  always — exactly the pre-019 behaviour. */
export function isDealEligible(
  d: DealScheduleInput,
  m: DealMoment,
  channel: DealChannel,
): boolean {
  if (d.isActive === false) return false;
  if (!dealChannelMatches(d, channel)) return false;
  return dealWindowOpen(d, m);
}

export type DealScheduleState =
  | "always"
  | "active_now"
  | "scheduled"
  | "expired";

/** A campaign's schedule has the deals shape (schema 026 reuses the
 *  019 columns) minus the channel: campaigns live on the order path
 *  itself, not on a surface. The verdict is the deals verdict with
 *  no channel gate — active, inside the window at the moment. */
export function isCampaignEligible(
  c: DealScheduleInput,
  m: DealMoment,
): boolean {
  if (c.isActive === false) return false;
  return dealWindowOpen(c, m);
}

/** Display state for a campaign's schedule on manager surfaces —
 *  the deals state machine, unchanged (channel plays no part). */
export function campaignScheduleState(
  c: DealScheduleInput,
  m: DealMoment,
): DealScheduleState {
  return dealScheduleState(c, m);
}

/** Display state for manager surfaces: 'always' (no schedule set),
 *  'active_now' (window open at this moment), 'scheduled' (a window
 *  exists but is not open now — future dates, other weekdays, outside
 *  the daily hours), 'expired' (valid_to has passed). Channel and
 *  is_active are deliberately NOT part of this state: they are shown
 *  separately. */
export function dealScheduleState(
  d: DealScheduleInput,
  m: DealMoment,
): DealScheduleState {
  if (!dealHasSchedule(d)) return "always";
  if (d.validTo && m.date > d.validTo) return "expired";
  return dealWindowOpen(d, m) ? "active_now" : "scheduled";
}

// ---------------------------------------------------------------------------
// Payments / settlement
// ---------------------------------------------------------------------------

export interface PaymentInput {
  /** payment_methods.type: 'cash' | 'card' | 'wallet' | 'bank' | 'other'. */
  methodType: string;
  /** Amount applied to the bill. Applied amounts must sum to the total. */
  amountPaisa: number;
  /** Cash handed over (>= amountPaisa); defaults to amountPaisa. */
  tenderedPaisa?: number;
}

export type SettleResult =
  | { ok: true; totalPaidPaisa: number; changePaisa: number }
  | { ok: false; code: string; message: string };

/**
 * Validate a (possibly split) payment against a bill total and compute the
 * change. Only cash may be over-tendered; the over-tender is the change.
 */
export function settlePayments(
  grandTotalPaisa: number,
  payments: PaymentInput[],
): SettleResult {
  if (payments.length === 0) {
    return { ok: false, code: "NO_PAYMENTS", message: "No payments given" };
  }
  let applied = 0;
  let change = 0;
  for (const p of payments) {
    if (!Number.isInteger(p.amountPaisa) || p.amountPaisa <= 0) {
      return {
        ok: false,
        code: "INVALID_AMOUNT",
        message: "Payment amounts must be positive integer paisa",
      };
    }
    const tendered = p.tenderedPaisa ?? p.amountPaisa;
    if (!Number.isInteger(tendered) || tendered < p.amountPaisa) {
      return {
        ok: false,
        code: "INSUFFICIENT_TENDER",
        message: "Tendered amount cannot be less than the payment amount",
      };
    }
    if (tendered > p.amountPaisa && p.methodType !== "cash") {
      return {
        ok: false,
        code: "OVER_TENDER_NON_CASH",
        message: "Only cash payments can be tendered above the amount",
      };
    }
    applied += p.amountPaisa;
    change += tendered - p.amountPaisa;
  }
  if (applied < grandTotalPaisa) {
    return {
      ok: false,
      code: "UNDERPAID",
      message: `Payments total ${applied} paisa but the bill is ${grandTotalPaisa} paisa`,
    };
  }
  if (applied > grandTotalPaisa) {
    return {
      ok: false,
      code: "OVERPAID",
      message: `Payments total ${applied} paisa but the bill is ${grandTotalPaisa} paisa — overpayment belongs in the cash tender, not the amount`,
    };
  }
  return { ok: true, totalPaidPaisa: applied, changePaisa: change };
}
