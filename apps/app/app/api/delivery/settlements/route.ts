import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
  requireRestaurantTenant,
} from "@/lib/api";
import {
  computeRiderDay,
  currentTradingDay,
  getSettlement,
  settleRiderDay,
} from "@/lib/delivery";
import { fail, isFailure } from "@/lib/till";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/delivery/settlements?branchId=&tradingDay=&riderUserId=
// Without riderUserId: every rider of the tenant with their live
// figures for the day + whether the day is settled. With riderUserId:
// that rider's preview + settlement snapshot.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "rider");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const branchId = q.get("branchId");
  const riderUserId = q.get("riderUserId");
  const tradingDayParam = q.get("tradingDay");
  if (!isUuid(branchId)) return badRequest("branchId is required");
  if (riderUserId !== null && !isUuid(riderUserId)) {
    return badRequest("riderUserId is invalid");
  }
  if (tradingDayParam !== null && !DAY_RE.test(tradingDayParam)) {
    return badRequest("tradingDay must be YYYY-MM-DD");
  }

  const data = await withTenant(session.tenantId, async (client) => {
    const branch = await client.query(
      "SELECT id FROM branches WHERE id = $1 AND is_active = true",
      [branchId],
    );
    if (branch.rowCount === 0) return fail(400, { error: "Branch not found" });
    const tradingDay = tradingDayParam ?? (await currentTradingDay(client));

    if (riderUserId) {
      const figures = await computeRiderDay(client, branchId, riderUserId, tradingDay);
      const settlement = await getSettlement(client, branchId, riderUserId, tradingDay);
      return { tradingDay, riderUserId, figures, settlement };
    }
    const riders = await client.query(
      `SELECT u.id, u.full_name FROM users u
         JOIN roles r ON r.id = u.role_id
        WHERE r.name = 'rider' AND u.is_active = true
        ORDER BY u.full_name`,
    );
    const rows = [];
    for (const r of riders.rows) {
      const figures = await computeRiderDay(client, branchId, r.id, tradingDay);
      const settlement = await getSettlement(client, branchId, r.id, tradingDay);
      rows.push({
        rider_user_id: r.id,
        rider_name: r.full_name,
        figures,
        settlement,
        settled: settlement !== null,
      });
    }
    return { tradingDay, riders: rows };
  });
  if (isFailure(data)) {
    return NextResponse.json(data.payload, { status: data.status });
  }
  return NextResponse.json(data);
}

// POST /api/delivery/settlements — settle one rider's day.
// Body: { branchId, riderUserId, tradingDay?, supervisorPassword }
// PIN-gated like a refund; the snapshot written is immutable.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "rider");
  if (featureDenied) return featureDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.riderUserId)) return badRequest("riderUserId is required");
  if (body.tradingDay !== undefined && body.tradingDay !== null) {
    if (typeof body.tradingDay !== "string" || !DAY_RE.test(body.tradingDay)) {
      return badRequest("tradingDay must be YYYY-MM-DD");
    }
  }
  if (typeof body.supervisorPassword !== "string" || body.supervisorPassword.length === 0) {
    return badRequest("supervisorPassword is required");
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const tradingDay =
      (body.tradingDay as string | undefined) ?? (await currentTradingDay(client));
    return settleRiderDay(client, session, {
      branchId: body.branchId as string,
      riderUserId: body.riderUserId as string,
      tradingDay,
      password: body.supervisorPassword as string,
    });
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  return NextResponse.json({ settlement: result }, { status: 201 });
}
