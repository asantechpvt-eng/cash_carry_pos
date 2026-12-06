import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  readJson,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { emitTenantEvent } from "@/lib/realtime";
import {
  createSelfOrder,
  currentPeriod,
  isFailure,
  isValidPeriod,
  listMySelfOrders,
  listSelfOrderQueue,
  outstandingSelfOrderPaisa,
  selfOrderRecordForPeriod,
  summarizeSelfOrders,
  SELF_ORDER_CREATOR_ROLES,
  SELF_ORDER_DECIDE_ROLES,
  SELF_ORDER_RECORD_ROLES,
} from "@/lib/staff-self-orders";
import {
  notifySelfOrderPending,
} from "@/lib/notifications";
import { ownerKhataRecordForPeriod } from "@/lib/owner-khata";

// POST /api/till/self-orders — a staff member punches an order from
// their OWN session. The identity is server-stamped in the lib —
// by default the session user. The ONE exception is the Desi
// picker's staff pick: the body may name staffUserId for the staff
// member the cashier is ringing the meal FOR. Naming SOMEONE ELSE
// requires a queue-deciding role (owner / supervisor / cashier)
// and an active user of this tenant, verified below; naming
// yourself is the classic flow. The order lands PENDING on the
// branch's open till session: not a sale, no kitchen tickets,
// until the cashier confirms it from the queue.
// Create gate: EVERY staff role (SELF_ORDER_CREATOR_ROLES =
// STAFF_ROLES — owner, supervisor, cashier, kitchen, waiter, rider).
// Body: { branchId, type?, tableId?, lines: [...] } — priced by the
// shared engine exactly like a till/waiter order.
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "staff_self_orders");
  if (featureDenied) return featureDenied;
  const roleDenied = await requireRole(session, SELF_ORDER_CREATOR_ROLES);
  if (roleDenied) return roleDenied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (
    body.tableId !== undefined &&
    body.tableId !== null &&
    !isUuid(body.tableId)
  ) {
    return badRequest("tableId is invalid");
  }

  // Desi picker staff pick: resolve the named staff member, if any.
  // The lib stamps THIS identity; created_by / audit stay the
  // session user, so who rang the order is never hidden.
  let staff: { userId: string; fullName: string } | undefined;
  if (body.staffUserId !== undefined && body.staffUserId !== null) {
    if (!isUuid(body.staffUserId)) return badRequest("staffUserId is invalid");
    if (body.staffUserId !== session.userId) {
      const roleDenied = await requireRole(session, SELF_ORDER_DECIDE_ROLES);
      if (roleDenied) return roleDenied;
      const target = await withTenant(session.tenantId, async (client) => {
        const r = await client.query<{ full_name: string }>(
          "SELECT full_name FROM users WHERE id = $1 AND is_active = true",
          [body.staffUserId as string],
        );
        return r.rows[0] ?? null;
      });
      if (!target) {
        return badRequest("That staff member is not an active user on this account");
      }
      staff = { userId: body.staffUserId as string, fullName: target.full_name };
    }
  }

  const result = await withTenant(session.tenantId, async (client) => {
    const created = await createSelfOrder(client, session, body, staff);
    if (isFailure(created)) return created;
    await notifySelfOrderPending(client, session.tenantId, {
      orderId: created.detail.id as string,
      orderNumber: created.detail.order_number as number,
      staffName: (created.detail.staff_self_name as string | null) ?? null,
      amountPaisa: created.detail.grand_total_paisa as number,
      actorUserId: session.userId,
    });
    return created;
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: result.detail.id,
    branchId: result.detail.branch_id,
    reason: "self_order_pending",
    actorUserId: session.userId,
  });
  return NextResponse.json({ order: result.detail }, { status: 201 });
}

// GET /api/till/self-orders?scope=queue&branchId=…  — the cashier's
//   pending queue (owner / supervisor / cashier only).
// GET /api/till/self-orders?scope=mine&period=YYYY-MM — the caller's
//   OWN self orders + period totals + all-time outstanding due.
//   There is deliberately no userId parameter: "mine" is the session.
// GET /api/till/self-orders?scope=record&period=YYYY-MM — the owner
//   record: per-staff totals, settled + outstanding (owner /
//   supervisor only).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const featureDenied = await requireFeature(session, "staff_self_orders");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const scope = q.get("scope") ?? "queue";
  const periodRaw = q.get("period");
  const period = periodRaw ?? currentPeriod();
  if (periodRaw !== null && !isValidPeriod(periodRaw)) {
    return badRequest("period must be YYYY-MM");
  }

  if (scope === "queue") {
    const roleDenied = await requireRole(session, SELF_ORDER_DECIDE_ROLES);
    if (roleDenied) return roleDenied;
    const branchId = q.get("branchId");
    if (!isUuid(branchId)) return badRequest("branchId is required");
    const queue = await withTenant(session.tenantId, (client) =>
      listSelfOrderQueue(client, branchId as string),
    );
    return NextResponse.json({ queue });
  }

  if (scope === "mine") {
    // "Mine" is any staff member's own list — same creator matrix
    // (rider included); the scope itself is the session user only.
    const roleDenied = await requireRole(session, SELF_ORDER_CREATOR_ROLES);
    if (roleDenied) return roleDenied;
    const data = await withTenant(session.tenantId, async (client) => {
      const orders = await listMySelfOrders(client, session.userId, period);
      const outstanding = await outstandingSelfOrderPaisa(client, session.userId);
      return {
        period,
        orders,
        totals: summarizeSelfOrders(orders),
        outstanding_paisa: outstanding,
      };
    });
    return NextResponse.json(data);
  }

  if (scope === "record") {
    const roleDenied = await requireRole(session, SELF_ORDER_RECORD_ROLES);
    if (roleDenied) return roleDenied;
    // ONE record for everyone (owner's order): each staff member's
    // self-order dues AND the owner's own khata row in the same view —
    // every bill in the record says whose it is.
    const data = await withTenant(session.tenantId, async (client) => {
      const staff = await selfOrderRecordForPeriod(client, period);
      const ownerKhata = await ownerKhataRecordForPeriod(client, period);
      return { staff, ownerKhata };
    });
    return NextResponse.json({ period, staff: data.staff, owner_khata: data.ownerKhata });
  }

  return badRequest(`scope must be one of: queue, mine, record`);
}
