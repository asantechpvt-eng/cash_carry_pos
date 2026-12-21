// Notification sweeps — the state-based kinds that have no single
// domain moment: reservations starting soon, and the Smart Alerts
// rules (lib/ai/alerts) re-stated as bell rows.
//
// The sweep runs inside GET /api/notifications (the bell's read), so
// no cron or worker is needed: the first owner/supervisor bell poll
// after a condition appears fans the rows out, and the dedupe keys
// (subject + trading day) guarantee repeat polls never duplicate.
//
// No new math: stock figures come from lib/inventory.fetchLowStock,
// staff flags from lib/reports-full.theftRadar with the tenant's own
// stored thresholds, subscription state from lib/subscriptions —
// exactly the computations the Smart Alerts engine itself uses. The
// split into stock_out vs low_stock, and session_variance vs
// theft_flag, follows the flag/row granularity those functions
// already carry.
//
// Cost discipline: theftRadar + fetchLowStock are report-grade
// queries, and the bell polls every 30 s — so the heavy sweep runs
// at most once per 5 minutes per tenant per server process
// (module-level throttle). Dedupe makes a missed window harmless.

import type { PoolClient } from "pg";
import { fetchLowStock } from "@/lib/inventory";
import { theftRadar } from "@/lib/reports-full";
import { getSubscriptionState } from "@/lib/subscriptions";
import { featureEnabledWithClient } from "@/lib/features";
import { formatPaisa } from "@/lib/money";
import { tradingDayOf } from "@/lib/notification-kinds";
import { buildRetailExpiryAlert } from "@/lib/retail-expiry-alert-text";
import { fetchRetailPhase1Settings } from "@/lib/retail-phase1-settings-store";
import {
  createNotifications,
  notifyRoles,
} from "@/lib/notifications";
import {
  groupSectionStockAlerts,
  sectionAlertDedupeSubject,
  type IngredientSection,
} from "@/lib/stock-alerts";
import { isDemoMode } from "./demo-mode.ts";

const HEAVY_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SOON_SWEEP_INTERVAL_MS = 60 * 1000;
const lastHeavySweep = new Map<string, number>();
const lastSoonSweep = new Map<string, number>();
/** Purchaser-triggered runs of the stock sweep only (Train 40, G5) —
 *  a separate throttle so a purchaser's bell poll never delays the
 *  owner-triggered radar/subscription sweeps, and the dedupe keys make
 *  the occasional double run insert nothing twice. */
const lastStockOnlySweep = new Map<string, number>();

export interface SweepActor {
  userId: string;
  role: string | null;
}

/** Run the due sweeps for this tenant. `actor` is the user whose bell
 *  read triggered the sweep: reservation_soon runs for any role;
 *  the Smart-Alerts fan-out only when an owner/supervisor is looking
 *  (theft/session-variance rows are addressed to owners only, whoever
 *  triggered the sweep). A purchaser's read runs the STOCK sweep only
 *  (Train 40, G5): low-stock rows are addressed to the purchaser and to
 *  section staff, who should not have to wait for an owner to open
 *  their bell before the alert exists. All errors are swallowed by the
 *  caller — the bell read must never fail because a sweep did. */
export async function runNotificationSweeps(
  client: PoolClient,
  tenantId: string,
  actor: SweepActor,
): Promise<void> {
  const now = Date.now();

  // --- reservations starting within 30 minutes (any fetcher) -------
  if (now - (lastSoonSweep.get(tenantId) ?? 0) >= SOON_SWEEP_INTERVAL_MS) {
    lastSoonSweep.set(tenantId, now);
    if (await featureEnabledWithClient(client, tenantId, "reservations")) {
      await reservationSoonSweep(client, tenantId);
    }
  }

  // --- Smart Alerts fan-out (owner/supervisor fetchers only) -------
  const isManager = actor.role === "owner" || actor.role === "supervisor";
  if (isManager) {
    if (now - (lastHeavySweep.get(tenantId) ?? 0) < HEAVY_SWEEP_INTERVAL_MS) {
      return;
    }
    lastHeavySweep.set(tenantId, now);

    if (await featureEnabledWithClient(client, tenantId, "inventory")) {
      await stockSweep(client, tenantId);
    }
    if (await featureEnabledWithClient(client, tenantId, "retail_catalog")) {
      await retailExpirySweep(client, tenantId);
    }
    if (await featureEnabledWithClient(client, tenantId, "reports")) {
      await radarSweep(client, tenantId);
    }
    await subscriptionSweep(client, tenantId);
    return;
  }

  // --- stock sweep only (purchaser fetchers, Train 40 G5) ----------
  if (actor.role !== "purchaser") return;
  if (now - (lastStockOnlySweep.get(tenantId) ?? 0) < HEAVY_SWEEP_INTERVAL_MS) {
    return;
  }
  lastStockOnlySweep.set(tenantId, now);
  if (await featureEnabledWithClient(client, tenantId, "inventory")) {
    await stockSweep(client, tenantId);
  }
}

/** Retail near-expiry fan-out (owner Dec 8, 2026: "alert wala ...
 *  alert khud e gaib ho jaya kryn thori der bd or notifications m b
 *  alerts show hon") — one summary a day to owner + supervisor
 *  when batches are expiring within the tenant's warning window
 *  (retail_expiry_warning_days, migration 202, default 30) or
 *  already expired with stock on hand.
 *
 *  The predicate is the same one fetchStockAlerts uses
 *  (isExpiringSoon: expiry in [today, today + window]), but as a
 *  focused query — the sweep runs on every bell poll (throttled to
 *  5 min) and must not pay fetchStock's full-catalog cost. The
 *  toast rides the row through the bell's existing live-arrival
 *  path (NotificationCenter: fresh rows < 90 s old toast with a
 *  6 s auto-dismiss, × to close, click opens /retail/stock where
 *  the alerts section lists the batches); the row stays in the
 *  bell until read. Dedupe = trading day, so repeat polls never
 *  duplicate and the owner is not re-toasted for the same day's
 *  summary — a new batch entering the window alerts the next day. */
async function retailExpirySweep(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  const settings = await fetchRetailPhase1Settings(client);
  const days = settings.retail_expiry_warning_days;
  const today = tradingDayOf(new Date());
  const expiring = await client.query<{
    product_name: string;
    expiry_date: string;
    qty_on_hand: number;
  }>(
    `SELECT p.name AS product_name,
            b.expiry_date::text AS expiry_date,
            b.qty_on_hand
       FROM stock_batches b JOIN products p ON p.id = b.product_id
      WHERE b.qty_on_hand > 0 AND b.expiry_date IS NOT NULL
        AND b.expiry_date::date >= $1::date
        AND b.expiry_date::date <= ($1::date + $2::int)
      ORDER BY b.expiry_date ASC`,
    [today, days],
  );
  const expired = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count
       FROM stock_batches b
      WHERE b.qty_on_hand > 0 AND b.expiry_date IS NOT NULL
        AND b.expiry_date::date < $1::date`,
    [today],
  );
  const expiredCount = Number(expired.rows[0]?.count ?? 0);
  if (expiring.rows.length === 0 && expiredCount === 0) return;
  const { title, body, totalCount } = buildRetailExpiryAlert({
    expiring: expiring.rows.map((r) => ({
      product_name: r.product_name,
      expiry_date: r.expiry_date,
      qty_on_hand: Number(r.qty_on_hand),
    })),
    expiredCount,
    today,
  });
  await notifyRoles(client, tenantId, ["owner", "supervisor"], {
    kind: "expiring_soon",
    title,
    body,
    href: "/retail/stock",
    payload: { count: totalCount, expired_count: expiredCount },
    dedupeSubject: today,
  });
}

async function reservationSoonSweep(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  const res = await client.query<{
    id: string;
    guest_name: string;
    guests: number;
    reserved_for: string;
  }>(
    `SELECT id, guest_name, guests, reserved_for::text AS reserved_for
       FROM reservations
      WHERE status IN ('booked', 'confirmed')
        AND reserved_for > now()
        AND reserved_for <= now() + interval '30 minutes'
      ORDER BY reserved_for ASC
      LIMIT 20`,
  );
  for (const r of res.rows) {
    const time = new Date(r.reserved_for).toLocaleTimeString("en-PK", {
      timeZone: "Asia/Karachi",
      hour: "numeric",
      minute: "2-digit",
    });
    await notifyRoles(client, tenantId, ["owner", "cashier"], {
      kind: "reservation_soon",
      title: `Reservation soon — ${r.guest_name}`,
      body: `${r.guests} guest${r.guests === 1 ? "" : "s"} · today at ${time}`,
      href: "/reservations",
      payload: { reservation_id: r.id },
      dedupeSubject: r.id,
    });
  }
}

async function stockSweep(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  const rows = await fetchLowStock(client, null);
  if (rows.length === 0) return;
  const day = tradingDayOf(new Date());
  const out = rows.filter((r) => Number(r.stock_qty) <= 0);
  const low = rows.filter((r) => Number(r.stock_qty) > 0);
  const names = (list: typeof rows) =>
    list.slice(0, 5).map((r) => r.name).join(", ") +
    (list.length > 5 ? ` and ${list.length - 5} more` : "");
  // Train 40 (G5): the purchaser — the person whose job is buying —
  // hears about low stock alongside owner/supervisor.
  if (out.length > 0) {
    await notifyRoles(client, tenantId, ["owner", "supervisor", "purchaser"], {
      kind: "stock_out",
      title: `${out.length} ingredient${out.length === 1 ? " is" : "s are"} out of stock`,
      body: `${names(out)} — nothing left. Restock before the next service.`,
      href: "/inventory",
      payload: { count: out.length },
      dedupeSubject: day,
    });
  }
  if (low.length > 0) {
    await notifyRoles(client, tenantId, ["owner", "supervisor", "purchaser"], {
      kind: "low_stock",
      title: `${low.length} ingredient${low.length === 1 ? " is" : "s are"} running low`,
      body: `${names(low)} — at or below reorder level.`,
      href: "/inventory",
      payload: { count: low.length },
      dedupeSubject: day,
    });
  }
  // Section staff hear about THEIR section only (same sweep, same
  // kinds, per-section dedupe subject — lib/stock-alerts.ts).
  if (await featureEnabledWithClient(client, tenantId, "desi_section_inventory")) {
    await sectionStockSweep(client, tenantId, rows, day);
  }
}

/** Section-scoped low-stock fan-out (Train 40, G5): for each section
 *  with low/out ingredients, one summary per kind addressed to the
 *  users assigned to that section — EXCLUDING anyone who already
 *  receives the tenant-wide summary (owner/supervisor/purchaser), so
 *  no ingredient ever alerts the same person twice in a day. The kinds
 *  are the existing low_stock / stock_out, so per-user kind
 *  preferences (and low_stock's voice alert) carry over unchanged.
 *  Ingredients with no section — or an inactive one — appear in no
 *  group here; the tenant-wide summary above is their only alert. */
async function sectionStockSweep(
  client: PoolClient,
  tenantId: string,
  rows: Awaited<ReturnType<typeof fetchLowStock>>,
  day: string,
): Promise<void> {
  const sectionRes = await client.query<{
    ingredient_id: string;
    section_id: string;
    section_name: string;
  }>(
    `SELECT i.id AS ingredient_id, i.section_id, s.name AS section_name
       FROM ingredients i
       JOIN inventory_sections s
         ON s.id = i.section_id AND s.tenant_id = i.tenant_id AND s.is_active = true
      WHERE i.id = ANY($1::uuid[]) AND i.section_id IS NOT NULL`,
    [rows.map((r) => r.ingredient_id)],
  );
  const sectionOf = new Map<string, IngredientSection>(
    sectionRes.rows.map((r) => [
      r.ingredient_id,
      { sectionId: r.section_id, sectionName: r.section_name },
    ]),
  );
  const groups = groupSectionStockAlerts(rows, sectionOf);
  if (groups.length === 0) return;

  const names = (list: readonly { name: string }[]) =>
    list.slice(0, 5).map((r) => r.name).join(", ") +
    (list.length > 5 ? ` and ${list.length - 5} more` : "");
  const AGGREGATE_ROLES = new Set(["owner", "supervisor", "purchaser"]);

  for (const group of groups) {
    const users = await client.query<{ id: string; role: string | null }>(
      `SELECT u.id, lower(r.name) AS role
         FROM users u
         LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.tenant_id = $1 AND u.section_id = $2 AND u.is_active = true`,
      [tenantId, group.sectionId],
    );
    const recipients = users.rows
      .filter((u) => !AGGREGATE_ROLES.has(u.role ?? ""))
      .map((u) => u.id);
    if (recipients.length === 0) continue;
    const dedupeSubject = sectionAlertDedupeSubject(day, group.sectionId);
    if (group.out.length > 0) {
      await createNotifications(
        client,
        tenantId,
        {
          kind: "stock_out",
          title: `Your section (${group.sectionName}): ${group.out.length} ingredient${group.out.length === 1 ? " is" : "s are"} out of stock`,
          body: `${names(group.out)} — nothing left. Let your purchaser know.`,
          href: "/my-section",
          payload: { count: group.out.length, section_id: group.sectionId },
          dedupeSubject,
        },
        recipients,
      );
    }
    if (group.low.length > 0) {
      await createNotifications(
        client,
        tenantId,
        {
          kind: "low_stock",
          title: `Your section (${group.sectionName}): ${group.low.length} ingredient${group.low.length === 1 ? " is" : "s are"} running low`,
          body: `${names(group.low)} — at or below reorder level.`,
          href: "/my-section",
          payload: { count: group.low.length, section_id: group.sectionId },
          dedupeSubject,
        },
        recipients,
      );
    }
  }
}

async function radarSweep(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  // Theft Radar figures are the radar's own (today, tenant
  // thresholds) — the same call the Smart Alerts engine makes.
  const report = await theftRadar(client, tenantId, {
    from: null,
    to: null,
    branchId: null,
    cashierId: null,
  });
  const day = tradingDayOf(new Date());
  // The audience is owners ONLY (plan: variance + theft flags never
  // reach any other role's bell). Resolve them once.
  const owners = await client.query<{ id: string }>(
    `SELECT u.id FROM users u
       JOIN roles r ON r.id = u.role_id
      WHERE u.tenant_id = $1 AND u.is_active = true AND lower(r.name) = 'owner'`,
    [tenantId],
  );
  const ownerIds = owners.rows.map((r) => r.id);
  if (ownerIds.length === 0) return;

  for (const s of report.staff) {
    if (s.flags.length === 0) continue;
    const name = s.name ?? "A staff member";
    const variance = s.flags.filter((f) => f.rule === "session_variance");
    const others = s.flags.filter((f) => f.rule !== "session_variance");
    const flagLine = (f: (typeof s.flags)[number]) =>
      `${f.label}: ${f.value.toLocaleString("en-US")} (limit ${f.limit.toLocaleString("en-US")})`;
    if (variance.length > 0) {
      await createNotifications(
        client,
        tenantId,
        {
          kind: "session_variance",
          title: `${name}: till session cash variance`,
          body: `${variance.map(flagLine).join(" · ")}. Bills today: ${s.bills} · Gross ${formatPaisa(s.gross_paisa)}. Review the session before drawing conclusions.`,
          href: "/reports?tab=theft",
          payload: { staff_user_id: s.user_id },
          dedupeSubject: `${s.user_id}:${day}`,
        },
        ownerIds,
      );
    }
    if (others.length > 0) {
      await createNotifications(
        client,
        tenantId,
        {
          kind: "theft_flag",
          title: `${name}: ${others.length} Theft Radar flag${others.length === 1 ? "" : "s"} today`,
          body: `${others.map(flagLine).join(" · ")}. A prompt to review, not an accusation.`,
          href: "/reports?tab=theft",
          payload: { staff_user_id: s.user_id },
          dedupeSubject: `${s.user_id}:${day}`,
        },
        ownerIds,
      );
    }
  }
}

async function subscriptionSweep(
  client: PoolClient,
  tenantId: string,
): Promise<void> {
  const state = await getSubscriptionState(client, tenantId);
  const cur = state.current;
  if (!cur || cur.status === "active") return;
  const when =
    cur.daysRemaining === null
      ? ""
      : cur.daysRemaining < 0
        ? ` (${Math.abs(cur.daysRemaining)} day${Math.abs(cur.daysRemaining) === 1 ? "" : "s"} ago)`
        : cur.daysRemaining === 0
          ? " (ends today)"
          : ` (${cur.daysRemaining} day${cur.daysRemaining === 1 ? "" : "s"} left)`;
  await notifyRoles(client, tenantId, ["owner"], {
    kind: "subscription_expiring",
    title: `Subscription ${cur.status}: ${cur.planName}${when}`,
    body: isDemoMode() ? "This is a record-keeping reminder only — everything in the POS keeps working exactly as before." : "This is a record-keeping reminder only — everything in the POS keeps working exactly as before. Contact AsanTech to renew whenever you are ready.",
    href: "/settings",
    payload: { status: cur.status },
    dedupeSubject: `${cur.status}:${cur.endsOn ?? "open"}`,
  });
}
