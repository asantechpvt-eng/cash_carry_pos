import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { cancelLiveTickets, createTicketsForRound } from "@/lib/kot";
import { findActiveZone } from "@/lib/delivery-zones";
import { emitTenantEvent } from "@/lib/realtime";
import {
  fail,
  fetchOrderDetail,
  insertOrderItems,
  isFailure,
  prepareOrder,
  serviceBreakdownJson,
  storedDiscountTotal,
  type PreparedOrder,
} from "@/lib/till";
import {
  reconcileLoyaltyPointsForEdit,
  reverseCouponForOrder,
  reverseLoyaltyForOrder,
} from "@/lib/loyalty";
import {
  isPromotionDropFailure,
  promotionDropNotice,
} from "@/lib/promotion-resume";
import { rewriteCampaignRedemptions } from "@/lib/campaigns";
import { isPendingSelfOrder, pendingSelfOrderRefusal } from "@/lib/staff-self-orders";
import {
  assertContextUsers,
  parseGuests,
  parseOrderContext,
} from "@/lib/order-context";
import {
  canonicalJson,
  customerOnlyDiff,
  preparedLineShapes,
  storedLineShapes,
} from "@/lib/customer-attach";
import { cartSealedByTickets } from "@/lib/order-edit-lock";

// GET /api/till/orders/[id] — full detail (lines, payments, voids).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const order = await withTenant(session.tenantId, (client) =>
    fetchOrderDetail(client, id),
  );
  if (!order) return notFound("Order not found");
  return NextResponse.json({ order });
}

// PUT /api/till/orders/[id] — replace the cart of an OPEN or HELD order.
// Totals are recomputed by the engine; the order number never changes.
// A paid/voided/refunded order is history and cannot be edited.
// Rewriting a cart is a TILL role's act (owner / supervisor / cashier),
// gated exactly like payment: a waiter adds rounds through the waiter
// routes and can never rewrite or remove a sent line from here — any
// other staff role is refused 403 server-side.
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const suiteDenied = await requireRestaurantTenant(session);
  if (suiteDenied) return suiteDenied;
  const roleDenied = await requireRole(session, ["owner", "supervisor", "cashier"]);
  if (roleDenied) return roleDenied;
  const { id } = await params;
  if (!isUuid(id)) return notFound("Order not found");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");

  const result = await withTenant(session.tenantId, async (client) => {
    const existing = await client.query(
      "SELECT * FROM orders WHERE id = $1",
      [id],
    );
    const order = existing.rows[0];
    if (!order) return fail(404, { error: "Order not found" });
    if (order.status !== "open" && order.status !== "held") {
      return fail(400, {
        error: `A ${order.status} order cannot be edited`,
      });
    }
    // A pending staff self order is frozen as the staff member rang
    // it — the cashier confirms or rejects it exactly as punched.
    if (isPendingSelfOrder(order)) return pendingSelfOrderRefusal();
    // Audit #20 (owner decision Oct 24, 2026): a saved order carrying
    // a coupon/loyalty discount is editable after all. The promotion
    // re-validates and re-derives against the edited cart below (the
    // stored promotion is re-attached to the re-price); if it no
    // longer applies it is dropped with a plain notice and the order
    // re-prices. An unedited resumed order never reaches this route —
    // the till pays it at its stored total. Locking the whole cart
    // because one promotion exists was the wrong logic, so the old
    // PROMOTION_DISCOUNT_LOCKED refusal is gone. What stays: an edit
    // cannot INTRODUCE a promotion (a different code, or points the
    // order never held) — that is still create-time only. A body
    // restating the stored promotion itself (a stale client field
    // surviving a resume) is not an introduction.
    const storedPromotion =
      order.discount_source === "coupon" || order.discount_source === "loyalty"
        ? (order.discount_source as "coupon" | "loyalty")
        : null;
    let storedCouponCode: string | null = null;
    if (storedPromotion === "coupon" && order.coupon_id) {
      const couponRow = await client.query<{ code: string }>(
        "SELECT code FROM coupons WHERE id = $1",
        [order.coupon_id],
      );
      storedCouponCode = couponRow.rows[0]?.code ?? null;
    }
    const storedLoyaltyPoints =
      storedPromotion === "loyalty"
        ? Number(order.loyalty_points_redeemed ?? 0)
        : 0;
    const bodyCouponCode =
      typeof body.couponCode === "string" ? body.couponCode.trim() : null;
    const restatesCoupon =
      storedPromotion === "coupon" &&
      storedCouponCode !== null &&
      bodyCouponCode !== null &&
      bodyCouponCode.toUpperCase() === storedCouponCode.toUpperCase();
    const restatesLoyalty =
      storedPromotion === "loyalty" &&
      typeof body.loyaltyRedeemPoints === "number" &&
      body.loyaltyRedeemPoints === storedLoyaltyPoints;
    if (
      (body.couponCode !== undefined && !restatesCoupon) ||
      (body.loyaltyRedeemPoints !== undefined && !restatesLoyalty)
    ) {
      return fail(400, {
        error: "Coupons and loyalty points are applied when an order is first rung, not on edits",
        code: "PROMOTION_AT_CREATE_ONLY",
      });
    }
    const till = await client.query(
      "SELECT status FROM till_sessions WHERE id = $1",
      [order.till_session_id],
    );
    if (till.rows[0]?.status !== "open") {
      return fail(400, { error: "The till session for this order is closed" });
    }
    if (
      body.tableId !== undefined &&
      body.tableId !== null &&
      !isUuid(body.tableId)
    ) {
      return fail(400, { error: "tableId is invalid" });
    }
    if (body.tableId) {
      const table = await client.query(
        "SELECT id FROM dining_tables WHERE id = $1 AND branch_id = $2 AND is_active = true",
        [body.tableId, order.branch_id],
      );
      if (table.rowCount === 0) {
        return fail(400, { error: "Table not found in this branch" });
      }
    }
    if (
      body.customerId !== undefined &&
      body.customerId !== null &&
      !isUuid(body.customerId)
    ) {
      return fail(400, { error: "customerId is invalid" });
    }
    if (body.customerId) {
      const customer = await client.query(
        "SELECT id FROM customers WHERE id = $1 AND is_active = true AND merged_into_id IS NULL",
        [body.customerId],
      );
      if (customer.rowCount === 0) {
        return fail(400, { error: "Customer not found" });
      }
    }
    // Delivery (Phase 6): the address can be corrected while the order
    // is still editable — same validation as at creation, and the fee
    // column is re-stamped from the recomputed bill below so it can
    // never drift from the totals it feeds.
    let deliveryAddress: string | null | undefined;
    if (order.type === "delivery" && body.deliveryAddress !== undefined) {
      const rawAddress = body.deliveryAddress;
      if (
        typeof rawAddress !== "string" ||
        rawAddress.trim().length === 0 ||
        rawAddress.length > 1000
      ) {
        return fail(400, { error: "deliveryAddress must be a non-empty string" });
      }
      deliveryAddress = rawAddress.trim();
    }
    // Delivery zones (schema 028): the area label can be set, changed
    // or cleared while the order is editable — validated exactly as at
    // creation (an ACTIVE zone of this tenant). Undefined = untouched.
    let deliveryZoneId: string | null | undefined;
    if (order.type === "delivery" && body.deliveryZoneId !== undefined) {
      if (body.deliveryZoneId === null) {
        deliveryZoneId = null;
      } else {
        if (!isUuid(body.deliveryZoneId)) {
          return fail(400, { error: "deliveryZoneId is invalid" });
        }
        const zone = await findActiveZone(client, body.deliveryZoneId as string);
        if (!zone) {
          return fail(400, { error: "Delivery zone not found" });
        }
        deliveryZoneId = zone.id;
      }
    }

    // Schema 024: guests + per-type context can be corrected while the
    // order is editable, under the same rules as at creation. Absent
    // keys keep the stored values.
    const guestsParsed = parseGuests(body);
    if (isFailure(guestsParsed)) return guestsParsed;
    let orderContext: object | null | undefined;
    if (body.context !== undefined) {
      const contextParsed = parseOrderContext(body, order.type as string);
      if (isFailure(contextParsed)) return contextParsed;
      const usersOk = await assertContextUsers(client, contextParsed.context);
      if (isFailure(usersOk)) return usersOk;
      orderContext = contextParsed.context;
    }

    // Kitchen guard: once a ticket has been acknowledged, the kitchen is
    // cooking THIS cart. Rewriting it underneath them is refused loudly —
    // void and re-ring instead (Guarantee #6/#7).
    //
    // H-1 (paper-kitchen-print): the guard counts only REAL
    // acknowledgement — a person on the KDS (lib/order-edit-lock). A
    // paper-mode ticket is acknowledged by the SYSTEM at birth
    // (acknowledged_via = 'paper_mode', schema 050): nobody has seen
    // it, the printed slip is the kitchen's working copy, and sealing
    // on it made every paper order uneditable from birth (Change was
    // dead on paper tenants — audit H-1). Paper tickets seal nothing;
    // the change-save reprints the order as an UPDATED slip instead.
    // KDS is unchanged: its tickets are never paper_mode, so the seal
    // trips on exactly the rows it always did (pre-050 NULL rows
    // included — back then only a person could acknowledge).
    const ticketRows = await client.query(
      "SELECT status, acknowledged_via FROM kot_tickets WHERE order_id = $1",
      [id],
    );
    if (cartSealedByTickets(ticketRows.rows)) {
      // Customer-only exception: the seal guards the CART — the
      // customer is not something the kitchen cooks, yet it rides
      // this same UPDATE, so without an exception a cashier could
      // not attach or correct a customer once the kitchen had the
      // order (a waiter's order is acknowledged within seconds):
      // attaching without paying, fixing a wrong customer (the pay
      // route refuses a swap by design) and arming the Owner Khata
      // (which PUTs at once) all died here. So: re-price the
      // submitted cart with the ordinary engine and compare it
      // against the stored order (lib/customer-attach). If every
      // content- and money-bearing fact is identical, the only
      // change this write can carry is the customer — apply ONLY
      // that column, with its audit row, and leave items, tickets
      // and totals exactly as they stand. Anything else differing
      // (or a cart the engine cannot re-price at all) keeps the
      // seal's refusal below, unchanged.
      const sealed = await prepareOrder(client, body, order.type as string, {
        channel: order.source === "online" ? "storefront" : "till",
      });
      if (!isFailure(sealed)) {
        const storedItems = await client.query(
          "SELECT * FROM order_items WHERE order_id = $1 AND is_voided = false",
          [id],
        );
        const storedCampaigns = await client.query(
          `SELECT campaign_id, discount_paisa FROM campaign_redemptions
            WHERE order_id = $1 AND reversed_at IS NULL`,
          [id],
        );
        const verdict = customerOnlyDiff({
          submittedLines: preparedLineShapes(sealed),
          storedLines: storedLineShapes(storedItems.rows),
          submittedTotals: {
            subtotalPaisa: sealed.bill.subtotalPaisa,
            discountTotalPaisa: storedDiscountTotal(sealed.bill),
            serviceTotalPaisa: sealed.bill.serviceTotalPaisa,
            taxTotalPaisa: sealed.bill.taxTotalPaisa,
            grandTotalPaisa: sealed.bill.grandTotalPaisa,
            deliveryFeePaisa: sealed.bill.deliveryFeePaisa,
          },
          storedTotals: {
            subtotalPaisa: order.subtotal_paisa,
            discountTotalPaisa: order.discount_total_paisa,
            serviceTotalPaisa: order.service_total_paisa,
            taxTotalPaisa: order.tax_total_paisa,
            grandTotalPaisa: order.grand_total_paisa,
            deliveryFeePaisa: order.delivery_fee_paisa,
          },
          submittedDiscount: {
            ruleId: sealed.discountRuleId,
            reasonId: sealed.discountReasonId,
            source: sealed.discountSource,
          },
          storedDiscount: {
            ruleId: order.discount_rule_id,
            reasonId: order.discount_reason_id,
            source: order.discount_source,
          },
          submittedOverrides: {
            servicePercent: sealed.servicePercentOverride,
            taxPercent: sealed.taxPercentOverride,
          },
          storedOverrides: {
            servicePercent:
              order.service_percent_override != null
                ? Number(order.service_percent_override)
                : null,
            taxPercent:
              order.tax_percent_override != null
                ? Number(order.tax_percent_override)
                : null,
          },
          submittedFields: {
            tableId: body.tableId !== undefined ? body.tableId : order.table_id,
            guests: guestsParsed.provided ? guestsParsed.guests : order.guests,
            contextJson: canonicalJson(
              orderContext !== undefined ? orderContext : order.order_context,
            ),
            deliveryAddress:
              deliveryAddress !== undefined
                ? deliveryAddress
                : order.delivery_address,
            deliveryZoneId:
              deliveryZoneId !== undefined
                ? deliveryZoneId
                : order.delivery_zone_id,
          },
          storedFields: {
            tableId: order.table_id,
            guests: order.guests,
            contextJson: canonicalJson(order.order_context),
            deliveryAddress: order.delivery_address,
            deliveryZoneId: order.delivery_zone_id,
          },
          submittedCampaigns: sealed.campaignApplications.map((a) => ({
            campaignId: a.campaignId,
            amountPaisa: a.amountPaisa,
          })),
          storedCampaigns: storedCampaigns.rows.map((r) => ({
            campaignId: r.campaign_id,
            amountPaisa: r.discount_paisa,
          })),
        });
        if (verdict.ok) {
          const newCustomerId =
            body.customerId !== undefined ? body.customerId : order.customer_id;
          if (newCustomerId !== order.customer_id) {
            await client.query(
              "UPDATE orders SET customer_id = $2, updated_at = now() WHERE id = $1",
              [id, newCustomerId],
            );
            await audit(client, session, "order.update", "order", id, {
              order_number: order.order_number,
              customer_only: true,
              customer_id: newCustomerId,
              previous_customer_id: order.customer_id,
            });
          }
          const detail = await fetchOrderDetail(client, id);
          return { detail, tickets: [], customerOnly: true };
        }
      }
      return fail(400, {
        error: "The kitchen has already acknowledged this order — void it and ring a new one instead of editing",
        code: "KITCHEN_IN_PROGRESS",
      });
    }

    // Deal targeting (schema 018) follows the ORDER's own channel: a
    // re-rung online order keeps storefront rules, everything else is
    // the till channel.
    //
    // Audit #20: when the order carries a stored promotion, the
    // re-price re-attaches it (coupon by its stored code, loyalty by
    // its stored points) with the order's own redemption excluded
    // from the usage/balance gates (lib/till promotionRevalidation),
    // and the client is never trusted for the promotion amount — the
    // expected-total assertion is stripped, because the local panel
    // prices a coupon order without the coupon. If the promotion no
    // longer applies (its failure code is a drop failure), the edit
    // is retried without it and the order re-prices; the paper trail
    // and the plain notice are settled after the UPDATE below.
    // Anything else failing stays loud and the edit is refused.
    // A loyalty order whose customer changed hands cannot keep the
    // points — they belong to the stored customer — so it drops with
    // its own notice instead of re-validating against the new one.
    const channel = order.source === "online" ? "storefront" : "till";
    const effectiveCustomerId =
      body.customerId !== undefined ? body.customerId : order.customer_id;
    let promotionDropped: { source: "coupon" | "loyalty"; notice: string } | null = null;
    let prepared: PreparedOrder;
    if (storedPromotion === "coupon" && storedCouponCode === null) {
      // The coupon record itself is gone — nothing to re-validate.
      const plain = await prepareOrder(client, body, order.type as string, { channel });
      if (isFailure(plain)) return plain;
      prepared = plain;
      promotionDropped = {
        source: "coupon",
        notice: promotionDropNotice("coupon", "COUPON_NOT_FOUND", null),
      };
    } else if (
      storedPromotion === "loyalty" &&
      effectiveCustomerId !== order.customer_id
    ) {
      const plain = await prepareOrder(client, body, order.type as string, { channel });
      if (isFailure(plain)) return plain;
      prepared = plain;
      promotionDropped = {
        source: "loyalty",
        notice: promotionDropNotice("loyalty", "LOYALTY_CUSTOMER_CHANGED"),
      };
    } else if (storedPromotion) {
      const revalidationBody = {
        ...body,
        expectedTotalPaisa: undefined,
        customerId: effectiveCustomerId ?? null,
        ...(storedPromotion === "coupon"
          ? { couponCode: storedCouponCode }
          : { loyaltyRedeemPoints: storedLoyaltyPoints }),
      };
      const attempt = await prepareOrder(client, revalidationBody, order.type as string, {
        channel,
        promotionRevalidation: { orderId: id },
      });
      if (isFailure(attempt) && isPromotionDropFailure(attempt.payload?.code)) {
        const plain = await prepareOrder(client, body, order.type as string, { channel });
        if (isFailure(plain)) return plain;
        prepared = plain;
        promotionDropped = {
          source: storedPromotion,
          notice: promotionDropNotice(storedPromotion, attempt.payload?.code, storedCouponCode),
        };
      } else if (isFailure(attempt)) {
        return attempt;
      } else {
        prepared = attempt;
      }
    } else {
      const plain = await prepareOrder(client, body, order.type as string, { channel });
      if (isFailure(plain)) return plain;
      prepared = plain;
    }
    const { bill } = prepared;

    // Retire the not-yet-acknowledged tickets of the old cart, then
    // rebuild items + tickets in the same transaction. Retired tickets
    // are deleted (their cancellation lives in the audit log) so the
    // fresh tickets can take the (order, station, round) slots.
    await cancelLiveTickets(client, id);
    // Paper mode (H-1): the seal above now lets a rewrite through
    // while paper tickets sit in 'ready'/'served' (in paper mode a
    // waiter may mark an order served before it is paid). Those
    // tickets still occupy (order, station, round) slots the rebuild
    // must refill — retire them as well, so the fresh tickets carry
    // the whole new cart and the UPDATED slip prints every line.
    // Only paper_mode tickets can be in these states at this line: a
    // user-acknowledged one would have sealed the cart and refused
    // this PUT above.
    await client.query(
      `UPDATE kot_tickets SET status = 'cancelled', updated_at = now()
        WHERE order_id = $1 AND status IN ('ready', 'served')
          AND acknowledged_via = 'paper_mode'`,
      [id],
    );
    await client.query(
      "DELETE FROM kot_tickets WHERE order_id = $1 AND status = 'cancelled'",
      [id],
    );
    await client.query("DELETE FROM order_items WHERE order_id = $1", [id]);
    await client.query(
      `UPDATE orders SET
         table_id = $2,
         subtotal_paisa = $3, discount_total_paisa = $4,
         service_total_paisa = $5, tax_total_paisa = $6,
         grand_total_paisa = $7, service_breakdown = $8, tax_breakdown = $9,
         discount_rule_id = $10, discount_reason_id = $11,
         discount_name = $12, discount_approved_by = $13,
         customer_id = $14, delivery_fee_paisa = $15,
         delivery_address = $16, delivery_zone_id = $17,
         discount_source = $18, guests = $19, order_context = $20,
         service_percent_override = $21, tax_percent_override = $22,
         coupon_id = $23, loyalty_points_redeemed = $24,
         updated_at = now()
       WHERE id = $1`,
      [
        id,
        body.tableId !== undefined ? body.tableId : order.table_id,
        bill.subtotalPaisa,
        storedDiscountTotal(bill),
        bill.serviceTotalPaisa,
        bill.taxTotalPaisa,
        bill.grandTotalPaisa,
        serviceBreakdownJson(bill, prepared.servicePercentOverride),
        JSON.stringify(bill.taxGroups.map((g) => ({ rate_percent: g.ratePercent, taxable_paisa: g.taxablePaisa, tax_paisa: g.taxPaisa, included_paisa: g.includedPaisa }))),
        prepared.discountRuleId,
        prepared.discountReasonId,
        prepared.discountName,
        prepared.discountApprovedBy,
        body.customerId !== undefined ? body.customerId : order.customer_id,
        bill.deliveryFeePaisa,
        deliveryAddress !== undefined ? deliveryAddress : order.delivery_address,
        deliveryZoneId !== undefined ? deliveryZoneId : order.delivery_zone_id,
        prepared.discountSource,
        guestsParsed.provided ? guestsParsed.guests : order.guests,
        orderContext !== undefined
          ? orderContext
            ? JSON.stringify(orderContext)
            : null
          : order.order_context,
        prepared.servicePercentOverride,
        prepared.taxPercentOverride,
        prepared.couponId,
        prepared.loyaltyPoints,
      ],
    );
    await insertOrderItems(client, session.tenantId, id, prepared);
    // Promotions (026): the re-rung cart re-evaluated campaigns
    // inside prepareOrder — rewrite the order's campaign attribution
    // from the fresh bill (a campaign code, refused on edits, does
    // not survive a re-ring; auto campaigns re-apply as they stand).
    await rewriteCampaignRedemptions(client, {
      tenantId: session.tenantId,
      orderId: id,
      customerId:
        body.customerId !== undefined ? body.customerId : order.customer_id,
      applications: prepared.campaignApplications,
    });
    // Audit #20 paper trail (same transaction as the re-price): a kept
    // coupon's redemption row tracks the re-derived amount (the same
    // bill.discountTotalPaisa persistNewOrder wrote at creation); a
    // kept loyalty hold shrinks to the re-derived points (reverse +
    // fresh redeem, never a bare adjust — see lib/loyalty); a dropped
    // promotion returns what the order held.
    if (promotionDropped?.source === "coupon") {
      await reverseCouponForOrder(client, id);
    } else if (promotionDropped?.source === "loyalty") {
      // Refund to the STORED customer (order.customer_id is the
      // pre-UPDATE row): the UPDATE above already rewrote the
      // order's customer, and the points belong to whoever redeemed
      // them, not to whoever the order belongs to now.
      await reverseLoyaltyForOrder(client, session, id, {
        refund: false,
        customerId: order.customer_id,
      });
    } else if (storedPromotion === "coupon" && prepared.couponId) {
      await client.query(
        `UPDATE coupon_redemptions SET discount_paisa = $2
          WHERE order_id = $1 AND reversed_at IS NULL`,
        [id, bill.discountTotalPaisa],
      );
    } else if (
      storedPromotion === "loyalty" &&
      prepared.loyaltyPoints < storedLoyaltyPoints
    ) {
      await reconcileLoyaltyPointsForEdit(
        client,
        session,
        id,
        order.order_number,
        prepared.loyaltyPoints,
      );
    }
    const rounds = [...new Set(prepared.lineMeta.map((m) => m.kot_round))];
    const tickets = [];
    for (const round of rounds) {
      tickets.push(
        ...(await createTicketsForRound(
          client,
          session.tenantId,
          { id, branch_id: order.branch_id as string },
          round,
        )),
      );
    }
    await audit(client, session, "order.update", "order", id, {
      order_number: order.order_number,
      grand_total_paisa: bill.grandTotalPaisa,
      tickets: tickets.length,
      ...(promotionDropped ? { promotion_dropped: promotionDropped.source } : {}),
    });
    const detail = await fetchOrderDetail(client, id);
    return { detail, tickets, promotionDropped };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id,
    branchId: result.detail.branch_id,
    reason:
      (result as { customerOnly?: boolean }).customerOnly === true
        ? "customer_attach"
        : "recart",
    actorUserId: session.userId,
  });
  if (result.tickets.length > 0) {
    await emitTenantEvent(session.tenantId, "ticket.created", {
      orderId: id,
      orderNumber: result.detail.order_number,
      branchId: result.detail.branch_id,
      actorUserId: session.userId,
      tickets: result.tickets.map((t) => ({
        id: t.id,
        stationId: t.station_id,
        stationName: t.station_name,
        round: t.kot_round,
        status: t.status,
      })),
    });
  }
  return NextResponse.json({
    order: result.detail,
    tickets: result.tickets,
    ...((result as { promotionDropped?: { source: string; notice: string } })
      .promotionDropped
      ? {
          promotionDropped: (
            result as { promotionDropped: { source: string; notice: string } }
          ).promotionDropped,
        }
      : {}),
  });
}
