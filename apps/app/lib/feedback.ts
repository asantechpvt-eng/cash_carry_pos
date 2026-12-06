// Customer Feedback (schema 030) — server side.
//
// Collection is PUBLIC and follows the lib/storefront.ts threat
// model exactly: the caller arrives with nothing but a tenant slug,
// the slug resolves to a tenant (storefront_lookup, active tenants
// only), and every query then runs inside that tenant's RLS context —
// a submission can only ever land in the tenant whose slug was used,
// and nothing about any tenant (including whether feedback exists) is
// ever returned to the public caller. Feedback rows are read back
// ONLY by the tenant's own Feedback page (owner/supervisor, behind
// the "feedback" feature key) through /api/feedback.
//
// One feedback per order: orders carry a per-branch, per-trading-day
// number, so a typed reference resolves to the MOST RECENT order in
// this tenant carrying it. For the storefront confirmation screen
// (submitting minutes after placement) that is unambiguously the
// just-placed order; for the public link it is the best possible
// reading of the number the customer typed. A repeat submission for
// the same order UPDATES its row (see the partial unique index in
// 030) instead of piling up duplicates.
import type { PoolClient } from "pg";
import { optString } from "@/lib/api";

export type FeedbackSource = "storefront" | "link";

export interface FeedbackInput {
  overall: number;
  food: number | null;
  service: number | null;
  staff: number | null;
  ambiance: number | null;
  recommend: boolean | null;
  remarks: string | null;
  name: string | null;
  phone: string | null;
  invoiceRef: string | null;
  /** Storefront source only: the just-placed order's number. */
  orderNumber: number | null;
}

function rating(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 5
  ) {
    return value;
  }
  return undefined;
}

/**
 * Validate a public feedback body. Returns the clean input, or a
 * plain error message (the route turns it into a 400). Length caps
 * mirror the storefront sanitizer's discipline: name 120,
 * phone 40, invoice ref 60, remarks 1000.
 */
export function sanitizeFeedback(
  body: Record<string, unknown>,
  source: FeedbackSource,
): FeedbackInput | { error: string } {
  const overall = rating(body.overall);
  if (overall === undefined || overall === null) {
    return { error: "Please tap a star rating for your visit" };
  }
  const food = rating(body.food);
  const service = rating(body.service);
  const staff = rating(body.staff);
  const ambiance = rating(body.ambiance);
  if (
    food === undefined ||
    service === undefined ||
    staff === undefined ||
    ambiance === undefined
  ) {
    return { error: "Ratings must be between 1 and 5" };
  }
  let recommend: boolean | null = null;
  if (body.recommend !== undefined && body.recommend !== null) {
    if (typeof body.recommend !== "boolean") {
      return { error: "recommend must be yes or no" };
    }
    recommend = body.recommend;
  }
  const name = optString(body.name, 120);
  const phone = optString(body.phone, 40);
  const remarks = optString(body.remarks, 1000);
  const invoiceRef = optString(body.invoiceRef, 60);
  if (
    name === undefined ||
    phone === undefined ||
    remarks === undefined ||
    invoiceRef === undefined
  ) {
    return { error: "One of the text fields is too long" };
  }
  let orderNumber: number | null = null;
  if (source === "storefront") {
    const n = body.orderNumber;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
      return { error: "orderNumber is required" };
    }
    orderNumber = n;
  }
  return {
    overall,
    food,
    service,
    staff,
    ambiance,
    recommend,
    remarks,
    name,
    phone,
    invoiceRef,
    orderNumber,
  };
}

/**
 * Resolve a customer-typed reference to an order INSIDE this tenant
 * (the caller is already in the tenant's RLS context): a bare number
 * (optionally "#"-prefixed) matches order_number; anything else is
 * tried as an exact FBR invoice number. Most recent match wins (see
 * the header note). Returns null when nothing matches — the caller
 * decides whether that is fatal (storefront: yes; link: no).
 */
export async function resolveOrderRef(
  client: PoolClient,
  ref: string,
): Promise<string | null> {
  const trimmed = ref.trim();
  const numeric = /^#?\s*(\d{1,9})$/.exec(trimmed);
  if (numeric) {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM orders WHERE order_number = $1
        ORDER BY created_at DESC LIMIT 1`,
      [Number(numeric[1])],
    );
    if (res.rows[0]) return res.rows[0].id;
  }
  const res = await client.query<{ id: string }>(
    `SELECT id FROM orders WHERE fbr_invoice_no = $1
      ORDER BY created_at DESC LIMIT 1`,
    [trimmed],
  );
  return res.rows[0]?.id ?? null;
}

/** Insert (or, per order, update) one feedback row. Returns true
 *  when a NEW row was created, false when an existing per-order row
 *  was updated — the caller notifies the restaurant only about
 *  genuinely new feedback, so a customer correcting their rating
 *  never spams the bell twice. (xmax = 0 marks a fresh insert
 *  through the upsert.) */
export async function submitFeedback(
  client: PoolClient,
  tenantId: string,
  source: FeedbackSource,
  input: FeedbackInput,
  orderId: string | null,
): Promise<boolean> {
  const res = await client.query<{ inserted: boolean }>(
    `INSERT INTO feedback
       (tenant_id, order_id, invoice_ref, name, phone, overall, food,
        service, staff, ambiance, recommend, remarks, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (order_id) WHERE order_id IS NOT NULL
     DO UPDATE SET invoice_ref = EXCLUDED.invoice_ref,
                   name = EXCLUDED.name,
                   phone = EXCLUDED.phone,
                   overall = EXCLUDED.overall,
                   food = EXCLUDED.food,
                   service = EXCLUDED.service,
                   staff = EXCLUDED.staff,
                   ambiance = EXCLUDED.ambiance,
                   recommend = EXCLUDED.recommend,
                   remarks = EXCLUDED.remarks,
                   source = EXCLUDED.source,
                   created_at = now()
     RETURNING (xmax = 0) AS inserted`,
    [
      tenantId,
      orderId,
      input.invoiceRef,
      input.name,
      input.phone,
      input.overall,
      input.food,
      input.service,
      input.staff,
      input.ambiance,
      input.recommend,
      input.remarks,
      source,
    ],
  );
  return res.rows[0]?.inserted ?? false;
}

// ---------------------------------------------------------------------------
// Admin reads — plain SQL aggregates over the feedback table; every
// figure on the Feedback page comes from these two queries, so the
// dashboard can never disagree with the list under it.
// ---------------------------------------------------------------------------

export type FeedbackPeriod = "today" | "week" | "month" | "all";

export function isFeedbackPeriod(v: unknown): v is FeedbackPeriod {
  return v === "today" || v === "week" || v === "month" || v === "all";
}

/** SQL fragment for the period, in Asia/Karachi calendar terms. The
 *  fragments are fixed strings chosen by enum — never user input. */
function periodClause(period: FeedbackPeriod, alias: string): string {
  const dayStart =
    "(((now() AT TIME ZONE 'Asia/Karachi')::date)::timestamp AT TIME ZONE 'Asia/Karachi')";
  switch (period) {
    case "today":
      return `${alias}.created_at >= ${dayStart}`;
    case "week":
      return `${alias}.created_at >= ${dayStart} - interval '6 days'`;
    case "month":
      return `${alias}.created_at >= (date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::timestamp AT TIME ZONE 'Asia/Karachi')`;
    case "all":
      return "TRUE";
  }
}

export interface FeedbackStats {
  total: number;
  overallAvg: number | null;
  distribution: [number, number, number, number, number]; // [5,4,3,2,1]
  foodAvg: number | null;
  serviceAvg: number | null;
  staffAvg: number | null;
  ambianceAvg: number | null;
  foodCount: number;
  serviceCount: number;
  staffCount: number;
  ambianceCount: number;
  recommendPct: number | null;
}

export interface FeedbackRow {
  id: string;
  created_at: string;
  name: string | null;
  phone: string | null;
  invoice_ref: string | null;
  order_id: string | null;
  order_number: number | null;
  overall: number;
  food: number | null;
  service: number | null;
  staff: number | null;
  ambiance: number | null;
  recommend: boolean | null;
  remarks: string | null;
  source: FeedbackSource;
}

const round1 = (v: unknown): number | null =>
  v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10;

export async function getFeedbackAdmin(
  client: PoolClient,
  period: FeedbackPeriod,
  search: string | null,
): Promise<{ stats: FeedbackStats; rows: FeedbackRow[] }> {
  const statsRes = await client.query(
    `SELECT count(*)::int AS total,
            avg(overall)::float8 AS overall_avg,
            count(*) FILTER (WHERE overall = 5)::int AS c5,
            count(*) FILTER (WHERE overall = 4)::int AS c4,
            count(*) FILTER (WHERE overall = 3)::int AS c3,
            count(*) FILTER (WHERE overall = 2)::int AS c2,
            count(*) FILTER (WHERE overall = 1)::int AS c1,
            avg(food)::float8 AS food_avg,
            avg(service)::float8 AS service_avg,
            avg(staff)::float8 AS staff_avg,
            avg(ambiance)::float8 AS ambiance_avg,
            count(food)::int AS food_n,
            count(service)::int AS service_n,
            count(staff)::int AS staff_n,
            count(ambiance)::int AS ambiance_n,
            count(*) FILTER (WHERE recommend IS TRUE)::int AS rec_yes,
            count(*) FILTER (WHERE recommend IS NOT NULL)::int AS rec_total
       FROM feedback f
      WHERE ${periodClause(period, "f")}`,
  );
  const s = statsRes.rows[0];
  const stats: FeedbackStats = {
    total: s.total,
    overallAvg: round1(s.overall_avg),
    distribution: [s.c5, s.c4, s.c3, s.c2, s.c1],
    foodAvg: round1(s.food_avg),
    serviceAvg: round1(s.service_avg),
    staffAvg: round1(s.staff_avg),
    ambianceAvg: round1(s.ambiance_avg),
    foodCount: s.food_n,
    serviceCount: s.service_n,
    staffCount: s.staff_n,
    ambianceCount: s.ambiance_n,
    recommendPct:
      s.rec_total > 0 ? Math.round((s.rec_yes / s.rec_total) * 100) : null,
  };

  const params: unknown[] = [];
  let searchClause = "";
  if (search) {
    params.push(`%${search}%`);
    searchClause = `AND (f.name ILIKE $1 OR f.phone ILIKE $1
                      OR f.invoice_ref ILIKE $1 OR f.remarks ILIKE $1)`;
  }
  const rowsRes = await client.query(
    `SELECT f.id, f.created_at::text AS created_at, f.name, f.phone,
            f.invoice_ref, f.order_id, o.order_number, f.overall,
            f.food, f.service, f.staff, f.ambiance, f.recommend,
            f.remarks, f.source
       FROM feedback f
       LEFT JOIN orders o ON o.id = f.order_id
      WHERE ${periodClause(period, "f")} ${searchClause}
      ORDER BY f.created_at DESC
      LIMIT 500`,
    params,
  );
  return { stats, rows: rowsRes.rows as FeedbackRow[] };
}
