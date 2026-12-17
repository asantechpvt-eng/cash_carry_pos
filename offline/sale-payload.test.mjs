import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSaleSyncPayload } from "./sale-payload.mjs";

// C3/C4 guard (mix audit Dec 17): gross Rs 1,000, line Dis% 10%
// (Rs 100), scheme Rs 50, customer % Rs 45 — total Rs 805. The
// old payload sent the combined Rs 195 as the bill discount and
// replay re-added scheme + customer, landing Rs 715.
test("C4 exact components: 1000 - 100 line - 50 scheme - 45 customer = 805", () => {
  const payload = buildSaleSyncPayload(
    {
      client_ref: "bill-805",
      branch_id: "branch-1",
      counter_no: 1,
      cashier_user_id: "counter-1-user",
      customer_id: "cust-1",
      payment_method: "cash",
      payment_status: "paid",
      rate_type: "retail",
      sale_date: "2026-12-16",
      subtotal_paisa: "100000",
      discount_paisa: "19500",
      total_paisa: "80500",
      given_paisa: "80500",
      scheme_discount_paisa: "5000",
      customer_discount_paisa: "4500",
      coupon_discount_paisa: "0",
      loyalty_redeem_paisa: "0",
      receipt_adjustment_paisa: "0",
    },
    [
      {
        product_id: "prod-1",
        unit_id: null,
        product_name: "Tea 250g",
        qty: "1",
        factor_to_base: "1",
        unit_price_paisa: "100000",
        line_total_paisa: "90000",
        discount_paisa: "10000",
        scheme_discount_paisa: "5000",
        scheme_name: "Default discount",
        price_override_paisa: null,
      },
    ],
  );
  // Only the bill portion rides discountPaisa — here Rs 0, never
  // the combined Rs 195.
  assert.equal(payload.discountPaisa, 0);
  assert.equal(payload.saleDate, "2026-12-16");
  assert.equal(payload.counterNo, 1);
  assert.equal(payload.cashierUserId, "counter-1-user");
  assert.equal(payload.items[0].discountPercent, 10);
  assert.equal(payload.items[0].unitPricePaisa, 100000);
  const snap = payload.syncSnapshot;
  assert.equal(snap.subtotalPaisa, 100000);
  assert.equal(snap.lineDiscountPaisa, 10000);
  assert.equal(snap.schemeDiscountPaisa, 5000);
  assert.equal(snap.customerDiscountPaisa, 4500);
  assert.equal(snap.billDiscountPaisa, 0);
  assert.equal(
    snap.billDiscountPaisa + snap.lineDiscountPaisa + snap.schemeDiscountPaisa +
      snap.customerDiscountPaisa + snap.couponDiscountPaisa + snap.loyaltyRedeemPaisa,
    snap.discountPaisa,
  );
  assert.equal(snap.subtotalPaisa - snap.discountPaisa, 80500);
  assert.equal(snap.totalPaisa, 80500);
  assert.equal(snap.lines[0].schemeDiscountPaisa, 5000);
  assert.equal(snap.lines[0].lineTotalPaisa, 90000);
});

test("C3 partial, split, bank, adjustment and returns all ride the payload", () => {
  const payload = buildSaleSyncPayload(
    {
      client_ref: "bill-partial",
      branch_id: "branch-1",
      counter_no: 2,
      cashier_user_id: "counter-2-user",
      customer_id: "cust-9",
      payment_method: "cash",
      payment_status: "partial",
      amount_received_paisa: "30000",
      rate_type: "wholesale",
      // Database text wins over the Date object, so a timezone
      // conversion can never move the stored sale date.
      sale_date: new Date(2026, 11, 14),
      sale_date_text: "2026-12-15",
      subtotal_paisa: 50000,
      discount_paisa: 5000,
      total_paisa: 45200,
      given_paisa: 30000,
      scheme_discount_paisa: 0,
      customer_discount_paisa: 0,
      coupon_discount_paisa: 0,
      loyalty_redeem_paisa: 0,
      receipt_adjustment_paisa: 200,
      receipt_adjustment_note: "Rounding",
      payment_bank_id: "bank-1",
      split_legs: null,
      salesperson_name: "Ali",
      note: "Home delivery",
      walk_in_name: null,
    },
    [
      {
        product_id: "prod-2",
        unit_id: "unit-carton",
        product_name: "Sugar (Carton)",
        unit_name: "Carton",
        qty: 1,
        factor_to_base: 12,
        unit_price_paisa: 50000,
        line_total_paisa: 45000,
        discount_paisa: 5000,
        scheme_discount_paisa: 0,
        price_override_paisa: 50000,
        salesperson_id: "sp-1",
      },
    ],
    [
      {
        sale_id: null,
        reason: "Counter return — negative quantity line",
        total_paisa: 9000,
        credit_reversed_paisa: 4000,
        items: [
          {
            product_id: "prod-3",
            product_name: "Returned Sugar",
            resolved_unit_id: null,
            unit_label: "Carton",
            factor_to_base: 12,
            qty: 1,
            rate_paisa: 10000,
            amount_paisa: 9000,
          },
        ],
      },
    ],
  );
  assert.equal(payload.saleDate, "2026-12-15");
  assert.equal(payload.paymentStatus, "partial");
  assert.equal(payload.amountReceivedPaisa, 30000);
  assert.equal(payload.payment.givenPaisa, 30000);
  assert.equal(payload.receiptAdjustmentPaisa, 200);
  assert.equal(payload.receiptAdjustmentNote, "Rounding");
  assert.equal(payload.paymentBankId, "bank-1");
  assert.equal(payload.discountPaisa, 0);
  assert.equal(payload.items[0].discountPercent, 10);
  assert.equal(payload.items[0].salespersonId, "sp-1");
  assert.deepEqual(payload.billReturns, {
    reason: "Counter return — negative quantity line",
    lines: [
      {
        productId: "prod-3",
        productName: "Returned Sugar",
        unitId: null,
        unitLabel: "Carton",
        factorToBase: 12,
        qty: 1,
        ratePaisa: 10000,
        discountPercent: 10,
      },
    ],
  });
  assert.equal(payload.syncSnapshot.returnTotalPaisa, 9000);
  assert.equal(payload.syncSnapshot.returnCreditReversedPaisa, 4000);
  assert.equal(payload.syncSnapshot.lines[0].priceOverridePaisa, 50000);
  assert.equal(payload.syncSnapshot.lines[0].factorToBase, 12);

  const split = buildSaleSyncPayload(
    {
      client_ref: "bill-split",
      branch_id: "branch-1",
      counter_no: 99,
      customer_id: "cust-2",
      payment_method: "split",
      payment_status: "partial",
      amount_received_paisa: 60000,
      rate_type: "retail",
      // Local-midnight Date, as PostgreSQL DATE arrives through
      // pg: the calendar date must stay 17 in every timezone.
      sale_date: new Date(2026, 11, 17),
      subtotal_paisa: 100000,
      discount_paisa: 0,
      total_paisa: 100000,
      given_paisa: 60000,
      split_legs: JSON.stringify([
        { method: "cash", amountPaisa: 40000, paymentBankId: null },
        { method: "card", amountPaisa: 20000, paymentBankId: "bank-card" },
        { method: "credit", amountPaisa: 40000, paymentBankId: null },
      ]),
    },
    [
      {
        product_id: "prod-1",
        unit_id: null,
        qty: 1,
        unit_price_paisa: 100000,
        line_total_paisa: 100000,
        discount_paisa: 0,
        scheme_discount_paisa: 0,
      },
    ],
  );
  assert.deepEqual(split.splitLegs, [
    { method: "cash", amountPaisa: 40000, paymentBankId: null },
    { method: "card", amountPaisa: 20000, paymentBankId: "bank-card" },
    { method: "credit", amountPaisa: 40000, paymentBankId: null },
  ]);
  assert.equal(split.counterNo, 99);
  assert.equal(split.saleDate, "2026-12-17");
  // Stored split-credit status is derived "partial", but the
  // parser accepts partial only for cash. The payload therefore
  // sends "paid"; the store derives partial from the exact
  // Rs 400 credit leg again. No cash-partial amount rides along.
  assert.equal(split.paymentStatus, "paid");
  assert.equal(Object.hasOwn(split, "amountReceivedPaisa"), false);
  assert.equal(split.payment.givenPaisa, 60000);
  assert.equal(
    split.splitLegs.reduce((sum, leg) => sum + leg.amountPaisa, 0),
    100000,
  );
  assert.equal(split.splitLegs[2].amountPaisa, 40000);
});

test("C3 bill-referenced return carries original client_ref and line identity", () => {
  const payload = buildSaleSyncPayload(
    {
      client_ref: "bill-mixed",
      branch_id: "branch-1",
      counter_no: 1,
      customer_id: "cust-1",
      payment_method: "cash",
      payment_status: "paid",
      rate_type: "retail",
      sale_date: "2026-12-17",
      subtotal_paisa: 20000,
      discount_paisa: 0,
      total_paisa: 20000,
      given_paisa: 11000,
      return_total_paisa: 9000,
    },
    [
      {
        product_id: "prod-1",
        unit_id: null,
        qty: 1,
        unit_price_paisa: 20000,
        line_total_paisa: 20000,
        discount_paisa: 0,
        scheme_discount_paisa: 0,
      },
    ],
    [
      {
        sale_id: "local-original-sale",
        original_client_ref: "original-bill-ref",
        reason: "Damaged pack",
        total_paisa: 9000,
        credit_reversed_paisa: 0,
        items: [
          {
            qty: 1,
            amount_paisa: 9000,
            orig_product_id: "prod-9",
            orig_unit_id: null,
            orig_qty: 2,
            orig_unit_price_paisa: 10000,
            orig_line_total_paisa: 18000,
          },
        ],
      },
    ],
  );
  assert.deepEqual(payload.returns, {
    originalClientRef: "original-bill-ref",
    reason: "Damaged pack",
    lines: [
      {
        productId: "prod-9",
        unitId: null,
        qty: 1,
        amountPaisa: 9000,
        origQty: 2,
        origUnitPricePaisa: 10000,
        origLineTotalPaisa: 18000,
      },
    ],
  });
  assert.equal(payload.syncSnapshot.returnTotalPaisa, 9000);
});

// Slice D (249): the printed invoice number rides the payload so
// live can keep it or renumber with the printed reference kept.
test("printed invoice number is carried exactly; missing stays null", () => {
  const base = {
    client_ref: "bill-inv", branch_id: "branch-1", counter_no: 2,
    payment_method: "cash", payment_status: "paid", sale_date: "2026-12-17",
    subtotal_paisa: 10000, discount_paisa: 0, total_paisa: 10000,
    given_paisa: 10000,
  };
  const items = [{
    product_id: "prod-1", unit_id: null, qty: 1,
    unit_price_paisa: 10000, discount_paisa: 0, line_total_paisa: 10000,
  }];
  assert.equal(
    buildSaleSyncPayload({ ...base, invoice_no: "105" }, items).printedInvoiceNo,
    105,
  );
  assert.equal(
    buildSaleSyncPayload({ ...base, invoice_no: null }, items).printedInvoiceNo,
    null,
  );
});
