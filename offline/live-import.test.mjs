import { test } from "node:test";
import assert from "node:assert/strict";
import { importLiveData, IMPORT_TABLES, dedupeTillCounterNos, dedupeUserNames, preserveNewerHeldCloseSetting, preserveNewerOwnerSettings } from "./live-import.mjs";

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
      category_pull_at: null,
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
          "till_counter_no", "customer_id", "amount_paisa", "kind", "full_name",
        ];
        return {
          rows: cols.map((column_name) => ({ column_name, data_type: "text" })),
          rowCount: cols.length,
        };
      }
      if (sql.includes("SELECT id, full_name, email, is_active FROM users")) {
        return { rows: db.localUsers ?? [], rowCount: (db.localUsers ?? []).length };
      }
      if (sql.includes("FROM retail_sales WHERE client_ref")) {
        return { rows: [{ client_ref: "local-bill-ref" }], rowCount: 1 };
      }
      // Selective-sync FK guard existence checks: everything
      // referenced exists locally in these scenarios.
      if (sql.includes("id::text AS id FROM")) {
        return {
          rows: (params[0] ?? []).map((id) => ({ id: String(id) })),
          rowCount: (params[0] ?? []).length,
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
        if (sql.includes("full_import_completed_at = CASE WHEN $4")) {
          db.state.last_pull_at = params[0] ?? db.state.last_pull_at;
          db.state.import_progress = null;
          db.state.source_tenant_id = params[1];
          db.state.category_pull_at = JSON.parse(params[2] ?? "{}");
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
  // All allowlisted tables were visited exactly in order
  // (+repairs), and the delete channel was checked last
  // (owner Dec 27, 2026: record-level delete dono taraf — the
  // "__tombstones" pseudo-table is fetched once per import).
  assert.deepEqual(
    [...new Set(calls.map((c) => c.table))],
    [...new Set(IMPORT_TABLES.map((t) => t.table)), "__tombstones"],
  );

  calls.length = 0;
  const second = await importLiveData({ client: db, fetchPage, pageSize: 1 });
  assert.equal(second.mode, "delta");
  // Delta pulls carry since=snapshot; stock, tenant settings and
  // the khata ledgers always re-snapshot (negative-stock mode
  // must match live; a backdated ledger entry would fall behind
  // a created_at delta and khata would farq — slice C). Price
  // overrides re-snapshot too (owner Dec 27, 2026): the live
  // save replaces the whole set, so only a full snapshot +
  // reconcile can see an override removed on live.
  for (const call of calls) {
    if (["stock_batches", "tenant_settings", "credit_transactions", "supplier_transactions", "retail_held_receipts", "offline_sync_settings", "retail_branch_prices", "retail_customer_prices"].includes(call.table)) assert.equal(call.since, null);
    // The delete channel carries its own cursor (null until a
    // live delete has been applied here), not the pull stamp.
    else if (call.table === "__tombstones") assert.equal(call.since, null);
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

test("C1 till collision: live till wins, seed till nulled, batch never aborts", async () => {
  // Pure dedupe: first row keeps the number, a duplicate in the
  // same batch arrives NULL instead of violating the index.
  assert.deepEqual(
    dedupeTillCounterNos([
      { id: "a", till_counter_no: 99 },
      { id: "b", till_counter_no: 99 },
      { id: "c", till_counter_no: 1 },
      { id: "d", till_counter_no: null },
    ]).map((r) => r.till_counter_no),
    [99, null, 1, null],
  );
  const db = fakeDb();
  const fetchPage = async (table) => {
    if (table === "users") {
      return page([
        { id: "live-owner", tenant_id: LIVE_TENANT, email: "waqas@shop.local", till_counter_no: 99 },
        { id: "live-counter1", tenant_id: LIVE_TENANT, email: "c1@shop.local", till_counter_no: 1 },
        { id: "live-counter2", tenant_id: LIVE_TENANT, email: "c2@shop.local", till_counter_no: 2 },
      ]);
    }
    return page([]);
  };
  const out = await importLiveData({ client: db, fetchPage });
  assert.equal(out.counts.users, 3);
  // Each incoming till first nulls any OTHER local row holding it
  // (the seed Waqas/Counter 1/2), so the unique index can never
  // reject the batch. The seed logins themselves are not
  // deactivated or renamed by this.
  const tillClears = db.updates.filter((u) => u.sql.includes("SET till_counter_no = NULL"));
  assert.deepEqual(
    tillClears.map((u) => u.params),
    [
      [99, "live-owner", LOCAL_TENANT],
      [1, "live-counter1", LOCAL_TENANT],
      [2, "live-counter2", LOCAL_TENANT],
    ],
  );
  const userInsert = db.inserts.find((i) => i.sql.includes("INSERT INTO users"));
  assert.ok(userInsert.params.includes(99));
  assert.ok(userInsert.params.includes(1));
  assert.ok(userInsert.params.includes(2));
});

test("C5 khata mirror: credit row for a local bill is not pulled beside it", async () => {
  const db = fakeDb();
  const fetchPage = async (table) => {
    if (table === "credit_transactions") {
      return page([
        // Row B for the offline bill already recorded locally as
        // row A: must be skipped or the balance doubles.
        { id: "live-row-b", tenant_id: LIVE_TENANT, customer_id: "cust-1", kind: "credit_sale", amount_paisa: 80500, sale_id: "live-sale", __sale_client_ref: "local-bill-ref" },
        // A credit row for a bill punched on live: imports.
        { id: "live-row-c", tenant_id: LIVE_TENANT, customer_id: "cust-1", kind: "credit_sale", amount_paisa: 20000, sale_id: "live-sale-2", __sale_client_ref: "live-only-ref" },
        // A plain payment (no sale): imports.
        { id: "live-row-d", tenant_id: LIVE_TENANT, customer_id: "cust-1", kind: "payment", amount_paisa: -10000, sale_id: null, __sale_client_ref: null },
      ]);
    }
    return page([]);
  };
  const out = await importLiveData({ client: db, fetchPage });
  assert.equal(out.counts.credit_transactions, 2);
  const insert = db.inserts.find((i) => i.sql.includes("INSERT INTO credit_transactions"));
  assert.ok(!insert.params.includes("live-row-b"));
  assert.ok(insert.params.includes("live-row-c"));
  assert.ok(insert.params.includes("live-row-d"));
  // The mirror tag itself never reaches a column.
  assert.ok(!insert.params.includes("local-bill-ref"));
});

test("same name user kabhi doosra active nahi: batch duplicate + local retire, hisaab alag (owner Dec 19)", async () => {
  // Batch ke andar Counter 1 / counter1 ek naam — doosra inactive.
  assert.deepEqual(
    dedupeUserNames([
      { id: "a", full_name: "Counter 1", is_active: true, till_counter_no: 1 },
      { id: "b", full_name: "counter1", is_active: true, till_counter_no: 3 },
      { id: "c", full_name: "Counter 2", is_active: true, till_counter_no: 2 },
    ]).map((r) => [r.id, r.is_active, r.till_counter_no]),
    [["a", true, 1], ["b", false, null], ["c", true, 2]],
  );
  // Deleted Counter 1 naam claim nahi karta — naya Counter 1 active.
  assert.deepEqual(
    dedupeUserNames([
      { id: "old", full_name: "Counter 1", email: "deleted-123-counter1@shop.local", is_active: false, till_counter_no: null },
      { id: "new", full_name: "Counter 1", email: "counter1@shop.local", is_active: true, till_counter_no: 1 },
    ]).map((r) => [r.id, r.is_active]),
    [["old", false], ["new", true]],
  );
  // Local offline Counter 1 maujood ho aur live Counter 1 aaye:
  // local duplicate login retire (inactive, seat free, email
  // archive), naam/hisaab history nahi chheri jati.
  const db = fakeDb();
  db.localUsers = [
    { id: "local-c1", full_name: "Counter 1", email: "counter@offline.local", is_active: true },
    { id: "local-waqas", full_name: "Waqas", email: "owner@offline.local", is_active: true },
  ];
  const fetchPage = async (table) => {
    if (table === "users") {
      return page([
        { id: "live-c1", tenant_id: LIVE_TENANT, full_name: "Counter 1", email: "counter1@shop.local", is_active: true, till_counter_no: 1 },
      ]);
    }
    return page([]);
  };
  await importLiveData({ client: db, fetchPage });
  const retire = db.updates.find(
    (u) => u.sql.includes("SET is_active = false, till_counter_no = NULL, email = $2")
      && u.params[0] === "local-c1",
  );
  assert.ok(retire, "local duplicate Counter 1 retire hona chahiye");
  assert.equal(retire.params[1], "counter+offline-demo@offline.local");
  // Waqas ka naam live se nahi mila — woh retire nahi hua.
  assert.ok(!db.updates.some((u) => u.params?.[0] === "local-waqas"));
  // Hisaab move wala koi update nahi: sales/session nahi chhere.
  assert.ok(!db.updates.some((u) => /UPDATE retail_(sales|cash_counts)/.test(u.sql)));
});

test("held-bill close setting: newer offline owner change survives sync, newer live change wins", () => {
  const liveOld = {
    retail_block_close_with_held_bills: true,
    updated_at: "2026-12-19T10:00:00.000Z",
  };
  const localNewer = {
    retail_block_close_with_held_bills: false,
    updated_at: "2026-12-19T12:00:00.000Z",
  };
  const kept = preserveNewerHeldCloseSetting(localNewer, liveOld);
  assert.equal(kept.retail_block_close_with_held_bills, false);
  assert.equal(kept.updated_at, localNewer.updated_at);
  const liveNewer = {
    retail_block_close_with_held_bills: true,
    updated_at: "2026-12-19T14:00:00.000Z",
  };
  assert.equal(
    preserveNewerHeldCloseSetting(localNewer, liveNewer)
      .retail_block_close_with_held_bills,
    true,
  );
  assert.equal(preserveNewerHeldCloseSetting(null, liveOld), liveOld);
});


test("theme: newer offline owner theme survives sync, newer live theme wins", () => {
  const liveOld = {
    color_scheme: { light: { primary: "#9c4a44" } },
    updated_at: "2026-12-21T10:00:00.000Z",
  };
  const localNewer = {
    color_scheme: { light: { primary: "#4a6396" } },
    updated_at: "2026-12-21T12:00:00.000Z",
  };
  const kept = preserveNewerOwnerSettings(localNewer, liveOld);
  assert.deepEqual(kept.color_scheme, localNewer.color_scheme);
  const liveNewer = {
    color_scheme: { light: { primary: "#3f7d74" } },
    updated_at: "2026-12-21T14:00:00.000Z",
  };
  assert.deepEqual(
    preserveNewerOwnerSettings(localNewer, liveNewer).color_scheme,
    liveNewer.color_scheme,
  );
});

test("import heartbeat: onProgress fires per committed page with the running total (owner Dec 27)", async () => {
  const db = fakeDb();
  const fetchPage = async (table, opts) => {
    if (table === "products" && !opts.cursor) {
      return page(
        [{ id: "p1", tenant_id: LIVE_TENANT, sku: "1001", barcode: "111", name: "Tea" }],
        { hasMore: true, nextCursor: "c1" },
      );
    }
    if (table === "products") {
      return page([{ id: "p2", tenant_id: LIVE_TENANT, sku: "2002", barcode: "222", name: "Sugar" }]);
    }
    return page([]);
  };
  const seen = [];
  const res = await importLiveData({
    client: db,
    fetchPage,
    pageSize: 1,
    onProgress: (n) => seen.push(n),
  });
  assert.equal(res.counts.products, 2);
  // At least the two product pages reported, totals only grow,
  // and the last heartbeat equals the run's imported total.
  assert.ok(seen.length >= 2, `heartbeats: ${seen}`);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1]);
  assert.equal(seen.at(-1), res.imported);
});

test("archiveConflicts is bulk: one UPDATE per unique field per page, first value wins (owner Dec 27)", async () => {
  const db = fakeDb();
  const fetchPage = async (table) => {
    if (table === "products") {
      return page([
        { id: "p1", tenant_id: LIVE_TENANT, sku: "1001", barcode: "111", name: "Tea" },
        { id: "p2", tenant_id: LIVE_TENANT, sku: "1001", barcode: "222", name: "Tea Twin" },
        { id: "p3", tenant_id: LIVE_TENANT, sku: "3003", barcode: "333", name: "Rice" },
      ]);
    }
    return page([]);
  };
  await importLiveData({ client: db, fetchPage });
  const archiveUpdates = db.updates.filter((u) => u.sql.includes("UPDATE products tgt"));
  // sku + barcode = exactly two set-based updates for the page
  // (the old code issued one query per row per field = six).
  assert.equal(archiveUpdates.length, 2);
  const skuUpdate = archiveUpdates.find((u) => u.sql.includes("sku = s.archived"));
  assert.ok(skuUpdate, "sku archive update present");
  // Duplicate sku 1001 enters once (first row wins), values
  // travel as arrays, archived values ride alongside.
  assert.deepEqual(skuUpdate.params[0], ["1001", "3003"]);
  assert.deepEqual(skuUpdate.params[1], ["1001-OFFLINE-DEMO", "3003-OFFLINE-DEMO"]);
  assert.ok(skuUpdate.sql.includes("unnest"));
});

test("archive chain: a page holding a value AND its archived form cannot kill the import (owner Dec 28)", async () => {
  // The owner's real state, reproduced: the local seed holds
  // roles "owner"/"counter"; live carries those same roles
  // under different ids PLUS the rows an earlier import cycle
  // archived ("owner (offline demo)"). The old single bulk
  // rename landed the local "owner" holder exactly on
  // "owner (offline demo)" — which the same page then inserts
  // — and the page died on roles_tenant_id_name_key four
  // records into the first import, at "Preparing…", every
  // time. This stub simulates the local roles table and the
  // (tenant_id, name) unique constraint honestly: pass-1
  // renames are computed from the pre-statement snapshot, the
  // holder count and chain renames run against live state,
  // and the INSERT enforces the constraint like Postgres.
  const db = fakeDb();
  const localRoles = [
    { id: "local-owner", name: "owner" },
    { id: "local-counter", name: "counter" },
  ];
  const liveRoles = [
    { id: "live-owner", tenant_id: LIVE_TENANT, name: "owner" },
    { id: "live-owner-arch", tenant_id: LIVE_TENANT, name: "owner (offline demo)" },
    { id: "live-counter", tenant_id: LIVE_TENANT, name: "counter" },
    { id: "live-counter-arch", tenant_id: LIVE_TENANT, name: "counter (offline demo)" },
  ];
  const pairsOf = (params) => {
    // Archive-family params: [vals, (archived,) pkArrays..., tenantId]
    const hasArchived = Array.isArray(params[1]) && params[1].some((v) => typeof v === "string" && v.includes("offline demo") || v === null);
    const vals = params[0];
    const pks = hasArchived ? params[2] : params[1];
    return vals.map((v, i) => ({ v, pk: pks[i] }));
  };
  const holderIdx = (pairs) =>
    localRoles.filter((r) => pairs.some((p) => p.v === r.name && p.pk !== r.id));
  const baseQuery = db.query.bind(db);
  db.query = async (sql, params = []) => {
    if (sql.includes("FROM roles tgt")) {
      const n = holderIdx(pairsOf(params)).length;
      return { rows: [{ n }], rowCount: 1 };
    }
    if (sql.includes("UPDATE roles tgt")) {
      const pairs = pairsOf(params);
      if (sql.includes("SET name = s.archived")) {
        // Pass 1, Postgres statement semantics: matches are
        // read from the pre-update snapshot, then applied.
        const archivedById = new Map();
        for (const p of pairs) {
          for (const r of localRoles) {
            if (r.name === p.v && r.id !== p.pk) {
              archivedById.set(r.id, params[1][pairs.indexOf(p)]);
            }
          }
        }
        for (const [id, name] of archivedById) {
          if (localRoles.some((r) => r.id !== id && r.name === name)) {
            throw Object.assign(new Error('duplicate key value violates unique constraint "roles_tenant_id_name_key"'), { code: "23505" });
          }
        }
        for (const r of localRoles) {
          if (archivedById.has(r.id)) r.name = archivedById.get(r.id);
        }
        return { rows: [], rowCount: archivedById.size };
      }
      // Chain / unique renames act on the CURRENT value.
      const unique = sql.includes("left(tgt.id::text, 8)");
      for (const r of holderIdx(pairs)) {
        r.name = unique
          ? `${r.name} (offline demo) ${r.id.slice(0, 8)}`
          : `${r.name} (offline demo)`;
      }
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO roles")) {
      // Prepared rows travel as [id, tenant_id, name] triples.
      for (let i = 0; i < params.length; i += 3) {
        const [id, , name] = params.slice(i, i + 3);
        if (localRoles.some((r) => r.id !== id && r.name === name)) {
          throw Object.assign(new Error('duplicate key value violates unique constraint "roles_tenant_id_name_key"'), { code: "23505" });
        }
      }
      for (let i = 0; i < params.length; i += 3) {
        localRoles.push({ id: params[i], name: params[i + 2] });
      }
      db.inserts.push({ sql, params });
      return { rows: [], rowCount: liveRoles.length };
    }
    return baseQuery(sql, params);
  };
  const fetchPage = async (table) => {
    if (table === "roles") return page(liveRoles);
    return page([]);
  };
  const res = await importLiveData({ client: db, fetchPage });
  assert.equal(res.counts.roles, 4);
  // All four live roles landed; the two seed roles survive
  // only as doubly-archived leftovers, never as a clash.
  const names = localRoles.map((r) => r.name).sort();
  assert.deepEqual(names, [
    "counter",
    "counter (offline demo)",
    "counter (offline demo) (offline demo)",
    "owner",
    "owner (offline demo)",
    "owner (offline demo) (offline demo)",
  ]);
});
