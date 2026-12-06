// Full Reports (Phase 8, module M11) — the operational reports that sit
// on top of Phase 4's core set. SAME definitions as lib/reports.ts (that
// file is canonical — see its header): gross = stored engine totals of
// status='paid' orders only; refunded orders live in the refunds figures;
// voided / open / held / rejected orders are in NO sales figure; the
// trading day is the Asia/Karachi calendar-date formula; names come
// tenants' own snapshots. These functions only ever READ the rows the
// till wrote — nothing is recomputed from menu prices, so a Phase 8
// report can never disagree with a Phase 4 report over the same scope:
// the test suite proves the identities (hourly Σ == daily gross,
// category Σ == items-sold total, discount Σ == orders discount sum,
// tax Σ == orders tax sum).
import type { PoolClient } from "pg";
import {
  orderWhere,
  tradingDayOf,
  type ReportFilters,
} from "@/lib/reports";
import { TRADING_DAY_SQL } from "@/lib/orders-board";

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
const num = (v: unknown): number | null =>
  v === null || v === undefined ? null : Number(v);
const share = (part: number, total: number): number =>
  total > 0 ? Math.round((part * 10000) / total) / 100 : 0;

// ---------------------------------------------------------------------------
// 1. Hourly Sales — paid orders + gross per wall-clock hour (Asia/Karachi)
//    of each calendar day, in natural sequence (00:00 first, 23:00
//    last), with the day's peak hour marked. Buckets are derived from
//    created_at with the same expression the trading-day stamp uses, so
//    an order can never land in an hour outside its own trading day.
// ---------------------------------------------------------------------------

export interface HourlySalesReport {
  days: {
    trading_day: string;
    hours: { hour: number; orders: number; gross_paisa: number; is_peak: boolean }[];
    totals: { orders: number; gross_paisa: number };
  }[];
  totals: { orders: number; gross_paisa: number };
}

const HOUR_SEQUENCE = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
  21, 22, 23,
];

export async function hourlySales(
  client: PoolClient,
  f: ReportFilters,
): Promise<HourlySalesReport> {
  const { clause, values } = orderWhere(f);
  const day = tradingDayOf("o.created_at");
  const rows = await client.query(
    `SELECT ${day}::text AS trading_day,
            EXTRACT(HOUR FROM o.created_at AT TIME ZONE 'Asia/Karachi')::int AS hr,
            count(*)::int AS orders,
            sum(o.grand_total_paisa)::int AS gross
       FROM orders o
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY 1, 2
      ORDER BY 1, 2`,
    values,
  );
  const byDay = new Map<string, Map<number, { orders: number; gross: number }>>();
  for (const r of rows.rows) {
    const m = byDay.get(r.trading_day) ?? new Map();
    m.set(int(r.hr), { orders: int(r.orders), gross: int(r.gross) });
    byDay.set(r.trading_day, m);
  }
  let totalOrders = 0;
  let totalGross = 0;
  const days = [...byDay.entries()].map(([trading_day, m]) => {
    const dayTotals = [...m.values()].reduce(
      (a, b) => ({ orders: a.orders + b.orders, gross: a.gross + b.gross }),
      { orders: 0, gross: 0 },
    );
    totalOrders += dayTotals.orders;
    totalGross += dayTotals.gross;
    const peakGross = Math.max(0, ...[...m.values()].map((v) => v.gross));
    let peakMarked = false;
    const hours = HOUR_SEQUENCE.map((hour) => {
      const v = m.get(hour) ?? { orders: 0, gross: 0 };
      const is_peak = !peakMarked && dayTotals.gross > 0 && v.gross === peakGross && v.gross > 0;
      if (is_peak) peakMarked = true;
      return { hour, orders: v.orders, gross_paisa: v.gross, is_peak };
    });
    return {
      trading_day,
      hours,
      totals: { orders: dayTotals.orders, gross_paisa: dayTotals.gross },
    };
  });
  return { days, totals: { orders: totalOrders, gross_paisa: totalGross } };
}

// ---------------------------------------------------------------------------
// 2. Category Sales — per category INCLUDING sub-category rollup: a sale
//    in "Burgers" counts in "Burgers" AND in its parent "Food". Root
//    categories + Deals + Uncategorized partition the items-sold total
//    exactly (the identity the tests assert). Attribution is the item's
//    CURRENT category — the same join Items Sold uses — so the two
//    reports always agree line for line.
// ---------------------------------------------------------------------------

export interface CategorySalesReport {
  categories: {
    category_id: string;
    category: string;
    parent_id: string | null;
    parent_name: string | null;
    depth: number;
    own_qty: number;
    own_gross_paisa: number;
    qty: number;
    gross_paisa: number;
    share_percent: number;
  }[];
  deals: { qty: number; gross_paisa: number; share_percent: number };
  uncategorized: { qty: number; gross_paisa: number; share_percent: number };
  total_qty: number;
  total_gross_paisa: number;
}

export async function categorySales(
  client: PoolClient,
  f: ReportFilters,
): Promise<CategorySalesReport> {
  const { clause, values } = orderWhere(f);
  const lines = await client.query(
    `SELECT CASE WHEN oi.deal_id IS NOT NULL THEN 'deal'
                 WHEN mi.category_id IS NULL THEN 'uncat'
                 ELSE 'cat' END AS kind,
            mi.category_id,
            sum(oi.qty)::int AS qty,
            sum(oi.unit_price_paisa * oi.qty)::int AS gross
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       LEFT JOIN menu_items mi ON mi.id = oi.item_id
      WHERE o.status = 'paid' AND oi.is_voided = false AND ${clause}
      GROUP BY 1, 2`,
    values,
  );
  const cats = await client.query<{
    id: string; name: string; parent_id: string | null;
  }>("SELECT id, name, parent_id FROM menu_categories");
  const byId = new Map(cats.rows.map((c) => [c.id, c]));
  const own = new Map<string, { qty: number; gross: number }>();
  let deals = { qty: 0, gross: 0 };
  let uncat = { qty: 0, gross: 0 };
  let totalQty = 0;
  let totalGross = 0;
  for (const r of lines.rows) {
    const qty = int(r.qty);
    const gross = int(r.gross);
    totalQty += qty;
    totalGross += gross;
    if (r.kind === "deal") {
      deals = { qty: deals.qty + qty, gross: deals.gross + gross };
    } else if (r.kind === "uncat" || !r.category_id || !byId.has(r.category_id)) {
      uncat = { qty: uncat.qty + qty, gross: uncat.gross + gross };
    } else {
      const cur = own.get(r.category_id) ?? { qty: 0, gross: 0 };
      own.set(r.category_id, { qty: cur.qty + qty, gross: cur.gross + gross });
    }
  }
  // Rollup: every category's own figures flow up its ancestor chain.
  const roll = new Map<string, { qty: number; gross: number }>();
  const addTo = (id: string, qty: number, gross: number) => {
    const cur = roll.get(id) ?? { qty: 0, gross: 0 };
    roll.set(id, { qty: cur.qty + qty, gross: cur.gross + gross });
  };
  for (const [id, v] of own) {
    let cur: string | null = id;
    const seen = new Set<string>();
    while (cur && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      addTo(cur, v.qty, v.gross);
      cur = byId.get(cur)!.parent_id;
    }
  }
  const depthOf = (id: string): number => {
    let d = 0;
    let cur = byId.get(id)?.parent_id ?? null;
    const seen = new Set<string>();
    while (cur && byId.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      d++;
      cur = byId.get(cur)!.parent_id;
    }
    return d;
  };
  // Flatten the tree: roots first (biggest first), children under their
  // parent, so the rollup reads as an indented tree on screen.
  const childrenOf = new Map<string | null, string[]>();
  for (const c of cats.rows) {
    if (!roll.has(c.id)) continue;
    const parent = c.parent_id && byId.has(c.parent_id) && roll.has(c.parent_id)
      ? c.parent_id
      : null;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), c.id]);
  }
  const flat: CategorySalesReport["categories"] = [];
  const visit = (parent: string | null) => {
    const kids = (childrenOf.get(parent) ?? [])
      .slice()
      .sort((a, b) => (roll.get(b)!.gross - roll.get(a)!.gross) || byId.get(a)!.name.localeCompare(byId.get(b)!.name));
    for (const id of kids) {
      const c = byId.get(id)!;
      const o = own.get(id) ?? { qty: 0, gross: 0 };
      const r = roll.get(id)!;
      flat.push({
        category_id: id,
        category: c.name,
        parent_id: c.parent_id,
        parent_name: c.parent_id ? (byId.get(c.parent_id)?.name ?? null) : null,
        depth: depthOf(id),
        own_qty: o.qty,
        own_gross_paisa: o.gross,
        qty: r.qty,
        gross_paisa: r.gross,
        share_percent: share(r.gross, totalGross),
      });
      visit(id);
    }
  };
  visit(null);
  return {
    categories: flat,
    deals: { qty: deals.qty, gross_paisa: deals.gross, share_percent: share(deals.gross, totalGross) },
    uncategorized: { qty: uncat.qty, gross_paisa: uncat.gross, share_percent: share(uncat.gross, totalGross) },
    total_qty: totalQty,
    total_gross_paisa: totalGross,
  };
}

// ---------------------------------------------------------------------------
// 3. Discount Report — where the discount money went, per rule and for
//    manual discounts. The stored discount_total_paisa mixes LINE
//    discounts with the ORDER-level discount; the report separates them
//    honestly: rule/manual rows carry the order-level part (stored total
//    minus the order's line discounts), and a "Line discounts" row
//    carries the rest — so the rows sum EXACTLY to the discount figure
//    of Daily Sales over the same scope. Approval-gated discounts show
//    the approver(s) by name: a discount somebody approved is never an
//    anonymous number (Guarantee #6).
// ---------------------------------------------------------------------------

export interface DiscountReport {
  rows: {
    kind: "rule" | "manual" | "line" | "coupon" | "loyalty" | "campaign";
    rule_id: string | null;
    coupon_id: string | null;
    name: string;
    orders: number;
    subtotal_paisa: number;
    discount_paisa: number;
    percent_of_subtotal: number;
    approved_orders: number;
    approvers: { user_id: string; name: string | null; orders: number; discount_paisa: number }[];
  }[];
  /** Phase 10 (M15): the coupon breakdown behind the 'coupon' rows —
   *  one entry per coupon, from coupon_redemptions on PAID orders in
   *  scope. Its discount sum equals the coupon rows' sum exactly: the
   *  redemption row stores the order-level discount it produced. */
  coupons: {
    coupon_id: string;
    code: string;
    redemptions: number;
    discount_paisa: number;
  }[];
  totals: {
    orders: number;
    subtotal_paisa: number;
    discount_paisa: number;
    percent_of_subtotal: number;
  };
}

export async function discountReport(
  client: PoolClient,
  f: ReportFilters,
): Promise<DiscountReport> {
  const { clause, values } = orderWhere(f);
  const scoped = `
    SELECT o.*,
           COALESCE((SELECT sum(oi.line_discount_paisa)
                       FROM order_items oi
                      WHERE oi.order_id = o.id AND oi.is_voided = false), 0)::int AS line_disc
      FROM orders o
     WHERE o.status = 'paid' AND ${clause}`;
  const buckets = await client.query(
    `WITH scoped AS (${scoped})
     SELECT CASE WHEN discount_source = 'coupon' THEN 'coupon'
                 WHEN discount_source = 'loyalty' THEN 'loyalty'
                 WHEN discount_source = 'campaign' THEN 'campaign'
                 WHEN discount_rule_id IS NOT NULL THEN 'rule'
                 WHEN discount_total_paisa - line_disc > 0 THEN 'manual'
                 ELSE 'none' END AS kind,
            discount_rule_id,
            coupon_id,
            discount_name,
            count(*)::int AS orders,
            sum(subtotal_paisa)::int AS subtotal,
            sum(discount_total_paisa - line_disc)::int AS order_discount,
            count(*) FILTER (WHERE discount_approved_by IS NOT NULL)::int AS approved_orders
       FROM scoped
      GROUP BY 1, 2, 3, 4`,
    values,
  );
  const approverRows = await client.query(
    `WITH scoped AS (${scoped})
     SELECT CASE WHEN s.discount_rule_id IS NOT NULL THEN 'rule' ELSE 'manual' END AS kind,
            s.discount_rule_id,
            s.discount_approved_by AS user_id,
            u.full_name AS name,
            count(*)::int AS orders,
            sum(s.discount_total_paisa - s.line_disc)::int AS discount
       FROM scoped s
       LEFT JOIN users u ON u.id = s.discount_approved_by
      WHERE s.discount_approved_by IS NOT NULL
      GROUP BY 1, 2, 3, 4`,
    values,
  );
  // Phase 10: the coupons section — redemptions behind the coupon
  // rows, one entry per coupon. Same paid-only scope as everything
  // else here; reversed redemptions (voided/refunded orders) are out.
  const couponRows = await client.query(
    `SELECT c.id AS coupon_id, c.code,
            count(*)::int AS redemptions,
            sum(cr.discount_paisa)::int AS discount_paisa
       FROM coupon_redemptions cr
       JOIN coupons c ON c.id = cr.coupon_id
       JOIN orders o ON o.id = cr.order_id
      WHERE o.status = 'paid' AND cr.reversed_at IS NULL AND ${clause}
      GROUP BY 1, 2
      ORDER BY 4 DESC`,
    values,
  );
  const approversByKey = new Map<string, DiscountReport["rows"][number]["approvers"]>();
  for (const r of approverRows.rows) {
    const key = `${r.kind}|${r.discount_rule_id ?? ""}`;
    approversByKey.set(key, [
      ...(approversByKey.get(key) ?? []),
      { user_id: r.user_id, name: r.name ?? null, orders: int(r.orders), discount_paisa: int(r.discount) },
    ]);
  }
  const lineAgg = await client.query(
    `WITH scoped AS (${scoped})
     SELECT count(*) FILTER (WHERE line_disc > 0)::int AS orders,
            COALESCE(sum(subtotal_paisa) FILTER (WHERE line_disc > 0), 0)::int AS subtotal,
            COALESCE(sum(line_disc), 0)::int AS line_discount
       FROM scoped`,
    values,
  );
  const totalsRes = await client.query(
    `WITH scoped AS (${scoped})
     SELECT count(*) FILTER (WHERE discount_total_paisa > 0)::int AS orders,
            COALESCE(sum(subtotal_paisa) FILTER (WHERE discount_total_paisa > 0), 0)::int AS subtotal,
            COALESCE(sum(discount_total_paisa), 0)::int AS discount
       FROM scoped`,
    values,
  );

  const rows: DiscountReport["rows"] = [];
  for (const r of buckets.rows) {
    if (r.kind === "none") continue; // no order-level discount; line part handled below
    const key = `${r.kind}|${r.discount_rule_id ?? ""}`;
    const discount = int(r.order_discount);
    const subtotal = int(r.subtotal);
    rows.push({
      kind: r.kind,
      rule_id: r.discount_rule_id ?? null,
      coupon_id: r.coupon_id ?? null,
      name: r.discount_name ?? (r.kind === "rule" ? "Discount rule" : "Manual discount"),
      orders: int(r.orders),
      subtotal_paisa: subtotal,
      discount_paisa: discount,
      percent_of_subtotal: subtotal > 0 ? Math.round((discount * 10000) / subtotal) / 100 : 0,
      approved_orders: int(r.approved_orders),
      approvers: approversByKey.get(key) ?? [],
    });
  }
  const la = lineAgg.rows[0];
  if (la && int(la.line_discount) > 0) {
    const discount = int(la.line_discount);
    const subtotal = int(la.subtotal);
    rows.push({
      kind: "line",
      rule_id: null,
      coupon_id: null,
      name: "Line discounts",
      orders: int(la.orders),
      subtotal_paisa: subtotal,
      discount_paisa: discount,
      percent_of_subtotal: subtotal > 0 ? Math.round((discount * 10000) / subtotal) / 100 : 0,
      approved_orders: 0,
      approvers: [],
    });
  }
  rows.sort((a, b) => b.discount_paisa - a.discount_paisa);
  const t = totalsRes.rows[0];
  const tSubtotal = int(t?.subtotal);
  const tDiscount = int(t?.discount);
  return {
    rows,
    coupons: couponRows.rows.map((r) => ({
      coupon_id: r.coupon_id,
      code: r.code,
      redemptions: int(r.redemptions),
      discount_paisa: int(r.discount_paisa),
    })),
    totals: {
      orders: int(t?.orders),
      subtotal_paisa: tSubtotal,
      discount_paisa: tDiscount,
      percent_of_subtotal:
        tSubtotal > 0 ? Math.round((tDiscount * 10000) / tSubtotal) / 100 : 0,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Tax Collected — the FBR-relevant figure: per tax rate, the taxable
//    base and the tax actually collected, read from the orders'
//    tax_breakdown snapshots (never re-derived from menu rates). The
//    total equals Σ tax_total_paisa of paid orders in scope, exactly.
//    Labelling follows the Z-report rule: the tenant's default profile
//    name for its rate, else a unique same-rate profile's name.
// ---------------------------------------------------------------------------

export interface TaxCollectedReport {
  groups: {
    rate_percent: number;
    name: string | null;
    label: string;
    taxable_paisa: number;
    tax_paisa: number;
  }[];
  total_taxable_paisa: number;
  total_tax_paisa: number;
}

export async function taxCollected(
  client: PoolClient,
  f: ReportFilters,
): Promise<TaxCollectedReport> {
  const { clause, values } = orderWhere(f);
  const rows = await client.query(
    `SELECT (e->>'rate_percent')::numeric AS rate,
            sum((e->>'taxable_paisa')::int)::int AS taxable,
            sum((e->>'tax_paisa')::int)::int AS tax
       FROM orders o, jsonb_array_elements(o.tax_breakdown) e
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY (e->>'rate_percent')::numeric ORDER BY 1`,
    values,
  );
  const profiles = await client.query<{
    name: string; rate_percent: string; is_default: boolean;
  }>("SELECT name, rate_percent::text AS rate_percent, is_default FROM tax_profiles");
  const namesByRate = new Map<string, string[]>();
  let defaultName: string | null = null;
  let defaultRate: number | null = null;
  for (const p of profiles.rows) {
    const key = String(Number(p.rate_percent));
    namesByRate.set(key, [...(namesByRate.get(key) ?? []), p.name]);
    if (p.is_default) {
      defaultName = p.name;
      defaultRate = Number(p.rate_percent);
    }
  }
  const groups = rows.rows.map((r) => {
    const rate = Number(r.rate);
    const names = namesByRate.get(String(rate)) ?? [];
    const name =
      defaultRate === rate && defaultName
        ? defaultName
        : names.length === 1
          ? names[0]
          : null;
    return {
      rate_percent: rate,
      name,
      label: name ? `${name} (${rate}%)` : `Tax @ ${rate}%`,
      taxable_paisa: int(r.taxable),
      tax_paisa: int(r.tax),
    };
  });
  return {
    groups,
    total_taxable_paisa: groups.reduce((a, g) => a + g.taxable_paisa, 0),
    total_tax_paisa: groups.reduce((a, g) => a + g.tax_paisa, 0),
  };
}

// ---------------------------------------------------------------------------
// 5. Voids & Refunds Audit — every void and refund in scope, one row
//    each, from order_voids: which order, how much, why (reason record
//    and/or free text), who did it, who approved it, when. The audit
//    clock is the VOID's own trading day; branch/cashier filters follow
//    the order's branch and the void's actor. Newest first, capped at
//    500 rows (the totals always cover the full scope).
// ---------------------------------------------------------------------------

export interface VoidsAuditReport {
  rows: {
    id: string;
    kind: "void" | "refund";
    order_id: string;
    order_number: number;
    branch_id: string;
    branch_name: string | null;
    order_status: string;
    amount_paisa: number;
    reason_name: string | null;
    reason_text: string | null;
    cashier_id: string;
    cashier_name: string | null;
    approver_id: string | null;
    approver_name: string | null;
    created_at: string;
  }[];
  totals: { voids: number; voids_paisa: number; refunds: number; refunds_paisa: number };
  truncated: boolean;
}

export async function voidsAudit(
  client: PoolClient,
  f: ReportFilters,
): Promise<VoidsAuditReport> {
  const where: string[] = [];
  const values: unknown[] = [];
  const day = tradingDayOf("v.created_at");
  if (f.from) {
    values.push(f.from);
    where.push(`${day} >= $${values.length}::date`);
  }
  if (f.to) {
    values.push(f.to);
    where.push(`${day} <= $${values.length}::date`);
  }
  if (!f.from && !f.to) where.push(`${day} = (${TRADING_DAY_SQL})`);
  if (f.branchId) {
    values.push(f.branchId);
    where.push(`o.branch_id = $${values.length}`);
  }
  if (f.cashierId) {
    values.push(f.cashierId);
    where.push(`v.created_by = $${values.length}`);
  }
  const clause = where.join(" AND ");
  const rows = await client.query(
    `SELECT v.id, v.kind, v.order_id, o.order_number, o.branch_id,
            b.name AS branch_name, o.status AS order_status,
            v.amount_paisa, dr.name AS reason_name, v.reason_text,
            v.created_by AS cashier_id, cu.full_name AS cashier_name,
            v.approved_by AS approver_id, au.full_name AS approver_name,
            v.created_at
       FROM order_voids v
       JOIN orders o ON o.id = v.order_id
       LEFT JOIN branches b ON b.id = o.branch_id
       LEFT JOIN discount_reasons dr ON dr.id = v.reason_id
       LEFT JOIN users cu ON cu.id = v.created_by
       LEFT JOIN users au ON au.id = v.approved_by
      WHERE ${clause}
      ORDER BY v.created_at DESC
      LIMIT 501`,
    values,
  );
  const totalsRes = await client.query(
    `SELECT count(*) FILTER (WHERE v.kind = 'void')::int AS voids,
            COALESCE(sum(v.amount_paisa) FILTER (WHERE v.kind = 'void'), 0)::int AS voids_paisa,
            count(*) FILTER (WHERE v.kind = 'refund')::int AS refunds,
            COALESCE(sum(v.amount_paisa) FILTER (WHERE v.kind = 'refund'), 0)::int AS refunds_paisa
       FROM order_voids v JOIN orders o ON o.id = v.order_id
      WHERE ${clause}`,
    values,
  );
  const t = totalsRes.rows[0];
  const truncated = rows.rows.length > 500;
  return {
    rows: rows.rows.slice(0, 500).map((r) => ({
      id: r.id,
      kind: r.kind,
      order_id: r.order_id,
      order_number: int(r.order_number),
      branch_id: r.branch_id,
      branch_name: r.branch_name ?? null,
      order_status: r.order_status,
      amount_paisa: int(r.amount_paisa),
      reason_name: r.reason_name ?? null,
      reason_text: r.reason_text ?? null,
      cashier_id: r.cashier_id,
      cashier_name: r.cashier_name ?? null,
      approver_id: r.approver_id ?? null,
      approver_name: r.approver_name ?? null,
      created_at: r.created_at,
    })),
    totals: {
      voids: int(t?.voids),
      voids_paisa: int(t?.voids_paisa),
      refunds: int(t?.refunds),
      refunds_paisa: int(t?.refunds_paisa),
    },
    truncated,
  };
}

// ---------------------------------------------------------------------------
// 6. Kitchen Performance — per station: ticket volume, average time to
//    ACKNOWLEDGE and average time to READY (from the tickets' own
//    timestamps), and how many tickets are stale RIGHT NOW (still
//    outstanding past the tenant's kds_stale_minutes — the same
//    definition the KDS board flags with). Averages are over the tickets
//    that reached the milestone; a station nobody acknowledged shows
//    null, not a flattering zero. The cashier filter does not apply to
//    kitchen work and is ignored here.
// ---------------------------------------------------------------------------

export interface KitchenPerformanceReport {
  stations: {
    station_id: string;
    station_name: string;
    branch_id: string;
    branch_name: string | null;
    tickets: number;
    acknowledged: number;
    ready: number;
    cancelled: number;
    avg_ack_seconds: number | null;
    avg_ready_seconds: number | null;
    stale: number;
  }[];
  totals: {
    tickets: number;
    avg_ack_seconds: number | null;
    avg_ready_seconds: number | null;
    stale: number;
  };
  stale_minutes: number;
}

export async function kitchenPerformance(
  client: PoolClient,
  f: ReportFilters,
): Promise<KitchenPerformanceReport> {
  const settings = await client.query<{ kds_stale_minutes: number }>(
    "SELECT kds_stale_minutes FROM tenant_settings",
  );
  const staleMinutes = settings.rows[0]?.kds_stale_minutes ?? 10;

  const where: string[] = [];
  const values: unknown[] = [staleMinutes];
  const day = tradingDayOf("t.created_at");
  if (f.from) {
    values.push(f.from);
    where.push(`${day} >= $${values.length}::date`);
  }
  if (f.to) {
    values.push(f.to);
    where.push(`${day} <= $${values.length}::date`);
  }
  if (!f.from && !f.to) where.push(`${day} = (${TRADING_DAY_SQL})`);
  if (f.branchId) {
    values.push(f.branchId);
    where.push(`t.branch_id = $${values.length}`);
  }
  const clause = where.join(" AND ");
  const staleExpr = `t.status IN ('new', 'acknowledged', 'preparing')
     AND t.created_at < now() - make_interval(mins => $1)`;
  const rows = await client.query(
    `SELECT t.station_id, s.name AS station_name, t.branch_id,
            b.name AS branch_name,
            count(*)::int AS tickets,
            count(*) FILTER (WHERE t.acknowledged_at IS NOT NULL)::int AS acknowledged,
            count(*) FILTER (WHERE t.ready_at IS NOT NULL)::int AS ready,
            count(*) FILTER (WHERE t.status = 'cancelled')::int AS cancelled,
            round(avg(EXTRACT(EPOCH FROM (t.acknowledged_at - t.created_at)))::numeric, 1) AS avg_ack,
            round(avg(EXTRACT(EPOCH FROM (t.ready_at - t.created_at)))::numeric, 1) AS avg_ready,
            count(*) FILTER (WHERE ${staleExpr})::int AS stale
       FROM kot_tickets t
       JOIN kitchen_stations s ON s.id = t.station_id
       LEFT JOIN branches b ON b.id = t.branch_id
      WHERE ${clause}
      GROUP BY 1, 2, 3, 4
      ORDER BY 5 DESC, 2`,
    values,
  );
  const totalsRes = await client.query(
    `SELECT count(*)::int AS tickets,
            round(avg(EXTRACT(EPOCH FROM (t.acknowledged_at - t.created_at)))::numeric, 1) AS avg_ack,
            round(avg(EXTRACT(EPOCH FROM (t.ready_at - t.created_at)))::numeric, 1) AS avg_ready,
            count(*) FILTER (WHERE ${staleExpr})::int AS stale
       FROM kot_tickets t
      WHERE ${clause}`,
    values,
  );
  const t = totalsRes.rows[0];
  return {
    stations: rows.rows.map((r) => ({
      station_id: r.station_id,
      station_name: r.station_name,
      branch_id: r.branch_id,
      branch_name: r.branch_name ?? null,
      tickets: int(r.tickets),
      acknowledged: int(r.acknowledged),
      ready: int(r.ready),
      cancelled: int(r.cancelled),
      avg_ack_seconds: num(r.avg_ack),
      avg_ready_seconds: num(r.avg_ready),
      stale: int(r.stale),
    })),
    totals: {
      tickets: int(t?.tickets),
      avg_ack_seconds: num(t?.avg_ack),
      avg_ready_seconds: num(t?.avg_ready),
      stale: int(t?.stale),
    },
    stale_minutes: staleMinutes,
  };
}

// ---------------------------------------------------------------------------
// 7. Customer Report — who actually comes back. Top customers by spend
//    (paid totals) with their order counts, plus the period's shape:
//    how many distinct customers ordered, how many were NEW (first-ever
//    order inside the period) vs RETURNING, and how many were REPEAT
//    customers (2+ orders inside the period). An "order" here is any
//    order that was really placed — voided and rejected orders do not
//    make somebody a customer (same rule as CUSTOMER_COLUMNS, which now
//    also excludes 'rejected').
// ---------------------------------------------------------------------------

export interface CustomerReport {
  top: {
    customer_id: string;
    name: string;
    phone: string;
    orders: number;
    total_spent_paisa: number;
    first_order_at: string;
    last_order_at: string;
  }[];
  summary: {
    customers_in_period: number;
    new_customers: number;
    returning_customers: number;
    repeat_customers: number;
    orders_with_customer: number;
    walk_in_orders: number;
  };
}

export async function customerReport(
  client: PoolClient,
  f: ReportFilters,
  limit = 20,
): Promise<CustomerReport> {
  const { clause, values } = orderWhere(f);
  const top = await client.query(
    `SELECT o.customer_id, c.name, c.phone,
            count(*)::int AS orders,
            COALESCE(sum(o.grand_total_paisa) FILTER (WHERE o.status = 'paid'), 0)::int AS spent,
            min(o.created_at) AS first_at,
            max(o.created_at) AS last_at
       FROM orders o
       JOIN customers c ON c.id = o.customer_id
      WHERE o.customer_id IS NOT NULL
        AND o.status NOT IN ('voided', 'rejected')
        AND ${clause}
      GROUP BY 1, 2, 3
      ORDER BY 5 DESC, 4 DESC, 2
      LIMIT $${values.length + 1}`,
    [...values, limit],
  );
  const day = tradingDayOf("o.created_at");
  const summaryRes = await client.query(
    `WITH scoped AS (
       SELECT o.customer_id
         FROM orders o
        WHERE o.customer_id IS NOT NULL
          AND o.status NOT IN ('voided', 'rejected')
          AND ${clause}
     ),
     per AS (
       SELECT customer_id, count(*)::int AS n FROM scoped GROUP BY 1
     ),
     firsts AS (
       SELECT o.customer_id, min(${day}) AS first_day
         FROM orders o
        WHERE o.customer_id IS NOT NULL
          AND o.status NOT IN ('voided', 'rejected')
        GROUP BY 1
     )
     SELECT (SELECT count(*) FROM per)::int AS customers_in_period,
            (SELECT count(*) FROM per p JOIN firsts fi ON fi.customer_id = p.customer_id
              WHERE fi.first_day >= COALESCE($${values.length + 1}::date, (${TRADING_DAY_SQL})))::int AS new_customers,
            (SELECT count(*) FROM per WHERE n >= 2)::int AS repeat_customers,
            (SELECT count(*) FROM scoped)::int AS orders_with_customer,
            (SELECT count(*) FROM orders o
              WHERE o.customer_id IS NULL
                AND o.status NOT IN ('voided', 'rejected')
                AND ${clause})::int AS walk_in_orders`,
    [...values, f.from],
  );
  const s = summaryRes.rows[0];
  const inPeriod = int(s?.customers_in_period);
  const newCustomers = int(s?.new_customers);
  return {
    top: top.rows.map((r) => ({
      customer_id: r.customer_id,
      name: r.name,
      phone: r.phone,
      orders: int(r.orders),
      total_spent_paisa: int(r.spent),
      first_order_at: r.first_at,
      last_order_at: r.last_at,
    })),
    summary: {
      customers_in_period: inPeriod,
      new_customers: newCustomers,
      returning_customers: inPeriod - newCustomers,
      repeat_customers: int(s?.repeat_customers),
      orders_with_customer: int(s?.orders_with_customer),
      walk_in_orders: int(s?.walk_in_orders),
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Theft Radar — per-staff risk view over the SAME canonical rows every
//    other report reads, so it can never disagree with them:
//      sales/discounts — orders (status='paid', created_by = the seller),
//        the Phase 4 definition; discount % is of that seller's gross.
//      voids/refunds   — order_voids (created_by = the person who
//        performed the void/refund; approved_by is the PIN approver and
//        rides along on the events for context).
//      sessions        — till_sessions CLOSED in the period (scoped by
//        closed_at's trading day), opened_by = the cashier whose drawer
//        it was; variance_paisa is the figure stored at close.
//    Flags are pure comparisons of those figures against the tenant's
//    stored limits (tenant_settings radar_* columns, schema 020) — every
//    flag carries the actual number and the limit, so there is no score
//    to explain away. Breach rules: discount % and void count and
//    session variance breach when they EXCEED the limit; a single
//    void/refund/discount is a "large single event" AT or ABOVE its
//    limit (the events list below uses the same at-or-above rule).
//    NOT tracked — because the system records no such event anywhere:
//    drawer opened without a sale (the drawer IS the till session; no
//    standalone drawer-open event exists) and per-line voids by actor
//    (order_items.is_voided carries no actor or timestamp).
// ---------------------------------------------------------------------------

export interface TheftRadarThresholds {
  discount_percent: number;
  void_count: number;
  single_amount_paisa: number;
  session_variance_paisa: number;
}

export const RADAR_DEFAULT_THRESHOLDS: TheftRadarThresholds = {
  discount_percent: 15,
  void_count: 3,
  single_amount_paisa: 50000,
  session_variance_paisa: 10000,
};

export async function theftRadarThresholds(
  client: PoolClient,
  tenantId: string,
): Promise<TheftRadarThresholds> {
  const res = await client.query(
    `SELECT radar_discount_percent, radar_void_count,
            radar_single_amount_paisa, radar_session_variance_paisa
       FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  const r = res.rows[0];
  if (!r) return { ...RADAR_DEFAULT_THRESHOLDS };
  return {
    discount_percent: int(r.radar_discount_percent),
    void_count: int(r.radar_void_count),
    single_amount_paisa: int(r.radar_single_amount_paisa),
    session_variance_paisa: int(r.radar_session_variance_paisa),
  };
}

export type RadarFlagRule =
  | "discount_percent"
  | "voids_count"
  | "single_amount"
  | "session_variance";

export interface RadarFlag {
  rule: RadarFlagRule;
  label: string;
  value: number;
  limit: number;
}

export interface TheftRadarReport {
  thresholds: TheftRadarThresholds;
  staff: {
    user_id: string;
    name: string | null;
    bills: number;
    gross_paisa: number;
    discounts_count: number;
    discounts_paisa: number;
    discount_percent: number | null;
    voids_count: number;
    voids_paisa: number;
    refunds_count: number;
    refunds_paisa: number;
    largest_single_paisa: number;
    sessions_closed: number;
    variance_total_paisa: number;
    largest_variance_paisa: number;
    flags: RadarFlag[];
  }[];
  events: {
    id: string;
    kind: "void" | "refund" | "discount" | "session_variance";
    at: string;
    staff_id: string;
    staff_name: string | null;
    order_id: string | null;
    order_number: number | null;
    amount_paisa: number;
    detail: string | null;
    breached: RadarFlagRule[];
  }[];
  attention_count: number;
  truncated: boolean;
}

const fmtRs = (paisa: number): string =>
  `Rs ${(paisa / 100).toLocaleString("en-US", { maximumFractionDigits: paisa % 100 === 0 ? 0 : 2 })}`;

export async function theftRadar(
  client: PoolClient,
  tenantId: string,
  f: ReportFilters,
): Promise<TheftRadarReport> {
  const thresholds = await theftRadarThresholds(client, tenantId);

  // --- sales + discounts per seller (orders.created_by, paid only) ----
  const { clause, values } = orderWhere(f);
  const sales = await client.query(
    `SELECT o.created_by AS user_id, u.full_name AS name,
            count(*)::int AS bills,
            COALESCE(sum(o.grand_total_paisa), 0)::int AS gross,
            count(*) FILTER (WHERE o.discount_total_paisa > 0)::int AS discounts_count,
            COALESCE(sum(o.discount_total_paisa), 0)::int AS discounts_paisa
       FROM orders o JOIN users u ON u.id = o.created_by
      WHERE o.status = 'paid' AND ${clause}
      GROUP BY 1, 2`,
    values,
  );

  // --- voids + refunds per performer (order_voids.created_by) ---------
  const vWhere: string[] = [];
  const vValues: unknown[] = [];
  const vDay = tradingDayOf("v.created_at");
  if (f.from) {
    vValues.push(f.from);
    vWhere.push(`${vDay} >= $${vValues.length}::date`);
  }
  if (f.to) {
    vValues.push(f.to);
    vWhere.push(`${vDay} <= $${vValues.length}::date`);
  }
  if (!f.from && !f.to) vWhere.push(`${vDay} = (${TRADING_DAY_SQL})`);
  if (f.branchId) {
    vValues.push(f.branchId);
    vWhere.push(`o.branch_id = $${vValues.length}`);
  }
  if (f.cashierId) {
    vValues.push(f.cashierId);
    vWhere.push(`v.created_by = $${vValues.length}`);
  }
  const vClause = vWhere.join(" AND ");
  const voids = await client.query(
    `SELECT v.created_by AS user_id, u.full_name AS name,
            count(*) FILTER (WHERE v.kind = 'void')::int AS voids_count,
            COALESCE(sum(v.amount_paisa) FILTER (WHERE v.kind = 'void'), 0)::int AS voids_paisa,
            count(*) FILTER (WHERE v.kind = 'refund')::int AS refunds_count,
            COALESCE(sum(v.amount_paisa) FILTER (WHERE v.kind = 'refund'), 0)::int AS refunds_paisa,
            COALESCE(max(v.amount_paisa), 0)::int AS largest_single
       FROM order_voids v
       JOIN orders o ON o.id = v.order_id
       JOIN users u ON u.id = v.created_by
      WHERE ${vClause}
      GROUP BY 1, 2`,
    vValues,
  );

  // --- closed sessions per cashier (scoped by closed_at's day) --------
  const sWhere: string[] = ["s.status = 'closed'"];
  const sValues: unknown[] = [];
  const sDay = tradingDayOf("s.closed_at");
  if (f.from) {
    sValues.push(f.from);
    sWhere.push(`${sDay} >= $${sValues.length}::date`);
  }
  if (f.to) {
    sValues.push(f.to);
    sWhere.push(`${sDay} <= $${sValues.length}::date`);
  }
  if (!f.from && !f.to) sWhere.push(`${sDay} = (${TRADING_DAY_SQL})`);
  if (f.branchId) {
    sValues.push(f.branchId);
    sWhere.push(`s.branch_id = $${sValues.length}`);
  }
  if (f.cashierId) {
    sValues.push(f.cashierId);
    sWhere.push(`s.opened_by = $${sValues.length}`);
  }
  const sClause = sWhere.join(" AND ");
  const sessions = await client.query(
    `SELECT s.opened_by AS user_id, u.full_name AS name,
            count(*)::int AS sessions_closed,
            COALESCE(sum(s.variance_paisa), 0)::int AS variance_total,
            COALESCE(max(abs(s.variance_paisa)), 0)::int AS largest_variance
       FROM till_sessions s JOIN users u ON u.id = s.opened_by
      WHERE ${sClause}
      GROUP BY 1, 2`,
    sValues,
  );

  // --- merge the three per-staff sets ----------------------------------
  type Agg = TheftRadarReport["staff"][number];
  const byUser = new Map<string, Agg>();
  const blank = (user_id: string, name: string | null): Agg => ({
    user_id,
    name,
    bills: 0,
    gross_paisa: 0,
    discounts_count: 0,
    discounts_paisa: 0,
    discount_percent: null,
    voids_count: 0,
    voids_paisa: 0,
    refunds_count: 0,
    refunds_paisa: 0,
    largest_single_paisa: 0,
    sessions_closed: 0,
    variance_total_paisa: 0,
    largest_variance_paisa: 0,
    flags: [],
  });
  const get = (user_id: string, name: string | null): Agg => {
    let a = byUser.get(user_id);
    if (!a) {
      a = blank(user_id, name);
      byUser.set(user_id, a);
    }
    if (a.name === null && name !== null) a.name = name;
    return a;
  };
  for (const r of sales.rows) {
    const a = get(r.user_id, r.name ?? null);
    a.bills = int(r.bills);
    a.gross_paisa = int(r.gross);
    a.discounts_count = int(r.discounts_count);
    a.discounts_paisa = int(r.discounts_paisa);
  }
  for (const r of voids.rows) {
    const a = get(r.user_id, r.name ?? null);
    a.voids_count = int(r.voids_count);
    a.voids_paisa = int(r.voids_paisa);
    a.refunds_count = int(r.refunds_count);
    a.refunds_paisa = int(r.refunds_paisa);
    a.largest_single_paisa = int(r.largest_single);
  }
  for (const r of sessions.rows) {
    const a = get(r.user_id, r.name ?? null);
    a.sessions_closed = int(r.sessions_closed);
    a.variance_total_paisa = int(r.variance_total);
    a.largest_variance_paisa = int(r.largest_variance);
  }

  // A single large DISCOUNT is also a single-amount event (the events
  // list below) — fold its maximum into the per-staff single figure so
  // the flag and the list always agree.
  const bigDiscounts = await client.query(
    `SELECT o.created_by AS user_id,
            COALESCE(max(o.discount_total_paisa), 0)::int AS largest_discount
       FROM orders o
      WHERE o.status = 'paid' AND ${clause}
        AND o.discount_total_paisa >= $${values.length + 1}
      GROUP BY 1`,
    [...values, thresholds.single_amount_paisa],
  );
  for (const r of bigDiscounts.rows) {
    const a = byUser.get(r.user_id);
    if (a) {
      a.largest_single_paisa = Math.max(a.largest_single_paisa, int(r.largest_discount));
    }
  }

  // --- flags: pure comparisons, each carrying its numbers -------------
  for (const a of byUser.values()) {
    a.discount_percent =
      a.gross_paisa > 0
        ? Math.round((a.discounts_paisa * 1000) / a.gross_paisa) / 10
        : null;
    if (
      a.discount_percent !== null &&
      a.discount_percent > thresholds.discount_percent
    ) {
      a.flags.push({
        rule: "discount_percent",
        label: `Discounts ${a.discount_percent}% of sales — limit ${thresholds.discount_percent}%`,
        value: a.discount_percent,
        limit: thresholds.discount_percent,
      });
    }
    if (a.voids_count > thresholds.void_count) {
      a.flags.push({
        rule: "voids_count",
        label: `Voids ${a.voids_count} — limit ${thresholds.void_count}`,
        value: a.voids_count,
        limit: thresholds.void_count,
      });
    }
    if (a.largest_single_paisa >= thresholds.single_amount_paisa && a.largest_single_paisa > 0) {
      a.flags.push({
        rule: "single_amount",
        label: `Largest single void/refund/discount ${fmtRs(a.largest_single_paisa)} — limit ${fmtRs(thresholds.single_amount_paisa)}`,
        value: a.largest_single_paisa,
        limit: thresholds.single_amount_paisa,
      });
    }
    if (a.largest_variance_paisa > thresholds.session_variance_paisa) {
      a.flags.push({
        rule: "session_variance",
        label: `Session cash variance ${fmtRs(a.largest_variance_paisa)} — limit ${fmtRs(thresholds.session_variance_paisa)}`,
        value: a.largest_variance_paisa,
        limit: thresholds.session_variance_paisa,
      });
    }
  }

  const staff = [...byUser.values()].sort(
    (x, y) =>
      y.flags.length - x.flags.length ||
      y.gross_paisa - x.gross_paisa ||
      (x.name ?? "").localeCompare(y.name ?? ""),
  );

  // --- events ----------------------------------------------------------
  type Ev = TheftRadarReport["events"][number];
  const events: Ev[] = [];

  const voidEvents = await client.query(
    `SELECT v.id, v.kind, v.created_at, v.amount_paisa,
            v.created_by AS staff_id, cu.full_name AS staff_name,
            v.order_id, o.order_number,
            dr.name AS reason_name, v.reason_text,
            au.full_name AS approver_name
       FROM order_voids v
       JOIN orders o ON o.id = v.order_id
       LEFT JOIN discount_reasons dr ON dr.id = v.reason_id
       LEFT JOIN users cu ON cu.id = v.created_by
       LEFT JOIN users au ON au.id = v.approved_by
      WHERE ${vClause}
      ORDER BY v.created_at DESC
      LIMIT 501`,
    vValues,
  );
  for (const r of voidEvents.rows) {
    const amount = int(r.amount_paisa);
    const bits: string[] = [];
    const reason = r.reason_name ?? r.reason_text;
    if (reason) bits.push(String(reason));
    if (r.approver_name) bits.push(`approved by ${r.approver_name}`);
    events.push({
      id: `void-${r.id}`,
      kind: r.kind === "refund" ? "refund" : "void",
      at: r.created_at,
      staff_id: r.staff_id,
      staff_name: r.staff_name ?? null,
      order_id: r.order_id,
      order_number: int(r.order_number),
      amount_paisa: amount,
      detail: bits.length ? bits.join(" · ") : null,
      breached: amount >= thresholds.single_amount_paisa ? ["single_amount"] : [],
    });
  }

  const discountEvents = await client.query(
    `SELECT o.id, o.created_at, o.order_number, o.discount_total_paisa,
            o.grand_total_paisa, o.discount_name,
            o.created_by AS staff_id, u.full_name AS staff_name
       FROM orders o JOIN users u ON u.id = o.created_by
      WHERE o.status = 'paid' AND ${clause}
        AND o.discount_total_paisa >= $${values.length + 1}
      ORDER BY o.created_at DESC
      LIMIT 501`,
    [...values, thresholds.single_amount_paisa],
  );
  for (const r of discountEvents.rows) {
    const amount = int(r.discount_total_paisa);
    events.push({
      id: `discount-${r.id}`,
      kind: "discount",
      at: r.created_at,
      staff_id: r.staff_id,
      staff_name: r.staff_name ?? null,
      order_id: r.id,
      order_number: int(r.order_number),
      amount_paisa: amount,
      detail:
        `Discount on a bill of ${fmtRs(int(r.grand_total_paisa))}` +
        (r.discount_name ? ` · ${r.discount_name}` : ""),
      breached: ["single_amount"],
    });
  }

  const varianceEvents = await client.query(
    `SELECT s.id, s.closed_at, s.variance_paisa, s.expected_paisa,
            s.blind_count_paisa, s.opened_by AS staff_id,
            u.full_name AS staff_name
       FROM till_sessions s JOIN users u ON u.id = s.opened_by
      WHERE ${sClause} AND s.variance_paisa IS NOT NULL AND s.variance_paisa <> 0
      ORDER BY s.closed_at DESC
      LIMIT 501`,
    sValues,
  );
  for (const r of varianceEvents.rows) {
    const variance = int(r.variance_paisa);
    events.push({
      id: `session-${r.id}`,
      kind: "session_variance",
      at: r.closed_at,
      staff_id: r.staff_id,
      staff_name: r.staff_name ?? null,
      order_id: null,
      order_number: null,
      amount_paisa: variance,
      detail:
        `Expected ${fmtRs(int(r.expected_paisa))} · counted ${fmtRs(int(r.blind_count_paisa))}` +
        (variance < 0 ? " · cash short" : " · cash over"),
      breached:
        Math.abs(variance) > thresholds.session_variance_paisa
          ? ["session_variance"]
          : [],
    });
  }

  events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const truncated = events.length > 500;

  return {
    thresholds,
    staff,
    events: events.slice(0, 500),
    attention_count: staff.filter((s) => s.flags.length > 0).length,
    truncated,
  };
}
