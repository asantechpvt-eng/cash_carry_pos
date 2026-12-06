// Unit tests for the local documents of offline-queued sales
// (lib/offline-slip.ts, Oct 23 2026): a queued sale must produce
// its kitchen slip and its bill/receipt ON THE DEVICE, from the
// op's own snapshots, with figures that tie to the paisa with the
// totals the server will recompute at sync.
// Run: node --test lib/offline-slip.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OFFLINE_ORDER_LABEL,
  localReceiptFromOp,
  localSlipDocFromOp,
  offlineOpBillInput,
} from "./offline-slip.ts";
import { computeBill } from "@asantech/billing";
import { kotItemsTotalPaisa } from "./qz-print.ts";
import type { OfflineSaleOp } from "./outbox.ts";

const HEADER = {
  tenantName: "KKR Restaurant",
  branchName: "Hasilpur Branch",
  branchAddress: null,
  branchPhone: null,
  cashierName: "Owner One",
  tableName: null,
  customerName: "Offline Drill Customer",
  customerPhone: "03007776655",
};

/** The drill's sale: a plain line + a variant line, 8% service
 *  charge, no tax — totals computed by hand. */
function drillOp(patch: Partial<OfflineSaleOp> = {}): OfflineSaleOp {
  return {
    clientRef: "11111111-2222-4333-8444-555555555555",
    kind: "offline_sale",
    queuedAt: "2026-10-23T14:05:00.000Z",
    soldAt: "2026-10-23T14:05:00.000Z",
    branchId: "b1",
    tillSessionId: "s1",
    type: "takeaway",
    tableId: null,
    customerId: "c1",
    guests: null,
    context: null,
    finalStatus: "open",
    lines: [
      {
        itemId: "i1", dealId: null, categoryId: "cat1", variantId: null,
        name: "Chicken Biryani", variantName: null,
        basePricePaisa: 35000, variantDeltaPaisa: 0, addons: [],
        qty: 1, taxRatePercent: 0, taxInclusive: false, lineDiscountPaisa: 0,
        kitchenSection: "Pakistani",
      },
      {
        itemId: "i2", dealId: null, categoryId: "cat1", variantId: "v2",
        name: "IB- Variant Karahi", variantName: "IB Full",
        basePricePaisa: 90000, variantDeltaPaisa: 60000,
        addons: [{ id: "a1", name: "Extra Raita", pricePaisa: 5000, qty: 1 }],
        qty: 1, taxRatePercent: 0, taxInclusive: false, lineDiscountPaisa: 0,
        kitchenSection: "Pakistani",
      },
    ],
    discount: null,
    discountRuleId: null,
    discountReasonId: null,
    approvalPin: null,
    serviceCharges: [
      { name: "Service Charge", chargeType: "percent", valuePercent: 8 },
    ],
    rounding: "none",
    // subtotal 35000 + (90000+60000+5000) = 190000; service 8% = 15200.
    soldTotals: {
      subtotalPaisa: 190000,
      discountTotalPaisa: 0,
      serviceTotalPaisa: 15200,
      taxTotalPaisa: 0,
      grandTotalPaisa: 205200,
    },
    payments: null,
    ...patch,
  };
}

test("bill input mapping reproduces the sold totals exactly", () => {
  const op = drillOp();
  const bill = computeBill(offlineOpBillInput(op));
  assert.equal(bill.subtotalPaisa, op.soldTotals.subtotalPaisa);
  assert.equal(bill.serviceTotalPaisa, op.soldTotals.serviceTotalPaisa);
  assert.equal(bill.taxTotalPaisa, op.soldTotals.taxTotalPaisa);
  assert.equal(bill.grandTotalPaisa, op.soldTotals.grandTotalPaisa);
});

test("local slip doc: one ticket, the label, variant + section ride along", () => {
  const op = drillOp();
  const doc = localSlipDocFromOp(op, { stationName: "Main Kitchen" });
  assert.equal(doc.orderId, `local:${op.clientRef}`);
  assert.equal(doc.orderNumber, 0);
  assert.equal(doc.orderLabel, OFFLINE_ORDER_LABEL);
  assert.equal(doc.tickets.length, 1);
  const t = doc.tickets[0];
  assert.equal(t.stationName, "Main Kitchen");
  assert.equal(t.round, 1);
  assert.equal(t.groupByKitchenSection, true);
  assert.deepEqual(
    t.items.map((i) => `${i.qty}x ${i.name}${i.variant ? ` (${i.variant})` : ""}`),
    ["1x Chicken Biryani", "1x IB- Variant Karahi (IB Full)"],
  );
  assert.equal(t.items[1].addons[0].name, "Extra Raita");
  assert.equal(doc.reprint, false);
  const re = localSlipDocFromOp(op, { stationName: "Main Kitchen", reprint: true });
  assert.equal(re.reprint, true);
});

test("local slip doc: ticket items carry the engine unit prices", () => {
  const op = drillOp();
  const doc = localSlipDocFromOp(op, { stationName: "Main Kitchen" });
  const items = doc.tickets[0].items;
  // Every item is priced — a local kitchen/cashier copy renders
  // amounts like a server order's (slip-prices rule, Oct 23 2026).
  // The unit price is the engine's: base + variant delta + addons
  // (35000 plain; 90000 + 60000 + 5000 = 155000 for the variant).
  assert.equal(items[0].unitPricePaisa, 35000);
  assert.equal(items[1].unitPricePaisa, 155000);
  // And it is the SAME price the local receipt prints for the
  // same op — the two local documents can never disagree.
  const { receipt } = localReceiptFromOp(op, HEADER, null);
  assert.equal(items[0].unitPricePaisa, receipt.lines[0].unit_price_paisa);
  assert.equal(items[1].unitPricePaisa, receipt.lines[1].unit_price_paisa);
});

test("local slip doc: the items total computes and ties to the sold subtotal", () => {
  const op = drillOp();
  const doc = localSlipDocFromOp(op, { stationName: "Main Kitchen" });
  // kotItemsTotalPaisa is the all-or-nothing rule both papers
  // share: null (the "no prices" rendering) when ANY line lacks
  // a price. A snapshot-carrying op prices every line, so the
  // total computes and equals the sold subtotal to the paisa.
  assert.equal(kotItemsTotalPaisa(doc.tickets[0].items), 190000);
  assert.equal(
    kotItemsTotalPaisa(doc.tickets[0].items),
    op.soldTotals.subtotalPaisa,
  );
  // A genuinely free line (price 0 in the snapshots) is still
  // PRICED data — 0 is a price, not an absence — so it must not
  // trip the priceless fallback either.
  const free = drillOp({
    lines: [
      {
        itemId: "i9", dealId: null, categoryId: "cat1", variantId: null,
        name: "Free Raita", variantName: null,
        basePricePaisa: 0, variantDeltaPaisa: 0, addons: [],
        qty: 2, taxRatePercent: 0, taxInclusive: false, lineDiscountPaisa: 0,
        kitchenSection: "Pakistani",
      },
    ],
    serviceCharges: [],
    soldTotals: {
      subtotalPaisa: 0, discountTotalPaisa: 0, serviceTotalPaisa: 0,
      taxTotalPaisa: 0, grandTotalPaisa: 0,
    },
  });
  const freeDoc = localSlipDocFromOp(free, { stationName: "Main Kitchen" });
  assert.equal(freeDoc.tickets[0].items[0].unitPricePaisa, 0);
  assert.equal(kotItemsTotalPaisa(freeDoc.tickets[0].items), 0);
});

test("local receipt (open): figures tie, no FBR, no fake number", () => {
  const op = drillOp();
  const { receipt } = localReceiptFromOp(op, HEADER, null);
  assert.equal(receipt.grand_total_paisa, 205200);
  assert.equal(receipt.subtotal_paisa, 190000);
  assert.equal(receipt.service_charges[0].amount_paisa, 15200);
  assert.equal(receipt.order_number, 0);
  assert.equal(receipt.order_label, OFFLINE_ORDER_LABEL);
  assert.equal(receipt.status, "open");
  assert.equal(receipt.status_label, "OPEN · QUEUED TO SYNC");
  assert.equal(receipt.fbr, null);
  assert.equal(receipt.payments.length, 0);
  // Line figures are the engine's stored shape (the same values
  // insertOrderItems persists server-side): the unit price carries
  // base + variant delta + addons; the line total is the net.
  assert.equal(receipt.lines[1].unit_price_paisa, 155000);
  assert.equal(receipt.lines[1].variant, "IB Full");
});

test("local receipt (paid): payments + change ride along", () => {
  const op = drillOp({
    finalStatus: "paid",
    payments: [
      { paymentMethodId: "m1", name: "Cash", type: "cash", amountPaisa: 205200, tenderedPaisa: 210000 },
    ],
  });
  const { receipt } = localReceiptFromOp(op, HEADER, null);
  assert.equal(receipt.status_label, "PAID · QUEUED TO SYNC");
  assert.equal(receipt.paid_at, op.soldAt);
  assert.equal(receipt.payments[0].method, "Cash");
  assert.equal(receipt.payments[0].change_paisa, 4800);
  assert.equal(receipt.change_paisa, 4800);
});

test("discounted op: the local receipt's discount ties to the engine", () => {
  const op = drillOp({
    discount: { kind: "manual", discountType: "percent", valuePercent: 10, name: "Manual discount" },
    soldTotals: {
      subtotalPaisa: 190000,
      discountTotalPaisa: 19000,
      serviceTotalPaisa: 13680, // 8% of (190000 − 19000)
      taxTotalPaisa: 0,
      grandTotalPaisa: 184680,
    },
  });
  const { receipt, bill } = localReceiptFromOp(op, HEADER, null);
  assert.equal(bill.grandTotalPaisa, op.soldTotals.grandTotalPaisa);
  assert.equal(receipt.discount?.amount_paisa, 19000);
  assert.equal(receipt.grand_total_paisa, 184680);
});
