// Unit tests for the on-device session snapshot (offline flow fix,
// Oct 2026). Run: node --test lib/local-session.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MemorySessionStorage,
  OUTBOX_KEY,
  TILL_SESSION_KEY_PREFIX,
  WAITER_OUTBOX_KEY,
  hasLocalTillStake,
  readLocalSession,
} from "./local-session.ts";
import { BOOT_IDENTITY_KEY, saveBootIdentity } from "./boot-identity.ts";
import { PIN_VERIFIERS_KEY } from "./local-pin.ts";

const IDENTITY = {
  tenant: { id: "t1", name: "KKR", slug: "kkr" },
  user: { id: "u1", full_name: "Owner One", email: "o@x.pk" },
  role: "owner",
  features: null,
  pinVerified: true,
  subscription: null,
  businessType: "desi_restaurant",
};

test("empty device: no identity, no stake", () => {
  const s = new MemorySessionStorage();
  const snap = readLocalSession(s);
  assert.equal(snap.identity, null);
  assert.equal(snap.hasOpenTillSession, false);
  assert.equal(snap.queuedCount, 0);
  assert.equal(snap.queuedTotalPaisa, 0);
  assert.equal(snap.hasStake, false);
  assert.equal(hasLocalTillStake(s), false);
});

test("identity alone is not a stake (nothing to strand)", () => {
  const s = new MemorySessionStorage();
  saveBootIdentity(s, IDENTITY);
  const snap = readLocalSession(s);
  assert.equal(snap.identity?.user?.full_name, "Owner One");
  assert.equal(snap.hasStake, false);
});

test("open till session mirror = stake; closed mirror = none", () => {
  const s = new MemorySessionStorage();
  s.set(`${TILL_SESSION_KEY_PREFIX}b1`, JSON.stringify({ id: "s1", status: "open" }));
  assert.equal(readLocalSession(s).hasOpenTillSession, true);
  assert.equal(hasLocalTillStake(s), true);
  s.set(`${TILL_SESSION_KEY_PREFIX}b1`, JSON.stringify({ id: "s1", status: "closed" }));
  assert.equal(readLocalSession(s).hasOpenTillSession, false);
  assert.equal(hasLocalTillStake(s), false);
});

test("outbox: queued ops counted with totals; failed counted apart", () => {
  const s = new MemorySessionStorage();
  s.set(
    OUTBOX_KEY,
    JSON.stringify({
      lastSyncAt: null,
      ops: [
        { failed: false, op: { soldTotals: { grandTotalPaisa: 707900 } } },
        { failed: false, op: { soldTotals: { grandTotalPaisa: 45000 } } },
        { failed: true, op: { soldTotals: { grandTotalPaisa: 10000 } } },
      ],
    }),
  );
  const snap = readLocalSession(s);
  assert.equal(snap.queuedCount, 2);
  assert.equal(snap.queuedTotalPaisa, 752900);
  assert.equal(snap.failedCount, 1);
  assert.equal(snap.hasStake, true);
});

test("a PIN verifier alone = stake (the offline way back in)", () => {
  const s = new MemorySessionStorage();
  s.set(
    PIN_VERIFIERS_KEY,
    JSON.stringify([
      { userId: "u1", tenantId: "t1", saltB64: "AA==", hashB64: "BB==", iterations: 150000, capturedAt: "2026-10-21T00:00:00.000Z" },
    ]),
  );
  const snap = readLocalSession(s);
  assert.equal(snap.hasPinVerifier, true);
  assert.equal(snap.hasStake, true);
});

test("corrupt slots read as empty, never throw", () => {
  const s = new MemorySessionStorage();
  s.set(BOOT_IDENTITY_KEY, "{not json");
  s.set(OUTBOX_KEY, "][");
  s.set(`${TILL_SESSION_KEY_PREFIX}b9`, "garbage");
  s.set(PIN_VERIFIERS_KEY, "42");
  const snap = readLocalSession(s);
  assert.equal(snap.identity, null);
  assert.equal(snap.queuedCount, 0);
  assert.equal(snap.hasOpenTillSession, false);
  assert.equal(snap.hasPinVerifier, false);
  assert.equal(snap.hasStake, false);
});

test("waiter outbox: queued orders counted with totals — a stake", () => {
  const s = new MemorySessionStorage();
  s.set(
    WAITER_OUTBOX_KEY,
    JSON.stringify({
      lastSyncAt: null,
      ops: [
        { failed: false, op: { totalPaisa: 90000 } },
        { failed: false, op: { totalPaisa: 45000 } },
        { failed: true, op: { totalPaisa: 10000 } },
      ],
    }),
  );
  const snap = readLocalSession(s);
  assert.equal(snap.queuedWaiterCount, 2);
  assert.equal(snap.queuedWaiterTotalPaisa, 135000);
  assert.equal(snap.failedWaiterCount, 1);
  assert.equal(snap.hasStake, true);
  assert.equal(hasLocalTillStake(s), true);
});

test("waiter outbox: a failed waiter op alone is a stake; corrupt slot reads empty", () => {
  const s = new MemorySessionStorage();
  s.set(
    WAITER_OUTBOX_KEY,
    JSON.stringify({ lastSyncAt: null, ops: [{ failed: true, op: { totalPaisa: 10000 } }] }),
  );
  assert.equal(readLocalSession(s).hasStake, true);
  const s2 = new MemorySessionStorage();
  s2.set(WAITER_OUTBOX_KEY, "][");
  const snap2 = readLocalSession(s2);
  assert.equal(snap2.queuedWaiterCount, 0);
  assert.equal(snap2.hasStake, false);
});
