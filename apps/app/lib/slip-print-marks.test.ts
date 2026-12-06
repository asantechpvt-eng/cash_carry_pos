import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPrintMarkEntries,
  decodePendingQueue,
  dropPendingMarks,
  encodePendingQueue,
  enqueuePendingMarks,
  isValidMarkEntry,
  mergePrintKeys,
  parsePrintKey,
  slipPrintKey,
} from "./slip-print-marks.ts";

const ticket = { ticketId: "t-123", round: 2, firedAt: "2026-10-24T10:00:00Z" };
const fallbackTicket = { round: 1, firedAt: "2026-10-24T09:00:00Z" };

test("slipPrintKey: ticket id form carries banner + copy", () => {
  assert.equal(slipPrintKey(ticket, null, 12, "kitchen"), "t-123|kot|kitchen");
  assert.equal(
    slipPrintKey(ticket, { kind: "additional" }, 12, "cashier"),
    "t-123|additional|cashier",
  );
  assert.equal(
    slipPrintKey(ticket, { kind: "cancel" }, 12, "kitchen"),
    "t-123|cancel|kitchen",
  );
});

test("slipPrintKey: fallback form is order/round/fired-at", () => {
  assert.equal(
    slipPrintKey(fallbackTicket, null, 12, "kitchen"),
    "o12r1f2026-10-24T09:00:00Z|kot|kitchen",
  );
});

test("parsePrintKey: round-trips both forms, rejects junk", () => {
  assert.deepEqual(parsePrintKey("t-123|kot|kitchen"), {
    ticketId: "t-123",
    round: null,
    bannerKind: "kot",
    copyKind: "kitchen",
  });
  assert.deepEqual(parsePrintKey("o12r1f2026-10-24T09:00:00Z|updated|cashier"), {
    ticketId: null,
    round: 1,
    bannerKind: "updated",
    copyKind: "cashier",
  });
  assert.equal(parsePrintKey("t-123|bogus|kitchen"), null);
  assert.equal(parsePrintKey("t-123|kot|both"), null);
  assert.equal(parsePrintKey("t-123|kot"), null);
  assert.equal(parsePrintKey(""), null);
  assert.equal(parsePrintKey(42), null);
  assert.equal(parsePrintKey(null), null);
});

test("buildPrintMarkEntries: every ticket x copy, banner carried", () => {
  const doc = {
    tickets: [ticket, { ticketId: "t-124", round: 2, firedAt: "2026-10-24T10:00:00Z" }],
    banner: { kind: "additional" as const },
    orderNumber: 12,
  };
  const entries = buildPrintMarkEntries(doc, "both");
  assert.equal(entries.length, 4);
  assert.deepEqual(
    entries.map((e) => e.key),
    [
      "t-123|additional|kitchen",
      "t-123|additional|cashier",
      "t-124|additional|kitchen",
      "t-124|additional|cashier",
    ],
  );
  assert.ok(entries.every((e) => e.bannerKind === "additional" && e.round === 2));
  assert.equal(entries[0].ticketId, "t-123");
});

test("buildPrintMarkEntries: onlyTicketIdx limits to one ticket", () => {
  const doc = {
    tickets: [ticket, { ticketId: "t-124", round: 2, firedAt: "2026-10-24T10:00:00Z" }],
    banner: null,
    orderNumber: 12,
  };
  const entries = buildPrintMarkEntries(doc, ["kitchen"], 1);
  assert.deepEqual(
    entries.map((e) => e.key),
    ["t-124|kot|kitchen"],
  );
  assert.deepEqual(buildPrintMarkEntries(doc, ["kitchen"], 9), []);
});

test("buildPrintMarkEntries: kitchen-only vs cashier-only stay apart", () => {
  const doc = { tickets: [ticket], banner: null, orderNumber: 12 };
  const kitchen = buildPrintMarkEntries(doc, ["kitchen"]);
  const cashier = buildPrintMarkEntries(doc, ["cashier"]);
  assert.notEqual(kitchen[0].key, cashier[0].key);
  assert.equal(kitchen[0].copyKind, "kitchen");
  assert.equal(cashier[0].copyKind, "cashier");
});

test("isValidMarkEntry: key is the authority", () => {
  assert.equal(
    isValidMarkEntry({
      key: "t-123|kot|kitchen",
      ticketId: "t-123",
      round: null,
      bannerKind: "kot",
      copyKind: "kitchen",
    }),
    true,
  );
  // Columns may be omitted — the key alone validates.
  assert.equal(isValidMarkEntry({ key: "t-123|kot|kitchen" }), true);
  // A column disagreeing with the key is refused.
  assert.equal(
    isValidMarkEntry({ key: "t-123|kot|kitchen", copyKind: "cashier" }),
    false,
  );
  assert.equal(
    isValidMarkEntry({ key: "t-123|kot|kitchen", bannerKind: "updated" }),
    false,
  );
  // The real client shape: a ticket-id key WITH its round — the key
  // carries no round, so the column must not be refused for
  // disagreeing with null (reprint drive, Oct 24, 2026: the old
  // check 400'd every real till mark).
  assert.equal(
    isValidMarkEntry({
      key: "t-123|kot|kitchen",
      ticketId: "t-123",
      round: 2,
      bannerKind: "kot",
      copyKind: "kitchen",
    }),
    true,
  );
  // A fallback key DOES speak a round — a disagreeing column is refused.
  assert.equal(
    isValidMarkEntry({
      key: "o12r1f2026-10-24T09:00:00Z|kot|kitchen",
      round: 2,
    }),
    false,
  );
  // …and a fallback key carries no ticket id.
  assert.equal(
    isValidMarkEntry({
      key: "o12r1f2026-10-24T09:00:00Z|kot|kitchen",
      ticketId: "t-123",
    }),
    false,
  );
  assert.equal(isValidMarkEntry({ key: "junk" }), false);
  assert.equal(isValidMarkEntry(null), false);
  assert.equal(isValidMarkEntry("t-123|kot|kitchen"), false);
});

test("mergePrintKeys: union, order-stable, never duplicates", () => {
  assert.deepEqual(mergePrintKeys(["a", "b"], ["b", "c"]), ["a", "b", "c"]);
  assert.deepEqual(mergePrintKeys([], ["a", "a"]), ["a"]);
  assert.deepEqual(mergePrintKeys(["a"], []), ["a"]);
});

test("pending queue: encode/decode round-trip, corrupt reads as empty", () => {
  const entries = [
    { orderRef: "local:abc", keys: ["k1", "k2"], queuedAt: "2026-10-24T10:00:00Z" },
  ];
  assert.deepEqual(decodePendingQueue(encodePendingQueue(entries)), entries);
  assert.deepEqual(decodePendingQueue(null), []);
  assert.deepEqual(decodePendingQueue("not json"), []);
  assert.deepEqual(decodePendingQueue(JSON.stringify({ nope: true })), []);
  assert.deepEqual(
    decodePendingQueue(JSON.stringify([{ orderRef: "x", keys: "nope" }])),
    [],
  );
  // A duplicate key inside one entry dedupes on decode.
  assert.deepEqual(
    decodePendingQueue(
      JSON.stringify([{ orderRef: "x", keys: ["k1", "k1"], queuedAt: "t" }]),
    ),
    [{ orderRef: "x", keys: ["k1"], queuedAt: "t" }],
  );
});

test("pending queue: enqueue merges per order, drop removes one order", () => {
  let q = enqueuePendingMarks([], "local:abc", ["k1"]);
  q = enqueuePendingMarks(q, "local:abc", ["k1", "k2"]);
  q = enqueuePendingMarks(q, "order-1", ["k3"]);
  assert.equal(q.length, 2);
  assert.deepEqual(q[0].keys, ["k1", "k2"]);
  q = dropPendingMarks(q, "local:abc");
  assert.deepEqual(
    q.map((e) => e.orderRef),
    ["order-1"],
  );
});
