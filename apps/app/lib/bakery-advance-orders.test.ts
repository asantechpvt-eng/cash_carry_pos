// Phase B/D5 pure tests — advance / cake order rules
// (lib/bakery-advance-orders.ts, spec §4.5).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  balanceDuePaisa,
  buildAdvanceReceipt,
  canAdvanceAction,
  advanceActionRefusal,
  deliveryBalanceDuePaisa,
  parseAdvanceDeliverBody,
  parseAdvanceOrderBody,
  parseAdvancePaymentBody,
} from "./bakery-advance-orders.ts";

test("balance due is total minus advance, floored at zero", () => {
  assert.equal(balanceDuePaisa(500000, 200000), 300000);
  assert.equal(balanceDuePaisa(500000, 500000), 0);
  assert.equal(balanceDuePaisa(500000, 600000), 0);
  assert.equal(balanceDuePaisa(500000, 0), 500000);
});

test("delivery balance uses the delivery sale total, not the order total", () => {
  // Owner changed a price after the order: sale 600000, advance 200000.
  assert.equal(deliveryBalanceDuePaisa(600000, 200000), 400000);
  // Price dropped below the advance: nothing due, excess stays credit.
  assert.equal(deliveryBalanceDuePaisa(150000, 200000), 0);
});

test("status machine: open/partial move, delivered/cancelled never move", () => {
  for (const action of ["collect", "deliver", "cancel"] as const) {
    assert.equal(canAdvanceAction("open", action), true);
    assert.equal(canAdvanceAction("partial", action), true);
    assert.equal(canAdvanceAction("delivered", action), false);
    assert.equal(canAdvanceAction("cancelled", action), false);
  }
  assert.match(
    advanceActionRefusal("ADV-1", "delivered", "deliver"),
    /already delivered and can never be changed/,
  );
  assert.match(
    advanceActionRefusal("ADV-1", "cancelled", "collect"),
    /cancelled and can never be changed/,
  );
});

test("create body: prices are never read from the client", () => {
  const parsed = parseAdvanceOrderBody({
    customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    deliveryDate: "2026-11-11",
    items: [
      { productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", qty: 2 },
      { productId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", qty: 0.5 },
    ],
    cakeSize: "2 kg",
    cakeFlavour: "Chocolate",
    messageOnCake: "Happy Birthday",
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.cakeSize, "2 kg");
    assert.equal(parsed.messageOnCake, "Happy Birthday");
  }
});

test("create body: bad customer / date / qty refused", () => {
  assert.ok("error" in parseAdvanceOrderBody({ customerId: "nope", deliveryDate: "2026-11-11", items: [{ productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", qty: 1 }] }));
  assert.ok("error" in parseAdvanceOrderBody({ customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", deliveryDate: "11 Nov", items: [{ productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", qty: 1 }] }));
  assert.ok("error" in parseAdvanceOrderBody({ customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", deliveryDate: "2026-11-11", items: [] }));
  assert.ok("error" in parseAdvanceOrderBody({ customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", deliveryDate: "2026-11-11", items: [{ productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", qty: 0 }] }));
  assert.ok("error" in parseAdvanceOrderBody({ customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", deliveryDate: "2026-11-11", items: [{ productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", qty: 1.0001 }] }));
});

test("payment body: paisa wins, rupees convert, bank allowed, bad method refused", () => {
  assert.deepEqual(parseAdvancePaymentBody({ amountPaisa: 50000, method: "bank" }), {
    amountPaisa: 50000,
    method: "bank",
  });
  assert.deepEqual(parseAdvancePaymentBody({ amount: 250.5, method: "cash" }), {
    amountPaisa: 25050,
    method: "cash",
  });
  assert.ok("error" in parseAdvancePaymentBody({ amountPaisa: 0, method: "cash" }));
  assert.ok("error" in parseAdvancePaymentBody({ amountPaisa: -5, method: "cash" }));
  assert.ok("error" in parseAdvancePaymentBody({ amountPaisa: 50000, method: "jazzcash" }));
});

test("deliver body: balance method cash/card/credit only, bank refused", () => {
  assert.deepEqual(parseAdvanceDeliverBody({ balanceMethod: "cash" }), {
    balanceMethod: "cash",
    counterNo: 1,
    approvalPassword: null,
  });
  assert.deepEqual(parseAdvanceDeliverBody({ balanceMethod: "credit", counterNo: 2 }), {
    balanceMethod: "credit",
    counterNo: 2,
    approvalPassword: null,
  });
  assert.ok("error" in parseAdvanceDeliverBody({ balanceMethod: "bank" }));
  assert.ok("error" in parseAdvanceDeliverBody({ balanceMethod: "cash", counterNo: 0 }));
});

test("receipt shows advance paid + balance due + the no-reservation note", () => {
  const receipt = buildAdvanceReceipt({
    orderNo: "ADV-1",
    customerName: "Ayesha Khan",
    deliveryDate: "2026-11-11",
    status: "partial",
    lines: [
      { productName: "Birthday Cake 1kg", qty: 2, unitPricePaisa: 250000, lineTotalPaisa: 500000 },
    ],
    totalPaisa: 500000,
    advancePaisa: 200000,
    cakeSize: "2 kg",
    cakeFlavour: "Chocolate",
    messageOnCake: "Happy Birthday",
  });
  assert.equal(receipt.totalPaisa, 500000);
  assert.equal(receipt.advancePaisa, 200000);
  assert.equal(receipt.balanceDuePaisa, 300000);
  assert.match(receipt.noReservationNote, /do not reserve stock/);
});

// --- P1 (164): custom cake (matrix-priced) + delivery mode -------------

test("create body: a custom cake parses, its price is never read from the client", () => {
  const parsed = parseAdvanceOrderBody({
    customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    deliveryDate: "2026-11-12",
    items: [{ productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", qty: 1 }],
    deliveryMode: "pickup",
    customCake: {
      productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      sizeId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      tierOptionIds: ["eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"],
      fillingOptionIds: [],
      decorationOptionIds: [],
      pickupSlotId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    },
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.ok(parsed.customCake !== null);
    assert.equal(parsed.customCake?.sizeId, "dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    // The server fills the price in — the client never sends one.
    assert.equal(parsed.customCake?.unitPricePaisa, null);
    assert.equal(parsed.customCake?.cakeConfig, null);
    assert.equal(parsed.customCake?.pickupSlotId, "ffffffff-ffff-4fff-8fff-ffffffffffff");
  }
});

test("create body: a custom cake needs a size, and a delivery cake needs an address", () => {
  const base = {
    customerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    deliveryDate: "2026-11-12",
    items: [{ productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", qty: 1 }],
  };
  assert.ok("error" in parseAdvanceOrderBody({
    ...base,
    customCake: { productId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
  }));
  assert.ok("error" in parseAdvanceOrderBody({
    ...base,
    deliveryMode: "delivery",
  }));
  const delivered = parseAdvanceOrderBody({
    ...base,
    deliveryMode: "delivery",
    deliveryAddress: "House 12, Street 3, Hasilpur",
  });
  assert.ok(!("error" in delivered));
  if (!("error" in delivered)) {
    assert.equal(delivered.deliveryMode, "delivery");
    assert.equal(delivered.deliveryAddress, "House 12, Street 3, Hasilpur");
  }
  assert.ok("error" in parseAdvanceOrderBody({ ...base, deliveryMode: "courier" }));
});
