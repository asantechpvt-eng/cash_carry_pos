// Unit tests for the device-local PIN verifier (offline boot,
// 18 Oct 2026). Run: node --test lib/local-pin.test.ts (from
// apps/app). These exercise the REAL KDF + storage code the /pin
// page uses — no copies.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MemoryKeyValueStorage,
  PIN_KDF_ITERATIONS,
  attemptServerPinUpgrade,
  capturePinVerifier,
  clearLocalUnlock,
  clearPinVerifiers,
  derivePinHashB64,
  dropPendingPin,
  getLocalUnlock,
  hasPendingPin,
  loadPinVerifiers,
  parsePinVerifiers,
  rememberPendingPin,
  setLocalUnlock,
  timingSafeEqualB64,
  upsertPinVerifier,
  verifyPinLocally,
  type PinVerifier,
} from "./local-pin.ts";

const WHO = { userId: "user-1", tenantId: "tenant-1" };

test("KDF is deterministic per salt and differs across salts", async () => {
  const saltA = Buffer.from(new Uint8Array(16).fill(7)).toString("base64");
  const saltB = Buffer.from(new Uint8Array(16).fill(9)).toString("base64");
  const h1 = await derivePinHashB64("1234", saltA, 1_000);
  const h2 = await derivePinHashB64("1234", saltA, 1_000);
  const h3 = await derivePinHashB64("1234", saltB, 1_000);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test("capture → the same PIN verifies, a wrong PIN does not", async () => {
  const s = new MemoryKeyValueStorage();
  await capturePinVerifier(s, WHO, "1234");
  const list = loadPinVerifiers(s);
  assert.equal(list.length, 1);
  assert.equal(list[0].userId, "user-1");
  assert.equal(list[0].iterations, PIN_KDF_ITERATIONS);
  assert.notEqual(list[0].hashB64, "1234"); // a digest, never the PIN
  const hit = await verifyPinLocally(s, "1234");
  assert.deepEqual(hit, WHO);
  assert.equal(await verifyPinLocally(s, "9999"), null);
});

test("two users on one device: each PIN matches only its own user", async () => {
  const s = new MemoryKeyValueStorage();
  await capturePinVerifier(s, WHO, "1111");
  await capturePinVerifier(s, { userId: "user-2", tenantId: "tenant-1" }, "2222");
  assert.deepEqual(await verifyPinLocally(s, "2222"), {
    userId: "user-2",
    tenantId: "tenant-1",
  });
  assert.deepEqual(await verifyPinLocally(s, "1111"), WHO);
});

test("re-capture for the same user replaces the old PIN", async () => {
  const s = new MemoryKeyValueStorage();
  await capturePinVerifier(s, WHO, "1111");
  await capturePinVerifier(s, WHO, "2222");
  assert.equal(loadPinVerifiers(s).length, 1);
  assert.equal(await verifyPinLocally(s, "1111"), null);
  assert.deepEqual(await verifyPinLocally(s, "2222"), WHO);
});

test("upsert caps the list and keeps most-recent first", () => {
  const rec = (i: number): PinVerifier => ({
    userId: `u${i}`,
    tenantId: "t",
    saltB64: "AA==",
    hashB64: "BB==",
    iterations: 10,
    capturedAt: "2026-10-18T00:00:00.000Z",
  });
  let list: PinVerifier[] = [];
  for (let i = 0; i < 7; i++) list = upsertPinVerifier(list, rec(i));
  assert.equal(list.length, 4);
  assert.equal(list[0].userId, "u6");
});

test("corrupt stored JSON parses to an empty list", () => {
  assert.deepEqual(parsePinVerifiers(null), []);
  assert.deepEqual(parsePinVerifiers("{nope"), []);
  assert.deepEqual(parsePinVerifiers("{}"), []);
  assert.deepEqual(
    parsePinVerifiers(JSON.stringify([{ userId: 3 }, null, "x"])),
    [],
  );
});

test("clearing verifiers removes the offline unlock capability", async () => {
  const s = new MemoryKeyValueStorage();
  await capturePinVerifier(s, WHO, "1234");
  clearPinVerifiers(s);
  assert.equal(await verifyPinLocally(s, "1234"), null);
});

test("local-unlock flag roundtrip", () => {
  const s = new MemoryKeyValueStorage();
  assert.equal(getLocalUnlock(s), null);
  setLocalUnlock(s, "user-1");
  const rec = getLocalUnlock(s);
  assert.equal(rec?.userId, "user-1");
  assert.ok(typeof rec?.at === "string" && rec.at.length > 0);
  clearLocalUnlock(s);
  assert.equal(getLocalUnlock(s), null);
});

test("timingSafeEqualB64 compares digests, not strings", () => {
  const a = Buffer.from(new Uint8Array(32).fill(1)).toString("base64");
  const b = Buffer.from(new Uint8Array(32).fill(2)).toString("base64");
  const short = Buffer.from(new Uint8Array(16).fill(1)).toString("base64");
  assert.equal(timingSafeEqualB64(a, a), true);
  assert.equal(timingSafeEqualB64(a, b), false);
  assert.equal(timingSafeEqualB64(a, short), false);
  assert.equal(timingSafeEqualB64("%%%", a), false);
});

test("server upgrade: success clears the hand-off and the flag", async () => {
  const s = new MemoryKeyValueStorage();
  const sess = new MemoryKeyValueStorage();
  setLocalUnlock(s, "user-1");
  rememberPendingPin(sess, "1234");
  let seenBody = "";
  const res = await attemptServerPinUpgrade(s, sess, async (_p, init) => {
    seenBody = init.body;
    return { ok: true, status: 200 };
  });
  assert.equal(res, "upgraded");
  assert.equal(JSON.parse(seenBody).pin, "1234");
  assert.equal(hasPendingPin(sess), false);
  assert.equal(getLocalUnlock(s), null);
});

test("server upgrade: a refusal drops the PIN and never retries it", async () => {
  const s = new MemoryKeyValueStorage();
  const sess = new MemoryKeyValueStorage();
  rememberPendingPin(sess, "0000");
  const res = await attemptServerPinUpgrade(s, sess, async () => ({
    ok: false,
    status: 401,
  }));
  assert.equal(res, "rejected");
  assert.equal(hasPendingPin(sess), false);
  const again = await attemptServerPinUpgrade(s, sess, async () => ({
    ok: true,
    status: 200,
  }));
  assert.equal(again, "no-pending");
});

test("a stale pending PIN (past its TTL) reads as absent and is dropped", () => {
  const sess = new MemoryKeyValueStorage();
  sess.set(
    "asantech.pending-pin.v1",
    JSON.stringify({ pin: "1234", at: new Date(Date.now() - 31 * 60 * 1000).toISOString() }),
  );
  assert.equal(hasPendingPin(sess), false);
  assert.equal(sess.get("asantech.pending-pin.v1"), null);
});

test("server upgrade: a transport failure keeps the PIN for next time", async () => {
  const s = new MemoryKeyValueStorage();
  const sess = new MemoryKeyValueStorage();
  rememberPendingPin(sess, "1234");
  const res = await attemptServerPinUpgrade(s, sess, async () => {
    throw new Error("network down");
  });
  assert.equal(res, "unreachable");
  assert.equal(hasPendingPin(sess), true);
  dropPendingPin(sess);
  assert.equal(hasPendingPin(sess), false);
});
