import test from "node:test";
import assert from "node:assert/strict";
import {
  SectionDemandMemoryStorage,
  SectionDemandOutbox,
  clearCountDraft,
  isSendableDemandOp,
  newSectionClientRef,
  parseDemandsSnapshot,
  parseRiderSnapshot,
  parseSectionSnapshot,
  readCountDraft,
  writeCountDraft,
  type SectionDemandOp,
  type SectionDemandSendResult,
} from "./section-offline.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test("newSectionClientRef mints a v4 UUID", () => {
  assert.match(newSectionClientRef(), UUID_RE);
  assert.notEqual(newSectionClientRef(), newSectionClientRef());
});

test("parseSectionSnapshot accepts a v1 payload and rejects garbage", () => {
  const good = parseSectionSnapshot({
    version: 1,
    savedAt: 123,
    data: { all_ingredients: [], demands: [], templates: [] },
    counts: [],
  });
  assert.ok(good);
  assert.equal(good?.savedAt, 123);
  assert.equal(parseSectionSnapshot(null), null);
  assert.equal(parseSectionSnapshot({ version: 2, savedAt: 1 }), null);
  assert.equal(
    parseSectionSnapshot({ version: 1, savedAt: 1, data: { demands: "x" } }),
    null,
  );
  assert.equal(
    parseSectionSnapshot({ version: 1, savedAt: 1, counts: {} }),
    null,
  );
  assert.deepEqual(
    parseSectionSnapshot({ version: 1, savedAt: 1, data: null, counts: null }),
    { version: 1, savedAt: 1, data: null, counts: null },
  );
});

test("parseRiderSnapshot accepts a v1 row list and rejects garbage", () => {
  const good = parseRiderSnapshot({
    version: 1,
    savedAt: 7,
    orders: [{ order_id: "o1", assignment_id: "a1" }],
  });
  assert.ok(good);
  assert.equal(good?.savedAt, 7);
  assert.equal(parseRiderSnapshot(null), null);
  assert.equal(parseRiderSnapshot({ version: 1, savedAt: 1, orders: "x" }), null);
  assert.equal(
    parseRiderSnapshot({ version: 1, savedAt: 1, orders: [{ assignment_id: "a1" }] }),
    null,
  );
  assert.equal(
    parseRiderSnapshot({ version: 1, savedAt: 1, orders: [] })?.orders.length,
    0,
  );
});

test("parseDemandsSnapshot accepts a v1 book and rejects garbage", () => {
  const good = parseDemandsSnapshot({
    version: 1,
    savedAt: 3,
    demands: [{ id: "d1" }],
    sections: [],
    ingredients: null,
    lowStock: undefined,
    templates: [],
  });
  assert.ok(good);
  assert.equal(good?.savedAt, 3);
  assert.equal(parseDemandsSnapshot(null), null);
  assert.equal(
    parseDemandsSnapshot({ version: 1, savedAt: 1, demands: "x" }),
    null,
  );
  assert.equal(
    parseDemandsSnapshot({ version: 1, savedAt: 1, demands: [], sections: {} }),
    null,
  );
});

function op(over: Partial<SectionDemandOp> = {}): SectionDemandOp {
  return {
    clientRef: newSectionClientRef(),
    lines: [{ ingredientId: "ing-1", qty: 2, urgency: "normal" }],
    note: null,
    createdAt: 1,
    ...over,
  };
}

test("isSendableDemandOp enforces the server line rule", () => {
  assert.equal(isSendableDemandOp(op()), true);
  assert.equal(isSendableDemandOp(op({ lines: [] })), false);
  assert.equal(
    isSendableDemandOp(op({ lines: [{ ingredientId: "x", qty: 0, urgency: "normal" }] })),
    false,
  );
  assert.equal(
    isSendableDemandOp(op({ lines: [{ ingredientId: "", qty: 1, urgency: "normal" }] })),
    false,
  );
  assert.equal(isSendableDemandOp(op({ clientRef: "" })), false);
});

test("outbox drain: created and duplicate leave, in order", async () => {
  const box = new SectionDemandOutbox(new SectionDemandMemoryStorage());
  const a = await box.enqueue(op());
  const b = await box.enqueue(op());
  const seen: string[] = [];
  const summary = await box.drain(async (o) => {
    seen.push(o.clientRef);
    return { ok: true, duplicate: o.clientRef === b.clientRef };
  });
  assert.deepEqual(seen, [a.clientRef, b.clientRef]);
  assert.equal(summary.created, 1);
  assert.equal(summary.duplicates, 1);
  assert.equal(summary.remaining, 0);
  assert.deepEqual(box.list(), []);
});

test("outbox drain: retryable stops the drain and stays unfailed", async () => {
  const box = new SectionDemandOutbox(new SectionDemandMemoryStorage());
  const a = await box.enqueue(op());
  const b = await box.enqueue(op());
  const summary = await box.drain(async (o) => {
    if (o.clientRef === a.clientRef) {
      return { ok: false, retryable: true, reason: "Failed to fetch" };
    }
    return { ok: true };
  });
  assert.equal(summary.attempted, 1);
  assert.equal(summary.transportError, true);
  assert.equal(summary.remaining, 2);
  assert.equal(box.list()[0].failed, undefined);
  assert.equal(box.list()[1].clientRef, b.clientRef);
});

test("outbox drain: hard rejection is kept visible, drain moves on", async () => {
  const box = new SectionDemandOutbox(new SectionDemandMemoryStorage());
  const a = await box.enqueue(op());
  const b = await box.enqueue(op());
  const summary = await box.drain(async (o) => {
    if (o.clientRef === a.clientRef) {
      return { ok: false, retryable: false, reason: "One of the items is not an active ingredient" };
    }
    return { ok: true };
  });
  assert.equal(summary.failed, 1);
  assert.equal(summary.created, 1);
  assert.equal(summary.remaining, 1);
  assert.equal(box.list()[0].failed, true);
  assert.equal(
    box.list()[0].reason,
    "One of the items is not an active ingredient",
  );
  await box.retryFailed();
  assert.equal(box.list()[0].failed, false);
  await box.discard(a.clientRef);
  assert.deepEqual(box.list(), []);
});

test("outbox drain: a throwing send is retryable and stops the drain", async () => {
  const box = new SectionDemandOutbox(new SectionDemandMemoryStorage());
  await box.enqueue(op());
  const summary = await box.drain(async () => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal(summary.transportError, true);
  assert.equal(summary.remaining, 1);
});

test("outbox drain: only one drain runs at a time", async () => {
  const box = new SectionDemandOutbox(new SectionDemandMemoryStorage());
  await box.enqueue(op());
  let calls = 0;
  const send = async (): Promise<SectionDemandSendResult> => {
    calls += 1;
    return { ok: true };
  };
  const [s1, s2] = await Promise.all([box.drain(send), box.drain(send)]);
  assert.equal(calls, 1);
  assert.equal(s1.created, 1);
  assert.equal(s2.created, 1);
});

test("count draft round-trips and clears", () => {
  // Node has no localStorage: the helpers must not throw, and a
  // missing draft reads null.
  assert.equal(readCountDraft("c1"), null);
  writeCountDraft("c1", { inputs: { a: "2" }, modes: { a: "kg" } });
  assert.equal(readCountDraft("c1"), null);
  clearCountDraft("c1");
});
