// Owner Dec 19, 2026 photo: Counter 1 login (header C1 Counter 1)
// but till toolbar + session popup "Counter 3, opened by
// Counter 1". Root cause: the offline seed Counter 1 login and
// the live-imported Counter 1 user are two rows; import nulled
// the seed till, ensureTillCounterNo silently gave the next free
// seat (3), and it stuck. A seed login is the same counter as
// its live twin — it must always resolve to its own seat.
import assert from "node:assert/strict";
import test from "node:test";
import type { PoolClient } from "pg";
import { ensureTillCounterNo } from "./retail-till-identity-store.ts";

interface FakeUser {
  id: string;
  till: number | null;
  role: string;
  email?: string;
  name?: string;
}
class FakeUsers {
  users: FakeUser[];
  constructor(users: FakeUser[]) {
    this.users = users;
  }
  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];
    const me = this.users.find((u) => u.id === p[0]);
    if (s.includes("SELECT u.till_counter_no")) {
      return {
        rows: me
          ? [{ till_counter_no: me.till, role_name: me.role, email: me.email ?? null, full_name: me.name ?? null }]
          : [],
        rowCount: me ? 1 : 0,
      };
    }
    if (s.includes("SET till_counter_no = NULL")) {
      if (me && me.till === p[2]) me.till = null;
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("SELECT id FROM users")) {
      const holder = this.users.find(
        (u) => u.till === p[1] && u.id !== p[2],
      );
      return { rows: holder ? [{ id: holder.id }] : [], rowCount: holder ? 1 : 0 };
    }
    if (s.includes("SET till_counter_no = $3")) {
      const candidate = p[2] as number;
      const taken = this.users.some((u) => u.id !== p[0] && u.till === candidate);
      if (!me || me.till !== null || taken) return { rows: [], rowCount: 0 };
      me.till = candidate;
      return { rows: [{ till_counter_no: candidate }], rowCount: 1 };
    }
    if (s.includes("SELECT till_counter_no FROM users")) {
      const rows = this.users
        .filter((u) => u.till !== null && u.till >= (p[1] as number) && u.till <= (p[2] as number))
        .map((u) => ({ till_counter_no: u.till }));
      return { rows, rowCount: rows.length };
    }
    throw new Error(`FakeUsers: unexpected query ${s.slice(0, 100)}`);
  }
}

const liveTwins = (): FakeUser[] => [
  { id: "live-owner", till: 99, role: "owner", email: "waqas@shop", name: "Waqas" },
  { id: "live-c1", till: 1, role: "counter", email: "counter1@shop", name: "Counter 1" },
  { id: "live-c2", till: 2, role: "counter", email: "counter2@shop", name: "Counter 2" },
];

test("seed Counter 1 login never becomes Counter 3 (owner Dec 19 photo)", async () => {
  const db = new FakeUsers([
    ...liveTwins(),
    // The exact broken state from the photo: seed Counter 1
    // stamped with the next free seat, 3.
    { id: "seed-c1", till: 3, role: "counter", email: "counter@offline.local", name: "Counter 1" },
    { id: "seed-c2", till: null, role: "counter", email: "counter2@offline.local", name: "Counter 2" },
    { id: "seed-owner", till: 98, role: "owner", email: "owner@offline.local", name: "Waqas" },
  ]);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-c1"), 1);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-c2"), 2);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-owner"), 99);
  // Wrong stored seats cleared, live twins untouched.
  assert.equal(db.users.find((u) => u.id === "seed-c1")?.till, null);
  assert.equal(db.users.find((u) => u.id === "seed-owner")?.till, null);
  assert.equal(db.users.find((u) => u.id === "live-c1")?.till, 1);
  assert.equal(db.users.find((u) => u.id === "live-c2")?.till, 2);
  assert.equal(db.users.find((u) => u.id === "live-owner")?.till, 99);
  // Repeat calls stay on the same seat — no drift to 3/4/98.
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-c1"), 1);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-c2"), 2);
});

test("seed logins alone (no live import yet) take their own seats", async () => {
  const db = new FakeUsers([
    { id: "seed-owner", till: null, role: "owner", email: "owner@offline.local", name: "Waqas" },
    { id: "seed-c1", till: null, role: "counter", email: "counter@offline.local", name: "Counter 1" },
    { id: "seed-c2", till: null, role: "counter", email: "counter2@offline.local", name: "Counter 2" },
  ]);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-c1"), 1);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-c2"), 2);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-owner"), 99);
  assert.equal(db.users.find((u) => u.id === "seed-c1")?.till, 1);
});

test("a real new Counter 3 user still gets seat 3, separate from Counter 1/2", async () => {
  const db = new FakeUsers([
    ...liveTwins(),
    { id: "seed-c1", till: 3, role: "counter", email: "counter@offline.local", name: "Counter 1" },
    { id: "c3", till: null, role: "counter", email: "counter3@shop", name: "Counter 3" },
  ]);
  // Seed heal frees the wrongly stamped 3 first.
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "seed-c1"), 1);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "c3"), 3);
  assert.equal(db.users.find((u) => u.id === "c3")?.till, 3);
});
