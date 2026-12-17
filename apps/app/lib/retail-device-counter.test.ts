// Tests for lib/retail-device-counter.ts (owner Dec 3 ~01:11: the
// counter number is dynamic per system — system 1 shows Counter 1,
// system 2 shows Counter 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DEVICE_COUNTER_NO,
  RETAIL_DEVICE_COUNTER_KEY,
  parseDeviceCounterNo,
  readDeviceCounterNo,
  writeDeviceCounterNo,
  OWNER_TILL_COUNTER_NO,
  tillCounterNoForRole,
  tillLabel,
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
  assert.equal(tillCounterNoForRole("owner", 1), 99);
  assert.equal(tillCounterNoForRole("owner", 2), 99);
  assert.equal(tillCounterNoForRole("cashier", 1), 1);
  assert.equal(tillCounterNoForRole("cashier", 2), 2);
  assert.equal(tillCounterNoForRole(null, 1), 1);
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
