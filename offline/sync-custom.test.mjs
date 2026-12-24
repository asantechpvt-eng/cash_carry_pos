// Sync customization (owner Dec 22, 2026): per-category
// direction toggles gate the REAL sync paths both ways, default
// all ON, OFF never loses data, newer change wins with a
// conflict log, and live/offline end with the same data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SYNC_CATEGORIES,
  SYNC_CATEGORY_IDS,
  SYNC_MODES,
  categoryForMasterTable,
  firstSyncPendingForServer,
  normalizeCategorySettings,
  normalizeSyncRequest,
  normalizeSyncSettings,
  pendingByCategory,
  pullEnabled,
  pushEnabled,
  syncServerOrigin,
} from "./sync-categories.mjs";
import { importLiveData, IMPORT_TABLES } from "./live-import.mjs";
import { pushOutbox } from "./sync.mjs";
import { refreshMasterPayloads, stripDeviceColumns } from "./master-queue.mjs";
import { queueLocalRecords } from "./record-queue.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("default is everything ON both ways; corrupt settings never stop sync", () => {
  const cats = normalizeCategorySettings(null);
  assert.deepEqual(Object.keys(cats), SYNC_CATEGORY_IDS);
  for (const id of SYNC_CATEGORY_IDS) {
    assert.deepEqual(cats[id], { pull: true, push: true }, id);
  }
  const settings = normalizeSyncSettings({ categories: { sales: { pull: false }, bogus: 1 } });
  assert.equal(settings.categories.sales.pull, false);
  assert.equal(settings.categories.sales.push, true);
  assert.equal(settings.categories.products.pull, true);
  assert.equal(settings.syncEnabled, true);
  assert.equal(settings.autoSync, true);
});

test("toggles gate real paths: pull tables, push entities, master tables", () => {
  const cats = normalizeCategorySettings({
    products: { pull: false, push: true },
    sales: { pull: true, push: false },
    money: { pull: false, push: false },
  });
  assert.equal(pullEnabled(cats, "products"), false);
  assert.equal(pullEnabled(cats, "retail_sales"), true);
  assert.equal(pullEnabled(cats, "expenses"), false);
  assert.equal(pullEnabled(cats, "tenants"), true, "shop identity always pulls");
  assert.equal(pullEnabled(cats, "branches"), true);
  assert.equal(pushEnabled(cats, "sale"), false);
  assert.equal(pushEnabled(cats, "sale_void"), false);
  assert.equal(pushEnabled(cats, "expense"), false);
  assert.equal(pushEnabled(cats, "grn"), true);
  assert.equal(pushEnabled(cats, "master", { table: "products" }), true);
  assert.equal(pushEnabled(cats, "master", { table: "customers" }), true);
  assert.equal(pushEnabled(cats, "master", { table: "accounts" }), false);
  assert.equal(pushEnabled(cats, "master", { table: "printer_settings" }), false);
  assert.equal(categoryForMasterTable("tenant_settings"), "settings");
});

test("pending counts group per category incl. master tables", () => {
  const pending = pendingByCategory([
    { entity: "sale", n: 3 },
    { entity: "expense", n: 2 },
    { entity: "master", payload: { table: "products" }, n: 5 },
    { entity: "master", payload: { table: "users" }, n: 1 },
    { entity: "held_receipt", n: 1 },
    { entity: "unknown_thing", n: 9 },
  ]);
  assert.equal(pending.sales, 3);
  assert.equal(pending.money, 2);
  assert.equal(pending.products, 5);
  assert.equal(pending.users, 1);
  assert.equal(pending.held, 1);
  assert.equal(pending.stock, 0);
});

test("parity: desktop ids, popup UI, server allowlist and receivers agree", () => {
  const main = read("./desktop/main.cjs");
  for (const id of SYNC_CATEGORY_IDS) assert.ok(main.includes(`"${id}"`), `desktop ${id}`);
  const ui = read("../apps/app/app/components/SyncCategories.tsx");
  for (const cat of SYNC_CATEGORIES) {
    assert.ok(ui.includes(`id: "${cat.id}"`), `ui ${cat.id}`);
    assert.ok(ui.includes(cat.label), `ui label ${cat.label}`);
  }
  // Every category pull table is allowlisted server-side AND
  // imported client-side; every push entity has a receiver.
  const allowlist = read("../apps/app/lib/offline-sync-tables.ts");
  const importTables = new Set(IMPORT_TABLES.map((t) => t.table));
  for (const cat of SYNC_CATEGORIES) {
    for (const table of cat.pullTables) {
      assert.ok(allowlist.includes(`table: "${table}"`), `allowlist ${table}`);
      assert.ok(importTables.has(table), `import ${table}`);
    }
  }
  const masterReceiver = read("../apps/app/lib/offline-master-sync.ts");
  for (const cat of SYNC_CATEGORIES) {
    for (const table of cat.masterTables) {
      assert.ok(masterReceiver.includes(`${table}:`), `master receiver ${table}`);
    }
  }
  const moneyReceiver = read("../apps/app/lib/offline-money-sync.ts");
  const recordReceiver = read("../apps/app/lib/offline-record-sync.ts");
  for (const cat of SYNC_CATEGORIES) {
    for (const entity of cat.pushEntities) {
      assert.ok(
        entity === "sale" ||
          moneyReceiver.includes(`"${entity}"`) ||
          recordReceiver.includes(`"${entity}"`),
        `receiver ${entity}`,
      );
    }
  }
  // Printer/device settings are in no category, either way.
  const allTables = SYNC_CATEGORIES.flatMap((c) => [...c.pullTables, ...c.masterTables]);
  assert.ok(!allTables.includes("printer_settings"));
  assert.deepEqual(stripDeviceColumns("tenant_settings", {
    color_scheme: "soft-blue", cashier_printer_name: "POS-80",
  }), { color_scheme: "soft-blue" });
});

// --- import gating / watermarks / mirrors -------------------------------

const LOCAL_TENANT = "local-tenant";
const LIVE_TENANT = "live-tenant";

function fakeDb(overrides = {}) {
  const db = {
    inserts: [],
    deletes: [],
    conflicts: [],
    state: {
      last_pull_at: "2026-12-20T00:00:00.000Z",
      source_tenant_id: LIVE_TENANT,
      full_import_completed_at: "2026-12-15T00:00:00.000Z",
      import_progress: null,
      category_pull_at: {},
    },
    localSalesByRef: new Map(),
    localUpdatedAt: new Map(),
    fkPresent: null, // null = everything present
    async query(sql, params = []) {
      if (sql.startsWith("ALTER TABLE") || sql.startsWith("CREATE TABLE")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM tenants WHERE slug")) {
        return { rows: [{ id: LOCAL_TENANT }], rowCount: 1 };
      }
      if (sql.includes("FROM offline_sync_state")) {
        return { rows: [{ ...db.state }], rowCount: 1 };
      }
      if (sql.includes("information_schema.columns")) {
        const cols = [
          "id", "tenant_id", "name", "code", "is_active", "email", "staff_code",
          "sku", "barcode", "kind", "role", "module", "user_id", "permission",
          "offline_imported", "failed_login_count", "locked_until",
          "manager_user_id", "section_id", "merged_into_id", "sale_id",
          "journal_entry_id", "po_id", "account_id", "qty_on_hand",
          "password_hash", "pin_hash", "updated_at", "created_at",
          "till_counter_no", "customer_id", "amount_paisa", "full_name",
          "client_ref", "invoice_no", "printed_invoice_no", "branch_id",
          "counter_no", "cashier_user_id", "total_paisa", "status",
          "product_id", "unit_id", "qty", "return_no", "return_id",
          "sale_item_id", "cashier_printer_name", "kitchen_printer_name",
          "color_scheme", "held_by", "device_key", "bill", "supplier_id",
          "category_id", "bank_id", "h_office_account_id", "account_head_id",
          "salesperson_id", "payment_bank_id", "voided_by", "created_by",
          "location_id", "department_id", "group_id", "subcategory_id",
          "customer_type_id", "role_id", "counted_by", "count_id",
          "transfer_item_id", "batch_id",
        ];
        return { rows: cols.map((column_name) => ({ column_name, data_type: "text" })), rowCount: cols.length };
      }
      if (sql.includes("INSERT INTO offline_sync_conflicts")) {
        db.conflicts.push(params);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("id::text AS id FROM")) {
        const ids = params[0] ?? [];
        const present = db.fkPresent
          ? ids.filter((id) => db.fkPresent.has(String(id)))
          : ids;
        return { rows: present.map((id) => ({ id: String(id) })), rowCount: present.length };
      }
      if (sql.includes("AS pk, updated_at FROM")) {
        const table = sql.match(/FROM (\w+)/)[1];
        const rows = (params[0] ?? [])
          .filter((id) => db.localUpdatedAt.has(`${table}:${id}`))
          .map((id) => ({ pk: String(id), updated_at: db.localUpdatedAt.get(`${table}:${id}`) }));
        return { rows, rowCount: rows.length };
      }
      if (sql.includes("FROM retail_sales") && sql.includes("client_ref = $2")) {
        const id = db.localSalesByRef.get(params[1]);
        return { rows: id ? [{ id }] : [], rowCount: id ? 1 : 0 };
      }
      if (sql.includes("FROM retail_sales WHERE client_ref")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT id, full_name, email, is_active FROM users")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("INSERT INTO")) {
        db.inserts.push({ sql, params });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("DELETE FROM")) {
        db.deletes.push({ sql, params });
        return { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("UPDATE offline_sync_state")) {
        if (sql.includes("import_progress = $1")) {
          db.state.import_progress = JSON.parse(params[0]);
        }
        if (sql.includes("full_import_completed_at = CASE WHEN $4")) {
          db.state.last_pull_at = params[0] ?? db.state.last_pull_at;
          db.state.import_progress = null;
          db.state.category_pull_at = JSON.parse(params[2] ?? "{}");
        }
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    ...overrides,
  };
  return db;
}

function page(rows, snapshotAt) {
  return { ok: true, rows, hasMore: false, nextCursor: null, snapshotAt, sourceTenantId: LIVE_TENANT };
}

test("category pull OFF skips its tables, watermark stays, ON catches up exact delta", async () => {
  const db = fakeDb();
  const calls = [];
  const fetchPage = async (table, opts) => {
    calls.push({ table, since: opts.since });
    return page([], "2026-12-22T10:00:00.000Z");
  };
  const off = await importLiveData({
    client: db, fetchPage,
    categories: { products: { pull: false, push: true } },
  });
  assert.ok(!calls.some((c) => c.table === "products"), "products not fetched");
  assert.ok(calls.some((c) => c.table === "customers"), "other categories still sync");
  assert.ok(off.skippedCategories.includes("products"));
  assert.equal(db.state.category_pull_at.products, undefined, "watermark held");
  assert.equal(db.state.category_pull_at.customers, "2026-12-22T10:00:00.000Z");

  calls.length = 0;
  await importLiveData({
    client: db, fetchPage: async (table, opts) => {
      calls.push({ table, since: opts.since });
      return page([], "2026-12-22T11:00:00.000Z");
    },
  });
  const productCall = calls.find((c) => c.table === "products");
  assert.equal(productCall.since, null, "never-pulled category catches up in full");
  const customerCall = calls.find((c) => c.table === "customers");
  assert.equal(customerCall.since, "2026-12-22T10:00:00.000Z", "delta from its watermark");
});

test("newer local change wins on pull and is conflict-logged", async () => {
  const db = fakeDb();
  db.localUpdatedAt.set("products:p1", "2026-12-22T12:00:00.000Z");
  const fetchPage = async (table) =>
    page(
      table === "products"
        ? [{ id: "p1", tenant_id: LIVE_TENANT, sku: "1", name: "Old live name", updated_at: "2026-12-22T10:00:00.000Z" }]
        : [],
      "2026-12-22T13:00:00.000Z",
    );
  const result = await importLiveData({ client: db, fetchPage });
  assert.equal(result.counts.products, 0, "older live row not applied");
  assert.equal(db.conflicts.length, 1);
  assert.equal(db.conflicts[0][1], "products");
  assert.equal(db.conflicts[0][3], "offline");
});

test("live copy of an offline bill is skipped, live bill arrives exact", async () => {
  const db = fakeDb();
  db.localSalesByRef.set("offline-ref-1", "local-sale-1");
  const fetchPage = async (table) => {
    if (table === "retail_sales") {
      return page([
        { id: "live-copy", tenant_id: LIVE_TENANT, client_ref: "offline-ref-1", branch_id: "b1", counter_no: 1, cashier_user_id: "u1", invoice_no: 10, total_paisa: 50000, status: "completed", updated_at: "2026-12-22T10:00:00.000Z" },
        { id: "live-sale-2", tenant_id: LIVE_TENANT, client_ref: null, branch_id: "b1", counter_no: 1, cashier_user_id: "u1", invoice_no: 11, total_paisa: 75000, status: "completed", updated_at: "2026-12-22T10:05:00.000Z" },
      ], "2026-12-22T13:00:00.000Z");
    }
    if (table === "retail_sale_items") {
      return page([
        { id: "item-copy", tenant_id: LIVE_TENANT, sale_id: "live-copy", product_id: "p1", qty: 1 },
        { id: "item-2", tenant_id: LIVE_TENANT, sale_id: "live-sale-2", product_id: "p1", qty: 2 },
      ], "2026-12-22T13:00:00.000Z");
    }
    return page([], "2026-12-22T13:00:00.000Z");
  };
  const result = await importLiveData({ client: db, fetchPage });
  assert.equal(result.counts.retail_sales, 1, "only the true live bill lands");
  assert.equal(result.counts.retail_sale_items, 1, "mirror lines skipped");
  const saleInsert = db.inserts.find((i) => i.sql.includes("INSERT INTO retail_sales"));
  assert.ok(saleInsert.params.includes("live-sale-2"));
  assert.ok(!saleInsert.params.includes("live-copy"));
});

test("FK-held rows hold the category watermark instead of being dropped", async () => {
  const db = fakeDb();
  db.fkPresent = new Set(["b1"]); // cashier u-missing not present
  const fetchPage = async (table) =>
    page(
      table === "retail_sales"
        ? [{ id: "live-sale-9", tenant_id: LIVE_TENANT, branch_id: "b1", counter_no: 1, cashier_user_id: "u-missing", invoice_no: 9, total_paisa: 100, status: "completed", updated_at: "2026-12-22T10:00:00.000Z" }]
        : [],
      "2026-12-22T13:00:00.000Z",
    );
  const result = await importLiveData({ client: db, fetchPage });
  assert.equal(result.counts.retail_sales, 0);
  assert.ok(result.heldCategories.includes("sales"));
  assert.equal(db.state.category_pull_at.sales, undefined, "watermark held for catch-up");
});

test("ledger and held reconcile wait while offline work is unpushed", async () => {
  const db = fakeDb();
  const fetchPage = async () => page([], "2026-12-22T13:00:00.000Z");
  await importLiveData({
    client: db, fetchPage, reconcileLedgers: false, reconcileHeld: false,
  });
  assert.ok(!db.deletes.some((d) => d.sql.includes("credit_transactions")));
  assert.ok(!db.deletes.some((d) => d.sql.includes("retail_held_receipts")));

  const db2 = fakeDb();
  await importLiveData({ client: db2, fetchPage });
  assert.ok(db2.deletes.some((d) => d.sql.includes("credit_transactions")));
  assert.ok(db2.deletes.some((d) => d.sql.includes("retail_held_receipts")));
});

test("pushOutbox allow filter: OFF category stays queued, ON rows drain past it", async () => {
  const rows = [
    { id: "1", entity: "master", entity_id: "p1", payload: { table: "products" }, attempts: 0 },
    { id: "2", entity: "sale", entity_id: "s1", payload: {}, attempts: 0 },
    { id: "3", entity: "expense", entity_id: "e1", payload: {}, attempts: 0 },
  ];
  const synced = new Set();
  const client = {
    async query(sql, params = []) {
      if (sql.includes("ALTER TABLE")) return { rows: [], rowCount: 0 };
      if (sql.includes("payload ->> 'table' AS table_name")) {
        return {
          rows: rows.filter((r) => !synced.has(r.id)).map((r) => ({
            id: r.id, entity: r.entity, table_name: r.payload.table ?? null,
          })),
          rowCount: 0,
        };
      }
      if (sql.includes("id = ANY")) {
        return { rows: rows.filter((r) => params[0].includes(r.id)), rowCount: 0 };
      }
      if (sql.startsWith("UPDATE offline_outbox SET synced_at")) {
        synced.add(params[0]);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("count(*)")) {
        return { rows: [{ n: rows.length - synced.size }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const cats = normalizeCategorySettings({ products: { pull: true, push: false } });
  const sent = [];
  const result = await pushOutbox(
    client,
    async (row) => { sent.push(row.entity); return { ok: true }; },
    100,
    { allow: (row) => pushEnabled(cats, row.entity, row.payload) },
  );
  assert.deepEqual(sent, ["sale", "expense"]);
  assert.equal(result.remaining, 1, "products change stays queued, not lost");
});

test("master refresh: device columns stripped, demo dropped, delete tombstoned", async () => {
  const updates = [];
  const deletes = [];
  const client = {
    async query(sql, params = []) {
      if (sql.startsWith("UPDATE offline_outbox")) { updates.push(params); return { rows: [], rowCount: 1 }; }
      if (sql.startsWith("DELETE FROM offline_outbox")) { deletes.push(params); return { rows: [], rowCount: 1 }; }
      if (sql.includes("FROM offline_outbox")) {
        return {
          rows: [
            { id: "o1", entity_id: "t1", payload: { table: "tenant_settings", pk: { tenant_id: "t1" }, changedAt: "2026-12-22T10:00:00.000Z" } },
            { id: "o2", entity_id: "u1", payload: { table: "users", pk: { id: "u1" }, changedAt: "2026-12-22T10:00:00.000Z" } },
            { id: "o3", entity_id: "p9", payload: { table: "products", pk: { id: "p9" }, changedAt: "2026-12-22T10:00:00.000Z" } },
          ],
          rowCount: 3,
        };
      }
      if (sql.includes("FROM tenant_settings")) {
        return { rows: [{ tenant_id: "t1", color_scheme: "soft-blue", cashier_printer_name: "POS-80", kitchen_printer_name: "Bar" }], rowCount: 1 };
      }
      if (sql.includes("FROM users")) {
        return { rows: [{ id: "u1", email: "owner@offline.local" }], rowCount: 1 };
      }
      if (sql.includes("FROM products")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
  };
  await refreshMasterPayloads(client, () => {});
  assert.equal(deletes.length, 1, "demo login never travels");
  const settingsPayload = JSON.parse(updates.find((u) => u[0] === "o1")[1]);
  assert.equal(settingsPayload.row.color_scheme, "soft-blue");
  assert.equal(settingsPayload.row.cashier_printer_name, undefined);
  const tombstone = JSON.parse(updates.find((u) => u[0] === "o3")[1]);
  assert.equal(tombstone.deleted, true);
  assert.equal(tombstone.row, null);
});

test("record queue gates by category and queues held deletes", async () => {
  const queued = [];
  const client = {
    async query(sql, params = []) {
      if (sql.includes("ALTER TABLE")) return { rows: [], rowCount: 0 };
      if (sql.includes("FROM retail_purchase_returns")) {
        return { rows: [{ id: "pr1", tenant_id: "t", status: "sent", return_no: "RTV-1", supplier_name: "S", total_claim_paisa: 100 }], rowCount: 1 };
      }
      if (sql.includes("FROM retail_held_receipts ORDER BY")) {
        return { rows: [{ id: "h1", tenant_id: "t", bill: { lines: [] } }], rowCount: 1 };
      }
      if (sql.includes("entity = 'held_receipt'") && sql.includes("NOT EXISTS")) {
        return { rows: [{ entity_id: "h-gone", tenant_id: "t", branch_id: null }], rowCount: 1 };
      }
      if (sql.includes("FROM offline_outbox WHERE entity")) return { rows: [], rowCount: 0 };
      if (sql.startsWith("INSERT INTO offline_outbox")) {
        queued.push(params);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const cats = normalizeCategorySettings({ purchases: { pull: true, push: false } });
  await queueLocalRecords(client, cats, () => {});
  const entities = queued.map((q) => q[2] ?? q[1]);
  assert.ok(!JSON.stringify(queued).includes("pr1"), "purchase return push OFF: not queued");
  assert.ok(JSON.stringify(queued).includes("h1"), "held bill queued");
  assert.ok(JSON.stringify(queued).includes("h-gone"), "held delete queued");
  void entities;
});

test("sync settings newer-wins decision both ways", async () => {
  const { decideSettingsWinner, reconcileSyncSettings } =
    await import("./sync-settings-sync.mjs");
  const file = { syncEnabled: true, autoSync: true, intervalMinutes: 5, categories: {}, updatedAt: "2026-12-22T12:00:00.000Z" };
  assert.equal(decideSettingsWinner(file, { syncEnabled: true }, "2026-12-22T11:00:00.000Z"), "file");
  assert.equal(decideSettingsWinner(file, { syncEnabled: true }, "2026-12-22T13:00:00.000Z"), "row");
  assert.equal(decideSettingsWinner({ ...file, updatedAt: null }, { syncEnabled: true }, "2026-12-22T11:00:00.000Z"), "row");
  assert.equal(decideSettingsWinner(file, null, null), "file");
  assert.equal(decideSettingsWinner({ ...file, updatedAt: null }, null, null), "none");
  void reconcileSyncSettings;
  // Live lib category ids parity with the canonical list.
  const liveLib = read("../apps/app/lib/offline-sync-settings.ts");
  for (const id of SYNC_CATEGORY_IDS) assert.ok(liveLib.includes(`"${id}"`), `live lib ${id}`);
  // Settings control plane always travels both ways.
  const cats = normalizeCategorySettings({ settings: { pull: false, push: false } });
  assert.equal(pullEnabled(cats, "offline_sync_settings"), true);
  assert.equal(pushEnabled(cats, "master", { table: "offline_sync_settings" }), true);
  assert.equal(pullEnabled(cats, "tenant_settings"), false);
});

test("explicit choice: auto never first-imports; buttons/request run once", async () => {
  const { decideSyncRun, normalizeSyncRequest, allCategoriesOn } =
    await import("./sync-categories.mjs");
  // Auto before first import: wait, import nothing.
  assert.deepEqual(
    decideSyncRun({ mode: "auto", fullImportCompletedAt: null }),
    { wait: true, reason: "waiting-import-choice" },
  );
  // Auto after first import: delta selected only.
  assert.equal(
    decideSyncRun({ mode: "auto", fullImportCompletedAt: "2026-12-22T10:00:00Z" }).mode,
    "selected",
  );
  // Explicit buttons run their mode even before first import.
  for (const mode of ["selected", "import-all", "full-everything"]) {
    assert.equal(decideSyncRun({ mode, fullImportCompletedAt: null }).mode, mode);
  }
  // Live request honoured once, then not again.
  const req = { mode: "import-all", requestedAt: "2026-12-22T15:00:00.000Z" };
  assert.equal(
    decideSyncRun({ mode: "auto", fullImportCompletedAt: null, syncRequest: req }).mode,
    "import-all",
  );
  assert.equal(
    decideSyncRun({
      mode: "auto", fullImportCompletedAt: "2026-12-22T16:00:00Z",
      syncRequest: req, handledRequestAt: req.requestedAt,
    }).mode,
    "selected",
  );
  assert.equal(normalizeSyncRequest({ mode: "bogus", requestedAt: req.requestedAt }), null);
  for (const id of SYNC_CATEGORY_IDS) {
    assert.deepEqual(allCategoriesOn()[id], { pull: true, push: true });
  }
  // Popup/connect/tray never import by themselves (source pins).
  const main = read("./desktop/main.cjs");
  assert.ok(!main.includes("Connect & Import"), "no connect-and-import");
  assert.ok(main.includes("Sync Options…"), "menu opens options popup");
  assert.ok(main.includes('syncNow(false, "auto")'), "timer/startup are auto delta");
  const shell = read("../apps/app/app/components/AppShell.tsx");
  assert.ok(shell.includes("Import All from Live"));
  assert.ok(shell.includes("Full Everything"));
  assert.ok(shell.includes("nothing starts by itself"));
  assert.ok(!shell.includes("Connect & Import Live Data"));
});

test("first sync is per-server and Upload First Time is manual-only (owner Dec 24)", () => {
  // Origin normalisation: scheme + host + port, no path/case noise.
  assert.equal(syncServerOrigin("https://POS.akcc.pk/"), "https://pos.akcc.pk");
  assert.equal(syncServerOrigin("pos.akcc.pk"), "https://pos.akcc.pk");
  assert.equal(syncServerOrigin(""), null);
  assert.equal(syncServerOrigin(null), null);
  const done = "2026-12-24T00:00:00.000Z";
  // Never imported at all -> pending.
  assert.equal(firstSyncPendingForServer({ fullImportCompletedAt: null, stateServerUrl: null, serverUrl: "https://pos.akcc.pk" }), true);
  // Completed against the SAME server -> not pending.
  assert.equal(firstSyncPendingForServer({ fullImportCompletedAt: done, stateServerUrl: "https://pos.akcc.pk", serverUrl: "https://pos.akcc.pk/" }), false);
  // Completed against the OLD subdomain -> pending again on the new one.
  assert.equal(firstSyncPendingForServer({ fullImportCompletedAt: done, stateServerUrl: "https://cashcarry.asanaipos.com", serverUrl: "https://pos.akcc.pk" }), true);
  // Legacy stamp with no recorded server: only the default host counts.
  assert.equal(firstSyncPendingForServer({ fullImportCompletedAt: done, stateServerUrl: null, serverUrl: "https://pos.akcc.pk" }), true);
  // Upload First Time exists as a mode but a live-side sync
  // request can never trigger it (manual-only by construction).
  assert.ok(SYNC_MODES.includes("upload-first"));
  assert.equal(normalizeSyncRequest({ mode: "upload-first", requestedAt: done }), null);
  const worker = read("./sync-worker.mjs");
  assert.ok(worker.includes('runMode === "upload-first"'), "worker has the upload-first branch");
  assert.ok(worker.includes("queueAllMasters"), "upload-first queues every master row");
  const shell = read("../apps/app/app/components/AppShell.tsx");
  assert.ok(shell.includes("Upload All to Live (Offline to Online)"), "popup offers the full upload with its direction in the name");
});

test("GAP-B: manual Sync Now upgrades to a fresh bigger live request; handled only in its mode", async () => {
  const { decideSyncRun } = await import("./sync-categories.mjs");
  const req = { mode: "import-all", requestedAt: "2026-12-24T10:00:00.000Z" };
  const done = "2026-12-24T09:00:00.000Z";
  // Manual selected + fresh import-all request -> run import-all.
  const upgraded = decideSyncRun({ mode: "selected", fullImportCompletedAt: done, syncRequest: req, handledRequestAt: null });
  assert.equal(upgraded.mode, "import-all");
  assert.equal(upgraded.request.requestedAt, req.requestedAt);
  // Manual full-everything keeps its own mode (not downgraded).
  assert.equal(decideSyncRun({ mode: "full-everything", fullImportCompletedAt: done, syncRequest: req, handledRequestAt: null }).mode, "full-everything");
  // Already-handled request does not upgrade anything.
  assert.equal(decideSyncRun({ mode: "selected", fullImportCompletedAt: done, syncRequest: req, handledRequestAt: req.requestedAt }).mode, "selected");
  // A selected-mode request never upgrades.
  const selReq = { mode: "selected", requestedAt: "2026-12-24T11:00:00.000Z" };
  assert.equal(decideSyncRun({ mode: "selected", fullImportCompletedAt: done, syncRequest: selReq, handledRequestAt: null }).mode, "selected");
});
