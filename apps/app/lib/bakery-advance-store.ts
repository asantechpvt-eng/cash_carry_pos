// DB access for bakery advance / cake orders (150, Phase B/D5, spec
// §4.5). All queries run inside the caller's withTenant transaction,
// so RLS confines every read and write to the caller's tenant and
// each step is atomic — one transaction per step, same discipline as
// retail sales.
//
// Ledger model (one posting per payment, never double-posted):
//   * Collecting an advance writes ONE bakery_advance_payments row
//     AND exactly ONE credit_transactions row (kind 'payment',
//     NEGATIVE amount — the 039 sign convention, via
//     insertCreditEntry). The payment row IS the receipt; the
//     customer ledger reads it. Outstanding goes negative by the
//     advance: that negative balance IS the customer's credit.
//   * Delivery creates a NORMAL retail sale (createRetailSale,
//     paymentMethod 'credit', full total) in the SAME transaction:
//     the credit_sale (+total) nets against the advance (−advance),
//     leaving exactly the balance due outstanding. When the balance
//     is paid now (cash/card), one more ledger payment (−balance)
//     settles it in the same transaction; when the balance stays on
//     credit, nothing more is written and the outstanding IS the
//     balance due. The order then points at the delivery sale.
//   * Cancel writes NOTHING to the ledger — the advance stays as
//     customer credit (no auto-refund, Seeds precedent).
//
// Delivery pricing: the sale uses the ORDER-TIME price snapshots
// (the createRetailSale explicit-price rule), so the delivered
// total equals the quoted total — the customer pays exactly what
// was quoted, even if the owner changed a catalog price after the
// order. A custom cake's snapshot price comes from the cake matrix
// at order time. The delivered total is stored on the order, so
// the receipt can show both figures.
//
// NO stock reservation: creating an order or collecting an advance
// touches no stock_batches row at all. The delivery-day FEFO check
// inside createRetailSale is the guard — a short delivery fails
// closed (400) having written nothing, and the order stays open /
// partial.
//
// Credit-limit note: the delivery sale is a credit sale for the
// full total, so the 039 rule applies — a customer with NO credit
// limit (limit 0) cannot be delivered to until a limit is set, and
// a PIN cannot invent one. Set the limit (at least the balance due)
// when taking the order; the order screen shows the balance due so
// staff can see what limit is needed.
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { createRetailSale } from "@/lib/retail-sale-store";
import { todayInKarachi } from "@/lib/retail-sale";
import { insertCreditEntry } from "@/lib/retail-credit-store";
import {
  advanceActionRefusal,
  balanceDuePaisa,
  buildAdvanceReceipt,
  canAdvanceAction,
  deliveryBalanceDuePaisa,
  type AdvanceDeliverInput,
  type AdvanceOrderCreateInput,
  type AdvancePaymentInput,
  type AdvanceReceipt,
} from "@/lib/bakery-advance-orders";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export type AdvanceOutcome<T> =
  | { value: T }
  | { error: string; status: number; code?: string; missing?: boolean };

export interface AdvanceOrderItemRow {
  id: string;
  productId: string;
  productName: string;
  qty: number;
  unitPricePaisa: number;
  lineTotalPaisa: number;
}

export interface AdvancePaymentRow {
  id: string;
  amountPaisa: number;
  method: string;
  receivedBy: string | null;
  receivedAt: string;
}

export interface AdvanceOrderRow {
  id: string;
  orderNo: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  deliveryDate: string;
  status: string;
  advancePaisa: number;
  totalPaisa: number;
  balanceDuePaisa: number;
  notes: string | null;
  cakeSize: string | null;
  cakeFlavour: string | null;
  messageOnCake: string | null;
  deliveryMode: string;
  deliveryAddress: string | null;
  pickupSlotId: string | null;
  pickupSlotLabel: string | null;
  isCustomCake: boolean;
  cakeConfig: Record<string, unknown> | null;
  deliveredSaleId: string | null;
  deliveredTotalPaisa: number | null;
  createdAt: string;
  items: AdvanceOrderItemRow[];
  payments: AdvancePaymentRow[];
  receipt: AdvanceReceipt;
}

const ORDER_HEAD_COLS = `o.id, o.order_no, o.customer_id,
  c.name AS customer_name, c.phone AS customer_phone,
  o.delivery_date::text AS delivery_date, o.status,
  o.advance_paisa, o.total_paisa, o.notes, o.cake_size,
  o.cake_flavour, o.message_on_cake, o.delivery_mode,
  o.delivery_address, o.pickup_slot_id,
  s.label AS pickup_slot_label, o.cake_config, o.is_custom_cake,
  o.delivered_sale_id,
  o.delivered_total_paisa, o.created_at`;
const ORDER_HEAD_FROM = `bakery_advance_orders o
  JOIN customers c ON c.id = o.customer_id
  LEFT JOIN bakery_pickup_slots s ON s.id = o.pickup_slot_id`;

/** The cake_config snapshot is server-written JSON; a corrupt
 *  value must never break the order screen — it reads as null. */
function parseCakeConfig(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function presentOrder(
  head: Record<string, unknown>,
  items: AdvanceOrderItemRow[],
  payments: AdvancePaymentRow[],
): AdvanceOrderRow {
  const total = num(head.total_paisa);
  const advance = num(head.advance_paisa);
  return {
    id: head.id as string,
    orderNo: head.order_no as string,
    customerId: head.customer_id as string,
    customerName: head.customer_name as string,
    customerPhone: (head.customer_phone as string | null) ?? "",
    deliveryDate: head.delivery_date as string,
    status: head.status as string,
    advancePaisa: advance,
    totalPaisa: total,
    balanceDuePaisa: balanceDuePaisa(total, advance),
    notes: (head.notes as string | null) ?? null,
    cakeSize: (head.cake_size as string | null) ?? null,
    cakeFlavour: (head.cake_flavour as string | null) ?? null,
    messageOnCake: (head.message_on_cake as string | null) ?? null,
    deliveryMode: (head.delivery_mode as string) ?? "pickup",
    deliveryAddress: (head.delivery_address as string | null) ?? null,
    pickupSlotId: (head.pickup_slot_id as string | null) ?? null,
    pickupSlotLabel: (head.pickup_slot_label as string | null) ?? null,
    isCustomCake: head.is_custom_cake === true,
    cakeConfig: parseCakeConfig(head.cake_config),
    deliveredSaleId: (head.delivered_sale_id as string | null) ?? null,
    deliveredTotalPaisa:
      head.delivered_total_paisa === null || head.delivered_total_paisa === undefined
        ? null
        : num(head.delivered_total_paisa),
    createdAt: head.created_at as string,
    items,
    payments,
    receipt: buildAdvanceReceipt({
      orderNo: head.order_no as string,
      customerName: head.customer_name as string,
      deliveryDate: head.delivery_date as string,
      status: head.status as string,
      lines: items.map((i) => ({
        productName: i.productName,
        qty: i.qty,
        unitPricePaisa: i.unitPricePaisa,
        lineTotalPaisa: i.lineTotalPaisa,
      })),
      totalPaisa: total,
      advancePaisa: advance,
      cakeSize: (head.cake_size as string | null) ?? null,
      cakeFlavour: (head.cake_flavour as string | null) ?? null,
      messageOnCake: (head.message_on_cake as string | null) ?? null,
      deliveredTotalPaisa:
        head.delivered_total_paisa === null || head.delivered_total_paisa === undefined
          ? null
          : num(head.delivered_total_paisa),
    }),
  };
}

async function fetchOrderDetail(
  client: PoolClient,
  orderId: string,
): Promise<AdvanceOrderRow | null> {
  const head = await client.query(
    `SELECT ${ORDER_HEAD_COLS} FROM ${ORDER_HEAD_FROM} WHERE o.id = $1`,
    [orderId],
  );
  if (head.rowCount === 0) return null;
  const itemsRes = await client.query(
    `SELECT id, order_id, product_id, product_name, qty, unit_price_paisa
       FROM bakery_advance_order_items
      WHERE order_id = $1 ORDER BY created_at, id`,
    [orderId],
  );
  const items: AdvanceOrderItemRow[] = itemsRes.rows.map((r) => ({
    id: r.id as string,
    productId: r.product_id as string,
    productName: r.product_name as string,
    qty: num(r.qty),
    unitPricePaisa: num(r.unit_price_paisa),
    lineTotalPaisa: Math.round(num(r.qty) * num(r.unit_price_paisa)),
  }));
  const payRes = await client.query(
    `SELECT id, order_id, amount_paisa, method, received_by, received_at
       FROM bakery_advance_payments
      WHERE order_id = $1 ORDER BY received_at, id`,
    [orderId],
  );
  const payments: AdvancePaymentRow[] = payRes.rows.map((r) => ({
    id: r.id as string,
    amountPaisa: num(r.amount_paisa),
    method: r.method as string,
    receivedBy: (r.received_by as string | null) ?? null,
    receivedAt: r.received_at as string,
  }));
  return presentOrder(head.rows[0], items, payments);
}

export async function fetchAdvanceOrder(
  client: PoolClient,
  orderId: string,
): Promise<AdvanceOrderRow | null> {
  return fetchOrderDetail(client, orderId);
}

export async function fetchAdvanceOrders(
  client: PoolClient,
  opts?: { status?: string },
): Promise<AdvanceOrderRow[]> {
  const res = await client.query(
    `SELECT ${ORDER_HEAD_COLS} FROM ${ORDER_HEAD_FROM}
      ${opts?.status ? "WHERE o.status = $1 " : ""}
      ORDER BY o.created_at DESC, o.id LIMIT 100`,
    opts?.status ? [opts.status] : [],
  );
  const out: AdvanceOrderRow[] = [];
  for (const row of res.rows) {
    const detail = await fetchOrderDetail(client, row.id as string);
    if (detail) out.push(detail);
  }
  return out;
}

export async function createAdvanceOrder(
  client: PoolClient,
  session: SessionClaims,
  input: AdvanceOrderCreateInput,
): Promise<AdvanceOutcome<AdvanceOrderRow>> {
  await client.query("SELECT id FROM tenants WHERE id = $1 FOR UPDATE", [
    session.tenantId,
  ]);
  // Credit requires name + mobile, as retail: the customer must
  // exist, be active and unmerged, and carry both.
  const customer = await client.query(
    `SELECT id, name, phone, credit_limit_paisa FROM customers
      WHERE id = $1 AND merged_into_id IS NULL AND is_active = true`,
    [input.customerId],
  );
  if (customer.rowCount === 0) {
    return { error: "Customer not found", status: 400 };
  }
  const c = customer.rows[0];
  if (
    typeof c.name !== "string" ||
    c.name.trim() === "" ||
    typeof c.phone !== "string" ||
    c.phone.trim() === ""
  ) {
    return {
      error:
        "An advance order needs a customer with a name and a mobile number — add both on the customer first",
      status: 400,
    };
  }
  // Resolve every line from the catalog — the unit price snapshot
  // is the catalog retail price at order time; the client never
  // supplies a price. Raw materials can never be ordered. A custom
  // cake's line is priced from the cake matrix instead (the route
  // priced it server-side and filled in unitPricePaisa).
  let totalPaisa = 0;
  const resolved: { productId: string; productName: string; qty: number; unitPricePaisa: number }[] = [];
  if (input.customCake) {
    const cc = input.customCake;
    if (
      input.items.filter((i) => i.productId === cc.productId).length !== 1
    ) {
      return {
        error: "A custom cake order needs exactly one cake line — the cake itself (other items can be added beside it)",
        status: 400,
      };
    }
    if (cc.unitPricePaisa === null || cc.unitPricePaisa <= 0) {
      return {
        error: "The custom cake was not priced — price it from the cake matrix first",
        status: 400,
      };
    }
    // Daily limit + slot capacity, re-checked here under the
    // tenant-row lock so two cashiers cannot book the last cake
    // (or the last slot) at the same moment.
    const settingsRes = await client.query(
      `SELECT bakery_cake_matrix_enabled, bakery_daily_cake_limit
         FROM tenant_settings WHERE tenant_id = $1`,
      [session.tenantId],
    );
    const matrixEnabled =
      settingsRes.rowCount === 0 ? true : settingsRes.rows[0].bakery_cake_matrix_enabled !== false;
    if (!matrixEnabled) {
      return {
        error: "Custom cakes are switched off in Bakery Settings — switch the cake matrix on first",
        status: 400,
      };
    }
    const dailyLimit =
      settingsRes.rowCount === 0 ? 5 : num(settingsRes.rows[0].bakery_daily_cake_limit);
    const bookedRes = await client.query<{ n: string }>(
      `SELECT COUNT(*) AS n FROM bakery_advance_orders
        WHERE delivery_date = $1 AND is_custom_cake = true
          AND status IN ('open', 'partial')`,
      [input.deliveryDate],
    );
    const booked = Number(bookedRes.rows[0].n);
    if (dailyLimit > 0 && booked >= dailyLimit) {
      return {
        error: `No more custom cakes can be booked for ${input.deliveryDate} — the daily limit of ${dailyLimit} is already full`,
        status: 409,
      };
    }
    if (cc.pickupSlotId) {
      const slotRes = await client.query(
        `SELECT id, label, max_orders, is_active FROM bakery_pickup_slots WHERE id = $1`,
        [cc.pickupSlotId],
      );
      if (slotRes.rowCount === 0 || slotRes.rows[0].is_active !== true) {
        return {
          error: "The picked pickup slot is no longer available — pick another slot",
          status: 400,
        };
      }
      const slotBookedRes = await client.query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM bakery_advance_orders
          WHERE delivery_date = $1 AND pickup_slot_id = $2
            AND is_custom_cake = true AND status IN ('open', 'partial')`,
        [input.deliveryDate, cc.pickupSlotId],
      );
      const slotBooked = Number(slotBookedRes.rows[0].n);
      if (slotBooked >= num(slotRes.rows[0].max_orders)) {
        return {
          error: `The ${slotRes.rows[0].label as string} pickup slot is full for ${input.deliveryDate} — pick another slot`,
          status: 409,
        };
      }
    }
  }
  for (const item of input.items) {
    const product = await client.query(
      `SELECT id, name, retail_price_paisa, department_id, is_sellable, is_active
         FROM products WHERE id = $1`,
      [item.productId],
    );
    if (product.rowCount === 0) {
      return { error: "A product on this order was not found", status: 400 };
    }
    const p = product.rows[0];
    if (p.is_active !== true) {
      return { error: `"${p.name as string}" is inactive and cannot be ordered`, status: 400 };
    }
    if (p.is_sellable !== true) {
      return {
        error: `"${p.name as string}" is a raw material and cannot be ordered — advance orders are for sellable products`,
        status: 400,
      };
    }
    // A custom cake's line is priced from the matrix, not the
    // catalog — the snapshot is the quoted cake price.
    const unitPrice =
      input.customCake && item.productId === input.customCake.productId
        ? (input.customCake.unitPricePaisa as number)
        : num(p.retail_price_paisa);
    totalPaisa += Math.round(item.qty * unitPrice);
    resolved.push({
      productId: item.productId,
      productName: p.name as string,
      qty: item.qty,
      unitPricePaisa: unitPrice,
    });
  }
  if (totalPaisa <= 0) {
    return { error: "The order total must be greater than zero", status: 400 };
  }
  const seq = await client.query<{ n: string }>(
    `SELECT COALESCE(MAX((substring(order_no FROM 5))::bigint), 0) + 1 AS n
       FROM bakery_advance_orders WHERE order_no ~ '^ADV-[0-9]+$'`,
  );
  const orderNo = `ADV-${seq.rows[0].n}`;
  const head = await client.query(
    `INSERT INTO bakery_advance_orders
       (tenant_id, order_no, customer_id, delivery_date, status,
        advance_paisa, total_paisa, notes, cake_size, cake_flavour,
        message_on_cake, delivery_mode, delivery_address,
        pickup_slot_id, cake_config, is_custom_cake, created_by)
     VALUES ($1,$2,$3,$4,'open',0,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
    [
      session.tenantId,
      orderNo,
      input.customerId,
      input.deliveryDate,
      totalPaisa,
      input.notes,
      input.cakeSize,
      input.cakeFlavour,
      input.messageOnCake,
      input.customCake ? input.customCake.deliveryMode : input.deliveryMode,
      input.customCake
        ? input.customCake.deliveryAddress
        : input.deliveryAddress,
      input.customCake ? input.customCake.pickupSlotId : null,
      input.customCake ? JSON.stringify(input.customCake.cakeConfig) : null,
      input.customCake !== null,
      session.userId,
    ],
  );
  const orderId = head.rows[0].id as string;
  for (const line of resolved) {
    await client.query(
      `INSERT INTO bakery_advance_order_items
         (tenant_id, order_id, product_id, product_name, qty, unit_price_paisa)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        session.tenantId,
        orderId,
        line.productId,
        line.productName,
        line.qty,
        line.unitPricePaisa,
      ],
    );
  }
  await audit(client, session, "bakery.advance.create", "bakery_advance_order", orderId, {
    order_no: orderNo,
    customer_id: input.customerId,
    total_paisa: totalPaisa,
  });
  return { value: (await fetchOrderDetail(client, orderId))! };
}

async function lockOrder(client: PoolClient, orderId: string) {
  const res = await client.query(
    `SELECT id, order_no, customer_id, status, advance_paisa, total_paisa
       FROM bakery_advance_orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  return res.rowCount ? res.rows[0] : null;
}

/**
 * Collect an advance: one payment row + exactly one ledger receipt
 * (kind 'payment', NEGATIVE amount). The order goes 'partial' and
 * stays there until delivery. The advance can never exceed the
 * order total — the excess would be unapplied customer credit with
 * no order to attach it to, so it is refused with a plain message.
 */
export async function collectAdvance(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  input: AdvancePaymentInput,
): Promise<AdvanceOutcome<AdvanceOrderRow & { customerOutstandingPaisa: number }>> {
  const order = await lockOrder(client, orderId);
  if (!order) return { error: "Advance order not found", status: 404, missing: true };
  if (!canAdvanceAction(order.status as string, "collect")) {
    return {
      error: advanceActionRefusal(order.order_no as string, order.status as string, "collect"),
      status: 409,
    };
  }
  const advance = num(order.advance_paisa);
  const total = num(order.total_paisa);
  if (advance + input.amountPaisa > total) {
    return {
      error: `Advance of Rs ${(input.amountPaisa / 100).toLocaleString("en-PK")} is more than the balance due of Rs ${((total - advance) / 100).toLocaleString("en-PK")} on ${order.order_no as string}`,
      status: 400,
    };
  }
  await client.query(
    `INSERT INTO bakery_advance_payments
       (tenant_id, order_id, amount_paisa, method, received_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [
      session.tenantId,
      orderId,
      input.amountPaisa,
      input.method,
      session.userId,
    ],
  );
  // THE ledger receipt for this payment — one row, negative, the
  // payment row IS the receipt (no second posting anywhere).
  const outstanding = await insertCreditEntry(client, {
    tenantId: session.tenantId,
    customerId: order.customer_id as string,
    kind: "payment",
    amountPaisa: -input.amountPaisa,
    note: `Advance for cake order ${order.order_no as string} (${input.method})`,
    createdBy: session.userId,
  });
  await client.query(
    `UPDATE bakery_advance_orders
        SET advance_paisa = $1, status = 'partial', updated_at = now()
      WHERE id = $2`,
    [advance + input.amountPaisa, orderId],
  );
  await audit(client, session, "bakery.advance.collect", "bakery_advance_order", orderId, {
    order_no: order.order_no,
    amount_paisa: input.amountPaisa,
    method: input.method,
  });
  const detail = (await fetchOrderDetail(client, orderId))!;
  return { value: { ...detail, customerOutstandingPaisa: outstanding.outstanding_paisa } };
}

/**
 * Deliver: one NORMAL retail sale (FEFO, fail-closed on short
 * stock) + the advance applied against its total + the status flip,
 * all in the caller's transaction. The sale is a credit sale for
 * the FULL total, so the credit_sale (+total) nets against the
 * advance (−advance) and the outstanding left IS the balance due;
 * a cash/card balance is settled by one ledger payment (−balance)
 * in the same transaction, and a 'credit' balance simply stays
 * outstanding. A short-stock sale returns the sale's 400 having
 * written nothing — the order stays open / partial.
 */
export async function deliverAdvanceOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  input: AdvanceDeliverInput,
): Promise<
  AdvanceOutcome<{
    order: AdvanceOrderRow;
    sale: Record<string, unknown>;
    balanceDuePaisa: number;
    balanceMethod: string;
    balancePaidPaisa: number;
  }>
> {
  const order = await lockOrder(client, orderId);
  if (!order) return { error: "Advance order not found", status: 404, missing: true };
  if (!canAdvanceAction(order.status as string, "deliver")) {
    return {
      error: advanceActionRefusal(order.order_no as string, order.status as string, "deliver"),
      status: 409,
    };
  }
  const detail = await fetchOrderDetail(client, orderId);
  if (!detail) return { error: "Advance order not found", status: 404, missing: true };
  const advance = num(order.advance_paisa);
  // The sale runs FIRST, before any write of ours: a refused sale
  // (short stock, no credit limit, …) must leave no trace.
  const saleOutcome = await createRetailSale(client, session.tenantId, session.userId, {
    items: detail.items.map((i) => ({
      productId: i.productId,
      unitId: null,
      qty: i.qty,
      // No line discount on an advance delivery; the ORDER-TIME
      // snapshot price stands (createRetailSale records an
      // explicit price as a price override) — the customer pays
      // exactly what was quoted, even if the owner changed the
      // catalog price after the order.
      discountPercent: 0,
      unitPricePaisa: i.unitPricePaisa,
      // (188) No per-line salesperson on an advance delivery —
      // the order carries no SP Code; the bill-level default
      // (none here) stands, as before.
      salespersonId: null,
    })),
    paymentMethod: "credit",
    givenPaisa: null,
    discountPaisa: 0,
    // (145) Checkout fields: the delivery sale is a credit sale for
    // the FULL total, so it is "unpaid" — the advance (−advance)
    // nets against it in the ledger and the balance due stays
    // outstanding. Nothing received at delivery; no salesperson /
    // note; business date is today in Karachi.
    paymentStatus: "unpaid",
    amountReceivedPaisa: null,
    salespersonName: null,
    note: null,
    saleDate: todayInKarachi(),
    customerId: detail.customerId,
    branchId: null,
    counterNo: input.counterNo,
    rateType: "retail",
    rateTypeExplicit: true,
    approvalPassword: input.approvalPassword,
    loyaltyRedeemPoints: null,
    clientRef: null,
  });
  if ("error" in saleOutcome) return saleOutcome;
  const sale = saleOutcome.sale;
  const saleTotal = num(sale.total_paisa);
  const balanceDue = deliveryBalanceDuePaisa(saleTotal, advance);
  let balancePaid = 0;
  if (balanceDue > 0 && input.balanceMethod !== "credit") {
    await insertCreditEntry(client, {
      tenantId: session.tenantId,
      customerId: detail.customerId,
      kind: "payment",
      amountPaisa: -balanceDue,
      note: `Balance for cake order ${order.order_no as string} paid in ${input.balanceMethod} on delivery (sale ${sale.id as string})`,
      createdBy: session.userId,
    });
    balancePaid = balanceDue;
  }
  await client.query(
    `UPDATE bakery_advance_orders
        SET status = 'delivered', delivered_sale_id = $1,
            delivered_total_paisa = $2, updated_at = now()
      WHERE id = $3`,
    [sale.id, saleTotal, orderId],
  );
  await audit(client, session, "bakery.advance.deliver", "bakery_advance_order", orderId, {
    order_no: order.order_no,
    sale_id: sale.id,
    sale_total_paisa: saleTotal,
    advance_paisa: advance,
    balance_due_paisa: balanceDue,
    balance_method: input.balanceMethod,
  });
  const done = (await fetchOrderDetail(client, orderId))!;
  return {
    value: {
      order: done,
      sale,
      balanceDuePaisa: balanceDue,
      balanceMethod: input.balanceMethod,
      balancePaidPaisa: balancePaid,
    },
  };
}

/**
 * Cancel: keeps the advance as customer credit — NO ledger write,
 * no refund. The negative payment row(s) stay, so the customer's
 * outstanding stays negative by the advance: that IS the credit.
 */
export async function cancelAdvanceOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
): Promise<AdvanceOutcome<AdvanceOrderRow>> {
  const order = await lockOrder(client, orderId);
  if (!order) return { error: "Advance order not found", status: 404, missing: true };
  if (!canAdvanceAction(order.status as string, "cancel")) {
    return {
      error: advanceActionRefusal(order.order_no as string, order.status as string, "cancel"),
      status: 409,
    };
  }
  await client.query(
    "UPDATE bakery_advance_orders SET status = 'cancelled', updated_at = now() WHERE id = $1",
    [orderId],
  );
  await audit(client, session, "bakery.advance.cancel", "bakery_advance_order", orderId, {
    order_no: order.order_no,
    from_status: order.status,
    advance_kept_paisa: num(order.advance_paisa),
  });
  return { value: (await fetchOrderDetail(client, orderId))! };
}
