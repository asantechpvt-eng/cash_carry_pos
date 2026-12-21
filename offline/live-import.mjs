// Live-data import for the offline main computer (owner
// Dec 15, 2026: "live data sara offline add products stock
// prices customers suppliers users settings, first full then
// delta, duplicate/mix na").
//
// First sync = full snapshot import of every allowlisted master
// table (46k+ products paginated, resumable per-table cursor).
// Every later sync = delta only (rows changed since the last
// snapshot). Live UUIDs are preserved and rows upsert by primary
// key, so re-running an import updates in place — it can never
// duplicate a product/customer/user or mix a second shop in:
// every row is mapped onto the one local tenant.
//
// The demo seed that ships for first-run testing is archived
// (renamed + deactivated, never deleted) as live rows arrive, so
// Demo Tea never sits beside real data; the local Waqas /
// Counter logins are preserved active beside the live users —
// lekin same name par nahi (owner Dec 19: live/offline hisaab
// alag, same name se kabhi user ban hi na sake). Live Counter 1
// aaye to offline Counter 1 duplicate login retire hota hai,
// uska hisaab (sales/session/drawer) move/merge nahi hota.

import { repairBranchMapping } from "./branch-repair.mjs";
import { healLocalLogins } from "./local-login-repair.mjs";
import { normalizeUserName } from "./user-name.mjs";

export const IMPORT_TABLES = [
  { table: "tenants", pk: ["id"] },
  { table: "branches", pk: ["id"] },
  { table: "roles", pk: ["id"] },
  { table: "retail_line_items", pk: ["id"] },
  { table: "retail_subcategories", pk: ["id"] },
  { table: "retail_product_groups", pk: ["id"] },
  { table: "departments", pk: ["id"], nullFields: ["manager_user_id"] },
  { table: "stock_locations", pk: ["id"] },
  { table: "suppliers", pk: ["id"] },
  { table: "retail_customer_types", pk: ["id"] },
  { table: "users", pk: ["id"], nullFields: ["section_id"] },
  { table: "user_credentials", pk: ["user_id"] },
  { table: "retail_salespersons", pk: ["id"] },
  { table: "customers", pk: ["id"], nullFields: ["merged_into_id"] },
  { table: "products", pk: ["id"] },
  { table: "product_units", pk: ["id"] },
  { table: "product_barcodes", pk: ["id"] },
  { table: "retail_branch_prices", pk: ["id"] },
  { table: "retail_customer_prices", pk: ["id"] },
  // Stock is a snapshot on every sync (under a thousand batches):
  // live qty wins after offline bills have pushed, and batches
  // gone from live are reconciled away locally.
  { table: "stock_batches", pk: ["id"], fullSnapshot: true },
  { table: "retail_banks", pk: ["id"] },
  // Money tables (slice C): same order as the server allowlist.
  // Accounts first (expense heads / receiving types), then
  // categories, Head Office accounts, session closes, expenses
  // and till movements — every FK target lands before its rows.
  { table: "accounts", pk: ["id"] },
  { table: "expense_categories", pk: ["id"] },
  { table: "h_office_accounts", pk: ["id"] },
  { table: "retail_cash_counts", pk: ["id"] },
  { table: "expenses", pk: ["id"], nullFields: ["journal_entry_id"] },
  { table: "retail_cash_movements", pk: ["id"], nullFields: ["journal_entry_id"] },
  // Ledger rows pull in full every sync (slice C): a payment
  // recorded on live with a BACKDATED business date carries a
  // past created_at, so a created_at delta would miss it forever
  // and khata would farq. Upsert by id + khata-mirror drop keep
  // it single; ledger row counts are small next to products.
  { table: "credit_transactions", pk: ["id"], fullSnapshot: true, nullFields: ["sale_id", "journal_entry_id"] },
  { table: "retail_grns", pk: ["id"], nullFields: ["po_id", "journal_entry_id"] },
  { table: "retail_grn_items", pk: ["id"] },
  { table: "retail_purchase_returns", pk: ["id"], nullFields: ["journal_entry_id"] },
  { table: "retail_purchase_return_lines", pk: ["id"] },
  { table: "supplier_transactions", pk: ["id"], fullSnapshot: true, nullFields: ["journal_entry_id"] },
  { table: "retail_schemes", pk: ["id"] },
  { table: "payment_methods", pk: ["id"] },
  { table: "tax_profiles", pk: ["id"] },
  { table: "retail_label_templates", pk: ["id"] },
  { table: "retail_receipt_designs", pk: ["tenant_id", "kind"] },
  { table: "loyalty_settings", pk: ["tenant_id"] },
  // printer_settings is per-PC (owner Dec 21: printer set tha,
  // ab nahi chal raha) — never import it over the local name.
  // Settings always pull in full (owner Dec 16: out-of-stock
  // popup offline nahi aya — retail_negative_stock_mode must
  // match live on every sync, not only when updated_at moves).
  { table: "tenant_settings", pk: ["tenant_id"], fullSnapshot: true },
  { table: "retail_role_permissions", pk: ["tenant_id", "role", "module"] },
  { table: "retail_user_permissions", pk: ["tenant_id", "user_id", "permission"] },
  // Repair passes: references that could not be set on the first
  // pass because their target table had not arrived yet.
  { table: "departments", pk: ["id"], key: "departments#repair" },
  { table: "customers", pk: ["id"], key: "customers#repair" },
];

// Secondary unique keys that a leftover demo/default local row
// could collide with. The local row is archived (renamed +
// deactivated), the live row always wins.
const UNIQUE_FIELDS = {
  branches: ["name"],
  roles: ["name"],
  stock_locations: ["name"],
  departments: ["name"],
  expense_categories: ["name"],
  accounts: ["code"],
  h_office_accounts: ["name"],
  payment_methods: ["name"],
  retail_banks: ["name"],
  retail_customer_types: ["name"],
  tax_profiles: ["name"],
  retail_line_items: ["name"],
  users: ["email", "staff_code"],
  products: ["sku", "barcode"],
  customers: ["phone_normalized", "card_no"],
};

function archivedValue(field, value) {
  const v = String(value);
  if (field === "email") return v.replace("@", "+offline-demo@");
  if (field === "sku" || field === "barcode" || field === "staff_code") return `${v}-OFFLINE-DEMO`;
  if (field === "phone_normalized" || field === "card_no") return null;
  return `${v} (offline demo)`;
}

async function localColumns(client, table) {
  const r = await client.query(
    `SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1`,
    [table],
  );
  return new Map(r.rows.map((row) => [row.column_name, row.data_type]));
}

async function archiveDemoSeed(client, tenantId) {
  // Exact demo-seed identities only — real local data is untouched.
  await client.query(
    `UPDATE branches SET name = 'Offline Demo Branch', is_active = false
      WHERE tenant_id = $1 AND name = 'Branch 1' AND code = 'MAIN'
        AND id NOT IN (SELECT branch_id FROM users WHERE tenant_id = $1 AND email NOT LIKE '%@offline.local')`,
    [tenantId],
  ).catch(() => {});
  // Roles of the local logins are NOT archived (owner Dec 16):
  // Waqas + Counter 1/2 local accounts must keep working after
  // import, logout included.
  await client.query(
    `UPDATE stock_locations SET name = 'Offline Demo Store', is_active = false
      WHERE tenant_id = $1 AND name = 'Main Store'`,
    [tenantId],
  ).catch(() => {});
  await client.query(
    `UPDATE products
        SET sku = sku || '-OFFLINE-DEMO', barcode = barcode || '-OFFLINE-DEMO',
            is_active = false
      WHERE tenant_id = $1 AND sku IN ('1001', '1002')
        AND name IN ('Demo Tea 250g', 'Demo Sugar 1kg')`,
    [tenantId],
  ).catch(() => {});
  await client.query(
    `UPDATE retail_schemes SET is_active = false
      WHERE tenant_id = $1 AND name LIKE 'Default discount — Demo %'`,
    [tenantId],
  ).catch(() => {});
}

async function archiveConflicts(client, spec, tenantId, rows, columns) {
  const fields = (UNIQUE_FIELDS[spec.table] ?? []).filter((f) => columns.has(f));
  if (!fields.length) return;
  const hasActive = columns.has("is_active");
  for (const row of rows) {
    for (const field of fields) {
      const value = row[field];
      if (value == null || value === "") continue;
      const pkWhere = spec.pk.map((c, i) => `${c}::text <> $${i + 3}`).join(" AND ");
      const match =
        spec.table === "retail_banks" && field === "name"
          ? "lower(btrim(name)) = lower(btrim($2))"
          : `${field}::text = $2`;
      await client.query(
        `UPDATE ${spec.table}
            SET ${field} = $1 ${hasActive ? ", is_active = false" : ""}
          WHERE tenant_id = $${spec.pk.length + 3} AND ${match} AND ${pkWhere}`,
        [
          archivedValue(field, value),
          String(value),
          ...spec.pk.map((c) => String(row[c])),
          tenantId,
        ],
      );
    }
  }
}

function rowValues(spec, row, columns, localTenantId) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (key.startsWith("__") || !columns.has(key)) continue;
    out[key] = value;
  }
  if (columns.has("tenant_id")) out.tenant_id = localTenantId;
  if (spec.table === "tenants") out.id = localTenantId;
  for (const field of spec.nullFields ?? []) {
    if (columns.has(field)) out[field] = null;
  }
  if (spec.table === "stock_batches" && columns.has("offline_imported")) {
    out.offline_imported = true;
  }
  if (spec.table === "user_credentials") {
    // A live lockout must not lock the owner out offline.
    if (columns.has("failed_login_count")) out.failed_login_count = 0;
    if (columns.has("locked_until")) out.locked_until = null;
  }
  for (const [key, value] of Object.entries(out)) {
    const type = columns.get(key);
    if (value != null && typeof value === "object" && (type === "jsonb" || type === "json")) {
      out[key] = JSON.stringify(value);
    }
  }
  return out;
}

/** Till-identity collision (mix audit Dec 17, C1): the local
 *  seed logins (Waqas 99, Counter 1/2) already hold the till
 *  numbers the live users arrive with, and the partial unique
 *  index users_tenant_till_counter_no_uidx (migration 246)
 *  rejects the whole users upsert batch — first import rolled
 *  back and sync was dead. The live user always wins the till:
 *  a different local row holding that number has it nulled
 *  (the seed login itself stays active; ensureTillCounterNo
 *  assigns it the next free identity in its role range on next
 *  use, so its records never mix into the live till). Within
 *  one incoming batch the first row keeps a duplicated number
 *  and later duplicates arrive with NULL instead of aborting
 *  the batch. Pure part exported for the guard test. */
export function dedupeTillCounterNos(rows) {
  const seen = new Set();
  return rows.map((row) => {
    const till = row.till_counter_no;
    if (till == null) return row;
    if (seen.has(till)) return { ...row, till_counter_no: null };
    seen.add(till);
    return row;
  });
}

/** Same-name duplicate live se aaye to doosra active user nahi
 *  banega (owner Dec 19). Batch ke andar pehla naam jeet-ta hai;
 *  baad wala duplicate row history ke liye rehta hai lekin
 *  inactive + bina till seat ke aata hai, taake uska hisaab
 *  pehle wale ke drawer mein mix na ho. Pure, guard-tested. */
export function dedupeUserNames(rows) {
  const seen = new Set();
  return rows.map((row) => {
    // Soft-deleted row naam claim nahi karta — delete ke baad
    // wohi naam ka naya user active aa sakta hai.
    if (String(row.email ?? "").startsWith("deleted-")) return row;
    const key = normalizeUserName(row.full_name);
    if (!key) return row;
    if (seen.has(key)) {
      return { ...row, is_active: false, till_counter_no: null };
    }
    seen.add(key);
    return row;
  });
}

/** Incoming live user ka naam kisi local (offline) user se mile
 *  to local duplicate login retire: inactive, seat free, email
 *  archive — naam aur hisaab history bilkul nahi chheri jati
 *  (sales/session/drawer jahan thay wahin alag). Live row apni
 *  identity/seat ke saath aata hai; do active same-name user
 *  kabhi nahi bante. */
async function retireLocalUserNameConflicts(client, tenantId, prepared, columns) {
  if (!columns.has("full_name")) return;
  const local = await client.query(
    `SELECT id, full_name, email, is_active FROM users WHERE tenant_id = $1`,
    [tenantId],
  ).catch(() => ({ rows: [] }));
  if (!local.rows.length) return;
  for (const row of prepared) {
    if (String(row.email ?? "").startsWith("deleted-")) continue;
    const key = normalizeUserName(row.full_name);
    if (!key) continue;
    for (const other of local.rows) {
      if (String(other.id) === String(row.id)) continue;
      if (normalizeUserName(other.full_name) !== key) continue;
      const email = String(other.email ?? "");
      const archivedEmail = email.endsWith("@offline.local")
        && !email.includes("+offline-demo@")
        ? email.replace("@", "+offline-demo@")
        : email || null;
      await client.query(
        `UPDATE users
            SET is_active = false, till_counter_no = NULL, email = $2
          WHERE tenant_id = $3 AND id::text = $1`,
        [String(other.id), archivedEmail, tenantId],
      );
    }
  }
}

/** Held-bill close block setting (252, owner Dec 19): tenant
 *  settings pull in full on every sync, so an owner change made
 *  on the offline main computer would silently revert to the
 *  live value at the next sync. The newer change wins: when the
 *  local settings row was updated after the incoming live row,
 *  the local toggle (and its updated_at, so the next pull does
 *  not revert it either) is preserved. A later live change has
 *  a newer updated_at and arrives normally. Pure, guard-tested. */
const OWNER_TOGGLE_COLUMNS = [
  "retail_block_close_with_held_bills",
  // Theme (owner Dec 21): owner ne offline main par theme select
  // ki ho to sync use live ki purani theme se revert na kare;
  // newer change jeet-ta hai, live change offline aa jata hai.
  "color_scheme",
];

export function preserveNewerOwnerSettings(local, incoming) {
  if (!local || !incoming) return incoming;
  const present = OWNER_TOGGLE_COLUMNS.filter(
    (col) => local[col] !== undefined,
  );
  if (!present.length) return incoming;
  const localAt = Date.parse(local.updated_at ?? "");
  const incomingAt = Date.parse(incoming.updated_at ?? "");
  if (!Number.isFinite(localAt) || !Number.isFinite(incomingAt)) return incoming;
  if (localAt <= incomingAt) return incoming;
  const kept = { ...incoming, updated_at: local.updated_at };
  for (const col of present) kept[col] = local[col];
  return kept;
}

export function preserveNewerHeldCloseSetting(local, incoming) {
  return preserveNewerOwnerSettings(local, incoming);
}

async function archiveTillConflicts(client, tenantId, prepared, columns) {
  if (!columns.has("till_counter_no")) return;
  for (const row of prepared) {
    if (row.till_counter_no == null) continue;
    await client.query(
      `UPDATE users SET till_counter_no = NULL
        WHERE tenant_id = $3 AND till_counter_no = $1 AND id::text <> $2`,
      [row.till_counter_no, String(row.id), tenantId],
    );
  }
}

/** Khata double after sync (mix audit Dec 17, C5): an offline
 *  credit bill writes local credit row A (sale_id = the local
 *  sale); pushing it makes the live server write row B, and the
 *  next pull used to import B beside A — the customer's balance
 *  doubled. The pull route now tags each credit row with the
 *  client_ref of the sale that created it (__sale_client_ref);
 *  a row whose bill already exists locally IS row A, so it is
 *  skipped and the local row stays the single record. A credit
 *  row for a bill punched on live (no local sale) imports
 *  normally, so live khata still arrives. */
async function dropLocalKhataMirrors(client, rows) {
  const refs = [
    ...new Set(rows.map((r) => r.__sale_client_ref).filter(Boolean)),
  ];
  if (!refs.length) return rows;
  const local = await client
    .query(
      `SELECT client_ref FROM retail_sales WHERE client_ref = ANY($1::text[])`,
      [refs],
    )
    .catch(() => ({ rows: [] }));
  const localRefs = new Set(local.rows.map((r) => r.client_ref));
  if (!localRefs.size) return rows;
  return rows.filter(
    (r) => !r.__sale_client_ref || !localRefs.has(r.__sale_client_ref),
  );
}

/** Session-close mirrors (slice C): the same drawer close can
 *  exist under two UUIDs — the offline close row and the live
 *  bucket row the receiver updated. Pulling the live copy beside
 *  the local one would double the counted row, its Cash
 *  Shortage expense and its close deposit. So a pulled count
 *  whose bucket (branch + counter + date) already exists locally
 *  under another id merges INTO that local row (figures exact),
 *  the id map rewrites source_cash_count_id on the expense /
 *  movement rows that follow, and a pulled shortage expense or
 *  close deposit whose local linked row already exists is the
 *  mirror — dropped, the local row stays the single record. */
async function mergeCashCountMirrors(client, tenantId, rows, idMaps) {
  const out = [];
  for (const row of rows) {
    const date = String(row.business_date ?? "").slice(0, 10);
    if (!date || row.counter_no == null) {
      out.push(row);
      continue;
    }
    const local = await client
      .query(
        `SELECT id FROM retail_cash_counts
          WHERE tenant_id = $1 AND counter_no = $2
            AND business_date = $3::date
            AND branch_id IS NOT DISTINCT FROM $4
            AND id::text <> $5
          ORDER BY created_at DESC LIMIT 1`,
        [tenantId, row.counter_no, date, row.branch_id ?? null, String(row.id)],
      )
      .catch(() => ({ rows: [] }));
    if (local.rows[0]) {
      idMaps.retail_cash_counts.set(String(row.id), String(local.rows[0].id));
      out.push({ ...row, id: local.rows[0].id });
    } else {
      out.push(row);
    }
  }
  return out;
}

async function dropCloseLinkedMirrors(client, spec, rows, idMaps) {
  const out = [];
  for (const row of rows) {
    let next = row;
    const sourceId = row.source_cash_count_id
      ? idMaps.retail_cash_counts.get(String(row.source_cash_count_id)) ??
        String(row.source_cash_count_id)
      : null;
    if (sourceId && sourceId !== String(row.source_cash_count_id)) {
      next = { ...row, source_cash_count_id: sourceId };
    }
    if (sourceId) {
      const local = await client
        .query(
          `SELECT id FROM ${spec.table}
            WHERE source_cash_count_id = $1 AND id::text <> $2 LIMIT 1`,
          [sourceId, String(row.id)],
        )
        .catch(() => ({ rows: [] }));
      if (local.rows[0]) continue;
    }
    out.push(next);
  }
  return out;
}

async function upsertBatch(client, spec, tenantId, rows, idMaps) {
  if (!rows.length) return 0;
  const columns = await localColumns(client, spec.table);
  if (!columns.size) throw new Error(`local table missing: ${spec.table}`);
  let incoming = rows;
  if (spec.table === "retail_cash_counts" && idMaps) {
    incoming = await mergeCashCountMirrors(client, tenantId, incoming, idMaps);
  }
  if (
    (spec.table === "expenses" || spec.table === "retail_cash_movements") &&
    idMaps
  ) {
    incoming = await dropCloseLinkedMirrors(client, spec, incoming, idMaps);
    if (!incoming.length) return 0;
  }
  if (spec.table === "credit_transactions") {
    incoming = await dropLocalKhataMirrors(client, incoming);
    if (!incoming.length) return 0;
  }
  if (
    spec.table === "tenant_settings" &&
    OWNER_TOGGLE_COLUMNS.some((col) => columns.has(col))
  ) {
    const toggleCols = OWNER_TOGGLE_COLUMNS.filter((col) =>
      columns.has(col),
    );
    const local = await client
      .query(
        `SELECT ${toggleCols.join(", ")}, updated_at
           FROM tenant_settings WHERE tenant_id = $1`,
        [tenantId],
      )
      .catch(() => ({ rows: [] }));
    incoming = incoming.map((row) =>
      preserveNewerOwnerSettings(local.rows[0] ?? null, row),
    );
  }
  let prepared = incoming.map((row) => rowValues(spec, row, columns, tenantId));
  if (spec.table === "users") {
    prepared = dedupeUserNames(dedupeTillCounterNos(prepared));
  }
  const cols = Object.keys(prepared[0]).filter((c) => columns.has(c));
  await archiveConflicts(client, spec, tenantId, prepared, columns);
  if (spec.table === "users") {
    await retireLocalUserNameConflicts(client, tenantId, prepared, columns);
    await archiveTillConflicts(client, tenantId, prepared, columns);
  }
  const values = [];
  const tuples = prepared.map((row) => {
    const marks = cols.map((c) => {
      values.push(row[c] ?? null);
      return `$${values.length}`;
    });
    return `(${marks.join(", ")})`;
  });
  const updates = cols
    .filter((c) => !spec.pk.includes(c) && !(spec.nullFields ?? []).includes(c))
    .map((c) => `${c} = EXCLUDED.${c}`)
    .join(", ");
  await client.query(
    `INSERT INTO ${spec.table} (${cols.join(", ")}) VALUES ${tuples.join(", ")}
     ON CONFLICT (${spec.pk.join(", ")})
     ${updates ? `DO UPDATE SET ${updates}` : "DO NOTHING"}`,
    values,
  );
  return prepared.length;
}

// fetchPage(table, { since, until, cursor, limit }) must resolve
// to the pull API response { rows, hasMore, nextCursor,
// snapshotAt, sourceTenantId }.
export async function importLiveData({ client, fetchPage, log = () => {}, pageSize = 1000 }) {
  await client.query(
    `ALTER TABLE offline_sync_state
       ADD COLUMN IF NOT EXISTS source_tenant_id uuid,
       ADD COLUMN IF NOT EXISTS full_import_completed_at timestamptz,
       ADD COLUMN IF NOT EXISTS import_progress jsonb`,
  );
  await client.query(
    `ALTER TABLE stock_batches
       ADD COLUMN IF NOT EXISTS offline_imported boolean NOT NULL DEFAULT false`,
  ).catch(() => {});
  const tenant = await client.query(
    `SELECT id FROM tenants WHERE slug IN ('cashcarry', 'offline-demo')
      ORDER BY slug LIMIT 1`,
  );
  if (!tenant.rowCount) throw new Error("local shop not set up yet");
  const localTenantId = tenant.rows[0].id;
  const state = (
    await client.query(
      `SELECT last_pull_at, source_tenant_id, full_import_completed_at, import_progress
         FROM offline_sync_state WHERE id = 1`,
    )
  ).rows[0] ?? {};
  const mode = state.full_import_completed_at && state.last_pull_at ? "delta" : "full";
  const since = mode === "delta" ? new Date(state.last_pull_at).toISOString() : null;
  let progress =
    state.import_progress && state.import_progress.mode === mode
      ? state.import_progress
      : { mode, snapshotAt: null, tables: {} };
  let snapshotAt = progress.snapshotAt ?? null;
  let sourceTenantId = state.source_tenant_id ?? null;
  const counts = {};
  const idMaps = { retail_cash_counts: new Map() };

  if (mode === "full" && !Object.keys(progress.tables).length) {
    await archiveDemoSeed(client, localTenantId);
  }

  for (const spec of IMPORT_TABLES) {
    const key = spec.key ?? spec.table;
    const saved = progress.tables[key] ?? { cursor: null, done: false, count: 0 };
    if (saved.done) {
      counts[key] = saved.count;
      continue;
    }
    let cursor = saved.cursor ?? null;
    let count = saved.count ?? 0;
    let snapshotIds = saved.ids ?? [];
    for (;;) {
      const page = await fetchPage(spec.table, {
        since: spec.fullSnapshot ? null : since,
        until: snapshotAt,
        cursor,
        limit: pageSize,
      });
      if (!page || page.ok === false) {
        throw new Error(`live import ${spec.table}: ${page?.error || "no response"}`);
      }
      if (snapshotAt && page.snapshotAt !== snapshotAt) {
        throw new Error(`live import ${spec.table}: snapshot changed mid-import`);
      }
      snapshotAt = page.snapshotAt;
      if (sourceTenantId && page.sourceTenantId !== sourceTenantId) {
        throw new Error("live import: server shop changed — import stopped, nothing mixed");
      }
      sourceTenantId = page.sourceTenantId;
      cursor = page.nextCursor ?? null;
      const done = !page.hasMore;
      if (spec.fullSnapshot) {
        snapshotIds = [...snapshotIds, ...(page.rows ?? []).map((r) => String(r.id))];
      }
      await client.query("BEGIN");
      try {
        count += await upsertBatch(client, spec, localTenantId, page.rows ?? [], idMaps);
        // Ledger full-snapshot reconcile (owner Dec 21, 2026:
        // offline reset ke baad suppliers ka record 0 nahi hua):
        // rows deleted on live (e.g. Data Reset) must also leave
        // the offline ledger, or the old balance stays forever.
        // Pull only runs after the outbox push completes, so a
        // local row missing from live here is a live deletion,
        // never an unpushed offline entry.
        if (
          spec.fullSnapshot &&
          done &&
          (spec.table === "credit_transactions" ||
            spec.table === "supplier_transactions")
        ) {
          await client.query(
            `DELETE FROM ${spec.table}
              WHERE tenant_id = $1
                AND NOT (id::text = ANY($2::text[]))`,
            [localTenantId, snapshotIds],
          );
        }
        if (spec.fullSnapshot && done && spec.table === "stock_batches") {
          await client.query(
            `DELETE FROM stock_batches
              WHERE tenant_id = $1 AND offline_imported = true
                AND NOT (id::text = ANY($2::text[]))`,
            [localTenantId, snapshotIds],
          ).catch(() => {});
        }
        progress = {
          mode,
          snapshotAt,
          tables: {
            ...progress.tables,
            [key]: { cursor, done, count, ...(spec.fullSnapshot ? { ids: snapshotIds } : {}) },
          },
        };
        await client.query(
          `UPDATE offline_sync_state
              SET import_progress = $1, source_tenant_id = $2
            WHERE id = 1`,
          [JSON.stringify(progress), sourceTenantId],
        );
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      }
      log(`[sync] ${mode} import ${spec.table}: ${count}`);
      if (done) break;
    }
    counts[key] = count;
  }

  await client.query("BEGIN");
  try {
    if (mode === "full") {
      // Demo products are archived, but the local logins (Waqas
      // owner + Counter 1/2, login.txt) are PRESERVED active —
      // deactivating them broke logout->login (owner Dec 16).
      await client.query(
        `UPDATE products SET is_active = false
          WHERE tenant_id = $1 AND sku LIKE '%-OFFLINE-DEMO'`,
        [localTenantId],
      ).catch(() => {});
    }
    // Local logins preserved/healed on every import (owner Dec 16).
    await healLocalLogins(client, localTenantId);
    // Branch mapping (owner Dec 16): rows still pointing at the
    // archived seed branch (or no branch) map onto live Branch 1,
    // so no screen can land on "Branch not found" after import.
    await repairBranchMapping(client, localTenantId);
    await client.query(
      `UPDATE offline_sync_state
          SET last_pull_at = $1, import_progress = NULL,
              source_tenant_id = $2,
              full_import_completed_at = COALESCE(full_import_completed_at, $1)
        WHERE id = 1`,
      [snapshotAt, sourceTenantId],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  }
  const imported = Object.values(counts).reduce((a, b) => a + b, 0);
  return { mode, imported, counts, snapshotAt, sourceTenantId };
}
