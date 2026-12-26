// Master presence check (owner Dec 27, 2026): the worker asks
// which of its master rows live already holds, and at what
// updated_at, so an Upload All / Send Again never re-sends a
// proven no-op and "waiting" is only the real remainder.
import { test } from "node:test";
import assert from "node:assert/strict";
import { masterPresence } from "./offline-master-presence.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Row = Record<string, unknown>;

function fakeClient(handler: (sql: string, params: unknown[]) => Row[] | null) {
  const queries: { sql: string; params: unknown[] }[] = [];
  return {
    queries,
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      const rows = handler(sql, params) ?? [];
      return { rows, rowCount: rows.length };
    },
  };
}

const PRODUCT_COLS = [
  { column_name: "id" },
  { column_name: "tenant_id" },
  { column_name: "sku" },
  { column_name: "updated_at" },
];

test("presence: held rows report exists + server updated_at, missing rows absent", async () => {
  const client = fakeClient((sql, params) => {
    if (sql.includes("information_schema.columns")) return PRODUCT_COLS;
    if (sql.includes("FROM (VALUES")) {
      // The fake server holds only product 1, at a fixed time.
      const held = new Set([uuid(1)]);
      const out: Row[] = [];
      for (let i = 0; i < params.length; i += 1) {
        const v = String(params[i]);
        if (held.has(v)) {
          out.push({ pk_id: v, updated_at: "2026-12-27 03:00:00+05" });
        }
      }
      return out;
    }
    return [];
  });
  const results = await masterPresence(client as never, {
    tenantId: TENANT,
    table: "products",
    keys: [{ pk: { id: uuid(1) } }, { pk: { id: uuid(2) } }],
  });
  assert.equal(results.length, 2);
  assert.equal(results[0].exists, true);
  // 2026-12-27 03:00 at +05 is 2026-12-26T22:00:00Z in ISO.
  assert.equal(results[0].updatedAt, "2026-12-26T22:00:00.000Z");
  assert.deepEqual(results[1], { exists: false, updatedAt: null });
});

test("presence: a table outside the master allowlist is refused", async () => {
  const client = fakeClient(() => []);
  await assert.rejects(
    masterPresence(client as never, {
      tenantId: TENANT,
      table: "retail_sales",
      keys: [{ pk: { id: uuid(1) } }],
    }),
    /not allowed/,
  );
});

test("presence: missing server table answers all-absent, never an error", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema.columns")) return [];
    return [];
  });
  const results = await masterPresence(client as never, {
    tenantId: TENANT,
    table: "products",
    keys: [{ pk: { id: uuid(1) } }],
  });
  assert.deepEqual(results, [{ exists: false, updatedAt: null }]);
});

test("presence: tenant-scoped pk maps onto the pinned tenant", async () => {
  let joinParams: unknown[] = [];
  const client = fakeClient((sql, params) => {
    if (sql.includes("information_schema.columns")) {
      return [{ column_name: "tenant_id" }, { column_name: "updated_at" }];
    }
    if (sql.includes("FROM (VALUES")) {
      joinParams = params;
      return [{ pk_tenant_id: TENANT, updated_at: "2026-12-27 03:00:00+05" }];
    }
    return [];
  });
  const results = await masterPresence(client as never, {
    tenantId: TENANT,
    table: "tenant_settings",
    keys: [{ pk: { tenant_id: "some-offline-tenant-id" } }],
  });
  assert.equal(results[0].exists, true);
  assert.ok(joinParams.includes(TENANT), "pinned tenant used in the lookup");
  assert.ok(!joinParams.includes("some-offline-tenant-id"), "offline tenant id never queried");
});
