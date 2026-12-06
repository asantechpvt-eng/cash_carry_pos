// Unit tests for the boot identity cache (offline boot, 18 Oct
// 2026). Run: node --test lib/boot-identity.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOOT_IDENTITY_KEY,
  MemoryKeyValueStorage,
  clearBootIdentity,
  loadBootIdentity,
  parseBootIdentity,
  saveBootIdentity,
  saveMeAsBootIdentity,
} from "./boot-identity.ts";

const SAMPLE = {
  tenant: { id: "t1", name: "Cheezenes Restaurant", slug: "cheezenes" },
  user: { id: "u1", full_name: "Ali Cashier", email: "c@x.pk" },
  role: "cashier",
  features: { rider: true },
  pinVerified: true,
  subscription: null,
};

test("save → load roundtrip preserves the identity", () => {
  const s = new MemoryKeyValueStorage();
  saveBootIdentity(s, { ...SAMPLE, savedAt: "2026-10-18T00:00:00.000Z" });
  const loaded = loadBootIdentity(s);
  assert.ok(loaded);
  assert.equal(loaded.v, 1);
  assert.equal(loaded.savedAt, "2026-10-18T00:00:00.000Z");
  assert.equal(loaded.tenant?.name, "Cheezenes Restaurant");
  assert.equal(loaded.user?.id, "u1");
  assert.equal(loaded.role, "cashier");
  assert.equal(loaded.pinVerified, true);
  assert.deepEqual(loaded.features, { rider: true });
});

test("stored key is the versioned slot", () => {
  const s = new MemoryKeyValueStorage();
  saveBootIdentity(s, SAMPLE);
  assert.ok(s.get(BOOT_IDENTITY_KEY));
});

test("missing / corrupt / wrong-version records read as no cache", () => {
  assert.equal(parseBootIdentity(null), null);
  assert.equal(parseBootIdentity(""), null);
  assert.equal(parseBootIdentity("{not json"), null);
  assert.equal(parseBootIdentity(JSON.stringify({ v: 2, savedAt: "x" })), null);
  assert.equal(parseBootIdentity(JSON.stringify({ v: 1 })), null);
  assert.equal(
    parseBootIdentity(
      JSON.stringify({ v: 1, savedAt: "x", tenant: { name: 42 }, user: null }),
    ),
    null,
  );
  const s = new MemoryKeyValueStorage();
  assert.equal(loadBootIdentity(s), null);
});

test("clear removes the record", () => {
  const s = new MemoryKeyValueStorage();
  saveBootIdentity(s, SAMPLE);
  clearBootIdentity(s);
  assert.equal(loadBootIdentity(s), null);
});

test("null tenant/user and pinVerified=false survive honestly", () => {
  const s = new MemoryKeyValueStorage();
  saveBootIdentity(s, {
    tenant: null,
    user: null,
    role: null,
    features: null,
    pinVerified: false,
    subscription: null,
  });
  const loaded = loadBootIdentity(s);
  assert.ok(loaded);
  assert.equal(loaded.tenant, null);
  assert.equal(loaded.pinVerified, false);
});

test("saveMeAsBootIdentity maps a /api/me payload like the shell", () => {
  const s = new MemoryKeyValueStorage();
  saveMeAsBootIdentity(s, {
    tenant: { id: "t1", name: "KKR Restaurant", slug: "kkrrestaurant" },
    user: { id: "u9", full_name: "Test Waiter", email: "testwaiter@sheco.pk" },
    pinVerified: true,
    role: "waiter",
    features: { waiter: true },
    subscription: null,
    businessType: "desi_restaurant",
  });
  const loaded = loadBootIdentity(s);
  assert.ok(loaded);
  assert.equal(loaded.tenant?.name, "KKR Restaurant");
  assert.equal(loaded.user?.full_name, "Test Waiter");
  assert.equal(loaded.role, "waiter");
  assert.equal(loaded.pinVerified, true);
  assert.equal(loaded.businessType, "desi_restaurant");
});

test("a later sign-in replaces the cached identity (user switch)", () => {
  // The waiter-nav flash (Oct 25 2026): the slot must follow
  // whoever signed in MOST RECENTLY, so the next boot renders
  // the new user's nav — never the previous user's.
  const s = new MemoryKeyValueStorage();
  saveMeAsBootIdentity(s, {
    tenant: { id: "t1", name: "KKR Restaurant", slug: "kkrrestaurant" },
    user: { id: "u1", full_name: "Owner", email: "owner@x.pk" },
    role: "owner",
    features: {},
    pinVerified: true,
  });
  assert.equal(loadBootIdentity(s)?.role, "owner");
  saveMeAsBootIdentity(s, {
    tenant: { id: "t1", name: "KKR Restaurant", slug: "kkrrestaurant" },
    user: { id: "u9", full_name: "Test Waiter", email: "testwaiter@sheco.pk" },
    role: "waiter",
    features: { waiter: true },
    pinVerified: true,
  });
  const loaded = loadBootIdentity(s);
  assert.equal(loaded?.role, "waiter");
  assert.equal(loaded?.user?.full_name, "Test Waiter");
});
