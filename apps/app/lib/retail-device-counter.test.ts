// Tests for lib/retail-device-counter.ts (owner Dec 3 ~01:11: the
// counter number is dynamic per system — system 1 shows Counter 1,
// system 2 shows Counter 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_DEVICE_COUNTER_NO,
  RETAIL_DEVICE_COUNTER_KEY,
  parseDeviceCounterNo,
  readDeviceCounterNo,
  writeDeviceCounterNo,
  OWNER_TILL_COUNTER_NO,
  tillLabel,
  pickTillCounterNo,
  counterSeatMismatch,
} from "./retail-device-counter.ts";

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    map,
  };
}

test("the storage key is the one the counter has always used", () => {
  // Pin: existing systems already carry their number under this key —
  // changing it would reset every counter to 1.
  assert.equal(RETAIL_DEVICE_COUNTER_KEY, "asantech.retail.counter-no.v1");
});

test("a fresh system defaults to Counter 1", () => {
  assert.equal(DEFAULT_DEVICE_COUNTER_NO, 1);
  assert.equal(readDeviceCounterNo(fakeStorage()), 1);
  assert.equal(readDeviceCounterNo(null), 1);
});

test("set 2 on the second system reads back Counter 2 (persists)", () => {
  const storage = fakeStorage();
  assert.equal(writeDeviceCounterNo(2, storage), 2);
  assert.equal(storage.map.get(RETAIL_DEVICE_COUNTER_KEY), "2");
  // A later read (next page load on that system) still sees 2.
  assert.equal(readDeviceCounterNo(storage), 2);
});

test("each system keeps its own number", () => {
  const system1 = fakeStorage();
  const system2 = fakeStorage();
  writeDeviceCounterNo(1, system1);
  writeDeviceCounterNo(2, system2);
  assert.equal(readDeviceCounterNo(system1), 1);
  assert.equal(readDeviceCounterNo(system2), 2);
});

test("invalid stored values fall back to 1", () => {
  for (const bad of ["0", "-3", "abc", "2.5", "", "  "]) {
    assert.equal(
      readDeviceCounterNo(fakeStorage({ [RETAIL_DEVICE_COUNTER_KEY]: bad })),
      1,
      `stored ${JSON.stringify(bad)}`,
    );
  }
  assert.equal(parseDeviceCounterNo(undefined), 1);
  assert.equal(parseDeviceCounterNo(null), 1);
  assert.equal(parseDeviceCounterNo(0), 1);
  assert.equal(parseDeviceCounterNo(-1), 1);
  assert.equal(parseDeviceCounterNo(3.7), 1);
});

test("writing an invalid value stores the default 1", () => {
  const storage = fakeStorage();
  assert.equal(writeDeviceCounterNo(0, storage), 1);
  assert.equal(storage.map.get(RETAIL_DEVICE_COUNTER_KEY), "1");
  assert.equal(writeDeviceCounterNo("nope", storage), 1);
  assert.equal(readDeviceCounterNo(storage), 1);
});

test("a throwing storage never breaks the counter (session value stands)", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(readDeviceCounterNo(broken), 1);
  assert.equal(writeDeviceCounterNo(2, broken), 2);
});

test("owner till alag session: owner=99 Owner, counter apna (Dec 17)", () => {
  assert.equal(OWNER_TILL_COUNTER_NO, 99);
  assert.equal(tillLabel(99), "Owner");
  assert.equal(tillLabel(1), "Counter 1");
  assert.equal(tillLabel(2), "Counter 2");
});

test("till identity labels: Owner, Owner 2, Supervisor, Counter (Dec 17)", () => {
  assert.equal(tillLabel(99), "Owner");
  assert.equal(tillLabel(98), "Owner 2");
  assert.equal(tillLabel(97), "Owner 3");
  assert.equal(tillLabel(89), "Supervisor");
  assert.equal(tillLabel(88), "Supervisor 2");
  assert.equal(tillLabel(1), "Counter 1");
  assert.equal(tillLabel(2), "Counter 2");
});

test("identity all surfaces: owner device Counter 1 par bhi Owner till, manage sirf explicit", () => {
  // Main owner, device par Counter 1 save — session/sale/MyToday Owner.
  assert.equal(pickTillCounterNo({ identityCounterNo: 99, requestedCounterNo: 1, role: "owner" }), 99);
  assert.equal(pickTillCounterNo({ identityCounterNo: 98, requestedCounterNo: 1, role: "owner" }), 98);
  assert.equal(pickTillCounterNo({ identityCounterNo: 1, requestedCounterNo: 99, role: "cashier" }), 1);
  assert.equal(pickTillCounterNo({ identityCounterNo: 2, requestedCounterNo: 1, role: "cashier" }), 2);
  // Explicit management: owner Counter 1 select kar ke close kare.
  assert.equal(pickTillCounterNo({ identityCounterNo: 99, requestedCounterNo: 1, role: "owner", manageCounter: true }), 1);
  // Counter user manage flag se bhi doosri till nahi le sakta.
  assert.equal(pickTillCounterNo({ identityCounterNo: 1, requestedCounterNo: 99, role: "cashier", manageCounter: true }), 1);
  // (Mixfix A10) Till role identity na ho (range exhausted) to
  // device counter par fallback NAHI — fail loud, warna doosre
  // counter ke hisaab me punch ho jata tha.
  assert.throws(
    () => pickTillCounterNo({ identityCounterNo: null, requestedCounterNo: 3, role: "cashier" }),
    /No free till number/,
  );
  assert.throws(
    () => pickTillCounterNo({ identityCounterNo: 1, requestedCounterNo: 1, role: "owner" }),
    /does not belong to the owner role/,
  );
  // Non-till role (accountant) ka apna drawer nahi: requested
  // counter explicit target hai, stale identity ignore hoti hai.
  assert.equal(pickTillCounterNo({ identityCounterNo: null, requestedCounterNo: 3, role: "accountant" }), 3);
  assert.equal(pickTillCounterNo({ identityCounterNo: 1, requestedCounterNo: 3, role: "accountant" }), 3);
  assert.equal(pickTillCounterNo({ identityCounterNo: null, requestedCounterNo: null, role: null }), 1);
});

test("identity all surfaces: har route pickTillCounterNo, hardcoded Counter 1 kahin nahi", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  for (const rel of [
    "../app/api/retail/day-close/session/route.ts",
    "../app/api/retail/day-close/close/route.ts",
    "../app/api/retail/day-close/cash-counts/route.ts",
    "../app/api/retail/day-close/route.ts",
    "../app/api/retail/day-close/drawer-note/route.ts",
    "../app/api/retail/cash/movements/route.ts",
  ]) {
    assert.ok(read(rel).includes("pickTillCounterNo"), rel);
    assert.ok(read(rel).includes("ensureTillCounterNo"), rel);
  }
  assert.ok(read("../app/api/retail/counter/holds/route.ts").includes("parsed.bill.counterNo = identity"));
  assert.ok(!read("../app/api/offline-sync/push/route.ts").includes("forceTillIdentity"), "offline sync payload counter preserved, Owner mix nahi");
  assert.ok(!read("../app/retail/h-office/HOfficeApp.tsx").includes("counterNo: 1"));
  const counter = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(counter.includes("branchResolved && myTillCounterNo !== null"), "session gate identity ke baad");
  assert.ok(counter.includes("counterNo={tillCounterNo}"));
  const easy = read("../app/retail/day-close/EasyDayClose.tsx");
  assert.ok(easy.includes("manageCounter: manageAll ||"));
});

test("till identity migration safe: long counter name cast nahi, duplicate identity nahi", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  for (const rel of [
    "../../../infra/db/init/245_retail_till_identity.sql",
    "../../../infra/db/init/246_retail_till_identity_safe.sql",
  ]) {
    const sql = read(rel);
    assert.ok(sql.includes("length(m.n_text) BETWEEN 1 AND 2"), rel);
    assert.ok(sql.includes("users_tenant_till_counter_no_uidx"), rel);
    assert.ok(sql.includes("ranked.rn = 1"), rel);
    assert.ok(!sql.includes("NULLIF(substring"), rel);
  }
  const store = read("./retail-till-identity-store.ts");
  // Name preference parsing lives in retail-device-counter.ts
  // (preferredCounterNo, Dec 18) — same two-digit rule.
  assert.ok(store.includes("preferredCounterNo(row.full_name, row.email)"));
  assert.ok(read("./retail-device-counter.ts").includes("counter[^0-9]*([0-9]{1,2})(?![0-9])"));
  assert.ok(store.includes("NOT EXISTS"));
  assert.ok(store.includes("!taken.has(parsed)"));
});

test("Counter 1 login with Counter 3 till is a mismatch, never a session (owner Dec 19)", () => {
  const msg = counterSeatMismatch({ name: "Counter 1", email: "counter@offline.local", identityCounterNo: 3 });
  assert.ok(msg?.includes("signed in as Counter 1"));
  assert.ok(msg?.includes("till is set to Counter 3"));
  assert.ok(msg?.includes("session was not opened"));
  assert.equal(counterSeatMismatch({ name: "Counter 1", email: "counter1@shop.local", identityCounterNo: 1 }), null);
  assert.equal(counterSeatMismatch({ name: "Ali", email: "ali@shop.local", identityCounterNo: 3 }), null);
  assert.equal(counterSeatMismatch({ name: "Counter 2", identityCounterNo: null }), null);
});

test("session open route blocks name/seat mismatch server-side", () => {
  const route = readFileSync(new URL("../app/api/retail/day-close/session/route.ts", import.meta.url), "utf8");
  assert.ok(route.includes("counterSeatMismatch"));
  assert.ok(route.includes("status: 409"));
  const card = readFileSync(new URL("../app/retail/day-close/EasyDayClose.tsx", import.meta.url), "utf8");
  assert.ok(card.includes("shownCounterNo"));
  assert.ok(card.includes("Session — ${tillLabel(shownCounterNo)}"));
});

// (Owner Dec 31, 2026) Machine/login mismatch: a session must
// always land in the right counter bucket — a different
// counter's login on this machine refuses plainly, never mixes.
import { deviceCounterMismatch } from "./retail-device-counter.ts";

test("device/login mismatch: Counter 2 login on the Counter 1 system is refused with both numbers named", () => {
  const msg = deviceCounterMismatch({ deviceCounterNo: 1, identityCounterNo: 2, role: "cashier" });
  assert.ok(msg && msg.includes("Counter 1") && msg.includes("Counter 2"));
});

test("device/login match: same seat opens normally", () => {
  assert.equal(deviceCounterMismatch({ deviceCounterNo: 2, identityCounterNo: 2, role: "counter" }), null);
});

test("device/login mismatch: owner and supervisor tills are never machine seats", () => {
  assert.equal(deviceCounterMismatch({ deviceCounterNo: 1, identityCounterNo: 99, role: "owner" }), null);
  assert.equal(deviceCounterMismatch({ deviceCounterNo: 1, identityCounterNo: 89, role: "supervisor" }), null);
});

test("device/login mismatch: an explicit manage action is never blocked", () => {
  assert.equal(deviceCounterMismatch({ deviceCounterNo: 1, identityCounterNo: 2, role: "cashier", manageCounter: true }), null);
});

test("device/login mismatch: no device number reported, no block (older client)", () => {
  assert.equal(deviceCounterMismatch({ deviceCounterNo: null, identityCounterNo: 2, role: "cashier" }), null);
  assert.equal(deviceCounterMismatch({ deviceCounterNo: 1, identityCounterNo: null, role: "cashier" }), null);
});
