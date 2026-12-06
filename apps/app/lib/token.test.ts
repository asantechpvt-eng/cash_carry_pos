// Token allocation logic tests — run: node --test lib/token.test.ts
// (from apps/app). No live database exists in the build environment,
// so the Postgres client is faked with an in-memory emulation of the
// token_counters upsert (keyed insert-or-increment — the same
// semantics the production-proven order_counters upsert in 004
// relies on). What is under test is allocateTokenNo's contract:
// exactly one upsert per allocation, keyed by (tenant, branch,
// trading day); sequential values within a day; a new trading day —
// or another branch, or another tenant — restarts at 1. The SQL
// itself is byte-for-byte the order_counters pattern; its behaviour
// against real Postgres is exercised on staging (see the Invoice
// Studio staging checklist).
import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateTokenNo } from "./token.ts";

type Row = { last_number: number };

function fakeClient() {
  const table = new Map<string, number>();
  const calls: { sql: string; params: unknown[] }[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      assert.match(sql, /INSERT INTO token_counters/);
      assert.match(sql, /ON CONFLICT \(tenant_id, branch_id, trading_day\)/);
      assert.match(sql, /DO UPDATE SET last_number = token_counters\.last_number \+ 1/);
      const key = params.slice(0, 3).join("|");
      const next = (table.get(key) ?? 0) + 1;
      table.set(key, next);
      return { rows: [{ last_number: next } as Row], rowCount: 1 };
    },
  };
  return { client, calls };
}

const T1 = "tenant-1";
const T2 = "tenant-2";
const B1 = "branch-1";
const B2 = "branch-2";
const DAY1 = "2026-10-15";
const DAY2 = "2026-10-16";

test("two same-day orders at one branch get sequential tokens", async () => {
  const { client } = fakeClient();
  const c = client as never;
  assert.equal(await allocateTokenNo(c, T1, B1, DAY1), 1);
  assert.equal(await allocateTokenNo(c, T1, B1, DAY1), 2);
  assert.equal(await allocateTokenNo(c, T1, B1, DAY1), 3);
});

test("a new trading day resets the sequence to 1", async () => {
  const { client } = fakeClient();
  const c = client as never;
  assert.equal(await allocateTokenNo(c, T1, B1, DAY1), 1);
  assert.equal(await allocateTokenNo(c, T1, B1, DAY1), 2);
  assert.equal(await allocateTokenNo(c, T1, B1, DAY2), 1);
  // …and the new day then continues from its own 1.
  assert.equal(await allocateTokenNo(c, T1, B1, DAY2), 2);
});

test("branches and tenants have independent sequences", async () => {
  const { client } = fakeClient();
  const c = client as never;
  assert.equal(await allocateTokenNo(c, T1, B1, DAY1), 1);
  assert.equal(await allocateTokenNo(c, T1, B2, DAY1), 1);
  assert.equal(await allocateTokenNo(c, T2, B1, DAY1), 1);
  assert.equal(await allocateTokenNo(c, T1, B1, DAY1), 2);
});

test("one upsert per allocation, keyed by (tenant, branch, day)", async () => {
  const { client, calls } = fakeClient();
  await allocateTokenNo(client as never, T1, B1, DAY1);
  await allocateTokenNo(client as never, T1, B1, DAY1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].params, [T1, B1, DAY1]);
});
