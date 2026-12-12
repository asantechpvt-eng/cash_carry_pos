import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { settlePayments, type PaymentInput } from "@asantech/billing";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  readJson,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
  requireRestaurantTenant,
} from "@/lib/api";
import { asPaisa, rupeesToPaisa } from "@/lib/money";
import { deductStockForPaidOrder } from "@/lib/inventory";
import { applyFbrForPaidOrder } from "@/lib/fbr";
import { earnLoyaltyForPaidOrder } from "@/lib/loyalty";
import { notifyOrderPaid } from "@/lib/notifications";
import { emitTenantEvent } from "@/lib/realtime";
import { fail, fetchOrderDetail, isFailure } from "@/lib/till";
import { isPendingSelfOrder, pendingSelfOrderRefusal } from "@/lib/staff-self-orders";
import { canUseOwnerKhata, shouldNotifyOwnerForKhataCharge } from "@/lib/owner-khata";
import { notifyOwnerKhataCharged } from "@/lib/notifications";

function moneyField(
  body: Record<string, unknown>,
  rupeesKey: string,
  paisaKey: string,
): number | null {
  const hasR = body[rupeesKey] !== undefined && body[rupeesKey] !== null;
  const hasP = body[paisaKey] !== undefined && body[paisaKey] !== null;
  if (hasR === hasP) return null;
  return hasR ? rupeesToPaisa(body[rupeesKey]) : asPaisa(body[paisaKey]);
}

// POST /api/till/orders/[id]/pay — settle an open/held order.
// Body: { payments: [{ paymentMethodId, amount|amountPaisa, tendered?|tenderedPaisa? }] }
// Applied amounts must sum to the stored grand total (which the engine
// computed at save time); only cash may be over-tendered, and that
// over-tender is the change — computed by the engine, stored per row.
//
// Payment is a TILL role's act (owner / supervisor / cashier). A
// waiter NEVER takes payment — the waiter sends the order, the
// cashier settles it here — so the gate is an allowlist: any other
// staff role (waiter, kitchen, rider) is refused 403 server-side,
// not merely shown no button (owner flow order, Oct 19 2026).
export async function POST(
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
  if (!Array.isArray(body.payments) || body.payments.length === 0) {
    return badRequest("payments must be a non-empty array");
  }
  const paymentRows = body.payments as Record<string, unknown>[];

  const result = await withTenant(session.tenantId, async (client) => {
    const orderRes = await client.query("SELECT * FROM orders WHERE id = $1", [id]);
    const order = orderRes.rows[0];
    if (!order) return fail(404, { error: "Order not found" });
    if (order.status === "paid") {
      return fail(400, { error: "This order is already paid" });
    }
    if (order.status !== "open" && order.status !== "held") {
      return fail(400, { error: `A ${order.status} order cannot be paid` });
    }
    // A pending staff self order settles ONLY through the cashier's
    // Staff Self Orders queue (confirm = the salary-deduction tender)
    // — never through ordinary payment.
    if (isPendingSelfOrder(order)) return pendingSelfOrderRefusal();

    // Pay-time customer attach (schema 050): an order rung without a
    // customer — the classic case is a waiter's order settled at the
    // till — can be given its customer as part of the payment itself:
    // the till sends the panel's selected customer with the pay call.
    // This never touches the cart, so it stays possible after the
    // kitchen has the order (the cart PUT is sealed by then, and in
    // paper mode the kitchen "has" it from the moment it is created).
    // A DIFFERENT customer than the one already on the order is
    // refused — a sale's customer is never silently swapped.
    let customerAttachedAtPay = false;
    if (body.customerId !== undefined && body.customerId !== null) {
      if (!isUuid(body.customerId)) {
        return fail(400, { error: "customerId is invalid" });
      }
      if (order.customer_id && order.customer_id !== body.customerId) {
        return fail(400, {
          error:
            "This order already has a different customer attached — the customer cannot be changed at payment.",
          code: "CUSTOMER_MISMATCH",
        });
      }
      if (!order.customer_id) {
        const cust = await client.query(
          "SELECT id FROM customers WHERE id = $1",
          [body.customerId],
        );
        if (cust.rowCount === 0) {
          return fail(400, {
            error: "The customer to attach was not found.",
            code: "CUSTOMER_NOT_FOUND",
          });
        }
        await client.query(
          "UPDATE orders SET customer_id = $2, updated_at = now() WHERE id = $1",
          [id, body.customerId],
        );
        order.customer_id = body.customerId as string;
        customerAttachedAtPay = true;
      }
    }

    // Mandatory customer (owner rule — "customer lazmi"): an order
    // cannot be PAID without a linked customer, whoever created it
    // (till sale, waiter order settled here, delivery COD). The till
    // attaches the customer before payment; this is the server half
    // of the same rule. Offline sales never pass through this route —
    // they finalize inside the sync engine, which must never un-sell
    // a completed sale.
    if (!order.customer_id) {
      return fail(400, {
        error:
          "A customer is required before payment — attach a customer to this order first.",
        code: "CUSTOMER_REQUIRED",
      });
    }

    // Resolve the tenant's own payment methods (RLS: another tenant's
    // method id simply does not exist here).
    const parsed: {
      methodId: string;
      name: string;
      type: string;
      isCredit: boolean;
      isStaffSelf: boolean;
      isOwnerKhata: boolean;
      amountPaisa: number;
      tenderedPaisa: number;
    }[] = [];
    for (let i = 0; i < paymentRows.length; i++) {
      const raw = paymentRows[i];
      if (!raw || typeof raw !== "object") {
        return fail(400, { error: `Payment ${i + 1}: must be an object` });
      }
      if (!isUuid(raw.paymentMethodId)) {
        return fail(400, { error: `Payment ${i + 1}: paymentMethodId is required` });
      }
      const method = await client.query<{
        id: string; name: string; type: string; is_active: boolean; is_credit: boolean;
        is_staff_self: boolean; is_owner_khata: boolean;
      }>(
        "SELECT id, name, type, is_active, is_credit, is_staff_self, is_owner_khata FROM payment_methods WHERE id = $1",
        [raw.paymentMethodId],
      );
      const m = method.rows[0];
      if (!m) return fail(400, { error: `Payment ${i + 1}: payment method not found` });
      if (!m.is_active) {
        return fail(400, { error: `Payment ${i + 1}: "${m.name}" is not active` });
      }
      const amount = moneyField(raw, "amount", "amountPaisa");
      if (amount === null || amount <= 0) {
        return fail(400, { error: `Payment ${i + 1}: amount must be positive` });
      }
      let tendered = amount;
      if (raw.tendered !== undefined || raw.tenderedPaisa !== undefined) {
        const t = moneyField(raw, "tendered", "tenderedPaisa");
        if (t === null) {
          return fail(400, { error: `Payment ${i + 1}: tendered amount is invalid` });
        }
        tendered = t;
      }
      parsed.push({
        methodId: m.id,
        name: m.name,
        type: m.type,
        isCredit: m.is_credit,
        isStaffSelf: m.is_staff_self,
        isOwnerKhata: m.is_owner_khata,
        amountPaisa: amount,
        tenderedPaisa: tendered,
      });
    }

    // Staff self-order tender (052): it exists ONLY so the cashier's
    // queue confirm can settle a pending self order with it. It is
    // never a hand-pickable payment method — a "salary deduction"
    // sale with no staff member attached must be impossible.
    if (parsed.some((p) => p.isStaffSelf)) {
      return fail(400, {
        error: "The Staff Self Order tender is reserved — staff self orders are settled from the Staff Self Orders queue (Confirm), not by hand.",
        code: "STAFF_SELF_TENDER_RESERVED",
      });
    }

    // Owner Khata tender (052): only the owner himself or a cashier
    // (on the owner's instruction) may charge the owner's personal
    // khata, and only onto the reserved Owner Khata customer — the
    // is_credit machinery below then books the due onto that khata.
    const ownerKhataTotal = parsed
      .filter((p) => p.isOwnerKhata)
      .reduce((a, p) => a + p.amountPaisa, 0);
    let payerRole: string | null = null;
    if (ownerKhataTotal > 0) {
      payerRole = await sessionRole(session);
      if (!canUseOwnerKhata(payerRole)) {
        return fail(403, {
          error: "Only the owner or a cashier can charge a bill to Owner Credit.",
          code: "OWNER_KHATA_FORBIDDEN",
        });
      }
      const cust = await client.query<{ is_owner_khata: boolean }>(
        "SELECT is_owner_khata FROM customers WHERE id = $1",
        [order.customer_id],
      );
      if (!cust.rows[0]?.is_owner_khata) {
        return fail(400, {
          error: "The Owner Credit tender can only charge the Owner (Personal Credit) account — attach that account to this bill first (Owner Credit button on the till).",
          code: "OWNER_KHATA_CUSTOMER",
        });
      }
    }

    // Phase 9 (M13) khata: a credit-flagged method books the sale
    // against a customer's khata — with no customer on the order there
    // is nobody to owe the money, so the payment is refused BEFORE
    // anything is written (never a silent cash booking).
    if (parsed.some((p) => p.isCredit) && !order.customer_id) {
      return fail(400, {
        error: "This payment uses a credit method — attach a customer to the order first so the due lands on their credit balance",
        code: "CUSTOMER_REQUIRED",
      });
    }

    const enginePayments: PaymentInput[] = parsed.map((p) => ({
      methodType: p.type,
      amountPaisa: p.amountPaisa,
      tenderedPaisa: p.tenderedPaisa,
    }));
    const settle = settlePayments(order.grand_total_paisa as number, enginePayments);
    if (!settle.ok) {
      return fail(400, { error: settle.message, code: settle.code });
    }

    for (const p of parsed) {
      await client.query(
        `INSERT INTO order_payments
           (tenant_id, order_id, payment_method_id, method_name_snapshot,
            method_type_snapshot, amount_paisa, tendered_paisa, change_paisa, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          session.tenantId,
          id,
          p.methodId,
          p.name,
          p.type,
          p.amountPaisa,
          p.tenderedPaisa,
          p.tenderedPaisa - p.amountPaisa,
          session.userId,
        ],
      );
    }
    await client.query(
      "UPDATE orders SET status = 'paid', paid_at = now(), updated_at = now() WHERE id = $1",
      [id],
    );
    // Phase 7 (M10): the sale is final — deduct recipe stock in THIS
    // transaction. This route is the single payment chokepoint (till
    // sales, waiter orders settled at the cashier, delivery COD), so
    // every paid order deducts exactly once, here.
    await deductStockForPaidOrder(client, session, id);
    // Phase 9 (M13) khata: every credit-method payment becomes a 'due'
    // on the customer's khata, linked to this order, in THIS
    // transaction — the receivable the day posting will pick up.
    for (const p of parsed) {
      if (!p.isCredit) continue;
      await client.query(
        `INSERT INTO khata_entries
           (tenant_id, customer_id, kind, amount_paisa, note, order_id, created_by)
         VALUES ($1,$2,'due',$3,$4,$5,$6)`,
        [
          session.tenantId,
          order.customer_id,
          p.amountPaisa,
          `Order #${order.order_number} — paid on credit (${p.name})`,
          id,
          session.userId,
        ],
      );
    }
    // Phase 9 (M13) FBR: allocate the fiscal number + submit, in THIS
    // transaction. A submission failure is stamped on the order
    // (fbr_status='failed') for a loud retry — it never fails the sale.
    await applyFbrForPaidOrder(client, session, id);
    // Phase 10 (M15) loyalty: points are earned at payment, in THIS
    // transaction — floor(grand_total / Rs 100) × the tenant's rate,
    // once per order (the hook itself is idempotent).
    await earnLoyaltyForPaidOrder(client, session, id);
    // Sound pass (Oct 2026): the owner hears money land — an
    // order_paid bell row (+ sound) for owner + supervisor, in THIS
    // transaction. The producer can never throw, so it can never
    // fail the sale it announces.
    await notifyOrderPaid(client, session.tenantId, {
      orderId: id,
      orderNumber: order.order_number as number,
      amountPaisa: order.grand_total_paisa as number,
      actorUserId: session.userId,
    });
    await audit(client, session, "order.pay", "order", id, {
      order_number: order.order_number,
      grand_total_paisa: order.grand_total_paisa,
      change_paisa: settle.changePaisa,
      methods: parsed.map((p) => p.name),
      ...(customerAttachedAtPay ? { customer_attached_at_pay: true } : {}),
    });
    // Owner khata anti-abuse: when a CASHIER charged the owner's
    // khata, the owner is told immediately — amount + the cashier's
    // name. (The owner's own charges never notify.)
    if (ownerKhataTotal > 0 && shouldNotifyOwnerForKhataCharge(payerRole)) {
      const me = await client.query<{ full_name: string }>(
        "SELECT full_name FROM users WHERE id = $1",
        [session.userId],
      );
      await notifyOwnerKhataCharged(client, session.tenantId, {
        orderId: id,
        orderNumber: order.order_number as number,
        amountPaisa: ownerKhataTotal,
        cashierName: me.rows[0]?.full_name ?? "A cashier",
        actorUserId: session.userId,
      });
    }
    const detail = await fetchOrderDetail(client, id);
    return { order: detail, change_paisa: settle.changePaisa };
  });
  if (isFailure(result)) {
    return NextResponse.json(result.payload, { status: result.status });
  }
  await emitTenantEvent(session.tenantId, "order.updated", {
    orderId: id, branchId: result.order.branch_id, reason: "paid",
    actorUserId: session.userId,
  });
  return NextResponse.json(result);
}
