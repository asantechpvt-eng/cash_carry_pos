import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  optInt,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import { getLoyaltySettings } from "@/lib/loyalty";

// GET /api/loyalty/settings — the tenant's loyalty configuration
// (defaults when never saved: disabled, 1 pt per Rs 100, 1 pt = Rs 1).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): the till reads the loyalty config
  // for its redemption preview — an operational read, whitelisted
  // like settings/general. Writes are owner/supervisor (PUT below).
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier", "waiter"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "loyalty");
  if (featureDenied) return featureDenied;
  const settings = await withTenant(session.tenantId, (client) =>
    getLoyaltySettings(client),
  );
  return NextResponse.json({ settings });
}

// PUT /api/loyalty/settings — { enabled, earnPointsPer100rs,
// pointValuePaisa, minRedeemPoints }. Note for operators: with a
// tenant rounding rule on, keep pointValuePaisa a whole number of
// rupees (the default 100 is) so redemption discounts are exact.
export async function PUT(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "loyalty");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (typeof body.enabled !== "boolean") {
    return badRequest("enabled must be a boolean");
  }
  const earn = optInt(body.earnPointsPer100rs, -1, 0, 1000);
  if (earn === null || earn < 0) {
    return badRequest("earnPointsPer100rs must be a non-negative integer");
  }
  const value = optInt(body.pointValuePaisa, -1, 1, 1_000_000);
  if (value === null || value <= 0) {
    return badRequest("pointValuePaisa must be a positive integer");
  }
  const minRedeem = optInt(body.minRedeemPoints, -1, 1, 1_000_000);
  if (minRedeem === null || minRedeem < 1) {
    return badRequest("minRedeemPoints must be at least 1");
  }
  const settings = await withTenant(session.tenantId, async (client) => {
    await client.query(
      `INSERT INTO loyalty_settings
         (tenant_id, enabled, earn_points_per_100rs, point_value_paisa, min_redeem_points)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         earn_points_per_100rs = EXCLUDED.earn_points_per_100rs,
         point_value_paisa = EXCLUDED.point_value_paisa,
         min_redeem_points = EXCLUDED.min_redeem_points,
         updated_at = now()`,
      [session.tenantId, body.enabled, earn, value, minRedeem],
    );
    await audit(client, session, "loyalty.settings_save", "loyalty_settings", null, {
      enabled: body.enabled, earn_points_per_100rs: earn,
      point_value_paisa: value, min_redeem_points: minRedeem,
    });
    return getLoyaltySettings(client);
  });
  return NextResponse.json({ settings });
}
