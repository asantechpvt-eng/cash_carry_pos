import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeTombstoneCursor,
  encodeTombstoneCursor,
  listSyncTombstones,
} from "./offline-sync-tombstones";

// Live -> offline delete channel read side (owner Dec 27,
// 2026: record-level delete dono taraf). Mock client only —
// the SQL shape and the paging contract are what matter here.

function mockClient(rows: Record<string, unknown>[], fail?: { code: string }) {
  const calls: { sql: string; params: unknown[] }[] = [];
  return {
    calls,
    async query(sql: string, params?: unknown[]) {
      calls.push({ sql, params: params ?? [] });
      if (fail) throw Object.assign(new Error("db error"), fail);
      return { rows, rowCount: rows.length };
    },
  };
}

const TENANT = "5659df28-191d-46e7-8cc6-276d7580fc5d";

test("rows map to the wire shape with ISO deletedAt", async () => {
  const client = mockClient([
    {
      id: "t1",
      table_name: "products",
      pk: { id: "p1" },
      deleted_at: new Date("2026-12-27T00:00:00.000Z"),
    },
  ]);
  const page = await listSyncTombstones(client as never, {
    tenantId: TENANT,
    since: null,
    until: "2026-12-27T06:00:00.000Z",
    limit: 500,
  });
  assert.deepEqual(page.rows, [
    {
      id: "t1",
      table: "products",
      pk: { id: "p1" },
      deletedAt: "2026-12-27T00:00:00.000Z",
    },
  ]);
  assert.equal(page.hasMore, false);
  assert.equal(page.nextCursor, null);
  // Tenant is pinned as the first parameter, always.
  assert.equal(client.calls[0].params[0], TENANT);
});

test("an extra row means hasMore and a resumable cursor", async () => {
  const rows = Array.from({ length: 3 }, (_, i) => ({
    id: `t${i}`,
    table_name: "customers",
    pk: { id: `c${i}` },
    deleted_at: `2026-12-27T0${i}:00:00.000Z`,
  }));
  const client = mockClient(rows);
  const page = await listSyncTombstones(client as never, {
    tenantId: TENANT,
    until: "2026-12-27T06:00:00.000Z",
    limit: 2,
  });
  assert.equal(page.rows.length, 2);
  assert.equal(page.hasMore, true);
  const cursor = decodeTombstoneCursor(page.nextCursor);
  assert.deepEqual(cursor, { deletedAt: "2026-12-27T01:00:00.000Z", id: "t1" });
});

test("a missing tombstone table (migration not run) answers empty, never an error", async () => {
  const client = mockClient([], { code: "42P01" });
  const page = await listSyncTombstones(client as never, {
    tenantId: TENANT,
    until: "2026-12-27T06:00:00.000Z",
    limit: 500,
  });
  assert.deepEqual(page.rows, []);
  assert.equal(page.hasMore, false);
});

test("a malformed cursor is refused, other db errors propagate", async () => {
  const client = mockClient([]);
  await assert.rejects(
    listSyncTombstones(client as never, {
      tenantId: TENANT,
      until: "2026-12-27T06:00:00.000Z",
      cursor: "!!!not-base64-json",
      limit: 10,
    }),
    /bad-cursor/,
  );
  const failing = mockClient([], { code: "XX000" });
  await assert.rejects(
    listSyncTombstones(failing as never, {
      tenantId: TENANT,
      until: "2026-12-27T06:00:00.000Z",
      limit: 10,
    }),
    /db error/,
  );
});

test("cursor codec round-trips and rejects junk", () => {
  const raw = encodeTombstoneCursor("2026-12-27T05:00:00.000Z", "t9");
  assert.deepEqual(decodeTombstoneCursor(raw), {
    deletedAt: "2026-12-27T05:00:00.000Z",
    id: "t9",
  });
  assert.equal(decodeTombstoneCursor(null), null);
  assert.equal(decodeTombstoneCursor("zzz"), null);
});
