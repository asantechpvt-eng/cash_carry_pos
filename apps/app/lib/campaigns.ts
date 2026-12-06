// Promotions (schema 026): campaign storage, engine wiring and the
// overview figures. Campaigns are evaluated INSIDE the one billing
// engine in the one order path (lib/till.ts) — this module only
// loads rows, maps them to engine inputs, records the attribution
// the engine reports back, and aggregates that attribution for the
// Promotions page. Mirrors lib/deal-store.ts + lib/loyalty.ts shapes.
import {
  campaignScheduleState,
  isCampaignEligible,
  karachiMoment,
  type CampaignInput,
  type DealMoment,
  type DealScheduleInput,
  type DealScheduleState,
} from "@asantech/billing";

/** Structural pg client (pool client or transaction client). */
export interface CampaignClient {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
}

export interface CampaignRow {
  id: string;
  name: string;
  kind: "percent" | "fixed";
  value_percent: number | null;
  value_paisa: number | null;
  target_type: "all" | "categories" | "items";
  target_ids: string[];
  badge_label: string | null;
  promo_code: string | null;
  valid_from: string | null;
  valid_to: string | null;
  weekdays: number | null;
  time_from: string | null;
  time_to: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  /** Display state of the SCHEDULE only (campaignScheduleState) —
   *  the page renders is_active separately, like deals. */
  schedule_state: DealScheduleState;
  /** This month's figures (paid orders, non-reversed redemptions). */
  month_redemptions: number;
  month_discount_paisa: number;
  month_revenue_paisa: number;
}

const CAMPAIGN_COLS = `id, name, kind,
  value_percent::float8 AS value_percent, value_paisa,
  target_type, target_ids, badge_label, promo_code,
  valid_from::text AS valid_from, valid_to::text AS valid_to,
  weekdays, time_from::text AS time_from, time_to::text AS time_to,
  is_active, created_at, updated_at`;

function toCampaignRow(
  r: Record<string, unknown>,
  moment: DealMoment,
): CampaignRow {
  const targetIds = Array.isArray(r.target_ids)
    ? (r.target_ids as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  const row: CampaignRow = {
    id: String(r.id),
    name: String(r.name),
    kind: r.kind === "fixed" ? "fixed" : "percent",
    value_percent:
      r.value_percent === null || r.value_percent === undefined
        ? null
        : Number(r.value_percent),
    value_paisa:
      r.value_paisa === null || r.value_paisa === undefined
        ? null
        : Number(r.value_paisa),
    target_type:
      r.target_type === "categories" || r.target_type === "items"
        ? r.target_type
        : "all",
    target_ids: targetIds,
    badge_label: (r.badge_label as string | null) ?? null,
    promo_code: (r.promo_code as string | null) ?? null,
    valid_from: (r.valid_from as string | null) ?? null,
    valid_to: (r.valid_to as string | null) ?? null,
    weekdays:
      r.weekdays === null || r.weekdays === undefined ? null : Number(r.weekdays),
    time_from: (r.time_from as string | null) ?? null,
    time_to: (r.time_to as string | null) ?? null,
    is_active: r.is_active !== false,
    created_at: String(r.created_at ?? ""),
    updated_at: String(r.updated_at ?? ""),
    schedule_state: "always",
    month_redemptions: 0,
    month_discount_paisa: 0,
    month_revenue_paisa: 0,
  };
  row.schedule_state = campaignScheduleState(toScheduleInput(row), moment);
  return row;
}

/** The billing package's schedule view of a campaign (campaigns have
 *  no channel — they live on the order path itself). */
export function toScheduleInput(c: {
  is_active: boolean;
  valid_from: string | null;
  valid_to: string | null;
  weekdays: number | null;
  time_from: string | null;
  time_to: string | null;
}): DealScheduleInput {
  return {
    isActive: c.is_active,
    validFrom: c.valid_from,
    validTo: c.valid_to,
    weekdays: c.weekdays,
    timeFrom: c.time_from,
    timeTo: c.time_to,
    appliesTo: "all",
  };
}

/** The engine's view of a campaign row. */
export function toEngineCampaign(c: CampaignRow): CampaignInput {
  return {
    id: c.id,
    name: c.name,
    kind: c.kind,
    valuePercent: c.value_percent,
    valuePaisa: c.value_paisa,
    targetType: c.target_type,
    targetIds: c.target_ids,
  };
}

export async function fetchCampaignDetail(
  client: CampaignClient,
  id: string,
): Promise<CampaignRow | null> {
  const { rows } = await client.query(
    `SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE id = $1`,
    [id],
  );
  if (!rows[0]) return null;
  return toCampaignRow(rows[0], karachiMoment(new Date()));
}

/** For the manager list: every campaign + this month's per-campaign
 *  figures. Month = the current Asia/Karachi calendar month, judged
 *  on orders.trading_day, PAID orders only, redemptions not
 *  reversed — the same basis as the overview cards. */
export async function listCampaigns(
  client: CampaignClient,
): Promise<CampaignRow[]> {
  const { rows } = await client.query(
    `SELECT ${CAMPAIGN_COLS} FROM campaigns ORDER BY created_at DESC, name`,
  );
  const moment = karachiMoment(new Date());
  const campaigns = rows.map((r) => toCampaignRow(r, moment));
  if (campaigns.length === 0) return campaigns;
  const { rows: statRows } = await client.query(
    `SELECT cr.campaign_id AS campaign_id,
            count(*)::int AS redemptions,
            coalesce(sum(cr.discount_paisa), 0)::int AS discount_paisa,
            coalesce(sum(o.grand_total_paisa), 0)::int AS revenue_paisa
       FROM campaign_redemptions cr
       JOIN orders o ON o.id = cr.order_id
      WHERE cr.reversed_at IS NULL AND cr.campaign_id IS NOT NULL
        AND o.status = 'paid'
        AND o.trading_day >= (date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::date)
        AND o.trading_day < ((date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi')) + interval '1 month')::date)
      GROUP BY cr.campaign_id`,
  );
  // Revenue above sums the grand total once per (campaign, order)
  // pair — the join is per redemption row and there is at most one
  // row per campaign per order, so no double count within a campaign.
  const byId = new Map(campaigns.map((c) => [c.id, c]));
  for (const s of statRows) {
    const c = byId.get(String(s.campaign_id));
    if (!c) continue;
    c.month_redemptions = Number(s.redemptions);
    c.month_discount_paisa = Number(s.discount_paisa);
    c.month_revenue_paisa = Number(s.revenue_paisa);
  }
  return campaigns;
}

/** AUTO campaigns (promo_code NULL) that are active and inside their
 *  schedule at `moment` — what the order path feeds the engine. */
export async function loadEligibleAutoCampaigns(
  client: CampaignClient,
  moment: DealMoment,
): Promise<CampaignInput[]> {
  const { rows } = await client.query(
    `SELECT ${CAMPAIGN_COLS} FROM campaigns
      WHERE is_active AND promo_code IS NULL
      ORDER BY created_at, name`,
  );
  return rows
    .map((r) => toCampaignRow(r, moment))
    .filter((c) => isCampaignEligible(toScheduleInput(c), moment))
    .map(toEngineCampaign);
}

/** Active AUTO campaigns with their schedule fields, unfiltered by
 *  the moment — the till-facing payload. Clients filter eligibility
 *  at load with the billing helper, exactly like deals, so an
 *  offline till judges "now" against the moment it actually sells. */
export async function listActiveAutoCampaigns(
  client: CampaignClient,
): Promise<CampaignRow[]> {
  const { rows } = await client.query(
    `SELECT ${CAMPAIGN_COLS} FROM campaigns
      WHERE is_active AND promo_code IS NULL
      ORDER BY created_at, name`,
  );
  const moment = karachiMoment(new Date());
  return rows.map((r) => toCampaignRow(r, moment));
}

/** A campaign by its (already uppercased) promo code, ANY state —
 *  the caller judges inactive / out-of-window loudly, like coupons. */
export async function findCampaignByCode(
  client: CampaignClient,
  code: string,
): Promise<CampaignRow | null> {
  const { rows } = await client.query(
    `SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE promo_code = $1`,
    [code],
  );
  if (!rows[0]) return null;
  return toCampaignRow(rows[0], karachiMoment(new Date()));
}

/** Why a coded campaign cannot run on this bill right now, in the
 *  till's error vocabulary; null when it can. */
export function campaignCodeBlocker(
  c: CampaignRow,
  moment: DealMoment,
): { error: string; code: string } | null {
  if (!c.is_active) {
    return { error: "This promotion is no longer active", code: "CAMPAIGN_INACTIVE" };
  }
  if (c.valid_from && moment.date < c.valid_from) {
    return {
      error: `This promotion starts on ${c.valid_from}`,
      code: "CAMPAIGN_NOT_YET_VALID",
    };
  }
  if (c.valid_to && moment.date > c.valid_to) {
    return { error: "This promotion has expired", code: "CAMPAIGN_EXPIRED" };
  }
  if (!isCampaignEligible(toScheduleInput(c), moment)) {
    return {
      error: "This promotion is not running at this time",
      code: "CAMPAIGN_NOT_ACTIVE_NOW",
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Attribution (campaign_redemptions — mirrors coupon_redemptions)
// ---------------------------------------------------------------------------

export interface CampaignApplication {
  campaignId: string;
  name: string;
  amountPaisa: number;
}

/** Record one redemption row per applied campaign, in the order's
 *  own transaction. liveIds, when given, scrubs references to
 *  campaigns that no longer exist (the offline sync case) to NULL —
 *  the name snapshot carries the history, like dead deal refs. */
export async function recordCampaignRedemptions(
  client: CampaignClient,
  args: {
    tenantId: string;
    orderId: string;
    customerId: string | null;
    applications: CampaignApplication[];
    liveIds?: Set<string> | null;
  },
): Promise<void> {
  for (const app of args.applications) {
    if (app.amountPaisa <= 0) continue;
    const campaignId =
      args.liveIds && !args.liveIds.has(app.campaignId) ? null : app.campaignId;
    await client.query(
      `INSERT INTO campaign_redemptions
         (tenant_id, campaign_id, campaign_name, order_id, customer_id, discount_paisa)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [args.tenantId, campaignId, app.name, args.orderId, args.customerId, app.amountPaisa],
    );
  }
}

/** Re-price flows (PUT order, waiter round): the order's campaign
 *  attribution is rewritten wholesale from the fresh bill — the old
 *  live rows go, the new set lands, reversed rows stay as history. */
export async function rewriteCampaignRedemptions(
  client: CampaignClient,
  args: {
    tenantId: string;
    orderId: string;
    customerId: string | null;
    applications: CampaignApplication[];
  },
): Promise<void> {
  await client.query(
    `DELETE FROM campaign_redemptions WHERE order_id = $1 AND reversed_at IS NULL`,
    [args.orderId],
  );
  await recordCampaignRedemptions(client, args);
}

/** Void/refund: stamp the order's campaign redemptions reversed,
 *  beside the coupon reversal in the void route. */
export async function reverseCampaignsForOrder(
  client: CampaignClient,
  orderId: string,
): Promise<void> {
  await client.query(
    `UPDATE campaign_redemptions SET reversed_at = now()
      WHERE order_id = $1 AND reversed_at IS NULL`,
    [orderId],
  );
}

/** The campaign discount already recorded against an order (live
 *  rows) — the append-round path subtracts it from the order's
 *  order-level discount before judging the manual lock. */
export async function campaignDiscountForOrder(
  client: CampaignClient,
  orderId: string,
): Promise<number> {
  const { rows } = await client.query(
    `SELECT coalesce(sum(discount_paisa), 0)::int AS total
       FROM campaign_redemptions
      WHERE order_id = $1 AND reversed_at IS NULL`,
    [orderId],
  );
  return Number(rows[0]?.total ?? 0);
}

// ---------------------------------------------------------------------------
// Overview figures (Promotions page)
// ---------------------------------------------------------------------------

export interface PromotionsOverview {
  totalCampaigns: number;
  activeNow: number;
  monthRedemptions: number;
  monthDiscountPaisa: number;
  monthRevenuePaisa: number;
  top: { campaignId: string | null; name: string; redemptions: number; discountPaisa: number; revenuePaisa: number }[];
}

/** This month = the current Asia/Karachi calendar month by
 *  orders.trading_day; PAID orders; non-reversed redemptions.
 *  Revenue = the grand totals of the distinct paid orders that
 *  carried a campaign. */
export async function promotionsOverview(
  client: CampaignClient,
  campaigns: CampaignRow[],
): Promise<PromotionsOverview> {
  const moment = karachiMoment(new Date());
  const activeNow = campaigns.filter(
    (c) => c.is_active && isCampaignEligible(toScheduleInput(c), moment),
  ).length;
  const { rows } = await client.query(
    `WITH month_redemptions AS (
       SELECT cr.* FROM campaign_redemptions cr
         JOIN orders o ON o.id = cr.order_id
        WHERE cr.reversed_at IS NULL AND o.status = 'paid'
          AND o.trading_day >= (date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::date)
          AND o.trading_day < ((date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi')) + interval '1 month')::date)
     )
     SELECT
       (SELECT count(*)::int FROM month_redemptions) AS redemptions,
       (SELECT coalesce(sum(discount_paisa), 0)::int FROM month_redemptions) AS discount_paisa,
       (SELECT coalesce(sum(grand_total_paisa), 0)::int FROM orders
         WHERE id IN (SELECT DISTINCT order_id FROM month_redemptions)) AS revenue_paisa`,
  );
  const top = [...campaigns]
    .filter((c) => c.month_redemptions > 0)
    .sort(
      (a, b) =>
        b.month_redemptions - a.month_redemptions ||
        b.month_discount_paisa - a.month_discount_paisa,
    )
    .slice(0, 5)
    .map((c) => ({
      campaignId: c.id,
      name: c.name,
      redemptions: c.month_redemptions,
      discountPaisa: c.month_discount_paisa,
      revenuePaisa: c.month_revenue_paisa,
    }));
  return {
    totalCampaigns: campaigns.length,
    activeNow,
    monthRedemptions: Number(rows[0]?.redemptions ?? 0),
    monthDiscountPaisa: Number(rows[0]?.discount_paisa ?? 0),
    monthRevenuePaisa: Number(rows[0]?.revenue_paisa ?? 0),
    top,
  };
}
