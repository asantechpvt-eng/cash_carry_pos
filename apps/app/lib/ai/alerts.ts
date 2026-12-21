// Smart Alerts (AI Phase 1) — a DETERMINISTIC rules engine over the
// canonical rows. Detection never involves the model: every rule below
// reads the same functions/tables the reports use, so an alert's figure
// always matches the screen it links to, paisa-for-paisa.
//
//   low_stock      — lib/inventory fetchLowStock (reorder levels)
//   theft_radar    — lib/reports-full theftRadar flags for TODAY, using
//                    the tenant's stored radar thresholds (020). The
//                    radar's own rules — this engine invents no second
//                    set of staff numbers.
//   kds_waiting    — kot_tickets outstanding longer than the tenant's
//                    kds_stale_minutes (005) — the same staleness rule
//                    the KDS board itself renders.
//   long_session   — a till session still open after
//                    tenant_settings.alert_long_session_hours (023).
//   rider_cod      — delivered COD from an earlier trading day with no
//                    rider_settlements row; figures from computeRiderDay.
//   subscription   — the tenant's current subscription record (016)
//                    derived status expiring/expired/cancelled. Warning
//                    only — a status here never locks anything.
//
// The model's only job in alerts is phrasing (see /api/ai/explain):
// if the model is down, alerts still appear with these template texts.

import type { PoolClient } from "pg";
import { fetchLowStock } from "@/lib/inventory";
import { fetchLowStockThreshold, fetchStockAlerts } from "@/lib/retail-stock-store";
import { fetchBusinessType, isRetailTenant } from "@/lib/ai/retail-facts";
import { theftRadar } from "@/lib/reports-full";
import { computeRiderDay } from "@/lib/delivery";
import { getSubscriptionState } from "@/lib/subscriptions";
import { featureEnabledWithClient } from "@/lib/features";
import { formatPaisa } from "@/lib/money";
import { TRADING_DAY_SQL } from "@/lib/orders-board";
import { isDemoMode } from "@/lib/demo-mode";

export type AlertSeverity = "info" | "warning" | "critical";
export type AlertRule =
  | "low_stock"
  | "expiring_soon"
  | "theft_radar"
  | "kds_waiting"
  | "long_session"
  | "rider_cod"
  | "subscription";

export interface SmartAlert {
  /** Stable id (rule + subject) — the explain endpoint looks alerts up by it. */
  id: string;
  rule: AlertRule;
  severity: AlertSeverity;
  /** Template title — carries the rule + the headline figure. */
  title: string;
  /** Template explanation, plain words, figures inline. */
  detail: string;
  /** The canonical figures behind the alert, chip-ready. */
  figures: { label: string; value: string }[];
  /** Where the user verifies / acts. */
  href: string;
}

export interface AlertThresholds {
  kds_stale_minutes: number;
  long_session_hours: number;
}

export const ALERT_THRESHOLD_DEFAULTS: AlertThresholds = {
  kds_stale_minutes: 10,
  long_session_hours: 12,
};

/** The tenant's alert limits. kds_stale_minutes lives on
 *  tenant_settings since 005; alert_long_session_hours since 023.
 *  A tenant with no settings row gets the product defaults, exactly
 *  like theftRadarThresholds. */
export async function alertThresholds(
  client: PoolClient,
  tenantId: string,
): Promise<AlertThresholds> {
  const res = await client.query<{
    kds_stale_minutes: number | string | null;
    alert_long_session_hours: number | string | null;
  }>(
    `SELECT kds_stale_minutes, alert_long_session_hours
       FROM tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  const r = res.rows[0];
  if (!r) return { ...ALERT_THRESHOLD_DEFAULTS };
  return {
    kds_stale_minutes: Number(r.kds_stale_minutes ?? 10) || 10,
    long_session_hours: Number(r.alert_long_session_hours ?? 12) || 12,
  };
}

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

function ageText(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

// ---------------------------------------------------------------------
// Individual rules. Each returns 0..n alerts.
// ---------------------------------------------------------------------

async function lowStockAlerts(client: PoolClient): Promise<SmartAlert[]> {
  const rows = await fetchLowStock(client, null);
  if (rows.length === 0) return [];
  const names = rows.slice(0, 5).map((r) => r.name);
  return [
    {
      id: "low_stock",
      rule: "low_stock",
      severity: "warning",
      title: `${rows.length} ingredient${rows.length === 1 ? " is" : "s are"} at or below reorder level`,
      detail: `Stock check: ${names.join(", ")}${rows.length > names.length ? ` and ${rows.length - names.length} more` : ""} need reordering before they run out.`,
      figures: [
        { label: "Low ingredients", value: String(rows.length) },
        ...rows.slice(0, 5).map((r) => ({
          label: r.name,
          value: `${r.stock_qty} ${r.unit} left (reorder at ${r.reorder_level})`,
        })),
      ],
      href: "/inventory",
    },
  ];
}

// ---------------------------------------------------------------------
// Retail rules (Dec 8, 2026 — Asan for Cash & Carry). The restaurant
// rules above read restaurant tables (ingredients, KOT tickets,
// riders) that a shop does not have, so for a retail tenant they
// would only ever feed the widget a wrong/empty dot. Retail gets
// two rules, both from fetchStockAlerts — the SAME rows the Stock
// screen uses, with the tenant's own low-stock threshold, so an
// alert's figure always matches the screen it links to.
//   low_stock     — products at or below reorder level.
//   expiring_soon — batches expiring within 30 days with stock on
//                   hand (not yet expired; already-expired batches
//                   are the expiry-alerts notification sweep's job,
//                   not a second Smart Alert).
// Neither alert carries money figures, so every staff role sees the
// same two rules — no PIN gate, no manager-only split.
// ---------------------------------------------------------------------

type RetailStockAlerts = Awaited<ReturnType<typeof fetchStockAlerts>>;

function retailLowStockAlerts(
  low_stock: RetailStockAlerts["low_stock"],
): SmartAlert[] {
  if (low_stock.length === 0) return [];
  const names = low_stock.slice(0, 5).map((r) => r.name as string);
  return [
    {
      id: "low_stock",
      rule: "low_stock",
      severity: "warning",
      title: `${low_stock.length} product${low_stock.length === 1 ? " is" : "s are"} at or below reorder level`,
      detail: `Stock check: ${names.join(", ")}${low_stock.length > names.length ? ` and ${low_stock.length - names.length} more` : ""} need reordering before they run out.`,
      figures: [
        { label: "Low products", value: String(low_stock.length) },
        ...low_stock.slice(0, 5).map((r) => ({
          label: r.name as string,
          value: `${r.total_qty} left`,
        })),
      ],
      href: "/retail/stock",
    },
  ];
}

function retailExpiringSoonAlerts(
  expiring_soon: RetailStockAlerts["expiring_soon"],
): SmartAlert[] {
  if (expiring_soon.length === 0) return [];
  const names = expiring_soon
    .slice(0, 3)
    .map((b) => `${b.product_name as string} (${b.expiry_date as string})`);
  return [
    {
      id: "expiring_soon",
      rule: "expiring_soon",
      severity: "warning",
      title: `${expiring_soon.length} batch${expiring_soon.length === 1 ? " is" : "es are"} expiring soon`,
      detail: `Expiry check: ${names.join(", ")}${expiring_soon.length > names.length ? ` and ${expiring_soon.length - names.length} more` : ""} — sell or use these first.`,
      figures: [
        { label: "Expiring batches", value: String(expiring_soon.length) },
        ...expiring_soon.slice(0, 5).map((b) => ({
          label: b.product_name as string,
          value: `expires ${b.expiry_date as string} · ${b.qty_on_hand as number} left`,
        })),
      ],
      href: "/retail/stock",
    },
  ];
}

// (speed Dec 18) One fetchStockAlerts call serves BOTH retail
// rules (each rule used to run its own full-catalog aggregate),
// and the result is cached per tenant for 5 minutes per server
// process — the same module-level throttle pattern as
// lib/notification-sweeps. Every counter's Asan widget polls this;
// without the cache each poll re-aggregated the whole catalog.
// The alerts are the same for every retail role (no money
// figures, no PIN split), so a per-tenant cache is exact. Stock
// or threshold changes show within 5 minutes.
const RETAIL_ALERTS_CACHE_MS = 5 * 60 * 1000;
const retailAlertsCache = new Map<
  string,
  { at: number; alerts: SmartAlert[] }
>();

async function retailSmartAlerts(
  client: PoolClient,
  tenantId: string,
): Promise<SmartAlert[]> {
  const cached = retailAlertsCache.get(tenantId);
  if (cached && Date.now() - cached.at < RETAIL_ALERTS_CACHE_MS) {
    // Copy so a caller's sort/mutation can never touch the cache.
    return cached.alerts.map((a) => ({ ...a, figures: [...a.figures] }));
  }
  const threshold = await fetchLowStockThreshold(client, tenantId);
  const stock = await fetchStockAlerts(client, undefined, threshold);
  const alerts = [
    ...retailLowStockAlerts(stock.low_stock),
    ...retailExpiringSoonAlerts(stock.expiring_soon),
  ];
  retailAlertsCache.set(tenantId, { at: Date.now(), alerts });
  return alerts.map((a) => ({ ...a, figures: [...a.figures] }));
}

async function kdsWaitingAlerts(
  client: PoolClient,
  thresholds: AlertThresholds,
): Promise<SmartAlert[]> {
  const res = await client.query<{ n: number; oldest_seconds: number }>(
    `SELECT count(*)::int AS n,
            COALESCE(max(EXTRACT(EPOCH FROM (now() - t.created_at)))::int, 0) AS oldest_seconds
       FROM kot_tickets t
      WHERE t.status IN ('new', 'acknowledged', 'preparing')
        AND t.created_at < now() - make_interval(mins => $1)`,
    [thresholds.kds_stale_minutes],
  );
  const n = int(res.rows[0]?.n);
  if (n === 0) return [];
  const oldest = int(res.rows[0]?.oldest_seconds);
  const first = await client.query<{ order_number: number; age_seconds: number }>(
    `SELECT o.order_number,
            EXTRACT(EPOCH FROM (now() - t.created_at))::int AS age_seconds
       FROM kot_tickets t JOIN orders o ON o.id = t.order_id
      WHERE t.status IN ('new', 'acknowledged', 'preparing')
      ORDER BY t.created_at ASC LIMIT 1`,
  );
  const figures: SmartAlert["figures"] = [
    { label: "Waiting over limit", value: String(n) },
    { label: "Limit", value: `${thresholds.kds_stale_minutes} min` },
    { label: "Oldest wait", value: ageText(oldest) },
  ];
  if (first.rows[0]) {
    figures.push({
      label: "Oldest ticket",
      value: `Order #${first.rows[0].order_number} · ${ageText(int(first.rows[0].age_seconds))}`,
    });
  }
  return [
    {
      id: "kds_waiting",
      rule: "kds_waiting",
      severity: "warning",
      title: `${n} kitchen ticket${n === 1 ? " has" : "s have"} been waiting over ${thresholds.kds_stale_minutes} minutes`,
      detail: `The oldest ticket has been waiting ${ageText(oldest)}. Check the kitchen board — food that waits this long usually means a station needs help.`,
      figures,
      href: "/kds",
    },
  ];
}

async function longSessionAlerts(
  client: PoolClient,
  thresholds: AlertThresholds,
  onlyUserId: string | null,
): Promise<SmartAlert[]> {
  const values: unknown[] = [thresholds.long_session_hours];
  let userClause = "";
  if (onlyUserId) {
    values.push(onlyUserId);
    userClause = `AND s.opened_by = $${values.length}`;
  }
  const res = await client.query<{
    id: string;
    cashier_name: string | null;
    age_seconds: number;
  }>(
    `SELECT s.id, u.full_name AS cashier_name,
            EXTRACT(EPOCH FROM (now() - s.opened_at))::int AS age_seconds
       FROM till_sessions s JOIN users u ON u.id = s.opened_by
      WHERE s.status = 'open'
        AND s.opened_at < now() - make_interval(hours => $1)
        ${userClause}
      ORDER BY s.opened_at ASC`,
    values,
  );
  return res.rows.map((r) => ({
    id: `long_session:${r.id}`,
    rule: "long_session" as const,
    severity: "warning" as const,
    title: `Till session open for ${ageText(int(r.age_seconds))}${r.cashier_name ? ` (${r.cashier_name})` : ""}`,
    detail: `This drawer has been open longer than the ${thresholds.long_session_hours}-hour limit. A session left open overnight mixes two days' cash — close it or check why it is still open.`,
    figures: [
      { label: "Open for", value: ageText(int(r.age_seconds)) },
      { label: "Limit", value: `${thresholds.long_session_hours} hours` },
      ...(r.cashier_name
        ? [{ label: "Cashier", value: r.cashier_name }]
        : []),
    ],
    href: "/reports",
  }));
}

interface CodCombo {
  branch_id: string;
  rider_user_id: string;
  rider_name: string | null;
  trading_day: string;
}

async function unsettledCodCombos(
  client: PoolClient,
  onlyRiderId: string | null,
): Promise<CodCombo[]> {
  const values: unknown[] = [];
  let riderClause = "";
  if (onlyRiderId) {
    values.push(onlyRiderId);
    riderClause = `AND a.rider_user_id = $${values.length}`;
  }
  const res = await client.query<CodCombo>(
    `SELECT o.branch_id, a.rider_user_id,
            u.full_name AS rider_name, o.trading_day::text AS trading_day
       FROM delivery_assignments a
       JOIN orders o ON o.id = a.order_id
       JOIN users u ON u.id = a.rider_user_id
       LEFT JOIN rider_settlements s
         ON s.branch_id = o.branch_id
        AND s.rider_user_id = a.rider_user_id
        AND s.trading_day = o.trading_day
      WHERE a.status = 'delivered'
        AND o.trading_day < (${TRADING_DAY_SQL})
        AND s.id IS NULL
        ${riderClause}
      GROUP BY o.branch_id, a.rider_user_id, u.full_name, o.trading_day
      ORDER BY o.trading_day ASC
      LIMIT 25`,
    values,
  );
  return res.rows;
}

async function riderCodAlerts(
  client: PoolClient,
  onlyRiderId: string | null,
): Promise<SmartAlert[]> {
  const combos = await unsettledCodCombos(client, onlyRiderId);
  const out: SmartAlert[] = [];
  for (const c of combos) {
    const day = await computeRiderDay(
      client,
      c.branch_id,
      c.rider_user_id,
      c.trading_day,
    );
    if (day.cod_cash_paisa <= 0) continue;
    out.push({
      id: `rider_cod:${c.rider_user_id}:${c.trading_day}`,
      rule: "rider_cod",
      severity: "warning",
      title: `Rider COD not settled for ${c.trading_day}${c.rider_name ? ` (${c.rider_name})` : ""}`,
      detail: `${day.delivered_count} delivered order${day.delivered_count === 1 ? "" : "s"} collected ${formatPaisa(day.cod_cash_paisa)} in cash that day, and the day was never settled. Settle it so the cash is accounted for.`,
      figures: [
        { label: "Day", value: c.trading_day },
        { label: "Delivered", value: String(day.delivered_count) },
        { label: "COD cash", value: formatPaisa(day.cod_cash_paisa) },
        { label: "Net payable", value: formatPaisa(day.net_payable_paisa) },
      ],
      href: "/rider",
    });
  }
  return out;
}

async function subscriptionAlerts(
  client: PoolClient,
  tenantId: string,
): Promise<SmartAlert[]> {
  const state = await getSubscriptionState(client, tenantId);
  const cur = state.current;
  if (!cur || cur.status === "active") return [];
  const when =
    cur.daysRemaining === null
      ? ""
      : cur.daysRemaining < 0
        ? ` (${Math.abs(cur.daysRemaining)} day${Math.abs(cur.daysRemaining) === 1 ? "" : "s"} ago)`
        : cur.daysRemaining === 0
          ? " (ends today)"
          : ` (${cur.daysRemaining} day${cur.daysRemaining === 1 ? "" : "s"} left)`;
  return [
    {
      id: "subscription",
      rule: "subscription",
      severity: cur.status === "expired" ? "critical" : "warning",
      title: `Subscription ${cur.status}: ${cur.planName}${when}`,
      detail:
        isDemoMode() ? "This is a record-keeping reminder only — everything in the POS keeps working exactly as before." : "This is a record-keeping reminder only — everything in the POS keeps working exactly as before. Contact AsanTech to renew whenever you are ready.",
      figures: [
        { label: "Plan", value: cur.planName },
        { label: "Status", value: cur.status },
        ...(cur.endsOn ? [{ label: "Ends", value: cur.endsOn }] : []),
      ],
      href: "/settings",
    },
  ];
}

// ---------------------------------------------------------------------
// Audience assembly — who sees which rules.
// ---------------------------------------------------------------------

export type AlertAudience =
  | { kind: "manager"; isOwner: boolean; pinVerified: boolean }
  | { kind: "role"; role: string; userId: string };

export interface AlertsResult {
  alerts: SmartAlert[];
  /** True when staff-flag (Theft Radar) alerts were withheld because
   *  the manager session has not completed the PIN step. */
  pin_required: boolean;
}

export async function computeSmartAlerts(
  client: PoolClient,
  tenantId: string,
  audience: AlertAudience,
): Promise<AlertsResult> {
  // Retail tenants branch FIRST: the restaurant rules below read
  // restaurant tables (ingredients, KOT tickets, riders) that a
  // shop does not have. Retail gets low stock + expiring soon from
  // the same rows the Stock screen uses — the same two rules for
  // every staff role (no money figures, so no PIN gate).
  const businessType = await fetchBusinessType(client, tenantId);
  if (isRetailTenant(businessType)) {
    const alerts = await retailSmartAlerts(client, tenantId);
    const order: Record<AlertSeverity, number> = {
      critical: 0,
      warning: 1,
      info: 2,
    };
    alerts.sort((a, b) => order[a.severity] - order[b.severity]);
    return { alerts, pin_required: false };
  }

  const thresholds = await alertThresholds(client, tenantId);

  if (audience.kind === "role") {
    switch (audience.role) {
      case "kitchen": {
        const on = await featureEnabledWithClient(client, tenantId, "kds");
        return {
          alerts: on ? await kdsWaitingAlerts(client, thresholds) : [],
          pin_required: false,
        };
      }
      case "rider": {
        const on = await featureEnabledWithClient(client, tenantId, "rider");
        return {
          alerts: on ? await riderCodAlerts(client, audience.userId) : [],
          pin_required: false,
        };
      }
      case "cashier":
        return {
          alerts: await longSessionAlerts(client, thresholds, audience.userId),
          pin_required: false,
        };
      default:
        return { alerts: [], pin_required: false };
    }
  }

  // Manager (owner / supervisor): the full set, each rule still
  // honouring its own module's feature switch.
  const alerts: SmartAlert[] = [];
  if (await featureEnabledWithClient(client, tenantId, "inventory")) {
    alerts.push(...(await lowStockAlerts(client)));
  }
  if (await featureEnabledWithClient(client, tenantId, "kds")) {
    alerts.push(...(await kdsWaitingAlerts(client, thresholds)));
  }
  alerts.push(...(await longSessionAlerts(client, thresholds, null)));
  if (await featureEnabledWithClient(client, tenantId, "rider")) {
    alerts.push(...(await riderCodAlerts(client, null)));
  }
  if (audience.isOwner) {
    alerts.push(...(await subscriptionAlerts(client, tenantId)));
  }

  // Theft Radar flags are PIN-gated data (same gate as the radar
  // itself): without a verified PIN the manager still gets every
  // operational alert above, just not the staff money flags.
  let pinRequired = false;
  if (await featureEnabledWithClient(client, tenantId, "reports")) {
    if (audience.pinVerified) {
      alerts.push(...(await radarAlertsFull(client, tenantId)));
    } else {
      pinRequired = true;
    }
  }

  const order: Record<AlertSeverity, number> = {
    critical: 0,
    warning: 1,
    info: 2,
  };
  alerts.sort((a, b) => order[a.severity] - order[b.severity]);
  return { alerts, pin_required: pinRequired };
}

/** Theft Radar flags for today, one alert per flagged staff member.
 *  Figures are the radar's own — rule label + value vs limit chips. */
async function radarAlertsFull(
  client: PoolClient,
  tenantId: string,
): Promise<SmartAlert[]> {
  const report = await theftRadar(client, tenantId, {
    from: null,
    to: null,
    branchId: null,
    cashierId: null,
  });
  const out: SmartAlert[] = [];
  for (const s of report.staff) {
    if (s.flags.length === 0) continue;
    const hasVariance = s.flags.some((f) => f.rule === "session_variance");
    out.push({
      id: `theft_radar:${s.user_id}`,
      rule: "theft_radar",
      severity: hasVariance ? "critical" : "warning",
      title: `${s.name ?? "A staff member"}: ${s.flags.length} Theft Radar flag${s.flags.length === 1 ? "" : "s"} today`,
      detail:
        "A pattern crossed the limits you set in Theft Radar. This is a prompt to review, not an accusation — check the underlying bills before drawing any conclusion.",
      figures: [
        ...s.flags.map((f) => ({
          label: f.label,
          value: `${f.value.toLocaleString("en-US")} (limit ${f.limit.toLocaleString("en-US")})`,
        })),
        { label: "Bills today", value: String(s.bills) },
        { label: "Gross today", value: formatPaisa(s.gross_paisa) },
      ],
      href: "/reports?tab=theft",
    });
  }
  return out;
}
