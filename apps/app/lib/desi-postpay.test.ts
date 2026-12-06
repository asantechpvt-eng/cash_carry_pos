// Unit tests for the Desi till's post-payment shaping
// (lib/desi-postpay.ts): the paid confirmation card built from the
// stored receipt payload, and the Recent Orders strip rows —
// today's orders only, newest first, truthful status/tender/hint
// labels.
// Run: node --test lib/desi-postpay.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { paidSummaryFromReceipt, shapeRecentRows } from "./desi-postpay.ts";
import type { OrderRow, ReceiptData } from "./client.ts";

function order(partial: Partial<OrderRow>): OrderRow {
  return {
    id: "o1",
    branch_id: "b1",
    till_session_id: "s1",
    order_number: 1,
    trading_day: "2026-10-21",
    type: "takeaway",
    table_id: null,
    status: "paid",
    subtotal_paisa: 100000,
    discount_total_paisa: 0,
    service_total_paisa: 0,
    tax_total_paisa: 0,
    grand_total_paisa: 100000,
    service_breakdown: [],
    tax_breakdown: [],
    discount_rule_id: null,
    discount_reason_id: null,
    discount_name: null,
    discount_approved_by: null,
    created_by: "u1",
    paid_at: "2026-10-21T14:42:00.000Z",
    created_at: "2026-10-21T14:40:00.000Z",
    ...partial,
  } as OrderRow;
}

function receipt(partial: Partial<ReceiptData>): ReceiptData {
  return {
    order_number: 12,
    grand_total_paisa: 543200,
    payments: [{ method: "Cash", type: "cash", amount_paisa: 543200, tendered_paisa: 600000, change_paisa: 56800 }],
    change_paisa: 56800,
    customer: { name: "Ahmed", phone: "0300" },
    table_name: null,
    ...partial,
  } as ReceiptData;
}

const TODAY = "2026-10-21";
const TABLES = new Map([["t-gh4", "GH4"]]);

test("paid summary: single cash tender, change and customer carried", () => {
  const s = paidSummaryFromReceipt(receipt({}));
  assert.equal(s.orderNumber, 12);
  assert.equal(s.totalPaisa, 543200);
  assert.deepEqual(s.tenders, [{ name: "Cash", amountPaisa: 543200 }]);
  assert.equal(s.changePaisa, 56800);
  assert.equal(s.customerName, "Ahmed");
  assert.equal(s.tableName, null);
});

test("paid summary: split tenders list both, in stored order", () => {
  const s = paidSummaryFromReceipt(
    receipt({
      payments: [
        { method: "Cash", type: "cash", amount_paisa: 300000, tendered_paisa: 300000, change_paisa: 0 },
        { method: "Card", type: "card", amount_paisa: 243200, tendered_paisa: 243200, change_paisa: 0 },
      ],
      change_paisa: 0,
      customer: null,
      table_name: "GH4",
    }),
  );
  assert.deepEqual(s.tenders, [
    { name: "Cash", amountPaisa: 300000 },
    { name: "Card", amountPaisa: 243200 },
  ]);
  assert.equal(s.changePaisa, 0);
  assert.equal(s.customerName, null);
  assert.equal(s.tableName, "GH4");
});

test("recent rows: only today's orders, newest first, capped", () => {
  const rows = shapeRecentRows(
    [
      order({ id: "old-day", trading_day: "2026-10-20", order_number: 99 }),
      order({ id: "a", order_number: 3, created_at: "2026-10-21T10:00:00.000Z" }),
      order({ id: "b", order_number: 5, created_at: "2026-10-21T12:00:00.000Z" }),
      order({ id: "c", order_number: 4, created_at: "2026-10-21T11:00:00.000Z" }),
    ],
    TODAY,
    TABLES,
    2,
  );
  assert.deepEqual(rows.map((r) => r.id), ["b", "c"]);
});

test("recent rows: the API's ISO-serialized trading_day matches its day", () => {
  // The orders LIST endpoint returns the date column serialized as
  // a full ISO timestamp — the day filter must still match it, and
  // must still exclude yesterday's ISO form.
  const rows = shapeRecentRows(
    [
      order({ id: "iso-today", trading_day: "2026-10-21T00:00:00.000Z" }),
      order({ id: "iso-yday", trading_day: "2026-10-20T00:00:00.000Z", order_number: 9 }),
    ],
    TODAY,
    TABLES,
  );
  assert.deepEqual(rows.map((r) => r.id), ["iso-today"]);
});

test("recent rows: status labels are truthful words", () => {
  const rows = shapeRecentRows(
    [
      order({ id: "p", status: "paid", order_number: 1 }),
      order({ id: "o", status: "open", order_number: 2 }),
      order({ id: "h", status: "held", order_number: 3 }),
      order({ id: "v", status: "voided", order_number: 4 }),
      order({ id: "r", status: "refunded", order_number: 5 }),
    ],
    TODAY,
    TABLES,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(byId.get("p")?.statusLabel, "PAID");
  assert.equal(byId.get("p")?.statusKind, "paid");
  assert.equal(byId.get("o")?.statusLabel, "Pending");
  assert.equal(byId.get("h")?.statusLabel, "Held");
  assert.equal(byId.get("v")?.statusLabel, "VOIDED");
  assert.equal(byId.get("r")?.statusLabel, "REFUNDED");
});

test("recent rows: waiter_name rides through, absent means no waiter", () => {
  const rows = shapeRecentRows(
    [
      order({ id: "w", status: "open", waiter_name: "Test Waiter" }),
      order({ id: "c", status: "open" }),
    ],
    TODAY,
    TABLES,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(byId.get("w")?.waiterName, "Test Waiter");
  assert.equal(byId.get("c")?.waiterName, null);
});

test("recent rows: tender shows only on paid rows, from tender_label", () => {
  const rows = shapeRecentRows(
    [
      order({ id: "p", status: "paid", tender_label: "Cash + Card" }),
      order({ id: "o", status: "open", tender_label: undefined }),
      order({ id: "legacy", status: "paid", tender_label: undefined, order_number: 9 }),
    ],
    TODAY,
    TABLES,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(byId.get("p")?.tenderLabel, "Cash + Card");
  assert.equal(byId.get("o")?.tenderLabel, null);
  assert.equal(byId.get("legacy")?.tenderLabel, null);
});

test("recent rows: hint prefers the table, then the type, and adds the customer", () => {
  const rows = shapeRecentRows(
    [
      order({ id: "t", type: "dine_in", table_id: "t-gh4", customer_name: "Ahmed" }),
      order({ id: "u", type: "dine_in", table_id: "t-unknown", customer_name: null }),
      order({ id: "w", type: "takeaway", table_id: null, customer_name: "Bilal" }),
      order({ id: "x", type: "takeaway", table_id: null, customer_name: null }),
    ],
    TODAY,
    TABLES,
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(byId.get("t")?.hint, "GH4 · Ahmed");
  assert.equal(byId.get("u")?.hint, "Dine-in");
  assert.equal(byId.get("w")?.hint, "Takeaway · Bilal");
  assert.equal(byId.get("x")?.hint, "Takeaway");
});

test("recent rows: a paid row's time is the payment moment", () => {
  const rows = shapeRecentRows(
    [order({ id: "p", status: "paid", paid_at: "2026-10-21T14:42:00.000Z", created_at: "2026-10-21T09:15:00.000Z" })],
    TODAY,
    TABLES,
  );
  assert.match(rows[0].timeLabel, /42/);
});
