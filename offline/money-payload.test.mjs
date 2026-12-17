import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCashMovementSyncPayload,
  buildCustomerEntrySyncPayload,
  buildExpenseSyncPayload,
  buildGrnSyncPayload,
  buildMoneyDeleteSyncPayload,
  buildSaleVoidSyncPayload,
  buildSessionCloseSyncPayload,
  buildSupplierEntrySyncPayload,
  pktDateOnly,
} from "./money-payload.mjs";

// Exact figures (mix audit Dec 18, slice C): every offline money
// row carries its stored amount/date/branch/till/cashier/method
// unchanged — hisaab kabhi farq na aye.

const BRANCH = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";

test("expense payload: exact amount, head, HO account, till stamp", () => {
  const p = buildExpenseSyncPayload({
    id: "exp-1",
    branch_id: BRANCH,
    amount_paisa: "125050",
    expense_date_text: "2026-12-17",
    note: "Diesel",
    status: "active",
    paid_from: "h_office",
    paid_to: "Pump",
    bank_id: null,
    till_counter_no: 2,
    created_by: USER,
    created_at: "2026-12-17T10:00:00.000Z",
    category_id: "cat-1",
    cat_name: "Diesel",
    account_id: "acc-1",
    acc_code: "5050",
    acc_name: "Diesel",
    acc_type: "expense",
    h_office_account_id: "ho-1",
    h_office_name: "Waqas HO",
    h_office_opening_balance_paisa: "500000",
  });
  assert.equal(p.amountPaisa, 125050);
  assert.equal(p.expenseDate, "2026-12-17");
  assert.equal(p.paidFrom, "h_office");
  assert.equal(p.tillCounterNo, 2);
  assert.equal(p.account.code, "5050");
  assert.equal(p.hOfficeAccount.openingBalancePaisa, 500000);
});

test("supplier payment stays signed negative, entry date is PKT day", () => {
  const p = buildSupplierEntrySyncPayload({
    id: "sup-tx-1",
    supplier_id: "sup-1",
    kind: "payment",
    amount_paisa: "-450000",
    branch_id: BRANCH,
    payment_method: "bank_transfer",
    bank_id: "bank-1",
    bank_name: "MEEZAN",
    till_counter_no: 99,
    created_by: USER,
    // Noon PKT on Dec 17 = 07:00 UTC.
    created_at: "2026-12-17T07:00:00.000Z",
    sup_name: "Ali Traders",
  });
  assert.equal(p.amountPaisa, -450000);
  assert.equal(p.entryDate, "2026-12-17");
  assert.equal(p.paymentMethod, "bank_transfer");
  assert.equal(p.supplier.name, "Ali Traders");
  // 01:30 PKT Dec 18 is still Dec 17 UTC — PKT date wins.
  assert.equal(pktDateOnly("2026-12-17T20:30:00.000Z"), "2026-12-18");
});

test("customer receipt exact + phone identity snapshot", () => {
  const p = buildCustomerEntrySyncPayload({
    id: "cus-tx-1",
    customer_id: "cus-1",
    kind: "payment",
    amount_paisa: "-80000",
    branch_id: BRANCH,
    payment_method: "cash",
    till_counter_no: 1,
    created_by: USER,
    created_at: "2026-12-17T07:00:00.000Z",
    cus_name: "Rana",
    cus_phone: "0300-1234567",
    cus_phone_normalized: "3001234567",
  });
  assert.equal(p.amountPaisa, -80000);
  assert.equal(p.customer.phoneNormalized, "3001234567");
  assert.equal(p.tillCounterNo, 1);
});

test("Head Office movement keeps kind, counter, party, account", () => {
  const p = buildCashMovementSyncPayload({
    id: "mov-1",
    branch_id: BRANCH,
    counter_no: 2,
    business_date_text: "2026-12-17",
    kind: "owner_cash_out",
    amount_paisa: "1000000",
    party_name: "Waqas HO",
    payment_method: "cash",
    created_by: USER,
    created_at: "2026-12-17T12:00:00.000Z",
    h_office_account_id: "ho-1",
    h_office_name: "Waqas HO",
    h_office_opening_balance_paisa: 0,
  });
  assert.equal(p.kind, "owner_cash_out");
  assert.equal(p.counterNo, 2);
  assert.equal(p.amountPaisa, 1000000);
  assert.equal(p.hOfficeAccount.id, "ho-1");
});

test("GRN payload totals exact, lines exact", () => {
  const p = buildGrnSyncPayload(
    {
      id: "grn-1",
      branch_id: BRANCH,
      supplier_id: "sup-1",
      supplier_name: "Ali Traders",
      grn_no: "GRN-105",
      status: "posted",
      total_cost_paisa: "150000",
      grand_total_paisa: "147500",
      discount_total_paisa: "5000",
      purchase_tax_total_paisa: "0",
      loading_expense_paisa: "2500",
      freight_expense_paisa: "0",
      other_expense_paisa: "0",
      advance_tax_paisa: "0",
      adj_amount_paisa: "0",
      posted_at: "2026-12-17T07:00:00.000Z",
      created_at: "2026-12-17T06:00:00.000Z",
      sup_name: "Ali Traders",
    },
    [
      {
        id: "line-1",
        product_id: "prod-1",
        product_name: "Tea",
        qty: "10",
        cost_paisa: "15000",
        batch_no: "B1",
        discount_paisa: "5000",
        landed_cost_paisa: "2500",
      },
    ],
  );
  assert.equal(p.totalCostPaisa, 150000);
  assert.equal(p.grandTotalPaisa, 147500);
  assert.equal(p.postedDate, "2026-12-17");
  assert.equal(p.items[0].qty, 10);
  assert.equal(p.items[0].discountPaisa, 5000);
  assert.equal(p.items[0].landedCostPaisa, 2500);
});

test("session close figures exact incl deposit and next float", () => {
  const p = buildSessionCloseSyncPayload({
    id: "count-1",
    branch_id: BRANCH,
    counter_no: 1,
    business_date_text: "2026-12-17",
    float_paisa: "15700",
    counted_cash_paisa: "380000",
    expected_cash_paisa: "385000",
    variance_paisa: "-5000",
    counted_by: USER,
    deposit_paisa: "10000",
    deposit_bank_id: "bank-1",
    next_float_paisa: "11400",
    closed_at: "2026-12-17T20:00:00.000Z",
  });
  assert.equal(p.countedCashPaisa, 380000);
  assert.equal(p.expectedCashPaisa, 385000);
  assert.equal(p.variancePaisa, -5000);
  assert.equal(p.depositPaisa, 10000);
  assert.equal(p.nextFloatPaisa, 11400);
  assert.equal(p.countedCashPaisa - p.expectedCashPaisa, p.variancePaisa);
});

test("sale void + delete payloads carry identity and figures", () => {
  const v = buildSaleVoidSyncPayload({
    client_ref: "ref-1",
    branch_id: BRANCH,
    counter_no: 2,
    cashier_user_id: USER,
    total_paisa: "80500",
    void_reason: "Wrong bill",
    updated_at: "2026-12-17T12:00:00.000Z",
  });
  assert.equal(v.clientRef, "ref-1");
  assert.equal(v.totalPaisa, 80500);
  const d = buildMoneyDeleteSyncPayload("cash_movement", "mov-9", {
    amountPaisa: 50000,
    kind: "receiving",
    branchId: BRANCH,
    businessDate: "2026-12-17",
    counterNo: 1,
  });
  assert.equal(d.id, "mov-9");
  assert.equal(d.amountPaisa, 50000);
  assert.equal(d.kind, "receiving");
});
