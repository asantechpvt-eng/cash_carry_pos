// @ts-nocheck — executed by Node's type-stripping test runner (like
// packages/billing's suite). The owner khata's DB flow (pay route →
// khata due → settle/void appends) is proven on staging; here we pin
// the pure contract it stands on:
//   * the permission matrix — the tender belongs to owner + cashier
//     ONLY (the two roles the owner named); waiter/kitchen/rider and
//     even supervisor are refused;
//   * the anti-abuse rule — a CASHIER charge notifies the owner (with
//     the cashier's name in the text), the owner's own charge doesn't;
//   * the balance math — outstanding = SUM(due) − SUM(payment) over
//     khata entries, always derived, never stored;
//   * the full money story on plain rows mirroring the SQL semantics:
//     owner rings his own bill → paid sale + exact balance + day-close
//     expected cash UNCHANGED; settle reduces the balance exactly;
//     void/refund appends reversal payments and the due disappears;
//   * the reserved-phone anchor (deterministic, per-tenant, never a
//     real subscriber range).
import assert from "node:assert/strict";
import test from "node:test";

import {
  OWNER_KHATA_CUSTOMER_NAME,
  OWNER_KHATA_ROLES,
  OWNER_KHATA_TENDER_NAME,
  canUseOwnerKhata,
  canViewOwnerKhata,
  ownerKhataChargeNotice,
  ownerKhataReservedPhone,
  shouldNotifyOwnerForKhataCharge,
  summarizeOwnerKhata,
} from "./owner-khata-core.ts";

// --- The ledger, modelled exactly as the routes behave ----------------
// A charge at /pay appends ONE 'due' per owner-khata payment (the pay
// chokepoint's generic is_credit block). A settle appends a 'payment'.
// A void/refund appends one 'payment' per outstanding 'due' of that
// order (the void route's reversal SELECT). Nothing is ever edited.
interface Entry { kind: "due" | "payment"; amount_paisa: number; order_id?: string }
function charge(entries: Entry[], orderId: string, amount: number) {
  entries.push({ kind: "due", amount_paisa: amount, order_id: orderId });
}
function settle(entries: Entry[], amount: number) {
  entries.push({ kind: "payment", amount_paisa: amount });
}
const reversedOrders = new Set<string>();
function voidOrder(entries: Entry[], orderId: string) {
  // Mirrors the void route: the NOT EXISTS guard means an order's
  // dues reverse exactly once, however often the call is retried.
  if (reversedOrders.has(orderId)) return;
  reversedOrders.add(orderId);
  for (const e of entries.filter((x) => x.order_id === orderId && x.kind === "due")) {
    entries.push({ kind: "payment", amount_paisa: e.amount_paisa, order_id: orderId });
  }
}
// Day-close expected cash (the session summary's own rule): opening
// float + SUM of payments whose method TYPE is 'cash'. The Owner
// Khata tender's type is 'other' — it can never move this number.
function expectedCash(floatPaisa: number, payments: { type: string; amount_paisa: number }[]) {
  return floatPaisa + payments
    .filter((p) => p.type === "cash")
    .reduce((a, p) => a + p.amount_paisa, 0);
}

test("tender identity: exact names the record and reports show", () => {
  assert.equal(OWNER_KHATA_TENDER_NAME, "Owner Credit");
  assert.equal(OWNER_KHATA_CUSTOMER_NAME, "Owner (Personal Credit)");
  assert.deepEqual([...OWNER_KHATA_ROLES], ["owner", "cashier"]);
});

test("permission matrix: owner + cashier may charge; everyone else is refused", () => {
  assert.equal(canUseOwnerKhata("owner"), true);
  assert.equal(canUseOwnerKhata("cashier"), true);
  // The owner's rule named exactly two roles. A waiter or kitchen hand
  // reaching for the owner's khata is the abuse this matrix exists to
  // stop — refused, like rider and even supervisor.
  for (const role of ["waiter", "kitchen", "rider", "supervisor"]) {
    assert.equal(canUseOwnerKhata(role), false, role);
  }
  for (const bad of [null, undefined, "", "customer", "CASHIER ", "Owner"]) {
    assert.equal(canUseOwnerKhata(bad), false, String(bad));
  }
  // The record surfaces: owner + supervisor.
  assert.equal(canViewOwnerKhata("owner"), true);
  assert.equal(canViewOwnerKhata("supervisor"), true);
  assert.equal(canViewOwnerKhata("cashier"), false);
});

test("anti-abuse: only a cashier's charge alerts the owner — with his name in it", () => {
  assert.equal(shouldNotifyOwnerForKhataCharge("cashier"), true);
  assert.equal(shouldNotifyOwnerForKhataCharge("owner"), false);
  assert.equal(shouldNotifyOwnerForKhataCharge("supervisor"), false);
  assert.equal(shouldNotifyOwnerForKhataCharge(null), false);

  const notice = ownerKhataChargeNotice("Rs 2,500", "Ahmed Cashier", 1042);
  assert.match(notice.title, /Owner Credit/);
  assert.match(notice.body, /Ahmed Cashier/);
  assert.match(notice.body, /Rs 2,500/);
  assert.match(notice.body, /#1042/);
});

test("owner rings his own bill: paid sale, exact khata balance, drawer untouched", () => {
  const entries: Entry[] = [];
  // The owner treats a friend: Rs 2,500 bill, paid with Owner Khata.
  const payment = {
    method_name_snapshot: OWNER_KHATA_TENDER_NAME,
    method_type_snapshot: "other", // the tender row's type — never cash
    is_credit: true,
    amount_paisa: 250_000,
    tendered_paisa: 250_000,
    change_paisa: 0,
    created_by: "owner-user",
  };
  charge(entries, "order-1", payment.amount_paisa);
  const totals = summarizeOwnerKhata(entries);
  assert.equal(totals.charged_paisa, 250_000);
  assert.equal(totals.settled_paisa, 0);
  assert.equal(totals.outstanding_paisa, 250_000, "the full bill stands on the owner's khata");

  // Same session also took a Rs 900 cash sale. Expected cash moves
  // ONLY by the cash sale — the khata bill is a sale, but no cash
  // entered the drawer for it.
  const float = 500_00;
  const withKhata = expectedCash(float, [
    { type: "cash", amount_paisa: 90_000 },
    { type: payment.method_type_snapshot, amount_paisa: payment.amount_paisa },
  ]);
  const withoutKhata = expectedCash(float, [{ type: "cash", amount_paisa: 90_000 }]);
  assert.equal(withKhata, withoutKhata);
  assert.equal(withKhata, 140_000); // Rs 500 float + Rs 900 cash sale
});

test("settle reduces the outstanding exactly — and never edits a bill", () => {
  const entries: Entry[] = [];
  charge(entries, "order-1", 250_000);
  charge(entries, "order-2", 130_000);
  assert.equal(summarizeOwnerKhata(entries).outstanding_paisa, 380_000);

  settle(entries, 200_000);
  const after = summarizeOwnerKhata(entries);
  assert.equal(after.outstanding_paisa, 180_000);
  assert.equal(after.charged_paisa, 380_000, "old bills untouched — settle only appends");
  assert.equal(after.settled_paisa, 200_000);

  settle(entries, 180_000);
  assert.equal(summarizeOwnerKhata(entries).outstanding_paisa, 0);
});

test("void/refund of a khata bill appends reversals — the due is gone", () => {
  const entries: Entry[] = [];
  charge(entries, "order-1", 250_000);
  charge(entries, "order-2", 130_000);
  voidOrder(entries, "order-1");
  const totals = summarizeOwnerKhata(entries);
  assert.equal(totals.outstanding_paisa, 130_000, "only the surviving bill is owed");
  assert.equal(totals.charged_paisa, 380_000, "history is never rewritten");
  // A retried void reverses nothing more (the route's NOT EXISTS
  // guard): the balance stays exactly the surviving bill.
  const before = entries.length;
  voidOrder(entries, "order-1");
  assert.equal(entries.length, before, "no second reversal is appended");
  assert.equal(summarizeOwnerKhata(entries).outstanding_paisa, 130_000);
});

test("balance math coerces pg string sums and ignores nothing", () => {
  const totals = summarizeOwnerKhata([
    { kind: "due", amount_paisa: "125050" },
    { kind: "due", amount_paisa: 100 },
    { kind: "payment", amount_paisa: "25000" },
  ]);
  assert.deepEqual(totals, {
    charged_paisa: 125_150,
    settled_paisa: 25_000,
    outstanding_paisa: 100_150,
  });
  assert.deepEqual(summarizeOwnerKhata([]), {
    charged_paisa: 0,
    settled_paisa: 0,
    outstanding_paisa: 0,
  });
});

test("reserved phone anchor: deterministic, per-tenant, normalized-form", () => {
  const a = ownerKhataReservedPhone("8119e0c7-7367-424a-91c4-0a908af396d0");
  const b = ownerKhataReservedPhone("8119e0c7-7367-424a-91c4-0a908af396d0");
  const c = ownerKhataReservedPhone("2f4b1a90-1111-4222-8333-444455556666");
  assert.equal(a, b, "same tenant → same anchor (find-or-create stays stable)");
  assert.notEqual(a, c, "different tenants → different anchors");
  assert.match(a, /^92000\d{7}$/, "92000… range — never a real subscriber number");
  assert.equal(a.length, 12);
});
