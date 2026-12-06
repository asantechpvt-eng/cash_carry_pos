// Unit tests for the Desi till's Saved Orders list logic
// (lib/saved-orders.ts): which rung orders count as saved, the
// newest-first ordering, the on-screen order's inclusion + flag,
// the row labels (place / customer / item count / status), and
// the panel's saved-state chip wording.
// Run: node --test lib/saved-orders.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSavedOrders,
  isSavedOrder,
  savedStateChipLabel,
} from "./saved-orders.ts";
import type { OrderRow } from "./client.ts";

function row(partial: Partial<OrderRow>): OrderRow {
  return {
    id: "o1",
    branch_id: "b1",
    till_session_id: "s1",
    order_number: 1,
    trading_day: "2026-10-19",
    type: "dine_in",
    table_id: null,
    status: "open",
    subtotal_paisa: 0,
    discount_total_paisa: 0,
    service_total_paisa: 0,
    tax_total_paisa: 0,
    grand_total_paisa: 0,
    discount_rule_id: null,
    discount_reason_id: null,
    discount_name: null,
    discount_approved_by: null,
    created_by: "u1",
    paid_at: null,
    created_at: "2026-10-19T08:00:00.000Z",
    ...partial,
  } as OrderRow;
}

test("isSavedOrder: open and held count; paid/voided/refunded/rejected do not", () => {
  assert.equal(isSavedOrder(row({ status: "open" })), true);
  assert.equal(isSavedOrder(row({ status: "held" })), true);
  assert.equal(isSavedOrder(row({ status: "paid" })), false);
  assert.equal(isSavedOrder(row({ status: "voided" })), false);
  assert.equal(isSavedOrder(row({ status: "refunded" })), false);
  assert.equal(isSavedOrder(row({ status: "rejected" })), false);
});

test("isSavedOrder: a pending staff self order is never a saved order", () => {
  assert.equal(
    isSavedOrder(row({ status: "open", self_status: "pending" })),
    false,
  );
  // A CONFIRMED self order is an ordinary paid sale by then; an open
  // row merely stamped by the self flow is long gone — but the guard
  // is specifically about 'pending', nothing else.
  assert.equal(
    isSavedOrder(row({ status: "open", self_status: "confirmed" })),
    true,
  );
  assert.equal(isSavedOrder(row({ status: "open", self_status: null })), true);
});

test("buildSavedOrders lists newest first, order number breaks ties", () => {
  const views = buildSavedOrders([
    row({ id: "a", order_number: 10, created_at: "2026-10-19T08:00:00.000Z" }),
    row({ id: "b", order_number: 12, created_at: "2026-10-19T09:30:00.000Z" }),
    row({ id: "c", order_number: 11, created_at: "2026-10-19T09:30:00.000Z" }),
    row({ id: "d", order_number: 13, status: "paid", created_at: "2026-10-19T10:00:00.000Z" }),
  ]);
  assert.deepEqual(views.map((v) => v.order.id), ["b", "c", "a"]);
});

test("buildSavedOrders includes the order on screen, flagged onPanel", () => {
  const views = buildSavedOrders(
    [row({ id: "a" }), row({ id: "b", order_number: 2 })],
    { panelOrderId: "a" },
  );
  // Nothing is hidden: the order the cashier just saved/printed is
  // in the list, marked as the one on the panel.
  assert.deepEqual(views.map((v) => v.order.id), ["b", "a"]);
  assert.equal(views.find((v) => v.order.id === "a")!.onPanel, true);
  assert.equal(views.find((v) => v.order.id === "b")!.onPanel, false);
  // No panel order configured: everything saved is listed, none flagged.
  const plain = buildSavedOrders([row({ id: "a" })]);
  assert.equal(plain.length, 1);
  assert.equal(plain[0]!.onPanel, false);
  // A panel id matching no saved order flags nothing.
  const stray = buildSavedOrders([row({ id: "a" })], { panelOrderId: "zzz" });
  assert.equal(stray[0]!.onPanel, false);
});

test("savedStateChipLabel: open reads Saved — Not paid, held reads Held", () => {
  assert.equal(
    savedStateChipLabel(row({ status: "open", order_number: 9 })),
    "Saved · Order #9 — Not paid",
  );
  assert.equal(
    savedStateChipLabel(row({ status: "held", order_number: 3 })),
    "Held · Order #3",
  );
});

test("savedStateChipLabel: no chip for a draft or a settled order", () => {
  assert.equal(savedStateChipLabel(null), null);
  // Paid is the receipt view's business — the chip never shows there.
  assert.equal(savedStateChipLabel(row({ status: "paid" })), null);
  assert.equal(savedStateChipLabel(row({ status: "voided" })), null);
  assert.equal(savedStateChipLabel(row({ status: "refunded" })), null);
});

function byId(views: ReturnType<typeof buildSavedOrders>) {
  return new Map(views.map((v) => [v.order.id, v]));
}

test("row labels: table name wins, then a bare Table, then the type label", () => {
  const tables = new Map([["t1", "GH4"]]);
  const views = byId(
    buildSavedOrders(
      [
        row({ id: "a", table_id: "t1" }),
        row({ id: "b", table_id: "t9", order_number: 2 }),
        row({ id: "c", type: "takeaway", order_number: 3 }),
        row({ id: "d", type: "delivery", order_number: 4 }),
      ],
      { tableNameById: tables },
    ),
  );
  assert.equal(views.get("a")!.placeLabel, "GH4");
  assert.equal(views.get("b")!.placeLabel, "Table");
  assert.equal(views.get("c")!.placeLabel, "Takeaway");
  assert.equal(views.get("d")!.placeLabel, "Delivery");
});

test("row labels: customer name or 'No customer'; held reads Held", () => {
  const views = byId(
    buildSavedOrders([
      row({ id: "a", customer_name: "Bilal Ahmed" }),
      row({ id: "b", customer_name: null, order_number: 2 }),
      row({ id: "c", status: "held", order_number: 3 }),
    ]),
  );
  assert.equal(views.get("a")!.customerLabel, "Bilal Ahmed");
  assert.equal(views.get("b")!.customerLabel, "No customer");
  assert.equal(views.get("a")!.statusLabel, "Saved");
  assert.equal(views.get("c")!.statusLabel, "Held");
});

test("row labels: item count passes through, missing counts read 0", () => {
  const views = byId(
    buildSavedOrders([
      row({ id: "a", items_count: 7 }),
      row({ id: "b", order_number: 2 }),
    ]),
  );
  assert.equal(views.get("a")!.itemsCount, 7);
  assert.equal(views.get("b")!.itemsCount, 0);
});
