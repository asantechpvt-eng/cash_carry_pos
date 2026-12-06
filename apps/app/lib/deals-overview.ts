// Combos & Deals overview (Promotions page, Deals tab): the
// analytics layer over the EXISTING deals — deals themselves are
// created in Menu → Deals and sell through the one order path; this
// module only reads.
//
// Savings definition (printed on the page): for each deal line on a
// paid order, savings = (the deal's component items at their
// standalone prices − the deal price) × qty. The standalone prices
// come from the ORDER ITSELF: the order path snapshots each
// component's menu price onto the line when the sale is rung
// (addons[].menu_price_paisa — see lib/till.ts resolveLine). Orders
// rung before that snapshot existed fall back to the component's
// CURRENT menu price and are flagged `estimated` here (and counted
// separately) rather than silently mixed in; a line whose component
// was deleted AND has no stored price contributes orders/qty/revenue
// but no savings figure at all.
import {
  dealScheduleState,
  karachiMoment,
  type DealScheduleState,
} from "@asantech/billing";
import type { CampaignClient } from "@/lib/campaigns";

export interface DealOverviewRow {
  id: string;
  name: string;
  price_paisa: number;
  is_active: boolean;
  schedule_state: DealScheduleState;
  month_orders: number;
  month_qty: number;
  month_revenue_paisa: number;
  month_savings_paisa: number;
  /** True when any contributing line's savings used the
   *  current-menu-price fallback (or a line was skipped). */
  savings_estimated: boolean;
}

export interface DealsOverview {
  totalDeals: number;
  activeDeals: number;
  /** Sum of the listed prices of all ACTIVE deals. */
  comboValueListedPaisa: number;
  monthOrdersWithDeals: number;
  monthSavingsPaisa: number;
  /** Orders whose savings were computed from prices stored on the
   *  order itself. */
  monthSavingsOrdersExact: number;
  /** Orders where at least one component price fell back to the
   *  current menu price. */
  monthSavingsOrdersEstimated: number;
  avgSavingsPerDealOrderPaisa: number;
  topDeal: { id: string; name: string; orders: number; savingsPaisa: number } | null;
  deals: DealOverviewRow[];
}

interface DealComponent {
  /** The component's menu item id — snapshots written by the order
   *  path carry it as `id` (the same key inventory.ts reads);
   *  `item_id` is accepted for older/hand-built rows. */
  id?: string;
  item_id?: string;
  qty?: number;
  deal_component?: boolean;
  menu_price_paisa?: number;
}

export async function dealsOverview(
  client: CampaignClient,
): Promise<DealsOverview> {
  const { rows: dealRows } = await client.query(
    `SELECT id, name, price_paisa, is_active,
            valid_from::text AS valid_from, valid_to::text AS valid_to,
            weekdays, time_from::text AS time_from, time_to::text AS time_to,
            applies_to
       FROM deals ORDER BY sort_order, name`,
  );
  const moment = karachiMoment(new Date());
  const deals: DealOverviewRow[] = dealRows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    price_paisa: Number(r.price_paisa),
    is_active: r.is_active !== false,
    schedule_state: dealScheduleState(
      {
        isActive: r.is_active !== false,
        validFrom: (r.valid_from as string | null) ?? null,
        validTo: (r.valid_to as string | null) ?? null,
        weekdays:
          r.weekdays === null || r.weekdays === undefined ? null : Number(r.weekdays),
        timeFrom: (r.time_from as string | null) ?? null,
        timeTo: (r.time_to as string | null) ?? null,
        appliesTo:
          r.applies_to === "till" || r.applies_to === "storefront"
            ? r.applies_to
            : "all",
      },
      moment,
    ),
    month_orders: 0,
    month_qty: 0,
    month_revenue_paisa: 0,
    month_savings_paisa: 0,
    savings_estimated: false,
  }));
  const byId = new Map(deals.map((d) => [d.id, d]));

  // This month's deal lines on PAID orders (trading_day basis,
  // voided lines excluded) — the canonical sales record.
  const { rows: lineRows } = await client.query(
    `SELECT oi.deal_id AS deal_id, oi.order_id AS order_id, oi.qty AS qty,
            oi.unit_price_paisa AS unit_price_paisa, oi.addons AS addons
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
      WHERE oi.deal_id IS NOT NULL AND oi.is_voided = false
        AND o.status = 'paid'
        AND o.trading_day >= (date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::date)
        AND o.trading_day < ((date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi')) + interval '1 month')::date)`,
  );

  // Current menu prices — ONLY the fallback for components whose
  // order line predates the stored-price snapshot.
  const fallbackIds = new Set<string>();
  for (const l of lineRows) {
    const comps = (Array.isArray(l.addons) ? l.addons : []) as DealComponent[];
    for (const c of comps) {
      const compId = typeof c.id === "string" ? c.id : c.item_id;
      if (
        c.deal_component === true &&
        typeof c.menu_price_paisa !== "number" &&
        typeof compId === "string"
      ) {
        fallbackIds.add(compId);
      }
    }
  }
  const currentPrices = new Map<string, number>();
  if (fallbackIds.size > 0) {
    const { rows } = await client.query(
      `SELECT id, price_paisa FROM menu_items WHERE id = ANY($1::uuid[])`,
      [[...fallbackIds]],
    );
    for (const r of rows) currentPrices.set(String(r.id), Number(r.price_paisa));
  }

  const ordersWithDeals = new Set<string>();
  const ordersExact = new Set<string>();
  const ordersEstimated = new Set<string>();
  const ordersPerDeal = new Map<string, Set<string>>();
  let totalSavings = 0;

  for (const l of lineRows) {
    const deal = byId.get(String(l.deal_id));
    const orderId = String(l.order_id);
    ordersWithDeals.add(orderId);
    if (!deal) continue; // deal deleted since — totals still count the order
    const qty = Number(l.qty);
    const unitPrice = Number(l.unit_price_paisa);
    deal.month_qty += qty;
    deal.month_revenue_paisa += unitPrice * qty;
    if (!ordersPerDeal.has(deal.id)) ordersPerDeal.set(deal.id, new Set());
    ordersPerDeal.get(deal.id)!.add(orderId);

    const comps = (Array.isArray(l.addons) ? l.addons : []) as DealComponent[];
    let compValuePerUnit = 0;
    let computable = true;
    let estimated = false;
    for (const c of comps) {
      if (c.deal_component !== true) continue;
      let price: number | null = null;
      if (typeof c.menu_price_paisa === "number") {
        price = c.menu_price_paisa;
      } else {
        const compId = typeof c.id === "string" ? c.id : c.item_id;
        if (typeof compId === "string" && currentPrices.has(compId)) {
          price = currentPrices.get(compId)!;
          estimated = true;
        }
      }
      if (price === null) {
        computable = false;
        break;
      }
      compValuePerUnit += price * (typeof c.qty === "number" ? c.qty : 1);
    }
    if (!computable) {
      deal.savings_estimated = true;
      continue;
    }
    const savings = (compValuePerUnit - unitPrice) * qty;
    deal.month_savings_paisa += savings;
    totalSavings += savings;
    if (estimated) {
      deal.savings_estimated = true;
      ordersEstimated.add(orderId);
    } else {
      ordersExact.add(orderId);
    }
  }
  for (const [dealId, set] of ordersPerDeal) {
    const deal = byId.get(dealId);
    if (deal) deal.month_orders = set.size;
  }
  // An order counted as estimated wins over exact (it mixed both).
  for (const id of ordersEstimated) ordersExact.delete(id);
  const savingsOrders = ordersExact.size + ordersEstimated.size;

  let topDeal: DealsOverview["topDeal"] = null;
  for (const d of deals) {
    if (d.month_orders === 0) continue;
    if (
      !topDeal ||
      d.month_orders > topDeal.orders ||
      (d.month_orders === topDeal.orders && d.month_savings_paisa > topDeal.savingsPaisa)
    ) {
      topDeal = {
        id: d.id,
        name: d.name,
        orders: d.month_orders,
        savingsPaisa: d.month_savings_paisa,
      };
    }
  }

  return {
    totalDeals: deals.length,
    activeDeals: deals.filter((d) => d.is_active).length,
    comboValueListedPaisa: deals
      .filter((d) => d.is_active)
      .reduce((a, d) => a + d.price_paisa, 0),
    monthOrdersWithDeals: ordersWithDeals.size,
    monthSavingsPaisa: totalSavings,
    monthSavingsOrdersExact: ordersExact.size,
    monthSavingsOrdersEstimated: ordersEstimated.size,
    avgSavingsPerDealOrderPaisa:
      savingsOrders > 0 ? Math.round(totalSavings / savingsOrders) : 0,
    topDeal,
    deals,
  };
}
