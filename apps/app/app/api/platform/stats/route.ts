import { NextResponse } from "next/server";
import {
  platformListSubscriptions,
  platformListTenants,
  withTenant,
} from "@asantech/db";
import { readPlatformSession } from "@/lib/platform";
import { tenantPeriodStats, type PeriodFigures } from "@/lib/platform-stats";
import {
  deriveSubscriptionStatus,
  type SubscriptionBadge,
} from "@/lib/subscriptions";

// GET /api/platform/stats — the Overview earnings table + platform
// totals: every tenant's sales today and this calendar month, from
// the same canonical report functions the restaurants' own Reports
// use (lib/platform-stats), plus AsanTech's RECORDED subscription
// fees. The fee figure is bookkeeping from the subscription records
// (016) — money AsanTech has recorded, never collected payments:
// a Monthly (or any non-Annual) record counts at its recorded
// amount; an Annual record counts at 1/12 of its recorded amount;
// cancelled records are excluded entirely (closed business).
// Records with no amount recorded are counted separately so the UI
// can state the basis honestly. Platform session only.
export async function GET() {
  const admin = await readPlatformSession();
  if (!admin) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }
  const [tenants, subscriptions] = await Promise.all([
    platformListTenants(),
    platformListSubscriptions(),
  ]);
  const badgeByTenant = new Map<string, SubscriptionBadge>(
    subscriptions.map((s) => [
      s.tenant_id,
      {
        planName: s.plan_name,
        status: deriveSubscriptionStatus({
          endsOn: s.ends_on,
          daysRemaining: s.days_remaining,
          cancelled: s.cancelled,
        }),
        daysRemaining: s.days_remaining,
        endsOn: s.ends_on,
      },
    ]),
  );

  const rows = [];
  const totals: { today: PeriodFigures; month: PeriodFigures } = {
    today: { orders: 0, gross_paisa: 0, refunds_paisa: 0, net_paisa: 0, avg_ticket_paisa: 0 },
    month: { orders: 0, gross_paisa: 0, refunds_paisa: 0, net_paisa: 0, avg_ticket_paisa: 0 },
  };
  for (const t of tenants) {
    const s = await withTenant(t.tenant_id, (client) => tenantPeriodStats(client));
    rows.push({
      tenant_id: t.tenant_id,
      name: t.name,
      slug: t.slug,
      status: t.status,
      subscription: badgeByTenant.get(t.tenant_id) ?? null,
      today: s.today,
      month: s.month,
    });
    for (const key of ["today", "month"] as const) {
      totals[key].orders += s[key].orders;
      totals[key].gross_paisa += s[key].gross_paisa;
      totals[key].refunds_paisa += s[key].refunds_paisa;
    }
  }
  for (const key of ["today", "month"] as const) {
    totals[key].net_paisa = totals[key].gross_paisa - totals[key].refunds_paisa;
    totals[key].avg_ticket_paisa =
      totals[key].orders > 0
        ? Math.round(totals[key].gross_paisa / totals[key].orders)
        : 0;
  }

  // Cancelled records are closed business — their amounts never
  // count toward the monthly figure (records_total below counts the
  // same non-cancelled population, so the stated basis is exact).
  const liveSubs = subscriptions.filter((s) => !s.cancelled);
  let feesMonthly = 0;
  let feesWithAmount = 0;
  for (const s of liveSubs) {
    if (s.amount_paisa === null) continue;
    feesWithAmount += 1;
    feesMonthly +=
      s.plan_name.trim().toLowerCase() === "annual"
        ? Math.round(s.amount_paisa / 12)
        : s.amount_paisa;
  }

  return NextResponse.json({
    tenants: rows,
    totals,
    recorded_fees: {
      monthly_paisa: feesMonthly,
      records_with_amount: feesWithAmount,
      records_total: liveSubs.length,
    },
  });
}
