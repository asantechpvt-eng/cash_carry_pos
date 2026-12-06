// Unit tests for the order cart-edit seal (lib/order-edit-lock.ts) —
// the audit H-1 fix: a paper-mode auto-acknowledgement never seals a
// cart; a person's acknowledgement always does.
// Run: node --test lib/order-edit-lock.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cartSealedByTickets,
  orderEditSeal,
  ticketSealsCart,
  type EditLockTicket,
} from "./order-edit-lock.ts";

function t(status: string, via: string | null): EditLockTicket {
  return { status, acknowledged_via: via };
}

// --- the lock-predicate matrix -------------------------------------------

test("paper x unpaid -> editable: paper-acked tickets seal nothing", () => {
  assert.deepEqual(
    orderEditSeal({
      orderStatus: "open",
      tickets: [t("acknowledged", "paper_mode")],
    }),
    { sealed: false },
  );
  // Held (the other unpaid editable state) is the same.
  assert.deepEqual(
    orderEditSeal({
      orderStatus: "held",
      tickets: [t("acknowledged", "paper_mode"), t("served", "paper_mode")],
    }),
    { sealed: false },
  );
});

test("paper x paid -> locked: a paid order is history in both modes", () => {
  assert.deepEqual(
    orderEditSeal({
      orderStatus: "paid",
      tickets: [t("acknowledged", "paper_mode")],
    }),
    { sealed: true, reason: "order_status" },
  );
  assert.deepEqual(
    orderEditSeal({ orderStatus: "voided", tickets: [] }),
    { sealed: true, reason: "order_status" },
  );
  assert.deepEqual(
    orderEditSeal({ orderStatus: "refunded", tickets: [] }),
    { sealed: true, reason: "order_status" },
  );
});

test("kds x user-acked -> locked, through the whole cooking chain", () => {
  for (const status of ["acknowledged", "preparing", "ready", "served"]) {
    assert.deepEqual(
      orderEditSeal({ orderStatus: "open", tickets: [t(status, "user")] }),
      { sealed: true, reason: "kitchen" },
      `${status} by user must seal`,
    );
  }
});

test("kds x un-acked -> editable: a 'new' ticket cooks nothing yet", () => {
  assert.deepEqual(
    orderEditSeal({ orderStatus: "open", tickets: [t("new", null)] }),
    { sealed: false },
  );
  assert.deepEqual(orderEditSeal({ orderStatus: "open", tickets: [] }), {
    sealed: false,
  });
});

// --- the edges that keep KDS byte-identical ------------------------------

test("pre-050 rows (acknowledged_via NULL) keep their seal", () => {
  // Before schema 050 a ticket reached 'acknowledged' only through a
  // person, so NULL is a real acknowledgement, never a paper one.
  assert.equal(ticketSealsCart(t("acknowledged", null)), true);
  assert.equal(ticketSealsCart(t("preparing", null)), true);
  assert.equal(cartSealedByTickets([t("acknowledged", null)]), true);
});

test("a cancelled ticket seals nothing, whoever acknowledged it", () => {
  assert.equal(ticketSealsCart(t("cancelled", "user")), false);
  assert.equal(ticketSealsCart(t("cancelled", "paper_mode")), false);
  assert.equal(ticketSealsCart(t("new", "paper_mode")), false);
});

test("mixed tickets: one real acknowledgement seals the whole cart", () => {
  // A tenant who switched kds -> paper mid-order: the user-acked
  // ticket is real kitchen work and keeps the seal even beside
  // paper-acked ones.
  assert.equal(
    cartSealedByTickets([
      t("acknowledged", "paper_mode"),
      t("acknowledged", "user"),
    ]),
    true,
  );
  assert.equal(
    cartSealedByTickets([
      t("acknowledged", "paper_mode"),
      t("served", "paper_mode"),
    ]),
    false,
  );
});
