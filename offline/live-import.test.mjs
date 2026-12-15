import { test } from "node:test";
import assert from "node:assert/strict";
import { importLiveData, IMPORT_TABLES } from "./live-import.mjs";

const LOCAL_TENANT = "local-tenant";
const LIVE_TENANT = "live-tenant";
const SNAPSHOT = "2026-12-15T16:00:00.000Z";

function fakeDb() {
  const db = {
    inserts: [],
    updates: [],
    state: {
      last_pull_at: null,
      source_tenant_id: null,
      full_import_completed_at: null,
      import_progress: null,
    },
    async query(sql, params = []) {
      if (sql.startsWith("ALTER TABLE")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM tenants WHERE slug")) {
        return { rows: [{ id: LOCAL_TENANT }], rowCount: 1 };
      }
      if (sql.includes("FROM offline_sync_state")) {
        return { rows: [{ ...db.state }], rowCount: 1 };
      }
      if (sql.includes("information_schema.columns")) {
        const table = params[0];
        const cols = [
          "id", "tenant_id", "name", "code", "is_active", "email", "staff_code",
          "sku", "barcode", "kind", "role", "module", "user_id", "permission",
          "offline_imported", "failed_login_count", "locked_until",
          "manager_user_id", "section_id", "merged_into_id", "sale_id",
          "journal_entry_id", "po_id", "account_id", "qty_on_hand",
          "password_hash", "pin_hash", "updated_at", "created_at",
        ];
        return {
          rows: cols.map((column_name) => ({ column_name, data_type: "text" })),
          rowCount: cols.length,
        };
      }
      if (sql.startsWith("INSERT INTO")) {
        db.inserts.push({ sql, params });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE offline_sync_state")) {
        db.updates.push({ sql, params });
        if (sql.includes("import_progress = $1")) {
          db.state.import_progress = JSON.parse(params[0]);
          db.state.source_tenant_id = params[1];
        }
        if (sql.includes("last_pull_at = $1")) {
          db.state.last_pull_at = params[0];
          db.state.import_progress = null;
          db.state.source_tenant_id = params[1];
          db.state.full_import_completed_at ??= params[0];
        }
        return { rows: [], rowCount: 1 };
      }
      // BEGIN/COMMIT/ROLLBACK, demo archive, conflict archive,
      // stock reconcile, demo deactivate.
      db.updates.push({ sql, params });
      return { rows: [], rowCount: 0 };
    },
  };
  return db;
}

function page(rows, extra = {}) {
  return {
    ok: true,
    rows,
    hasMore: false,
    nextCursor: null,
    snapshotAt: SNAPSHOT,
    sourceTenantId: LIVE_TENANT,
    ...extra,
  };
}

test("first sync full-imports paginated, maps tenant, archives demo; second is delta", async () => {
  const db = fakeDb();
  const calls = [];
  const fetchPage = async (table, opts) => {
    calls.push({ table, ...opts });
    if (table === "tenants") return page([{ id: LIVE_TENANT, name: "Alkareem Cash and Carry" }]);
    if (table === "branches") {
      return page([{ id: "branch-live", tenant_id: LIVE_TENANT, name: "Branch 1", code: "B1" }]);
    }
    if (table === "roles") return page([{ id: "role-live", tenant_id: LIVE_TENANT, name: "owner" }]);
    if (table === "users") {
      return page([{ id: "user-live", tenant_id: LIVE_TENANT, email: "owner@shop.local", is_active: true }]);
    }
    if (table === "products" && !opts.cursor) {
      return page(
        [{ id: "p1", tenant_id: LIVE_TENANT, sku: "1001", barcode: "111", name: "Live Tea" }],
        { hasMore: true, nextCursor: "cursor-1" },
      );
    }
    if (table === "products") {
      return page([{ id: "p2", tenant_id: LIVE_TENANT, sku: "2002", barcode: "222", name: "Live Sugar" }]);
    }
    if (table === "stock_batches") {
      return page([{ id: "batch-1", tenant_id: LIVE_TENANT, qty_on_hand: 40 }]);
    }
    return page([]);
  };

  const first = await importLiveData({ client: db, fetchPage, pageSize: 1 });
  assert.equal(first.mode, "full");
  assert.equal(first.counts.products, 2);
  assert.equal(first.snapshotAt, SNAPSHOT);
  assert.equal(db.state.full_import_completed_at, SNAPSHOT);
  assert.equal(db.state.last_pull_at, SNAPSHOT);
  // Every imported row was mapped onto the one local tenant —
  // no second shop, no duplicate tenant.
  for (const ins of db.inserts) {
    assert.ok(!ins.params.includes(LIVE_TENANT), `live tenant leaked: ${ins.sql}`);
  }
  assert.ok(db.inserts.some((i) => i.params.includes(LOCAL_TENANT)));
  // Demo seed archive ran before live rows arrived.
  assert.ok(db.updates.some((u) => u.sql.includes("Offline Demo Branch")));
  // Local Waqas login preserved (owner Dec 16): no deactivation of
  // @offline.local accounts anywhere in the import.
  assert.ok(!db.updates.some((u) => u.sql.includes("SET is_active = false") && u.sql.includes("@offline.local")));
  // All allowlisted tables were visited exactly in order (+repairs).
  assert.deepEqual(
    [...new Set(calls.map((c) => c.table))],
    [...new Set(IMPORT_TABLES.map((t) => t.table))],
  );

  calls.length = 0;
  const second = await importLiveData({ client: db, fetchPage, pageSize: 1 });
  assert.equal(second.mode, "delta");
  // Delta pulls carry since=snapshot; stock + tenant settings
  // always re-snapshot (negative-stock mode must match live).
  for (const call of calls) {
    if (call.table === "stock_batches" || call.table === "tenant_settings") assert.equal(call.since, null);
    else assert.equal(call.since, SNAPSHOT);
  }
});

test("import stops instead of mixing when the server shop changes", async () => {
  const db = fakeDb();
  db.state.source_tenant_id = "another-shop";
  await assert.rejects(
    importLiveData({ client: db, fetchPage: async () => page([]) }),
    /server shop changed/,
  );
});
