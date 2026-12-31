import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  reqString,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { verifySupervisorPassword } from "@/lib/approver";
import { reverseStockForRefund } from "@/lib/inventory";
import {
  reverseCouponForOrder,
  reverseLoyaltyForOrder,
} from "@/lib/loyalty";
import { cancelLiveTickets } from "@/lib/kot";
import { reverseCampaignsForOrder } from "@/lib/campaigns";
import { notifyOrderVoided } from "@/lib/notifications";
import { emitTenantEvent } from "@/lib/realtime";
import { fail, fetchOrderDetail, isFailure } from "@/lib/till";
import { isPendingSelfOrder } from "@/lib/staff-self-orders";

// POST /api/till/orders/[id]/void — void an unpaid order, refund a paid
// one. BOTH paths are supervisor-PIN gated and reasoned, always:
//   * no PIN            -> 400 (the till explains what is needed)
//   * wrong PIN         -> 401
//   * no reason         -> 400
//   * already voided / refunded -> 400
// The approver's user id is written to order_voids.approved_by and the
// audit log — a void without a name attached can never exist here
// (Guarantee #6/#12; the competitor failure was silent, ownerless voids).
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const password = body.approvalPassword;
  if (typeof password !== "string" || password.length === 0) {
    return badRequest("A supervisor password is required to void or refund an order");
  }
  const kindRaw = body.kind ?? null;
  if (kindRaw !== null && kindRaw !== "void" && kindRaw !== "refund") {
    return badRequest("kind must be \"void\" or \"refund\"");
  }
  const reasonText = body.reasonText === undefined ? null : reqString(body.reasonText, 500);
  if (body.reasonText !== undefined && reasonText === null) {
    return badRequest("reasonText must be a non-empty string");
  }
  if (body.reasonId !== undefined && body.reasonId !== null && !isUuid(body.reasonId)) {
    return badRequest("reasonId is invalid");
  }

  // Notification (order_voided / order_refunded) recipients, filled
  // inside the transaction on success — the owner role learns about
  // every void/refund from the bell, not from the day-end report.
  let voidAlertUserIds: string[] = [];
  let voidAlertKind: "order_voided" | "order_refunded" | null = null;
  const result = await withTenant(session.tenantId, async (client) => {
    const orderRes = await client.query("SELECT * FROM orders WHERE id = $1", [id]);
    const order = orderRes.rows[0];
    if (!order) return fail(404, { error: "Order not found" });
    if (order.status === "voided" || order.status === "refunded") {
      return fail(400, { error: `This order is already ${order.status}` });
    }
    // A pending staff self order is not voided — the cashier REJECTS
    // it from the Staff Self Orders queue, which keeps the rejection
    // on the record with the decider and reason.
    if (isPendingSelfOrder(order)) {
      return fail(409, {
        error:
          "This is a pending staff self order — reject it from the Staff Self Orders queue on the till instead of voiding it.",
        code: "SELF_ORDER_PENDING",
      });
    }
    const kind = order.status === "paid" ? "refund" : "void";
    if (kindRaw !== null && kindRaw !== kind) {
      return fail(400, {
        error: order.status === "paid"
          ? "A paid order can only be refunded, not voided"
          : "An unpaid order can only be voided, not refunded",
      });
    }

    let reasonId: string | null = null;
    if (body.reasonId) {
      const reason = await client.query(
        "SELECT id FROM discount_reasons WHERE id = $1",
        [body.reasonId],
      );
      if (reason.rowCount === 0) return fail(400, { error: "Reason not found" });
      reasonId = body.reasonId as string;
    }
    if (!reasonId && !reasonText) {
      return fail(400, {
        error: "A reason is required for a void/refund",
        code: "REASON_REQUIRED",
      });
    }

    const approver = await verifySupervisorPassword(client, password);
    if (!approver) return fail(401, { error: "Incorrect supervisor password" });

    const voidRes = await client.query<{ id: string }>(
      `INSERT INTO order_voids
         (tenant_id, order_id, kind, reason_id, reason_text, amount_paisa, approved_by, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id`,
      [
        session.tenantId,
        id,
        kind,
        reasonId,
        reasonText,
        order.grand_total_paisa,
        approver.userId,
        session.userId,
      ],
    );
    const newStatus = kind === "refund" ? "refunded" : "voided";
    await client.query(
      "UPDATE orders SET status = $2, updated_at = now() WHERE id = $1",
      [id, newStatus],
    );
    // Phase 7 (M10): a refund returns the sale's ingredients to the
    // shelf — reversal movements mirror the deductions at the same
    // cost snapshots and reference this void row. A void of an UNPAID
    // order writes nothing: nothing was ever deducted.
    if (kind === "refund") {
      await reverseStockForRefund(client, session, id, voidRes.rows[0].id);
    }
    // Phase 10 (M15): a voided/refunded order unwinds its promotion
    // trail in the same transaction — redeemed points return in full,
    // a refund also claws the earn back (clamped at the live balance),
    // and the coupon redemption is freed for reuse.
    await reverseLoyaltyForOrder(client, session, id, {
      refund: kind === "refund",
    });
    await reverseCouponForOrder(client, id);
    // Promotions (026): campaign redemptions reverse alongside, so a
    // voided/refunded order stops counting toward campaign stats.
    await reverseCampaignsForOrder(client, id);
    // Khata (010/052): a paid-on-khata order carries 'due' entries;
    // unwinding the sale must unwind the due too, or the customer
    // (incl. the Owner Khata account) would owe for a sale that no
    // longer exists. The ledger is append-only, so the reversal is an
    // offsetting 'payment' entry per due — never an edit or delete.
    // (An unpaid void has no dues; the SELECT simply matches none.
    // The NOT EXISTS keeps a retried call from reversing twice.)
    const khataReversal = await client.query<{ amount_paisa: number }>(
      `INSERT INTO khata_entries
         (tenant_id, customer_id, kind, amount_paisa, note, order_id, created_by)
       SELECT tenant_id, customer_id, 'payment', amount_paisa,
              'Reversal — order #' || $2 || ' ' || $3, order_id, $4
         FROM khata_entries
        WHERE order_id = $1 AND kind = 'due'
          AND NOT EXISTS (
            SELECT 1 FROM khata_entries r
             WHERE r.order_id = $1 AND r.kind = 'payment'
               AND r.note LIKE 'Reversal%'
          )
       RETURNING amount_paisa`,
      [id, order.order_number, kind === "refund" ? "refunded" : "voided", session.userId],
    );
    const khataReversedPaisa = khataReversal.rows.reduce(
      (a, r) => a + Number(r.amount_paisa),
      0,
    );
    // A voided order leaves the kitchen board at once: its unfinished
    // tickets are cancelled in the same transaction.
    if (kind === "void") await cancelLiveTickets(client, id);
    await audit(
      client,
      session,
      kind === "refund" ? "order.refund" : "order.void",
      "order",
      id,
      {
        order_number: order.order_number,
        amount_paisa: order.grand_total_paisa,
        approved_by: approver.userId,
        approver_name: approver.fullName,
        reason: reasonText,
        khata_reversed_paisa: khataReversedPaisa,
      },
    );
    voidAlertKind = kind === "refund" ? "order_refunded" : "order_voided";
    voidAlertUserIds = await notifyOrderVoided(client, session.tenantId, {
      orderId: id,
      orderNumber: order.order_number,
      voidKind: kind,
      amountPaisa: Number(order.grand_total_paisa),
      actorUserId: session.userId,
    });
    return fetchOrderDetail(client, id);
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.branch_id, reason: result.status,
    actorUserId: session.userId,
  });
  if (voidAlertKind && voidAlertUserIds.length > 0) {
    await emitTenantEvent(session.tenantId, "notification.created", {
      kind: voidAlertKind,
      userIds: voidAlertUserIds,
    });
  }
  return NextResponse.json({ order: result });
}
