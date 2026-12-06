// Unit tests for the waiter offline machinery (owner order,
// Oct 25 2026 — "offline b chlna chahye waiter k pas b").
// Run: node --test lib/waiter-offline.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeBill } from "@asantech/billing";
import {
  buildWaiterOrderOp,
  buildWaiterRoundOp,
  cacheWaiterCustomers,
  hasCachedFloorsForBranch,
  localOrderRowFromOp,
  localWaiterSlipDoc,
  parseWaiterOp,
  patchWaiterSnapshot,
  readWaiterSnapshot,
  searchWaiterCustomerCache,
  waiterOpServerLines,
  waiterOpTotals,
  waiterRoundsBillInput,
  WaiterMemoryStorage,
  WaiterOutbox,
  newWaiterClientRef,
  type WaiterOpLine,
} from "./waiter-offline.ts";
import { OFFLINE_ORDER_LABEL } from "./offline-slip.ts";

const BRANCH = "11111111-1111-4111-8111-111111111111";
const TABLE = "22222222-2222-4222-8222-222222222222";
const ITEM_A = "33333333-3333-4333-8333-333333333333";
const ITEM_B = "44444444-4444-4444-8444-444444444444";
const ADDON = "55555555-5555-4555-8555-555555555555";

const BILLING = {
  serviceCharges: [
    { name: "Service", chargeType: "percent" as const, valuePercent: "8", valuePaisa: 0 },
  ],
  rounding: "none" as const,
};

function line(over: Partial<WaiterOpLine> = {}): WaiterOpLine {
  return {
    itemId: ITEM_A,
    variantId: null,
    name: "Chicken Karahi",
    variantName: null,
    basePricePaisa: 100000,
    variantDeltaPaisa: 0,
    addons: [],
    qty: 1,
    taxRatePercent: "0",
    taxInclusive: false,
    ...over,
  };
}

test("parse: a well-formed order op parses; malformed ops fail hard", () => {
  const op = buildWaiterOrderOp({
    clientRef: newWaiterClientRef(),
    branchId: BRANCH,
    tableId: TABLE,
    tableName: "GH1",
    rounds: [[line()]],
    customerId: null,
    customerName: null,
    customerPhone: null,
    reservationId: null,
    billing: BILLING,
  });
  const parsed = parseWaiterOp(op);
  assert.ok(!("error" in parsed), "valid op must parse");
  assert.equal(parsed.op.kind, "waiter_order");
  assert.equal(parsed.op.totalPaisa, 108000);

  assert.equal(
    (parseWaiterOp({ ...op, clientRef: "not-a-uuid" }) as { code: string }).code,
    "BAD_OP",
  );
  assert.equal(
    (parseWaiterOp({ ...op, branchId: "nope" }) as { error: string }).error,
    "branchId is required",
  );
  assert.equal(
    (parseWaiterOp({ ...op, rounds: [[line({ qty: 0 })]] }) as { error: string }).error,
    "Round 1 line 1: qty must be an integer between 1 and 999",
  );
  // A round op parses too, with its own idempotency key.
  const round = buildWaiterRoundOp({
    clientRef: newWaiterClientRef(),
    orderId: "66666666-6666-4666-8666-666666666666",
    orderNumber: 42,
    branchId: BRANCH,
    tableId: TABLE,
    tableName: "GH1",
    lines: [line()],
    billing: BILLING,
  });
  const parsedRound = parseWaiterOp(round);
  assert.ok(!("error" in parsedRound));
  assert.equal(parsedRound.op.kind, "waiter_round");
});

test("server lines strip every price snapshot (ids + qty only)", () => {
  const stripped = waiterOpServerLines([
    line({
      variantName: "Full",
      variantDeltaPaisa: 60000,
      addons: [{ id: ADDON, name: "Raita", pricePaisa: 5000, qty: 2 }],
    }),
  ]);
  assert.deepEqual(stripped, [
    { itemId: ITEM_A, variantId: null, qty: 1, addons: [{ id: ADDON, qty: 2 }] },
  ]);
  // No price field survives the strip — the server re-prices.
  assert.equal(JSON.stringify(stripped).includes("100000"), false);
  assert.equal(JSON.stringify(stripped).includes("Raita"), false);
});

test("totals tie to the paisa through the same engine (service 8%)", () => {
  const totals = waiterOpTotals([[line(), line({ itemId: ITEM_B, name: "Naan", basePricePaisa: 50000, qty: 2 })]], BILLING);
  assert.equal(totals.subtotalPaisa, 200000);
  assert.equal(totals.serviceTotalPaisa, 16000);
  assert.equal(totals.grandTotalPaisa, 216000);
  // A variant delta prices the line, not the base.
  const full = waiterOpTotals(
    [[line({ variantName: "Full", variantDeltaPaisa: 60000 })]],
    BILLING,
  );
  assert.equal(full.subtotalPaisa, 160000);
  assert.equal(full.grandTotalPaisa, 172800);
});

test("builders: order op totals tie; round op totals are the round only", () => {
  const op = buildWaiterOrderOp({
    clientRef: newWaiterClientRef(),
    branchId: BRANCH,
    tableId: TABLE,
    tableName: "GH1",
    rounds: [[line()], [line({ itemId: ITEM_B, name: "Naan", basePricePaisa: 50000 })]],
    customerId: null,
    customerName: "Test Guest",
    customerPhone: "03001234567",
    reservationId: null,
    billing: BILLING,
  });
  assert.equal(op.rounds.length, 2);
  assert.equal(op.totalPaisa, op.soldTotals.grandTotalPaisa);
  assert.equal(op.totalPaisa, 162000);
  assert.equal(op.customerName, "Test Guest");

  const round = buildWaiterRoundOp({
    clientRef: newWaiterClientRef(),
    orderId: "66666666-6666-4666-8666-666666666666",
    orderNumber: 42,
    branchId: BRANCH,
    tableId: TABLE,
    tableName: "GH1",
    lines: [line()],
    billing: BILLING,
  });
  assert.equal(round.totalPaisa, 108000);
  assert.equal(round.branchId, BRANCH);
});

test("outbox: enqueue/amend/discard, exactly-once drain", async () => {
  const outbox = new WaiterOutbox(new WaiterMemoryStorage());
  const ref = newWaiterClientRef();
  const op = buildWaiterOrderOp({
    clientRef: ref,
    branchId: BRANCH,
    tableId: TABLE,
    tableName: "GH1",
    rounds: [[line()]],
    customerId: null,
    customerName: null,
    customerPhone: null,
    reservationId: null,
    billing: BILLING,
  });
  // enqueueRaw with the same ref twice is one op, not two.
  await outbox.enqueueRaw(op);
  await outbox.enqueueRaw(op);
  assert.equal((await outbox.all()).length, 1);

  // Amend appends the round under the ORIGINAL ref, totals
  // recomputed over all rounds (108000 + 54000 = 162000).
  const amended = await outbox.amendOrder(
    ref,
    [line({ itemId: ITEM_B, name: "Naan", basePricePaisa: 50000 })],
    waiterOpTotals([op.rounds[0], [line({ itemId: ITEM_B, name: "Naan", basePricePaisa: 50000 })]], BILLING),
  );
  assert.ok(amended);
  assert.equal(amended.op.kind, "waiter_order");
  if (amended.op.kind === "waiter_order") {
    assert.equal(amended.op.rounds.length, 2);
    assert.equal(amended.op.totalPaisa, 162000);
  }
  assert.equal(await outbox.amendOrder(newWaiterClientRef(), [line()], waiterOpTotals([[line()]], BILLING)), null);

  // Drain: created leaves the queue; a duplicate leaves it too.
  const summary = await outbox.syncNow(async () => [
    { clientRef: ref, status: "created", orderId: "77777777-7777-4777-8777-777777777777", orderNumber: 7 },
  ]);
  assert.equal(summary.created, 1);
  assert.equal(summary.remaining, 0);
  assert.deepEqual(summary.resolved, [
    { clientRef: ref, orderId: "77777777-7777-4777-8777-777777777777", orderNumber: 7 },
  ]);
  assert.equal((await outbox.all()).length, 0);
});

test("outbox: retryable stays pending, hard rejection fails + is kept, transport failure keeps everything", async () => {
  const outbox = new WaiterOutbox(new WaiterMemoryStorage());
  const mk = (tableName: string) =>
    buildWaiterOrderOp({
      clientRef: newWaiterClientRef(),
      branchId: BRANCH,
      tableId: TABLE,
      tableName,
      rounds: [[line()]],
      customerId: null,
      customerName: null,
      customerPhone: null,
      reservationId: null,
      billing: BILLING,
    });
  const retryable = await outbox.enqueueRaw(mk("GH1"));
  const hard = await outbox.enqueueRaw(mk("GH2"));
  const s1 = await outbox.syncNow(async (ops) =>
    ops.map((o) =>
      o.clientRef === retryable.op.clientRef
        ? { clientRef: o.clientRef, status: "error" as const, code: "NO_OPEN_SESSION", error: "No drawer open", retryable: true }
        : { clientRef: o.clientRef, status: "error" as const, code: "BAD_LINES", error: "Item gone", retryable: false },
    ),
  );
  assert.equal(s1.failed, 1);
  assert.equal(s1.remaining, 2);
  const kept = await outbox.all();
  assert.equal(kept.find((q) => q.op.clientRef === retryable.op.clientRef)?.failed, false);
  assert.equal(kept.find((q) => q.op.clientRef === hard.op.clientRef)?.failed, true);
  assert.equal(
    kept.find((q) => q.op.clientRef === hard.op.clientRef)?.lastError,
    "Item gone",
  );
  // Retry held un-fails, then a transport failure keeps everything.
  await outbox.retryFailed();
  assert.equal((await outbox.all()).every((q) => !q.failed), true);
  const s2 = await outbox.syncNow(async () => {
    throw new Error("offline");
  });
  assert.equal(s2.transportError, true);
  assert.equal(s2.remaining, 2);
  // Discard is the only unacknowledged exit.
  await outbox.discard(retryable.op.clientRef);
  assert.equal((await outbox.all()).length, 1);
});

test("local slip: OFFLINE · QUEUED, priced, (Regular)/(Full) labels, section grouping", () => {
  const round = [
    line({ name: "Chicken Karahi", variantName: "Regular", kitchenSection: "Pakistani" }),
    line({ itemId: ITEM_B, name: "Special Soup", variantName: "Full", variantDeltaPaisa: 60000, kitchenSection: "Chinese" }),
  ];
  const bill = computeBill(waiterRoundsBillInput([round], BILLING));
  const doc = localWaiterSlipDoc(round, bill, {
    clientRef: newWaiterClientRef(),
    round: 1,
    tableName: "GH1",
    waiterName: "Test Waiter",
    soldAt: "2026-10-25T00:00:00.000Z",
    banner: null,
  });
  assert.equal(doc.orderLabel, OFFLINE_ORDER_LABEL);
  assert.equal(doc.orderNumber, 0);
  assert.ok(doc.orderId.startsWith("local:"));
  assert.equal(doc.waiterName, "Test Waiter");
  assert.equal(doc.tickets.length, 1);
  assert.equal(doc.tickets[0].groupByKitchenSection, true);
  assert.equal(doc.tickets[0].items[0].variant, "Regular");
  assert.equal(doc.tickets[0].items[1].variant, "Full");
  assert.equal(doc.tickets[0].items[0].unitPricePaisa, 100000);
  assert.equal(doc.tickets[0].items[1].unitPricePaisa, 160000);
  // The slip's items tie to the bill: 100000 + 160000 + 8% service.
  assert.equal(bill.grandTotalPaisa, 280800);
});

test("local order row: id local:<ref>, number 0, totals + waiter tie", () => {
  const op = buildWaiterOrderOp({
    clientRef: newWaiterClientRef(),
    branchId: BRANCH,
    tableId: TABLE,
    tableName: "GH1",
    rounds: [[line()], [line({ itemId: ITEM_B, name: "Naan", basePricePaisa: 50000 })]],
    customerId: null,
    customerName: null,
    customerPhone: null,
    reservationId: null,
    billing: BILLING,
  });
  const bill = computeBill(waiterRoundsBillInput(op.rounds, BILLING));
  const row = localOrderRowFromOp(op, {
    waiterName: "Test Waiter",
    customer: null,
    bill,
  });
  assert.equal(row.id, `local:${op.clientRef}`);
  assert.equal(row.order_number, 0);
  assert.equal(row.grand_total_paisa, 162000);
  assert.equal(row.waiter_name, "Test Waiter");
  assert.equal(row.items?.length, 2);
  assert.equal(row.items?.[0].kot_round, 1);
  assert.equal(row.items?.[1].kot_round, 2);
  assert.equal(row.items?.[0].line_total_paisa, 100000);
});

test("snapshot: patch merges per branch without wiping the other", () => {
  // Node has no localStorage — stub the browser store in-memory.
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => void store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    length: 0,
  } as Storage;
  const floorsA = [{ id: "f1", name: "Main Hall", tables: [] }];
  const floorsB = [{ id: "f2", name: "Family Hall", tables: [] }];
  patchWaiterSnapshot({
    branches: [],
    categories: [],
    items: [],
    addonGroups: [],
    charges: [],
    taxProfiles: [],
    settings: null,
    floorsByBranch: { [BRANCH]: floorsA },
    historyByBranch: {},
    myName: "Test Waiter",
    myUserId: null,
  });
  patchWaiterSnapshot({
    floorsByBranch: { "99999999-9999-4999-8999-999999999999": floorsB },
  });
  const snap = readWaiterSnapshot();
  assert.ok(snap);
  assert.equal(snap.floorsByBranch[BRANCH][0].name, "Main Hall");
  assert.equal(
    snap.floorsByBranch["99999999-9999-4999-8999-999999999999"][0].name,
    "Family Hall",
  );
  assert.equal(snap.myName, "Test Waiter");
});

test("cached-floors check: branches/menu alone are NOT a cached boot", () => {
  // F1 (Oct 25 2026): the boot patch writes branches + menu BEFORE
  // loadTables runs, so a first-ever tables failure was misread as
  // a cached boot and the Retry button never rendered. Only cached
  // floors for the branch being opened count.
  const base = {
    savedAt: "",
    branches: [{ id: BRANCH, name: "Main", is_active: true }],
    categories: [],
    items: [],
    addonGroups: [],
    charges: [],
    taxProfiles: [],
    settings: null,
    floorsByBranch: {},
    historyByBranch: {},
    myName: null,
    myUserId: null,
  } as never;
  assert.equal(hasCachedFloorsForBranch(null, BRANCH), false);
  assert.equal(hasCachedFloorsForBranch(base, BRANCH), false);
  assert.equal(
    hasCachedFloorsForBranch(
      { ...base, floorsByBranch: { [BRANCH]: [] } },
      BRANCH,
    ),
    false,
  );
  assert.equal(
    hasCachedFloorsForBranch(
      {
        ...base,
        floorsByBranch: {
          "99999999-9999-4999-8999-999999999999": [
            { id: "f2", name: "Family Hall", tables: [] },
          ],
        },
      },
      BRANCH,
    ),
    false,
  );
  assert.equal(
    hasCachedFloorsForBranch(
      {
        ...base,
        floorsByBranch: {
          [BRANCH]: [{ id: "f1", name: "Main Hall", tables: [] }],
        },
      },
      BRANCH,
    ),
    true,
  );
});

test("customer cache: search by name or phone digits", () => {
  cacheWaiterCustomers([
    { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "Ahmed Khan", phone: "03001234567" },
    { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "Bilal Ahmed", phone: "03219876543" },
  ]);
  assert.equal(searchWaiterCustomerCache("ahmed").length, 2);
  assert.equal(searchWaiterCustomerCache("bilal")[0].name, "Bilal Ahmed");
  assert.equal(searchWaiterCustomerCache("0300123")[0].name, "Ahmed Khan");
  assert.equal(searchWaiterCustomerCache("9999").length, 0);
});
