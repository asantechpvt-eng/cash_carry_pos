// Tests for lib/retail-offline.ts (Wave 3 j1) — queue semantics,
// reconcile verdicts and the Needs Attention behaviour.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RetailMemoryStorage,
  RetailOutbox,
  classifyRetailSyncResponse,
  newRetailClientRef,
  stampRetailOfflineOp,
  type RetailOfflineSaleOp,
  type RetailSyncVerdict,
} from "./retail-offline.ts";

function op(ref: string, total = 10000): RetailOfflineSaleOp {
  return {
    clientRef: ref,
    kind: "retail_offline_sale",
    queuedAt: "2026-10-19T05:00:00.000Z",
    soldAt: "2026-10-19T05:00:00.000Z",
    body: { clientRef: ref, items: [], payment: { method: "cash" } },
    preview: {
      totalPaisa: total,
      discountPaisa: 0,
      paymentMethod: "cash",
      givenPaisa: total,
      changePaisa: 0,
      customerName: null,
      counterNo: 1,
      lines: [{ name: "Rice", unitName: null, qty: 1, unitPricePaisa: total, lineTotalPaisa: total }],
    },
  };
}

test("client refs are UUIDs and unique", () => {
  const a = newRetailClientRef();
  const b = newRetailClientRef();
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.notEqual(a, b);
});

test("response classification: created / duplicate / rejected / unreachable", () => {
  assert.deepEqual(classifyRetailSyncResponse(201, { sale: { id: "s1" } }), { kind: "created", saleId: "s1" });
  assert.deepEqual(classifyRetailSyncResponse(200, { duplicate: true, sale: { id: "s1" } }), { kind: "duplicate", saleId: "s1" });
  assert.deepEqual(classifyRetailSyncResponse(400, { error: "Insufficient stock" }), { kind: "rejected", error: "Insufficient stock" });
  assert.deepEqual(classifyRetailSyncResponse(409, { error: "Credit limit exceeded" }), { kind: "rejected", error: "Credit limit exceeded" });
  assert.equal(classifyRetailSyncResponse(500, { error: "boom" }).kind, "unreachable");
  assert.equal(classifyRetailSyncResponse(null, null).kind, "unreachable");
});

test("enqueue dedupes by client_ref and counts include totals", async () => {
  const outbox = new RetailOutbox(new RetailMemoryStorage());
  await outbox.enqueue(op("r1", 5000));
  await outbox.enqueue(op("r1", 5000));
  await outbox.enqueue(op("r2", 7000));
  assert.deepEqual(await outbox.counts(), { pending: 2, failed: 0, total: 2, totalPaisa: 12000 });
});

test("drain: confirmed and duplicate leave the queue and land in the confirmed list", async () => {
  const outbox = new RetailOutbox(new RetailMemoryStorage());
  await outbox.enqueue(op("r1"));
  await outbox.enqueue(op("r2"));
  const verdicts: Record<string, RetailSyncVerdict> = {
    r1: { kind: "created", saleId: "s1" },
    r2: { kind: "duplicate", saleId: "s2" },
  };
  const summary = await outbox.syncNow(async (o) => verdicts[o.clientRef]);
  assert.deepEqual(
    { confirmed: summary.confirmed, duplicates: summary.duplicates, remaining: summary.remaining },
    { confirmed: 1, duplicates: 1, remaining: 0 },
  );
  const confirmed = await outbox.confirmedList();
  assert.equal(confirmed.length, 2);
  assert.equal(confirmed[0].clientRef, "r2"); // newest first
  assert.equal(confirmed[0].duplicate, true);
});

test("drain: a hard rejection goes to Needs Attention and the drain continues in order", async () => {
  const outbox = new RetailOutbox(new RetailMemoryStorage());
  await outbox.enqueue(op("r1"));
  await outbox.enqueue(op("r2"));
  const order: string[] = [];
  const summary = await outbox.syncNow(async (o) => {
    order.push(o.clientRef);
    return o.clientRef === "r1"
      ? { kind: "rejected", error: "Insufficient stock for \"Rice\"" }
      : { kind: "created", saleId: "s2" };
  });
  assert.deepEqual(order, ["r1", "r2"]);
  assert.equal(summary.failed, 1);
  const attention = await outbox.needsAttention();
  assert.equal(attention.length, 1);
  assert.equal(attention[0].lastError, "Insufficient stock for \"Rice\"");
  // Failed ops are excluded from automatic drains…
  const again = await outbox.syncNow(async () => ({ kind: "created", saleId: "x" }));
  assert.equal(again.attempted, 0);
  // …until a human retries, or discards explicitly.
  await outbox.retryFailed("r1");
  const retried = await outbox.syncNow(async () => ({ kind: "created", saleId: "s1" }));
  assert.equal(retried.confirmed, 1);
  assert.equal((await outbox.all()).length, 0);
});

test("drain: unreachable stops the drain, order is preserved, nothing is decided", async () => {
  const outbox = new RetailOutbox(new RetailMemoryStorage());
  await outbox.enqueue(op("r1"));
  await outbox.enqueue(op("r2"));
  const seen: string[] = [];
  const summary = await outbox.syncNow(async (o) => {
    seen.push(o.clientRef);
    return { kind: "unreachable" };
  });
  assert.equal(summary.transportError, true);
  assert.deepEqual(seen, ["r1"]); // r2 was never attempted
  assert.deepEqual((await outbox.all()).map((q) => q.op.clientRef), ["r1", "r2"]);
});

test("discard is the only non-acknowledged exit, and it is explicit", async () => {
  const outbox = new RetailOutbox(new RetailMemoryStorage());
  await outbox.enqueue(op("r1"));
  await outbox.syncNow(async () => ({ kind: "rejected", error: "No credit line" }));
  await outbox.discard("r1");
  assert.equal((await outbox.all()).length, 0);
});

// C7 guard (mix audit Dec 17): a queued bill stamps the cashier
// who punched it, their till and the sale date onto the body,
// so a drain under another login still posts to the original
// till — never the drainer's.
test("C7 queued bill stamps cashier, counter and sale date", async () => {
  const stamped = stampRetailOfflineOp({
    ...op("ref-c7", 80500),
    cashierUserId: "counter-1-user",
    counterNo: 1,
    saleDate: "2026-12-16",
    body: {
      clientRef: "ref-c7",
      counterNo: 1,
      saleDate: "2026-12-16",
      items: [],
      payment: { method: "cash", givenPaisa: 80500 },
    },
  });
  assert.equal(stamped.body.queuedCashierUserId, "counter-1-user");
  assert.equal(stamped.body.queuedCounterNo, 1);
  assert.equal(stamped.body.queuedSaleDate, "2026-12-16");
  assert.equal(stamped.cashierUserId, "counter-1-user");

  // Enqueue stamps too, and the stamp survives a drain attempt
  // under whoever is signed in (transport sees the same body).
  const outbox = new RetailOutbox(new RetailMemoryStorage());
  await outbox.enqueue({
    ...op("ref-c7-b", 10000),
    cashierUserId: "counter-2-user",
    counterNo: 2,
    saleDate: "2026-12-16",
  });
  const seen: Record<string, unknown>[] = [];
  const summary = await outbox.syncNow(async (queuedOp) => {
    seen.push(queuedOp.body);
    return { kind: "created", saleId: "sale-1" } satisfies RetailSyncVerdict;
  });
  assert.equal(summary.confirmed, 1);
  assert.equal(seen[0].queuedCashierUserId, "counter-2-user");
  assert.equal(seen[0].queuedCounterNo, 2);
  assert.equal(seen[0].queuedSaleDate, "2026-12-16");
});
