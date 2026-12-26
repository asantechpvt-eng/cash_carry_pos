// Master + record sync receivers (owner Dec 22, 2026): offline
// master edits and record work land on live exact and once,
// newer change wins with the loser logged, device settings
// never travel, and identities never merge.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  OfflineSyncParkError,
  receiveOfflineMaster,
} from "./offline-master-sync.ts";
import { receiveOfflineRecord } from "./offline-record-sync.ts";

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

const COLUMNS = [
  "id", "tenant_id", "name", "sku", "barcode", "email", "staff_code",
  "phone_normalized", "card_no", "code", "is_active", "till_counter_no",
  "full_name", "updated_at", "created_at", "color_scheme",
  "cashier_printer_name", "kitchen_printer_name", "user_id",
  "password_hash", "failed_login_count", "locked_until", "role",
  "module", "permission", "kind",
];

test("master upsert: newer offline product lands, tenant pinned", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: {
      table: "products",
      pk: { id: uuid(1) },
      changedAt: "2026-12-22T12:00:00.000Z",
      row: {
        id: uuid(1), tenant_id: "offline-tenant", sku: "9001",
        name: "Offline Tea", updated_at: "2026-12-22T12:00:00.000Z",
      },
    },
  });
  assert.equal(out.duplicate, false);
  const insert = client.queries.find((q) => q.sql.includes("INSERT INTO products"));
  assert.ok(insert);
  assert.ok(insert.params.includes(TENANT), "tenant pinned to live shop");
  assert.ok(!insert.params.includes("offline-tenant"));
});

test("master conflict: newer live row wins, offline loser logged, queue drains", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("SELECT * FROM products")) {
      return [{ id: uuid(1), sku: "9001", name: "Live Tea", updated_at: "2026-12-22T13:00:00.000Z" }];
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: {
      table: "products",
      pk: { id: uuid(1) },
      changedAt: "2026-12-22T12:00:00.000Z",
      row: { id: uuid(1), sku: "9001", name: "Offline Tea", updated_at: "2026-12-22T12:00:00.000Z" },
    },
  });
  assert.equal(out.duplicate, true);
  assert.equal(out.conflict?.winner, "live");
  assert.ok(client.queries.some((q) => q.sql.includes("INSERT INTO sync_conflicts")));
  assert.ok(!client.queries.some((q) => q.sql.includes("INSERT INTO products")));
});

test("master tie: same updated_at, different content — live wins, no overwrite (Owner 2 Dec 27)", async () => {
  // The night's sync pushed the offline computer's old DELETED copy
  // of Owner 2 (same Dec-18 updated_at as the live row, whose
  // reactivation had not bumped updated_at) and the old fall-through
  // upsert deactivated him mid-session — every API answered 401
  // "Not signed in" while his open page still showed his name.
  const T = "2026-12-18T20:49:36.270Z";
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("SELECT * FROM users")) {
      return [{
        id: uuid(7), tenant_id: TENANT, full_name: "Owner 2",
        email: "owner2@alkareemcashandcarry.local", staff_code: "O002",
        is_active: true, till_counter_no: 98, updated_at: T,
      }];
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: {
      table: "users",
      pk: { id: uuid(7) },
      changedAt: "2026-12-26T21:52:00.000Z",
      row: {
        id: uuid(7), tenant_id: TENANT, full_name: "Owner 2",
        email: "deleted-1797626925566-owner2@alkareemcashandcarry.local",
        staff_code: "O002", is_active: false, till_counter_no: null,
        updated_at: T,
      },
    },
  });
  assert.equal(out.duplicate, true);
  assert.equal(out.conflict?.winner, "live");
  assert.ok(client.queries.some((q) => q.sql.includes("INSERT INTO sync_conflicts")));
  assert.ok(!client.queries.some((q) => q.sql.includes("INSERT INTO users")));
});

test("master Date-object updated_at: pg Date on the live row still beats a stale string copy (Owner 2 third time, Dec 27)", async () => {
  // ROOT CAUSE of the third deactivation: node-pg returns
  // timestamptz as JS Date objects. The old ts() only parsed
  // strings, so the live row's updated_at became NaN, every
  // newer-wins comparison silently failed, and the receiver fell
  // through to the upsert — the stale deleted copy overwrote a
  // repair whose updated_at WAS bumped. Mock clients in the older
  // tests returned strings, which is why they never caught it.
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("SELECT * FROM users")) {
      return [{
        id: uuid(7), tenant_id: TENANT, full_name: "Owner 2",
        email: "owner2@alkareemcashandcarry.local", staff_code: "O002",
        is_active: true, till_counter_no: 98,
        updated_at: new Date("2026-12-27T03:04:00.000Z"),
      }];
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: {
      table: "users",
      pk: { id: uuid(7) },
      changedAt: "2026-12-27T04:00:00.000Z",
      row: {
        id: uuid(7), tenant_id: TENANT, full_name: "Owner 2",
        email: "deleted-1797626925566-owner2@alkareemcashandcarry.local",
        staff_code: "O002", is_active: false, till_counter_no: null,
        updated_at: "2026-12-18T20:49:36.270Z",
      },
    },
  });
  assert.equal(out.duplicate, true);
  assert.equal(out.conflict?.winner, "live");
  assert.ok(client.queries.some((q) => q.sql.includes("INSERT INTO sync_conflicts")));
  assert.ok(!client.queries.some((q) => q.sql.includes("INSERT INTO users")));
});

test("master users freeze: even a NEWER offline copy cannot change an existing live user (owner Dec 27)", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("SELECT * FROM users")) {
      return [{
        id: uuid(7), tenant_id: TENANT, full_name: "Owner 2",
        email: "owner2@alkareemcashandcarry.local", staff_code: "O002",
        is_active: true, till_counter_no: 98,
        updated_at: new Date("2026-12-27T03:04:00.000Z"),
      }];
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: {
      table: "users",
      pk: { id: uuid(7) },
      changedAt: "2026-12-27T05:00:00.000Z",
      row: {
        id: uuid(7), tenant_id: TENANT, full_name: "Owner 2 Renamed",
        email: "owner2@alkareemcashandcarry.local",
        staff_code: "O002", is_active: true, till_counter_no: 98,
        updated_at: "2026-12-27T05:00:00.000Z",
      },
    },
  });
  assert.equal(out.duplicate, true);
  assert.equal(out.conflict?.winner, "live");
  assert.ok(!client.queries.some((q) => q.sql.includes("INSERT INTO users")));
});

test("master users freeze: sync tombstone never deletes an existing live user", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("SELECT * FROM users")) {
      return [{
        id: uuid(7), tenant_id: TENANT, full_name: "Owner 2",
        is_active: false, updated_at: new Date("2026-12-20T00:00:00.000Z"),
      }];
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: { table: "users", pk: { id: uuid(7) }, changedAt: "2026-12-27T05:00:00.000Z", deleted: true },
  });
  assert.equal(out.duplicate, true);
  assert.ok(!client.queries.some((q) => q.sql.includes("DELETE FROM users")));
});

test("master Date-object updated_at on products: live Date beats older offline string", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("SELECT * FROM products")) {
      return [{ id: uuid(1), sku: "9001", name: "Live Tea", updated_at: new Date("2026-12-22T13:00:00.000Z") }];
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: {
      table: "products",
      pk: { id: uuid(1) },
      changedAt: "2026-12-22T14:00:00.000Z",
      row: { id: uuid(1), sku: "9001", name: "Offline Tea", updated_at: "2026-12-22T12:00:00.000Z" },
    },
  });
  assert.equal(out.duplicate, true);
  assert.equal(out.conflict?.winner, "live");
  assert.ok(!client.queries.some((q) => q.sql.includes("INSERT INTO products")));
});

test("master tie tombstone: delete at the same timestamp as the live edit does not delete", async () => {
  const T = "2026-12-22T12:00:00.000Z";
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("SELECT * FROM products")) {
      return [{ id: uuid(3), sku: "9003", name: "Live Tea", updated_at: T }];
    }
    return [];
  });
  const out = await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: { table: "products", pk: { id: uuid(3) }, changedAt: T, deleted: true },
  });
  assert.equal(out.duplicate, true);
  assert.ok(!client.queries.some((q) => q.sql.includes("DELETE FROM products")));
});

test("master delete tombstone: newer delete wins, newer edit revives", async () => {
  const mk = (existingAt: string) =>
    fakeClient((sql) => {
      if (sql.includes("information_schema")) {
        return COLUMNS.map((column_name) => ({ column_name }));
      }
      if (sql.includes("SELECT * FROM customers")) {
        return [{ id: uuid(2), updated_at: existingAt }];
      }
      return [];
    });
  const payload = {
    table: "customers",
    pk: { id: uuid(2) },
    deleted: true,
    row: null,
    changedAt: "2026-12-22T12:00:00.000Z",
  };
  const deleted = await receiveOfflineMaster(mk("2026-12-22T11:00:00.000Z") as never, {
    tenantId: TENANT, payload,
  });
  assert.equal(deleted.duplicate, false);
  const revived = await receiveOfflineMaster(mk("2026-12-22T13:00:00.000Z") as never, {
    tenantId: TENANT, payload,
  });
  assert.equal(revived.duplicate, true);
  assert.equal(revived.conflict?.winner, "live");
});

test("master settings: printer columns stripped even if sent", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    return [];
  });
  await receiveOfflineMaster(client as never, {
    tenantId: TENANT,
    payload: {
      table: "tenant_settings",
      pk: { tenant_id: "offline-tenant" },
      changedAt: "2026-12-22T12:00:00.000Z",
      row: {
        tenant_id: "offline-tenant", color_scheme: "soft-blue",
        cashier_printer_name: "POS-80", updated_at: "2026-12-22T12:00:00.000Z",
      },
    },
  });
  const insert = client.queries.find((q) => q.sql.includes("INSERT INTO tenant_settings"));
  assert.ok(insert);
  assert.ok(!insert.sql.includes("cashier_printer_name"));
  assert.ok(insert.params.includes("soft-blue"));
  assert.ok(insert.params.includes(TENANT));
});

test("master natural-key clash parks instead of merging identities", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    if (sql.includes("AS pk0 FROM products")) return [{ pk0: uuid(99) }];
    return [];
  });
  await assert.rejects(
    receiveOfflineMaster(client as never, {
      tenantId: TENANT,
      payload: {
        table: "products",
        pk: { id: uuid(1) },
        changedAt: "2026-12-22T12:00:00.000Z",
        row: { id: uuid(1), sku: "9001", name: "Tea", updated_at: "2026-12-22T12:00:00.000Z" },
      },
    }),
    (e: unknown) => e instanceof OfflineSyncParkError && /same sku/.test(e.message),
  );
});

// --- record receivers -----------------------------------------------------

function recordDeps(journal: { journalEntryId: string | null } = { journalEntryId: uuid(500) }) {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      journalPurchaseReturn: async () => { calls.push("journal"); return journal; },
      journalPurchaseReturnReversal: async () => { calls.push("reversal"); return journal; },
      audit: async () => {},
    },
  };
}

test("purchase return sent: stock deducted exact, claim journalled, re-push duplicate", async () => {
  const state = { existing: null as Row | null, deducted: 0 };
  const client = fakeClient((sql, params) => {
    if (sql.includes("FROM products")) return [{ id: uuid(10), cost_paisa: 100 }];
    if (sql.includes("FROM retail_purchase_returns WHERE id")) {
      return state.existing ? [state.existing] : [];
    }
    if (sql.includes("FROM suppliers")) return [{ id: uuid(20) }];
    if (sql.includes("FROM stock_batches") && sql.includes("qty_on_hand > 0")) {
      return [{ id: uuid(30), qty_on_hand: 50 }];
    }
    if (sql.includes("UPDATE stock_batches SET qty_on_hand = qty_on_hand -")) {
      state.deducted += Number(params[0]);
      return [];
    }
    if (sql.includes("INSERT INTO retail_purchase_returns")) {
      state.existing = { id: uuid(40), status: "sent", return_no: "RTV-7", total_claim_paisa: 250000 };
      return [];
    }
    return [];
  });
  const { deps, calls } = recordDeps();
  const payload = {
    id: uuid(40), returnNo: "RTV-7", status: "sent",
    supplierId: uuid(20), supplierName: "Supplier A",
    totalClaimPaisa: 250000, sentAt: "2026-12-22T10:00:00.000Z",
    lines: [{ id: uuid(41), productId: uuid(10), qty: 5, costPaisa: 50000, claimPaisa: 250000 }],
  };
  const first = await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "purchase_return",
    action: "upsert", payload, deps: deps as never,
  });
  assert.equal(first.duplicate, false);
  assert.equal(state.deducted, 5);
  assert.deepEqual(calls, ["journal"]);
  const second = await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "purchase_return",
    action: "upsert", payload, deps: deps as never,
  });
  assert.equal(second.duplicate, true);
  assert.equal(state.deducted, 5, "stock never deducted twice");
});

test("purchase return cancelled after sync: stock back, reversal journalled", async () => {
  let added = 0;
  const client = fakeClient((sql, params) => {
    if (sql.includes("FROM products")) return [{ id: uuid(10), cost_paisa: 100 }];
    if (sql.includes("FROM retail_purchase_returns WHERE id")) {
      return [{ id: uuid(40), status: "sent", return_no: "RTV-7", total_claim_paisa: 250000 }];
    }
    if (sql.includes("UPDATE stock_batches SET qty_on_hand = qty_on_hand +")) {
      added += Number(params[0]);
      return [];
    }
    if (sql.includes("FROM stock_batches")) return [{ id: uuid(30) }];
    return [];
  });
  const { deps, calls } = recordDeps();
  const out = await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "purchase_return",
    action: "upsert",
    payload: {
      id: uuid(40), returnNo: "RTV-7", status: "cancelled",
      supplierId: uuid(20), supplierName: "Supplier A", totalClaimPaisa: 250000,
      lines: [{ id: uuid(41), productId: uuid(10), batchId: uuid(30), qty: 5, costPaisa: 50000, claimPaisa: 250000 }],
    },
    deps: deps as never,
  });
  assert.equal(out.duplicate, false);
  assert.equal(added, 5);
  assert.deepEqual(calls, ["reversal"]);
});

test("stock adjustment applies once; held bill newer wins and delete respects edit", async () => {
  const seen = new Set<string>();
  let deducted = 0;
  const client = fakeClient((sql, params) => {
    if (sql.includes("FROM retail_stock_adjustments WHERE id")) {
      return seen.has("adj") ? [{ id: uuid(50) }] : [];
    }
    if (sql.includes("INSERT INTO retail_stock_adjustments")) { seen.add("adj"); return []; }
    if (sql.includes("FROM products")) return [{ id: uuid(10), cost_paisa: 100 }];
    if (sql.includes("qty_on_hand > 0")) return [{ id: uuid(30), qty_on_hand: 20 }];
    if (sql.includes("qty_on_hand = qty_on_hand -")) { deducted += Number(params[0]); return []; }
    if (sql.includes("FROM retail_held_receipts WHERE id")) {
      return [{ id: uuid(60), updated_at: "2026-12-22T13:00:00.000Z" }];
    }
    return [];
  });
  const { deps } = recordDeps();
  const adj = {
    id: uuid(50), productId: uuid(10), qtyDelta: -3,
    reasonCode: "damage", createdAt: "2026-12-22T10:00:00.000Z",
  };
  await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "stock_adjustment",
    action: "upsert", payload: adj, deps: deps as never,
  });
  const again = await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "stock_adjustment",
    action: "upsert", payload: adj, deps: deps as never,
  });
  assert.equal(again.duplicate, true);
  assert.equal(deducted, 3);

  const heldOld = await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "held_receipt",
    action: "upsert",
    payload: { id: uuid(60), bill: { lines: [] }, updatedAt: "2026-12-22T12:00:00.000Z" },
    deps: deps as never,
  });
  assert.equal(heldOld.conflict?.winner, "live");
  const heldDeleteOld = await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "held_receipt",
    action: "delete",
    payload: { id: uuid(60), deleted: true, deletedAt: "2026-12-22T12:30:00.000Z" },
    deps: deps as never,
  });
  assert.equal(heldDeleteOld.conflict?.winner, "live", "newer live edit survives older delete");
});

test("session open never reopens a closed drawer", async () => {
  const client = fakeClient((sql) => {
    if (sql.includes("FROM retail_cash_counts")) {
      return [{ id: uuid(70), counted_cash_paisa: 1234500, float_paisa: 500000, updated_at: "2026-12-22T23:00:00.000Z" }];
    }
    return [];
  });
  const { deps } = recordDeps();
  const out = await receiveOfflineRecord(client as never, {
    tenantId: TENANT, syncUserId: uuid(1), entity: "session_open",
    action: "upsert",
    payload: {
      id: uuid(71), counterNo: 1, businessDate: "2026-12-22",
      floatPaisa: 500000, updatedAt: "2026-12-22T08:00:00.000Z",
    },
    deps: deps as never,
  });
  assert.equal(out.duplicate, true);
  assert.ok(!client.queries.some((q) => q.sql.includes("INSERT INTO retail_cash_counts")));
  assert.ok(!client.queries.some((q) => q.sql.includes("UPDATE retail_cash_counts")));
});

test("live sync settings normalize: defaults all ON, bad interval repaired", async () => {
  const { normalizeOfflineSyncSettings, SYNC_CATEGORY_IDS } =
    await import("./offline-sync-settings.ts");
  const s = normalizeOfflineSyncSettings({
    intervalMinutes: 7,
    categories: { sales: { pull: false }, bogus: { pull: false } },
  });
  assert.equal(s.intervalMinutes, 5);
  assert.equal(s.syncEnabled, true);
  assert.equal(s.categories.sales.pull, false);
  assert.equal(s.categories.sales.push, true);
  assert.deepEqual(Object.keys(s.categories), [...SYNC_CATEGORY_IDS]);
});

test("master batch: rows land together, a parked row keeps its own slot", async () => {
  const { receiveOfflineMasterBatch } = await import("./offline-master-sync.ts");
  const client = fakeClient((sql) => {
    if (sql.includes("information_schema")) {
      return COLUMNS.map((column_name) => ({ column_name }));
    }
    return [];
  });
  const results = await receiveOfflineMasterBatch(client as never, {
    tenantId: TENANT,
    payloads: [
      {
        table: "products",
        pk: { id: uuid(11) },
        changedAt: "2026-12-27T12:00:00.000Z",
        row: { id: uuid(11), sku: "7001", name: "Batch Tea", updated_at: "2026-12-27T12:00:00.000Z" },
      },
      {
        // Unknown table -> OfflineSyncParkError inside its
        // savepoint; the batch must carry it as a per-row
        // failure, never abort the rows around it.
        table: "not_a_sync_table",
        pk: { id: uuid(12) },
        changedAt: "2026-12-27T12:00:00.000Z",
        row: { id: uuid(12) },
      },
      {
        table: "products",
        pk: { id: uuid(13) },
        changedAt: "2026-12-27T12:00:00.000Z",
        row: { id: uuid(13), sku: "7002", name: "Batch Coffee", updated_at: "2026-12-27T12:00:00.000Z" },
      },
    ],
  });
  assert.equal(results.length, 3);
  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false);
  assert.equal(results[1].status, 422);
  assert.match(results[1].error ?? "", /does not sync/);
  assert.equal(results[2].ok, true);
  const inserts = client.queries.filter((q) => q.sql.includes("INSERT INTO products"));
  assert.equal(inserts.length, 2, "both good rows inserted around the parked one");
  const rollbacks = client.queries.filter((q) => q.sql.includes("ROLLBACK TO SAVEPOINT"));
  assert.equal(rollbacks.length, 1, "only the parked row rolled back to its savepoint");
});
