// Unit tests for the waiter-round replay guard (re-audit v2 Pass 2,
// observation O2): an exact re-send of the latest round must answer
// with the existing round — one round, lines and total unchanged —
// while a genuinely different round still appends normally.
// Run: node --test lib/waiter-rounds.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ROUND_REPLAY_WINDOW_SECONDS,
  canonicalRoundLines,
  canonicalStoredRoundLines,
  findRoundReplay,
  roundLinesEqual,
} from "./waiter-logic.ts";

const ORDER = "11111111-1111-4111-8111-111111111111";
const KARAHI = "22222222-2222-4222-8222-222222222222";
const TIKKA = "33333333-3333-4333-8333-333333333333";
const VARIANT_FULL = "44444444-4444-4444-8444-444444444444";
const VARIANT_HALF = "55555555-5555-4555-8555-555555555555";
const ADDON_RAITA = "66666666-6666-4666-8666-666666666666";

// The Pass 2 repro, in miniature: round 2 was one Karahi (Full).
function karahiFull(qty = 1) {
  return {
    itemId: KARAHI,
    variantId: VARIANT_FULL,
    qty,
    addons: [{ id: ADDON_RAITA, qty: 1 }],
  };
}

function storedKarahiFull(createdAt: Date, round = 2) {
  return {
    item_id: KARAHI,
    variant_id: VARIANT_FULL,
    qty: 1,
    addons: [{ id: ADDON_RAITA, name: "Raita", price_paisa: 5000, qty: 1 }],
    kot_round: round,
    round_created_at: createdAt,
  };
}

test("replay: the same lines in a different order are the same round", () => {
  const a = canonicalRoundLines([
    karahiFull(),
    { itemId: TIKKA, variantId: null, qty: 2, addons: [] },
  ]);
  const b = canonicalRoundLines([
    { itemId: TIKKA, variantId: null, qty: 2, addons: [] },
    karahiFull(),
  ]);
  assert.equal(roundLinesEqual(a, b), true);
});

test("replay: stored rows canonicalise to the same form as the client lines", () => {
  const stored = canonicalStoredRoundLines([storedKarahiFull(new Date())]);
  const incoming = canonicalRoundLines([karahiFull()]);
  assert.equal(roundLinesEqual(incoming, stored), true);
});

test("new round: a different item is not a replay", () => {
  const stored = canonicalStoredRoundLines([storedKarahiFull(new Date())]);
  const incoming = canonicalRoundLines([
    { itemId: TIKKA, variantId: null, qty: 1, addons: [] },
  ]);
  assert.equal(roundLinesEqual(incoming, stored), false);
});

test("new round: the same item with a different qty is not a replay", () => {
  const stored = canonicalStoredRoundLines([storedKarahiFull(new Date())]);
  const incoming = canonicalRoundLines([karahiFull(2)]);
  assert.equal(roundLinesEqual(incoming, stored), false);
});

test("new round: the same item with a different variant is not a replay", () => {
  const stored = canonicalStoredRoundLines([storedKarahiFull(new Date())]);
  const incoming = canonicalRoundLines([
    { itemId: KARAHI, variantId: VARIANT_HALF, qty: 1, addons: [{ id: ADDON_RAITA, qty: 1 }] },
  ]);
  assert.equal(roundLinesEqual(incoming, stored), false);
});

test("replay: addon order does not matter, addon qty does", () => {
  const a = canonicalRoundLines([
    {
      itemId: KARAHI,
      variantId: null,
      qty: 1,
      addons: [
        { id: ADDON_RAITA, qty: 1 },
        { id: TIKKA, qty: 2 },
      ],
    },
  ]);
  const swapped = canonicalRoundLines([
    {
      itemId: KARAHI,
      variantId: null,
      qty: 1,
      addons: [
        { id: TIKKA, qty: 2 },
        { id: ADDON_RAITA, qty: 1 },
      ],
    },
  ]);
  const changedQty = canonicalRoundLines([
    {
      itemId: KARAHI,
      variantId: null,
      qty: 1,
      addons: [
        { id: ADDON_RAITA, qty: 2 },
        { id: TIKKA, qty: 2 },
      ],
    },
  ]);
  assert.equal(roundLinesEqual(a, swapped), true);
  assert.equal(roundLinesEqual(a, changedQty), false);
});

test("replay: a deal line (no item_id) is never comparable, so never deduped", () => {
  const stored = canonicalStoredRoundLines([
    {
      item_id: null,
      deal_id: "77777777-7777-4777-8777-777777777777",
      variant_id: null,
      qty: 1,
      addons: [],
      kot_round: 2,
      round_created_at: new Date(),
    },
  ]);
  assert.equal(stored, null);
  assert.equal(roundLinesEqual(canonicalRoundLines([karahiFull()]), stored), false);
});

test("replay: malformed lines canonicalise to null and never dedupe", () => {
  assert.equal(canonicalRoundLines([]), null);
  assert.equal(canonicalRoundLines("nope"), null);
  assert.equal(canonicalRoundLines([{ variantId: null, qty: 1 }]), null);
  assert.equal(canonicalRoundLines([{ itemId: KARAHI, qty: 0 }]), null);
});

// --- findRoundReplay against a stub client (no DB) -------------------------

interface StubQuery {
  text: string;
  params?: unknown[];
}

function stubClient(lineRows: Record<string, unknown>[]) {
  const queries: StubQuery[] = [];
  const ticketRows = [
    {
      id: "88888888-8888-4888-8888-888888888888",
      station_id: "99999999-9999-4999-8999-999999999999",
      kot_round: 2,
      station_name: "Main Kitchen",
    },
  ];
  return {
    queries,
    async query(text: string, params?: unknown[]) {
      queries.push({ text, params });
      if (text.includes("FROM kot_tickets")) return { rows: ticketRows };
      return { rows: lineRows };
    },
  };
}

test("findRoundReplay: a fresh exact re-send returns the existing round + tickets", async () => {
  const now = new Date();
  const client = stubClient([storedKarahiFull(new Date(now.getTime() - 5000))]);
  const replay = await findRoundReplay(client, ORDER, [karahiFull()], now);
  assert.ok(replay);
  assert.equal(replay.round, 2);
  assert.equal(replay.tickets.length, 1);
  assert.equal(replay.tickets[0].station_name, "Main Kitchen");
  // The lines lookup ran against this order; the tickets lookup
  // ran for the matched round — and nothing else (no insert).
  assert.equal(client.queries.length, 2);
  assert.deepEqual(client.queries[0].params, [ORDER]);
  assert.deepEqual(client.queries[1].params, [ORDER, 2]);
});

test("findRoundReplay: different lines are not a replay — no tickets lookup", async () => {
  const now = new Date();
  const client = stubClient([storedKarahiFull(new Date(now.getTime() - 5000))]);
  const replay = await findRoundReplay(
    client,
    ORDER,
    [{ itemId: TIKKA, variantId: null, qty: 1, addons: [] }],
    now,
  );
  assert.equal(replay, null);
  assert.equal(client.queries.length, 1);
});

test("findRoundReplay: the same dishes after the window are a new round, not a replay", async () => {
  assert.equal(ROUND_REPLAY_WINDOW_SECONDS, 60);
  const now = new Date();
  const old = new Date(now.getTime() - (ROUND_REPLAY_WINDOW_SECONDS + 60) * 1000);
  const client = stubClient([storedKarahiFull(old)]);
  const replay = await findRoundReplay(client, ORDER, [karahiFull()], now);
  assert.equal(replay, null);
  assert.equal(client.queries.length, 1);
});

test("findRoundReplay: a round created just inside the window still replays", async () => {
  const now = new Date();
  const fresh = new Date(now.getTime() - (ROUND_REPLAY_WINDOW_SECONDS - 1) * 1000);
  const client = stubClient([storedKarahiFull(fresh)]);
  const replay = await findRoundReplay(client, ORDER, [karahiFull()], now);
  assert.ok(replay);
  assert.equal(replay.round, 2);
});

test("findRoundReplay: no live lines means no replay", async () => {
  const client = stubClient([]);
  const replay = await findRoundReplay(client, ORDER, [karahiFull()], new Date());
  assert.equal(replay, null);
  assert.equal(client.queries.length, 1);
});

test("findRoundReplay: malformed lines never touch the database", async () => {
  const client = stubClient([storedKarahiFull(new Date())]);
  const replay = await findRoundReplay(client, ORDER, "nope", new Date());
  assert.equal(replay, null);
  assert.equal(client.queries.length, 0);
});
