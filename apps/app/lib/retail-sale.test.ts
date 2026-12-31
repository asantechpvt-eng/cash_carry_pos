// Unit tests for the retail counter sale core (lib/retail-sale.ts,
// 037): price resolution, totals, FEFO allocation and body parsing.
// Run: node --test lib/retail-sale.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateFefo,
  allocateFefoWithShortfall,
  computeLineTotalPaisa,
  computeSaleTotals,
  isValidQty,
  lineBaseQty,
  parseRetailSaleBody,
  parseSplitLegs,
  parseSyncSnapshot,
  syncReplayTotalPaisa,
  qtyStepForBaseUnit,
  resolveUnitPricePaisa,
  stockBadge,
  stockShortfalls,
  totalBatchQty,
} from "./retail-sale.ts";

const PRODUCT = { retail_price_paisa: 10000, wholesale_price_paisa: 8000 };
const P1 = "11111111-1111-4111-8111-111111111111";
const U1 = "22222222-2222-4222-8222-222222222222";

// (Dec 2, owner order — one-price wholesale: "product ki price ab
// ak e hogi wholesale pr jany pr price m ab ham khud likhyn gy
// price") The product has ONE price: "wholesale" resolves the same
// (retail) price — the cashier types the wholesale price himself at
// the counter (it rides the add as the line's rate override), so
// wholesale_price_paisa is no longer read by counter pricing.
test("price resolution: one price per product — wholesale resolves the retail price", () => {
  assert.equal(resolveUnitPricePaisa(PRODUCT, null, "retail"), 10000);
  assert.equal(resolveUnitPricePaisa(PRODUCT, null, "wholesale"), 10000);
});

test("price resolution: a unit override wins and is NOT multiplied by the factor", () => {
  const carton = {
    retail_price_paisa: 110000,
    wholesale_price_paisa: 90000,
    factor_to_base: 12,
  };
  assert.equal(resolveUnitPricePaisa(PRODUCT, carton, "retail"), 110000);
  assert.equal(resolveUnitPricePaisa(PRODUCT, carton, "wholesale"), 110000);
});

test("price resolution: a NULL unit override inherits the product price (both rates)", () => {
  const unit = {
    retail_price_paisa: null,
    wholesale_price_paisa: 7500,
    factor_to_base: 6,
  };
  assert.equal(resolveUnitPricePaisa(PRODUCT, unit, "retail"), 10000);
  assert.equal(resolveUnitPricePaisa(PRODUCT, unit, "wholesale"), 10000);
});

test("line totals: integer paisa, fractional qty rounds to the nearest paisa", () => {
  assert.equal(computeLineTotalPaisa(10000, 2), 20000);
  assert.equal(computeLineTotalPaisa(333, 0.5), 167); // 166.5 -> 167
  assert.equal(computeLineTotalPaisa(10000, 0.25), 2500);
  // (Dec 30, 2026 — owner video) 0.250 kg at Rs 4,000/kg is
  // exactly Rs 1,000: the fractional quantity reaches the line
  // total untruncated (0.2 would give Rs 800 — the bug).
  assert.equal(computeLineTotalPaisa(400000, 0.25), 100000);
  assert.equal(lineBaseQty(2, 12), 24);
  assert.equal(lineBaseQty(0.5, 1), 0.5);
});

test("quantities: at most 3 decimal places, greater than zero", () => {
  assert.equal(isValidQty(1), true);
  assert.equal(isValidQty(0.25), true);
  assert.equal(isValidQty(1.234), true);
  assert.equal(isValidQty(0), false);
  assert.equal(isValidQty(-1), false);
  assert.equal(isValidQty(1.2345), false);
  assert.equal(isValidQty("2"), false);
});

test("totals: subtotal, discount, total and cash change", () => {
  const t = computeSaleTotals({
    lineTotalsPaisa: [20000, 5000],
    discountPaisa: 1000,
    paymentMethod: "cash",
    givenPaisa: 30000,
  });
  assert.deepEqual(t, {
    subtotal_paisa: 25000,
    discount_paisa: 1000,
    total_paisa: 24000,
    given_paisa: 30000,
    change_paisa: 6000,
  });
});

test("totals: card with no given amount charges exactly the total", () => {
  const t = computeSaleTotals({
    lineTotalsPaisa: [10000],
    discountPaisa: 0,
    paymentMethod: "card",
    givenPaisa: null,
  });
  assert.equal(t.given_paisa, 10000);
  assert.equal(t.change_paisa, 0);
});

test("totals: a discount larger than the subtotal is clamped to the subtotal", () => {
  const t = computeSaleTotals({
    lineTotalsPaisa: [10000],
    discountPaisa: 99999,
    paymentMethod: "card",
    givenPaisa: null,
  });
  assert.equal(t.discount_paisa, 10000);
  assert.equal(t.total_paisa, 0);
});

test("FEFO: earliest batches are drained first, in the caller's order", () => {
  const batches = [
    { id: "b1", qty_on_hand: 5 },
    { id: "b2", qty_on_hand: 10 },
    { id: "b3", qty_on_hand: 10 },
  ];
  assert.deepEqual(allocateFefo(batches, 12), [
    { batch_id: "b1", qty: 5 },
    { batch_id: "b2", qty: 7 },
  ]);
  assert.deepEqual(allocateFefo(batches, 25), [
    { batch_id: "b1", qty: 5 },
    { batch_id: "b2", qty: 10 },
    { batch_id: "b3", qty: 10 },
  ]);
  assert.deepEqual(allocateFefo(batches, 3), [{ batch_id: "b1", qty: 3 }]);
});

test("FEFO: insufficient total stock returns null — never a partial allocation", () => {
  const batches = [
    { id: "b1", qty_on_hand: 5 },
    { id: "b2", qty_on_hand: 4 },
  ];
  assert.equal(allocateFefo(batches, 10), null);
  assert.equal(allocateFefo([], 1), null);
});

// (187, Candela completion T4) The warn/allow twin: partial
// coverage + the uncovered remainder, milli-unit exact.
test("FEFO with shortfall: full coverage matches allocateFefo, shortfall 0", () => {
  const batches = [
    { id: "b1", qty_on_hand: 5 },
    { id: "b2", qty_on_hand: 10 },
  ];
  assert.deepEqual(allocateFefoWithShortfall(batches, 12), {
    allocations: [
      { batch_id: "b1", qty: 5 },
      { batch_id: "b2", qty: 7 },
    ],
    shortfall: 0,
  });
  assert.deepEqual(allocateFefoWithShortfall(batches, 15), {
    allocations: [
      { batch_id: "b1", qty: 5 },
      { batch_id: "b2", qty: 10 },
    ],
    shortfall: 0,
  });
});

test("FEFO with shortfall: partial coverage reports the remainder", () => {
  const batches = [
    { id: "b1", qty_on_hand: 5 },
    { id: "b2", qty_on_hand: 4 },
  ];
  assert.deepEqual(allocateFefoWithShortfall(batches, 10), {
    allocations: [
      { batch_id: "b1", qty: 5 },
      { batch_id: "b2", qty: 4 },
    ],
    shortfall: 1,
  });
  assert.deepEqual(allocateFefoWithShortfall([], 2.5), {
    allocations: [],
    shortfall: 2.5,
  });
  // Non-positive batches never allocate (a prior oversell's
  // negative carrier is skipped by the pool).
  assert.deepEqual(
    allocateFefoWithShortfall(
      [
        { id: "b1", qty_on_hand: -3 },
        { id: "b2", qty_on_hand: 2 },
      ],
      5,
    ),
    { allocations: [{ batch_id: "b2", qty: 2 }], shortfall: 3 },
  );
});

test("stockShortfalls: only short products, milli-unit exact", () => {
  const required = new Map([
    ["p1", 10],
    ["p2", 3],
    ["p3", 0.6],
  ]);
  const available = new Map([
    ["p1", 4],
    ["p2", 3],
    ["p3", 0.3],
  ]);
  assert.deepEqual(stockShortfalls(required, available), [
    { productId: "p1", required: 10, available: 4, shortfall: 6 },
    { productId: "p3", required: 0.6, available: 0.3, shortfall: 0.3 },
  ]);
  // A product missing from the available map counts as 0 on hand.
  assert.deepEqual(stockShortfalls(new Map([["p9", 1]]), new Map()), [
    { productId: "p9", required: 1, available: 0, shortfall: 1 },
  ]);
  assert.deepEqual(stockShortfalls(new Map(), available), []);
});

test("parse: negativeStockConfirmed is a strict boolean (187)", () => {
  const base = {
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
  };
  const absent = parseRetailSaleBody(base);
  assert.ok(!("error" in absent) && absent.negativeStockConfirmed === false);
  const confirmed = parseRetailSaleBody({ ...base, negativeStockConfirmed: true });
  assert.ok(!("error" in confirmed) && confirmed.negativeStockConfirmed === true);
  const garbage = parseRetailSaleBody({ ...base, negativeStockConfirmed: "yes" });
  assert.ok("error" in garbage);
});

test("parse: couponCode (190, gift coupon) is a trimmed short string, null when absent/empty", () => {
  const base = {
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
  };
  const absent = parseRetailSaleBody(base);
  assert.ok(!("error" in absent) && absent.couponCode === null);
  const typed = parseRetailSaleBody({ ...base, couponCode: "  WELCOME10  " });
  assert.ok(!("error" in typed) && typed.couponCode === "WELCOME10");
  const blank = parseRetailSaleBody({ ...base, couponCode: "   " });
  assert.ok(!("error" in blank) && blank.couponCode === null);
  const garbage = parseRetailSaleBody({ ...base, couponCode: 42 });
  assert.ok("error" in garbage);
  const tooLong = parseRetailSaleBody({ ...base, couponCode: "X".repeat(41) });
  assert.ok("error" in tooLong);
});

test("parse: applyCustomerDiscount (Candela rail % Age Allowed) is an optional boolean, absent = applies", () => {
  const base = {
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
  };
  const absent = parseRetailSaleBody(base);
  assert.ok(!("error" in absent) && absent.applyCustomerDiscount === undefined);
  const off = parseRetailSaleBody({ ...base, applyCustomerDiscount: false });
  assert.ok(!("error" in off) && off.applyCustomerDiscount === false);
  const on = parseRetailSaleBody({ ...base, applyCustomerDiscount: true });
  assert.ok(!("error" in on) && on.applyCustomerDiscount === true);
  const garbage = parseRetailSaleBody({ ...base, applyCustomerDiscount: "no" });
  assert.ok("error" in garbage);
});

test("parse: billDiscountMode/Percent (Dec 3 % Age gate) — mode enum, percent 0-100, percent needs percent mode", () => {
  const base = {
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
  };
  const absent = parseRetailSaleBody(base);
  assert.ok(!("error" in absent) && absent.billDiscountMode === undefined && absent.billDiscountPercent === undefined);
  const pct = parseRetailSaleBody({ ...base, billDiscountMode: "percent", billDiscountPercent: 2 });
  assert.ok(!("error" in pct) && pct.billDiscountMode === "percent" && pct.billDiscountPercent === 2);
  const flat = parseRetailSaleBody({ ...base, billDiscountMode: "rupees" });
  assert.ok(!("error" in flat) && flat.billDiscountMode === "rupees" && flat.billDiscountPercent === undefined);
  const badMode = parseRetailSaleBody({ ...base, billDiscountMode: "half" });
  assert.ok("error" in badMode);
  const badPct = parseRetailSaleBody({ ...base, billDiscountMode: "percent", billDiscountPercent: 150 });
  assert.ok("error" in badPct);
  const pctNoMode = parseRetailSaleBody({ ...base, billDiscountPercent: 2 });
  assert.ok("error" in pctNoMode);
});

test("parse: per-line salespersonId (188, SP Code) is an optional uuid, null = bill-level", () => {
  const SP = "11111111-1111-4111-8111-111111111111";
  const absent = parseRetailSaleBody({
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
  });
  assert.ok(!("error" in absent) && absent.items[0].salespersonId === null);
  const explicit = parseRetailSaleBody({
    items: [{ productId: P1, qty: 1, salespersonId: SP }],
    payment: { method: "cash", givenPaisa: 10000 },
  });
  assert.ok(!("error" in explicit) && explicit.items[0].salespersonId === SP);
  const garbage = parseRetailSaleBody({
    items: [{ productId: P1, qty: 1, salespersonId: "SP1" }],
    payment: { method: "cash", givenPaisa: 10000 },
  });
  assert.ok("error" in garbage);
});

test("FEFO: fractional (weighted) quantities allocate exactly, without float drift", () => {
  const batches = [
    { id: "b1", qty_on_hand: 0.3 },
    { id: "b2", qty_on_hand: 0.3 },
  ];
  // 0.3 + 0.3 in floats is 0.6000000000000001 territory — milli-unit
  // arithmetic must still cover a 0.6 requirement exactly.
  assert.deepEqual(allocateFefo(batches, 0.6), [
    { batch_id: "b1", qty: 0.3 },
    { batch_id: "b2", qty: 0.3 },
  ]);
  assert.equal(allocateFefo(batches, 0.7), null);
  assert.equal(totalBatchQty(batches), 0.6);
  // Empty batches are skipped, not allocated from.
  assert.deepEqual(
    allocateFefo(
      [
        { id: "b0", qty_on_hand: 0 },
        { id: "b1", qty_on_hand: 2 },
      ],
      1,
    ),
    [{ batch_id: "b1", qty: 1 }],
  );
});

test("stock badge thresholds and weight steppers", () => {
  assert.equal(stockBadge(0), "Out of Stock");
  assert.equal(stockBadge(3), "Low");
  assert.equal(stockBadge(50), "Available");
  assert.equal(qtyStepForBaseUnit("kg"), 0.25);
  assert.equal(qtyStepForBaseUnit("g"), 0.25);
  assert.equal(qtyStepForBaseUnit("piece"), 1);
});

function okBody(extra: Record<string, unknown> = {}) {
  return {
    items: [{ productId: P1, qty: 2 }],
    payment: { method: "cash", givenPaisa: 50000 },
    ...extra,
  };
}

test("body parsing: defaults — counter 1, retail rate, no discount or customer", () => {
  const parsed = parseRetailSaleBody(okBody());
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.counterNo, 1);
  assert.equal(parsed.rateType, "retail");
  assert.equal(parsed.discountPaisa, 0);
  assert.equal(parsed.customerId, null);
  assert.equal(parsed.items[0].unitId, null);
  assert.equal(parsed.givenPaisa, 50000);
});

test("body parsing: unit, wholesale rate and fractional qty are accepted", () => {
  const parsed = parseRetailSaleBody(
    okBody({
      items: [{ productId: P1, unitId: U1, qty: 0.5 }],
      rateType: "wholesale",
      counterNo: 3,
    }),
  );
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.items[0].unitId, U1);
  assert.equal(parsed.items[0].qty, 0.5);
  assert.equal(parsed.rateType, "wholesale");
  assert.equal(parsed.counterNo, 3);
});

test("totals: a credit sale hands over nothing — given and change are 0", () => {
  const t = computeSaleTotals({
    lineTotalsPaisa: [20000],
    discountPaisa: 1000,
    paymentMethod: "credit",
    givenPaisa: 99999,
  });
  assert.equal(t.total_paisa, 19000);
  assert.equal(t.given_paisa, 0);
  assert.equal(t.change_paisa, 0);
});

test("body parsing: credit requires a customer; approval password and explicit rate are carried", () => {
  const noCustomer = parseRetailSaleBody(
    okBody({ payment: { method: "credit" } }),
  );
  assert.ok("error" in noCustomer);
  assert.match((noCustomer as { error: string }).error, /credit sale requires a customer/i);
  const parsed = parseRetailSaleBody(
    okBody({
      payment: { method: "credit" },
      customerId: "33333333-3333-4333-8333-333333333333",
      approvalPassword: "1234",
    }),
  );
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.paymentMethod, "credit");
  assert.equal(parsed.approvalPassword, "1234");
  assert.equal(parsed.rateTypeExplicit, false);
  const explicit = parseRetailSaleBody(okBody({ rateType: "retail" }));
  assert.ok(!("error" in explicit));
  if (!("error" in explicit)) assert.equal(explicit.rateTypeExplicit, true);
});

test("body parsing: bad items, payment and amounts are clear errors", () => {
  const err = (b: Record<string, unknown>) => {
    const p = parseRetailSaleBody(b);
    assert.ok("error" in p, JSON.stringify(p));
    return (p as { error: string }).error;
  };
  assert.match(err({ payment: { method: "cash" } }), /at least one item/);
  assert.match(
    err(okBody({ items: [{ productId: "nope", qty: 1 }] })),
    /productId/,
  );
  assert.match(
    err(okBody({ items: [{ productId: P1, qty: 0 }] })),
    /quantity/,
  );
  assert.match(
    err(okBody({ items: [{ productId: P1, qty: 1.0001 }] })),
    /quantity/,
  );
  assert.match(err(okBody({ payment: { method: "cheque" } })), /bank_transfer or cash_on_delivery/);
  assert.match(
    err(okBody({ payment: { method: "cash", givenPaisa: 10.5 } })),
    /givenPaisa/,
  );
  assert.match(err(okBody({ discountPaisa: -5 })), /discountPaisa/);
  assert.match(err(okBody({ counterNo: 0 })), /Counter number must be a whole number between 1 and 99/);
  assert.match(err(okBody({ counterNo: 100 })), /Counter 1 to 79, Supervisor 80 to 89, Owner 90 to 99/);
  assert.match(err(okBody({ rateType: "trade" })), /rateType/);
  // Client totals are simply not part of the contract: a stray total
  // field is ignored, never trusted.
  const parsed = parseRetailSaleBody(okBody({ totalPaisa: 1 }));
  assert.ok(!("error" in parsed));
});

test("body parsing: clientRef (063) is optional, must be a UUID when present", () => {
  const base = {
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
  };
  const without = parseRetailSaleBody(base);
  assert.ok(!("error" in without));
  if (!("error" in without)) assert.equal(without.clientRef, null);
  const ref = "33333333-3333-4333-8333-333333333333";
  const withRef = parseRetailSaleBody({ ...base, clientRef: ref });
  assert.ok(!("error" in withRef));
  if (!("error" in withRef)) assert.equal(withRef.clientRef, ref);
  const bad = parseRetailSaleBody({ ...base, clientRef: "not-a-uuid" });
  assert.ok("error" in bad);
});

test("sale totals: JazzCash and EasyPaisa charge exactly the total, like card", () => {
  for (const method of ["card", "jazzcash", "easypaisa"] as const) {
    const totals = computeSaleTotals({
      lineTotalsPaisa: [10000, 5000],
      discountPaisa: 0,
      paymentMethod: method,
      givenPaisa: null,
    });
    assert.equal(totals.total_paisa, 15000);
    assert.equal(totals.given_paisa, 15000);
    assert.equal(totals.change_paisa, 0);
  }
});

test("body parsing: bank_transfer and cash_on_delivery are accepted methods", () => {
  for (const method of ["bank_transfer", "cash_on_delivery"]) {
    const parsed = parseRetailSaleBody(okBody({ payment: { method } }));
    assert.ok(!("error" in parsed));
    if (!("error" in parsed)) assert.equal(parsed.paymentMethod, method);
    const totals = computeSaleTotals({
      lineTotalsPaisa: [10000, 5000],
      discountPaisa: 0,
      paymentMethod: method as "bank_transfer" | "cash_on_delivery",
      givenPaisa: null,
    });
    assert.equal(totals.given_paisa, 15000);
    assert.equal(totals.change_paisa, 0);
  }
});

test("body parsing: per-line discountPercent and unitPricePaisa overrides", () => {
  const parsed = parseRetailSaleBody(
    okBody({
      items: [
        { productId: P1, qty: 2, discountPercent: 10, unitPricePaisa: 250000 },
        { productId: P1, qty: 1 },
      ],
    }),
  );
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.items[0].discountPercent, 10);
  assert.equal(parsed.items[0].unitPricePaisa, 250000);
  assert.equal(parsed.items[1].discountPercent, 0);
  assert.equal(parsed.items[1].unitPricePaisa, null);
  const err = (b: Record<string, unknown>) => {
    const p = parseRetailSaleBody(b);
    assert.ok("error" in p, JSON.stringify(p));
    return (p as { error: string }).error;
  };
  assert.match(
    err(okBody({ items: [{ productId: P1, qty: 1, discountPercent: 101 }] })),
    /discountPercent/,
  );
  assert.match(
    err(okBody({ items: [{ productId: P1, qty: 1, discountPercent: -1 }] })),
    /discountPercent/,
  );
  assert.match(
    err(okBody({ items: [{ productId: P1, qty: 1, unitPricePaisa: -100 }] })),
    /unitPricePaisa/,
  );
  assert.match(
    err(okBody({ items: [{ productId: P1, qty: 1, unitPricePaisa: 10.5 }] })),
    /unitPricePaisa/,
  );
});

test("body parsing: checkout payment status, salesperson, note and sale date", () => {
  const customerId = "33333333-3333-4333-8333-333333333333";
  // Defaults: paid, no salesperson/note, sale date today.
  const defaults = parseRetailSaleBody(okBody());
  assert.ok(!("error" in defaults));
  if (!("error" in defaults)) {
    assert.equal(defaults.paymentStatus, "paid");
    assert.equal(defaults.amountReceivedPaisa, null);
    assert.equal(defaults.salespersonName, null);
    assert.equal(defaults.note, null);
    assert.match(defaults.saleDate, /^\d{4}-\d{2}-\d{2}$/);
  }
  // UNPAID and PARTIAL both need a customer.
  const err = (b: Record<string, unknown>) => {
    const p = parseRetailSaleBody(b);
    assert.ok("error" in p, JSON.stringify(p));
    return (p as { error: string }).error;
  };
  assert.match(err(okBody({ paymentStatus: "unpaid" })), /customer/i);
  assert.match(err(okBody({ paymentStatus: "partial", amountReceivedPaisa: 1000 })), /customer/i);
  // PARTIAL is cash-only and needs a positive amount received.
  assert.match(
    err(okBody({ payment: { method: "card" }, paymentStatus: "partial", customerId, amountReceivedPaisa: 1000 })),
    /cash/,
  );
  assert.match(
    err(okBody({ paymentStatus: "partial", customerId, amountReceivedPaisa: 0 })),
    /amount received/i,
  );
  assert.match(err(okBody({ paymentStatus: "maybe" })), /paymentStatus/);
  // A full partial body parses, with salesperson/note trimmed and a past sale date kept.
  const partial = parseRetailSaleBody(
    okBody({
      paymentStatus: "partial",
      customerId,
      amountReceivedPaisa: 100000,
      salespersonName: "  Ahmed  ",
      note: "  Deliver after 5pm  ",
      saleDate: "2026-11-08",
    }),
  );
  assert.ok(!("error" in partial));
  if (!("error" in partial)) {
    assert.equal(partial.paymentStatus, "partial");
    assert.equal(partial.amountReceivedPaisa, 100000);
    assert.equal(partial.salespersonName, "Ahmed");
    assert.equal(partial.note, "Deliver after 5pm");
    assert.equal(partial.saleDate, "2026-11-08");
  }
  // A future sale date and a garbage one are rejected; over-long text is rejected.
  assert.match(err(okBody({ saleDate: "2999-01-01" })), /future/);
  assert.match(err(okBody({ saleDate: "08/11/2026" })), /saleDate/);
  assert.match(err(okBody({ salespersonName: "x".repeat(121) })), /salespersonName/);
  assert.match(err(okBody({ note: "x".repeat(501) })), /note/);
  // Empty strings become null (no salesperson/note stored).
  const empty = parseRetailSaleBody(okBody({ salespersonName: "  ", note: "" }));
  assert.ok(!("error" in empty));
  if (!("error" in empty)) {
    assert.equal(empty.salespersonName, null);
    assert.equal(empty.note, null);
  }
});

test("body parsing: jazzcash and easypaisa are accepted methods; the error names all six", () => {
  const okBody = (over: Record<string, unknown>) => ({
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "cash", givenPaisa: 10000 },
    ...over,
  });
  for (const method of ["jazzcash", "easypaisa"]) {
    const parsed = parseRetailSaleBody(okBody({ payment: { method } }));
    assert.ok(!("error" in parsed));
    if (!("error" in parsed)) assert.equal(parsed.paymentMethod, method);
  }
  const bad = parseRetailSaleBody(okBody({ payment: { method: "cheque" } }));
  assert.ok("error" in bad);
  if ("error" in bad) assert.match(bad.error, /jazzcash/);
});

const BANK1 = "33333333-3333-4333-8333-333333333333";

test("bank capture (175): split legs parse; bad legs are refused", () => {
  const ok = parseSplitLegs([
    { method: "cash", amountPaisa: 10000 },
    { method: "card", amountPaisa: 5000, paymentBankId: BANK1 },
  ]);
  assert.ok(!("error" in ok));
  if (!("error" in ok)) {
    assert.equal(ok.legs[1].method, "card");
    assert.equal(ok.legs[1].paymentBankId, BANK1);
    assert.equal(ok.legs[0].paymentBankId, null);
  }
  assert.match((parseSplitLegs([{ method: "cash", amountPaisa: 1 }]) as { error: string }).error, /at least two/);
  assert.match(
    (parseSplitLegs([
      { method: "cash", amountPaisa: 1 },
      { method: "cash", amountPaisa: 1 },
    ]) as { error: string }).error,
    /different method/,
  );
  assert.match(
    (parseSplitLegs([
      { method: "cash", amountPaisa: 0 },
      { method: "card", amountPaisa: 1 },
    ]) as { error: string }).error,
    /above 0/,
  );
  assert.match(
    (parseSplitLegs([
      { method: "cash", amountPaisa: 1 },
      { method: "card", amountPaisa: 1, paymentBankId: "not-a-uuid" },
    ]) as { error: string }).error,
    /valid id/,
  );
  // (Dec 3, rail split) Three legs incl. a Credit leg parse —
  // the rail types one amount per tender.
  const three = parseSplitLegs([
    { method: "cash", amountPaisa: 10000 },
    { method: "card", amountPaisa: 5000, paymentBankId: BANK1 },
    { method: "credit", amountPaisa: 3000 },
  ]);
  assert.ok(!("error" in three));
  if (!("error" in three)) {
    assert.equal(three.legs.length, 3);
    assert.equal(three.legs[2].method, "credit");
  }
  // Seven legs are too many (six tenders max).
  assert.match(
    (parseSplitLegs([
      { method: "cash", amountPaisa: 1 },
      { method: "card", amountPaisa: 1 },
      { method: "jazzcash", amountPaisa: 1 },
      { method: "easypaisa", amountPaisa: 1 },
      { method: "bank_transfer", amountPaisa: 1 },
      { method: "cash_on_delivery", amountPaisa: 1 },
      { method: "credit", amountPaisa: 1 },
    ]) as { error: string }).error,
    /at least two/,
  );
});

test("bank capture (175): sale body carries paymentBankId + splitLegs; legs need split", () => {
  const base = {
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "card", givenPaisa: 10000 },
  };
  const withBank = parseRetailSaleBody({ ...base, paymentBankId: BANK1 });
  assert.ok(!("error" in withBank));
  if (!("error" in withBank)) assert.equal(withBank.paymentBankId, BANK1);
  const badBank = parseRetailSaleBody({ ...base, paymentBankId: "nope" });
  assert.ok("error" in badBank);
  const split = parseRetailSaleBody({
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "split", givenPaisa: 10000 },
    splitLegs: [
      { method: "cash", amountPaisa: 6000 },
      { method: "card", amountPaisa: 4000, paymentBankId: BANK1 },
    ],
  });
  assert.ok(!("error" in split));
  if (!("error" in split)) {
    assert.equal(split.splitLegs?.length, 2);
    assert.equal(split.splitLegs?.[1].paymentBankId, BANK1);
  }
  const legsOnCash = parseRetailSaleBody({ ...base, splitLegs: [{ method: "cash", amountPaisa: 1 }, { method: "card", amountPaisa: 1 }] });
  assert.ok("error" in legsOnCash);
});

// (Dec 3, owner order) A return-only bill (every line typed
// negative) carries no sale items — allowed only when the route
// passes allowEmptyItems for a bill with a billReturns group.
test("parse: empty items refused unless allowEmptyItems (Dec 3)", () => {
  const base = { payment: { method: "cash", givenPaisa: 0 } };
  const refused = parseRetailSaleBody({ ...base, items: [] });
  assert.ok("error" in refused);
  const missing = parseRetailSaleBody({ ...base });
  assert.ok("error" in missing);
  const allowed = parseRetailSaleBody(
    { ...base, items: [] },
    { allowEmptyItems: true },
  );
  assert.ok(!("error" in allowed));
  if (!("error" in allowed)) assert.deepEqual(allowed.items, []);
  // A bad item is still refused with the option on.
  const badItem = parseRetailSaleBody(
    { ...base, items: [{ productId: P1, qty: -1 }] },
    { allowEmptyItems: true },
  );
  assert.ok("error" in badItem);
});

// C3/C4 guard (mix audit Dec 17): gross Rs 1,000, line Dis% 10%
// (Rs 100) + scheme Rs 50 + customer % Rs 45 = Rs 805 stored.
// Replay must land 805 — never 715 (scheme + customer twice).
test("sync snapshot: 1000 - 100 line - 50 scheme - 45 customer replays 805, not 715", () => {
  const body = {
    clientRef: "33333333-3333-4333-8333-333333333333",
    counterNo: 1,
    customerId: "44444444-4444-4444-8444-444444444444",
    rateType: "retail",
    saleDate: "2026-12-16",
    items: [
      {
        productId: P1,
        unitId: null,
        qty: 1,
        unitPricePaisa: 100000,
        discountPercent: 10,
      },
    ],
    payment: { method: "cash", givenPaisa: 80500 },
    discountPaisa: 0,
  };
  const parsed = parseRetailSaleBody(body);
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  const snapshot = parseSyncSnapshot(
    {
      version: 1,
      subtotalPaisa: 100000,
      discountPaisa: 19500,
      totalPaisa: 80500,
      billDiscountPaisa: 0,
      lineDiscountPaisa: 10000,
      schemeDiscountPaisa: 5000,
      customerDiscountPaisa: 4500,
      couponDiscountPaisa: 0,
      couponId: null,
      loyaltyRedeemPaisa: 0,
      loyaltyPointsRedeemed: 0,
      loyaltyPointsEarned: 0,
      taxPaisa: 0,
      taxRatePercent: 0,
      taxInclusive: false,
      returnTotalPaisa: 0,
      returnCreditReversedPaisa: 0,
      lines: [
        {
          productName: "Tea 250g",
          unitName: null,
          factorToBase: 1,
          lineDiscountPaisa: 10000,
          schemeDiscountPaisa: 5000,
          schemeName: "Default discount",
          lineTotalPaisa: 90000,
          taxPaisa: 0,
          priceOverridePaisa: null,
          notForDiscount: false,
        },
      ],
    },
    parsed,
  );
  assert.ok(!("error" in snapshot));
  if ("error" in snapshot) return;
  assert.equal(syncReplayTotalPaisa(snapshot, 0), 80500);
  assert.notEqual(syncReplayTotalPaisa(snapshot, 0), 71500);
  assert.equal(snapshot.schemeDiscountPaisa, 5000);
  assert.equal(snapshot.customerDiscountPaisa, 4500);

  // A snapshot whose components do not tie is refused whole.
  const broken = parseSyncSnapshot(
    { ...snapshot, discountPaisa: 19500, billDiscountPaisa: 19500 },
    parsed,
  );
  assert.ok("error" in broken);
  // The old lossy payload shape (combined discount as bill
  // discount, no snapshot figures) cannot masquerade: bill
  // portion must match the body discount exactly.
  const combined = parseSyncSnapshot(
    { ...snapshot, billDiscountPaisa: 19500, lineDiscountPaisa: 0, schemeDiscountPaisa: 0, customerDiscountPaisa: 0 },
    { ...parsed, discountPaisa: 0 },
  );
  assert.ok("error" in combined);
});

// C3 guard (mix audit Dec 17): every stored payment shape the
// offline payload builder can emit must pass this parser. In
// particular, a split bill's stored status is derived "partial"
// when it carries a credit leg, so the builder sends "paid" and
// the store derives partial from the leg; sending stored partial
// here would be refused as a non-cash partial and poison sync.
test("sync payload payment shapes parse: split credit, cash partial, unpaid, return-only", () => {
  const customerId = "44444444-4444-4444-8444-444444444444";
  const item = {
    productId: P1,
    unitId: null,
    qty: 1,
    unitPricePaisa: 100000,
    discountPercent: 0,
  };

  const splitCredit = parseRetailSaleBody({
    customerId,
    saleDate: "2026-12-16",
    items: [item],
    payment: { method: "split", givenPaisa: 60000 },
    paymentStatus: "paid",
    splitLegs: [
      { method: "cash", amountPaisa: 40000, paymentBankId: null },
      { method: "card", amountPaisa: 20000, paymentBankId: BANK1 },
      { method: "credit", amountPaisa: 40000, paymentBankId: null },
    ],
  });
  assert.ok(!("error" in splitCredit));
  if (!("error" in splitCredit)) {
    assert.equal(splitCredit.paymentStatus, "paid");
    assert.equal(splitCredit.amountReceivedPaisa, null);
    assert.equal(splitCredit.givenPaisa, 60000);
    assert.deepEqual(
      splitCredit.splitLegs?.map((leg) => [leg.method, leg.amountPaisa]),
      [
        ["cash", 40000],
        ["card", 20000],
        ["credit", 40000],
      ],
    );
  }

  const splitNoCredit = parseRetailSaleBody({
    saleDate: "2026-12-16",
    items: [item],
    payment: { method: "split", givenPaisa: 100000 },
    paymentStatus: "paid",
    splitLegs: [
      { method: "cash", amountPaisa: 60000, paymentBankId: null },
      { method: "card", amountPaisa: 40000, paymentBankId: BANK1 },
    ],
  });
  assert.ok(!("error" in splitNoCredit));
  if (!("error" in splitNoCredit)) {
    assert.equal(splitNoCredit.paymentStatus, "paid");
    assert.equal(
      splitNoCredit.splitLegs?.reduce((sum, leg) => sum + leg.amountPaisa, 0),
      100000,
    );
  }

  const cashPartial = parseRetailSaleBody({
    customerId,
    saleDate: "2026-12-16",
    items: [item],
    payment: { method: "cash", givenPaisa: 30000 },
    paymentStatus: "partial",
    amountReceivedPaisa: 30000,
  });
  assert.ok(!("error" in cashPartial));
  if (!("error" in cashPartial)) {
    assert.equal(cashPartial.paymentStatus, "partial");
    assert.equal(cashPartial.amountReceivedPaisa, 30000);
  }

  const unpaidCredit = parseRetailSaleBody({
    customerId,
    saleDate: "2026-12-16",
    items: [item],
    payment: { method: "credit", givenPaisa: 0 },
    paymentStatus: "unpaid",
  });
  assert.ok(!("error" in unpaidCredit));
  if (!("error" in unpaidCredit)) {
    assert.equal(unpaidCredit.paymentMethod, "credit");
    assert.equal(unpaidCredit.paymentStatus, "unpaid");
    assert.equal(unpaidCredit.amountReceivedPaisa, null);
  }

  const returnOnly = parseRetailSaleBody(
    {
      customerId,
      saleDate: "2026-12-16",
      items: [],
      payment: { method: "cash", givenPaisa: 0 },
      paymentStatus: "paid",
    },
    { allowEmptyItems: true },
  );
  assert.ok(!("error" in returnOnly));
  if (!("error" in returnOnly)) {
    assert.deepEqual(returnOnly.items, []);
    assert.equal(returnOnly.paymentStatus, "paid");
    assert.equal(returnOnly.givenPaisa, 0);
  }
});

// Slice D (249): printed invoice number in the snapshot parses
// exactly; bad values park the bill; absent stays null (old app).
test("sync snapshot printedInvoiceNo: exact, validated, optional", () => {
  const body = {
    clientRef: "33333333-3333-4333-8333-333333333334",
    counterNo: 2,
    rateType: "retail",
    saleDate: "2026-12-17",
    items: [{ productId: P1, unitId: null, qty: 1, unitPricePaisa: 10000, discountPercent: 0 }],
    payment: { method: "cash", givenPaisa: 10000 },
    discountPaisa: 0,
  };
  const parsed = parseRetailSaleBody(body);
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  const snap = {
    version: 1, subtotalPaisa: 10000, discountPaisa: 0, totalPaisa: 10000,
    billDiscountPaisa: 0, lineDiscountPaisa: 0, schemeDiscountPaisa: 0,
    customerDiscountPaisa: 0, couponDiscountPaisa: 0, couponId: null,
    loyaltyRedeemPaisa: 0, loyaltyPointsRedeemed: 0, loyaltyPointsEarned: 0,
    taxPaisa: 0, taxRatePercent: 0, taxInclusive: false,
    returnTotalPaisa: 0, returnCreditReversedPaisa: 0,
    lines: [{
      productName: "Tea", unitName: null, factorToBase: 1,
      lineDiscountPaisa: 0, schemeDiscountPaisa: 0, schemeName: null,
      lineTotalPaisa: 10000, taxPaisa: 0, priceOverridePaisa: null,
      notForDiscount: false,
    }],
  };
  const withPrinted = parseSyncSnapshot({ ...snap, printedInvoiceNo: 105 }, parsed);
  assert.ok(!("error" in withPrinted));
  if (!("error" in withPrinted)) assert.equal(withPrinted.printedInvoiceNo, 105);
  const without = parseSyncSnapshot(snap, parsed);
  assert.ok(!("error" in without));
  if (!("error" in without)) assert.equal(without.printedInvoiceNo, null);
  for (const bad of [0, -1, 1.5, "105"]) {
    const r = parseSyncSnapshot({ ...snap, printedInvoiceNo: bad }, parsed);
    assert.ok("error" in r, `printedInvoiceNo ${String(bad)} must park`);
  }
});
