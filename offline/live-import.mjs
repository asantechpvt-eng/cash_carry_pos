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
import {
  DEVICE_SETTING_COLUMNS,
  categoryForPullTable,
  normalizeCategorySettings,
  pullEnabled,
} from "./sync-categories.mjs";
import { logSyncConflict } from "./master-queue.mjs";
import {
  TOMBSTONE_SKIP_TABLES,
  advanceTombstoneCursor,
  decideTombstone,
  encodeTombstoneCursor,
  orderTombstonesForApply,
} from "./sync-tombstones.mjs";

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
  // Price overrides are a full snapshot with reconcile
  // (owner Dec 27, 2026): the live save replaces the whole
  // override set, so a delta-by-id pull could never see an
  // override REMOVED on live — the stale row stayed on this
  // computer forever beside its replacement and the till
  // could price from the dead row. The set is small (only
  // products with a branch/customer override), so every sync
  // pulls it whole and rows that arrived from live but are
  // gone there are reconciled away — a price changed or
  // removed on live is exact on this computer after one sync.
  { table: "retail_branch_prices", pk: ["id"], fullSnapshot: true },
  { table: "retail_customer_prices", pk: ["id"], fullSnapshot: true },
  // Stock is a snapshot on every sync (under a thousand batches):
  // live qty wins after offline bills have pushed, and batches
  // gone from live are reconciled away locally.
  { table: "stock_batches", pk: ["id"], fullSnapshot: true },
  // Stock records (owner Dec 22): record-only pull, quantities
  // ride the batch snapshot so nothing double-moves.
  { table: "retail_stock_adjustments", pk: ["id"], nullFields: ["batch_id", "count_id"] },
  { table: "retail_stock_counts", pk: ["id"] },
  { table: "retail_stock_count_lines", pk: ["id"], nullFields: ["batch_id"] },
  { table: "stock_transfers", pk: ["id"] },
  { table: "stock_transfer_items", pk: ["id"], nullFields: ["batch_id"] },
  { table: "stock_transfer_batches", pk: ["id"] },
  // Sales & returns (owner Dec 22): live bills arrive offline
  // exact; the live copy of an offline-origin bill is recognised
  // by client_ref and skipped, never duplicated.
  { table: "retail_sales", pk: ["id"] },
  { table: "retail_sale_items", pk: ["id"] },
  { table: "retail_sale_returns", pk: ["id"] },
  { table: "retail_sale_return_items", pk: ["id"] },
  { table: "retail_banks", pk: ["id"] },
  // Money tables (slice C): same order as the server allowlist.
  // Accounts first (expense heads / receiving types), then
  // categories, Head Office accounts, session closes, expenses
  // and till movements — every FK target lands before its rows.
  { table: "accounts", pk: ["id"] },
  { table: "expense_categories", pk: ["id"] },
  { table: "h_office_accounts", pk: ["id"] },
  { table: "retail_cash_counts", pk: ["id"] },
  // Held bills (owner Dec 22): full snapshot + reconcile, so a
  // hold resumed/discarded on live leaves offline too.
  { table: "retail_held_receipts", pk: ["id"], fullSnapshot: true },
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
  { table: "offline_sync_settings", pk: ["tenant_id"], fullSnapshot: true, nullFields: ["updated_by"] },
  { table: "retail_role_permissions", pk: ["tenant_id", "role", "module"] },
  { table: "retail_user_permissions", pk: ["tenant_id", "user_id", "permission"] },
  // Repair passes: references that could not be set on the first
  // pass because their target table had not arrived yet.
  { table: "departments", pk: ["id"], key: "departments#repair" },
  { table: "customers", pk: ["id"], key: "customers#repair" },
];

const PULL_PK_BY_TABLE = new Map(
  IMPORT_TABLES.map((s) => [s.table, s.pk]),
);

/**
 * Apply the live -> offline delete channel (owner Dec 27,
 * 2026: record-level delete dono taraf). Tombstones arrive
 * through the pull route's "__tombstones" pseudo-table in
 * (deleted_at, id) order inside this run's snapshot; each is
 * decided by the pure planner in sync-tombstones.mjs and the
 * stored cursor only advances over the longest resolved
 * prefix, so an unappliable delete is retried next sync —
 * never lost, never echoed (the whole phase runs under
 * app.sync_import=1, so the local capture triggers stay
 * silent and nothing travels back).
 */
async function applyPulledTombstones({
  client, fetchPage, log, snapshotAt, sourceTenantId, storedCursor, localTenantId,
}) {
  const stats = { applied: 0, gone: 0, keptNewer: 0, skippedTable: 0 };
  let stored = storedCursor ?? null;
  let blocked = false;
  let pageCursor = stored
    ? encodeTombstoneCursor(stored.at, stored.id)
    : null;
  for (;;) {
    const page = await fetchPage("__tombstones", {
      since: stored ? stored.at : null,
      until: snapshotAt,
      cursor: pageCursor,
      limit: 500,
    });
    if (!page || page.ok === false) {
      throw new Error(`live import __tombstones: ${page?.error || "no response"}`);
    }
    if (page.snapshotAt !== snapshotAt) {
      throw new Error("live import __tombstones: snapshot changed mid-import");
    }
    if (sourceTenantId && page.sourceTenantId !== sourceTenantId) {
      throw new Error("live import: server shop changed — import stopped, nothing mixed");
    }
    const rows = page.rows ?? [];
    if (!rows.length) break;
    const resolved = new Set();
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('app.sync_import', '1', true)")
        .catch(() => {});
      for (const t of orderTombstonesForApply(rows)) {
        if (TOMBSTONE_SKIP_TABLES.has(t.table)) {
          stats.skippedTable += 1;
          resolved.add(String(t.id));
          continue;
        }
        const pkCols = PULL_PK_BY_TABLE.get(t.table);
        if (!pkCols) {
          // A table this build does not hold: nothing to do,
          // and never let it block the cursor forever.
          resolved.add(String(t.id));
          continue;
        }
        const pkVals = pkCols.map((c) =>
          c === "tenant_id" ? localTenantId : t.pk?.[c],
        );
        if (pkVals.some((v) => v === null || v === undefined || v === "")) {
          resolved.add(String(t.id));
          continue;
        }
        const where = pkCols.map((c, i) => `${c} = $${i + 1}`).join(" AND ");
        await client.query("SAVEPOINT pulled_tombstone");
        try {
          const cols = await localColumns(client, t.table);
          if (!cols.size) {
            resolved.add(String(t.id));
            await client.query("RELEASE SAVEPOINT pulled_tombstone");
            continue;
          }
          const stampCol = cols.has("updated_at")
            ? "updated_at"
            : cols.has("created_at")
              ? "created_at"
              : null;
          const found = await client.query(
            `SELECT ${stampCol ? `${stampCol} AS stamp` : "NULL AS stamp"}
               FROM ${t.table} WHERE ${where}`,
            pkVals,
          );
          const local = found.rows[0];
          const decision = decideTombstone(
            t,
            local ? (local.stamp instanceof Date ? local.stamp.toISOString() : local.stamp) : null,
          );
          if (decision === "gone") {
            stats.gone += 1;
          } else if (decision === "keep-newer") {
            stats.keptNewer += 1;
            log(
              `[sync] live deleted ${t.table} ${pkVals.join("|")} but this computer edited it later — local copy kept, it will go back up`,
            );
          } else {
            await client.query(`DELETE FROM ${t.table} WHERE ${where}`, pkVals);
            stats.applied += 1;
          }
          await client.query("RELEASE SAVEPOINT pulled_tombstone");
          resolved.add(String(t.id));
        } catch (e) {
          await client.query("ROLLBACK TO SAVEPOINT pulled_tombstone").catch(() => {});
          log(
            `[sync] live delete for ${t.table} could not apply yet (${e.message}) — will retry next sync`,
          );
        }
      }
      if (!blocked) {
        stored = advanceTombstoneCursor(rows, resolved, stored);
      }
      if (resolved.size < rows.length) blocked = true;
      await client.query(
        `UPDATE offline_sync_state SET tombstone_cursor = $1 WHERE id = 1`,
        [stored ? JSON.stringify(stored) : null],
      );
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    }
    pageCursor = page.nextCursor ?? null;
    if (!page.hasMore) break;
  }
  if (stats.applied || stats.gone || stats.keptNewer || stats.skippedTable) {
    log(
      `[sync] live deletes applied: ${stats.applied} removed, ${stats.gone} already gone, ${stats.keptNewer} kept (edited here later), ${stats.skippedTable} protected (users)`,
    );
  }
  return { stats, cursor: stored };
}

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
      WHERE table_schema = 'public' AND table_name = $1
        AND is_generated = 'NEVER'`,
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
  // Bulk form (owner Dec 27, 2026): the old loop ran one UPDATE
  // per row per unique field — a 1,000-row products page meant
  // ~2,000 sequential queries, and a full first import ran into
  // lakhs of them. Under that load the local database starved
  // the app server itself (screens timed out at 30s, "The
  // server did not answer", Products showed 0) and pages took
  // so long the run died before finishing. Now ONE set-based
  // UPDATE per field per page, with the exact same semantics:
  // a local row holding an incoming row's unique value (under a
  // different pk) gets the archived value and is deactivated.
  // Within one page the first row wins a duplicated value —
  // the old sequential loop archived the holder on the first
  // row already, so later duplicates matched nothing either.
  for (const field of fields) {
    const seen = new Set();
    const vals = [];
    const archived = [];
    const pkParts = spec.pk.map(() => []);
    for (const row of rows) {
      const value = row[field];
      if (value == null || value === "") continue;
      const v = String(value);
      if (seen.has(v)) continue;
      seen.add(v);
      vals.push(v);
      archived.push(archivedValue(field, value));
      spec.pk.forEach((c, i) => pkParts[i].push(String(row[c])));
    }
    if (!vals.length) continue;
    const n = spec.pk.length;
    const fromCols = [
      "unnest($1::text[]) AS v",
      "unnest($2::text[]) AS archived",
      ...spec.pk.map((c, i) => `unnest($${3 + i}::text[]) AS pk${i}`),
    ].join(", ");
    const match =
      spec.table === "retail_banks" && field === "name"
        ? "lower(btrim(tgt.name)) = lower(btrim(s.v))"
        : `tgt.${field}::text = s.v`;
    const pkWhere = spec.pk
      .map((c, i) => `tgt.${c}::text <> s.pk${i}`)
      .join(" AND ");
    // Chain gap (owner Dec 28, 2026 — Import All "Preparing…"
    // par hi mar jata tha): live data carries rows archived by
    // EARLIER import cycles ("owner (offline demo)"), and one
    // page can hold both a value and its own archived form. The
    // single bulk rename above lands the local holder of
    // "owner" exactly on "owner (offline demo)" — a name the
    // SAME page then inserts under a different id, and the
    // page's INSERT died on the unique constraint
    // (roles_tenant_id_name_key), killing the whole first
    // import four records in, before products were ever
    // reached. The pre-bulk sequential loop survived this by
    // renaming the holder AGAIN when the archived value's turn
    // came. The passes below restore that: after the bulk
    // rename, any local row STILL holding an incoming value
    // under a different pk is renamed once more — from its
    // CURRENT value, so chains resolve exactly like the old
    // loop — and a final pk-suffixed rename (unique by
    // construction) clears whatever is left. All set-based:
    // the extra passes run only when a chained collision
    // actually exists, so a normal page still costs exactly
    // one UPDATE per field.
    const pairCols = [
      "unnest($1::text[]) AS v",
      ...spec.pk.map((c, i) => `unnest($${2 + i}::text[]) AS pk${i}`),
    ].join(", ");
    const pairParams = [vals, ...pkParts, tenantId];
    const pairTenant = `$${2 + n}`;
    const countHolders = async () => {
      const r = await client.query(
        `SELECT count(*)::int AS n FROM ${spec.table} tgt
           JOIN (SELECT ${pairCols}) s ON ${match} AND ${pkWhere}
          WHERE tgt.tenant_id = ${pairTenant}`,
        pairParams,
      );
      return r.rows[0]?.n ?? 0;
    };
    const renameHolders = (setExpr) => client.query(
      `UPDATE ${spec.table} tgt
          SET ${field} = ${setExpr} ${hasActive ? ", is_active = false" : ""}
         FROM (SELECT ${pairCols}) s
        WHERE tgt.tenant_id = ${pairTenant} AND ${match} AND ${pkWhere}`,
      pairParams,
    );
    const isUniqueClash = (e) => e?.code === "23505";
    let pass1Clash = false;
    try {
      await client.query(
        `UPDATE ${spec.table} tgt
            SET ${field} = s.archived ${hasActive ? ", is_active = false" : ""}
           FROM (SELECT ${fromCols}) s
          WHERE tgt.tenant_id = $${3 + n} AND ${match} AND ${pkWhere}`,
        [vals, archived, ...pkParts, tenantId],
      );
    } catch (e) {
      if (!isUniqueClash(e)) throw e;
      // The archived target itself is already held by another
      // local row that is not in this page — go straight to
      // the by-construction-unique rename below.
      pass1Clash = true;
    }
    if (!pass1Clash) {
      for (let round = 0; round < 8; round++) {
        if (!(await countHolders())) break;
        try {
          await renameHolders(chainArchivedExpr(field));
        } catch (e) {
          if (!isUniqueClash(e)) throw e;
          break; // unique rename below clears it
        }
      }
    }
    if (await countHolders()) {
      await renameHolders(uniqueArchivedExpr(field, spec));
    }
  }
}

/** Next archived value in a chain, derived from the holder's
 *  CURRENT value — the same step the old per-row loop took
 *  when an already-archived name came in again. */
function chainArchivedExpr(field) {
  const cur = `tgt.${field}`;
  if (field === "email") {
    return `CASE WHEN position('@' in ${cur}) > 0
              THEN replace(${cur}, '@', '+offline-demo@')
              ELSE ${cur} || '+offline-demo' END`;
  }
  if (field === "phone_normalized" || field === "card_no") return "NULL";
  if (field === "sku" || field === "barcode" || field === "staff_code") {
    return `${cur} || '-OFFLINE-DEMO'`;
  }
  return `${cur} || ' (offline demo)'`;
}

/** Last-resort archived value: carries the holder's own pk
 *  fragment, so it cannot collide with any other row's value
 *  or with an incoming one. Used only when plain chain
 *  renames still leave a holder behind. */
function uniqueArchivedExpr(field, spec) {
  const cur = `tgt.${field}`;
  const frag = `left(tgt.${spec.pk[0]}::text, 8)`;
  if (field === "email") {
    return `CASE WHEN position('@' in ${cur}) > 0
              THEN replace(${cur}, '@', '+offline-demo-' || ${frag} || '@')
              ELSE ${cur} || '-offline-demo-' || ${frag} END`;
  }
  if (field === "phone_normalized" || field === "card_no") return "NULL";
  if (field === "sku" || field === "barcode" || field === "staff_code") {
    return `${cur} || '-OFFLINE-DEMO-' || ${frag}`;
  }
  return `${cur} || ' (offline demo) ' || ${frag}`;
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
  if (
    (spec.table === "stock_batches" ||
      spec.table === "retail_held_receipts" ||
      spec.table === "retail_branch_prices" ||
      spec.table === "retail_customer_prices") &&
    columns.has("offline_imported")
  ) {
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
    // Origin scope (owner Dec 24, migration 261): a pulled
    // bucket mirrors only a local bucket of the SAME origin —
    // a live session record lands as its own visible row here,
    // it never merges into this computer's offline session.
    const local = await client
      .query(
        `SELECT id FROM retail_cash_counts
          WHERE tenant_id = $1 AND counter_no = $2
            AND business_date = $3::date
            AND branch_id IS NOT DISTINCT FROM $4
            AND id::text <> $5
            AND origin = $6
          ORDER BY created_at DESC LIMIT 1`,
        [tenantId, row.counter_no, date, row.branch_id ?? null, String(row.id), row.origin ?? "live"],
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

// Selective-sync FK guards (owner Dec 22): when the owner turns
// a category pull OFF, a dependent row can reference a master
// that never arrived. Nullable links are nulled (the snapshot
// name on the row still shows); rows whose parent is essential
// are skipped and the category watermark is held, so turning
// the parent category back ON catches them up exact — the sync
// never dies on an FK and never silently drops a row.
const FK_GUARDS = {
  products: [
    ["department_id", "departments", "null"],
    ["group_id", "retail_product_groups", "null"],
    ["subcategory_id", "retail_subcategories", "null"],
  ],
  product_units: [["product_id", "products", "skip"]],
  product_barcodes: [["product_id", "products", "skip"]],
  retail_branch_prices: [["product_id", "products", "skip"]],
  retail_customer_prices: [
    ["product_id", "products", "skip"],
    ["customer_id", "customers", "skip"],
  ],
  stock_batches: [
    ["product_id", "products", "skip"],
    ["location_id", "stock_locations", "null"],
  ],
  retail_stock_adjustments: [["product_id", "products", "skip"]],
  retail_stock_count_lines: [["product_id", "products", "skip"]],
  stock_transfer_items: [["product_id", "products", "skip"]],
  stock_transfer_batches: [
    ["transfer_item_id", "stock_transfer_items", "skip"],
    ["batch_id", "stock_batches", "skip"],
  ],
  retail_sales: [
    ["cashier_user_id", "users", "skip"],
    ["customer_id", "customers", "null"],
    ["salesperson_id", "retail_salespersons", "null"],
    ["payment_bank_id", "retail_banks", "null"],
    ["voided_by", "users", "null"],
  ],
  retail_sale_items: [
    ["sale_id", "retail_sales", "skip"],
    ["product_id", "products", "skip"],
    ["unit_id", "product_units", "null"],
  ],
  retail_sale_returns: [
    ["sale_id", "retail_sales", "skip"],
    ["created_by", "users", "null"],
  ],
  retail_sale_return_items: [
    ["return_id", "retail_sale_returns", "skip"],
    ["sale_item_id", "retail_sale_items", "skip"],
  ],
  customers: [["customer_type_id", "retail_customer_types", "null"]],
  users: [
    ["role_id", "roles", "null"],
    ["branch_id", "branches", "null"],
  ],
  user_credentials: [["user_id", "users", "skip"]],
  retail_user_permissions: [["user_id", "users", "skip"]],
  expenses: [
    ["account_id", "accounts", "null"],
    ["category_id", "expense_categories", "null"],
    ["bank_id", "retail_banks", "null"],
    ["h_office_account_id", "h_office_accounts", "null"],
  ],
  retail_cash_movements: [
    ["bank_id", "retail_banks", "null"],
    ["account_head_id", "accounts", "null"],
    ["h_office_account_id", "h_office_accounts", "null"],
  ],
  credit_transactions: [["customer_id", "customers", "skip"]],
  supplier_transactions: [["supplier_id", "suppliers", "skip"]],
  retail_grns: [["supplier_id", "suppliers", "null"]],
  retail_grn_items: [["product_id", "products", "skip"]],
  retail_purchase_returns: [["supplier_id", "suppliers", "null"]],
  retail_purchase_return_lines: [["product_id", "products", "skip"]],
  retail_cash_counts: [["counted_by", "users", "null"]],
  retail_held_receipts: [
    ["held_by", "users", "null"],
    ["branch_id", "branches", "null"],
  ],
};

async function applyFkGuards(client, spec, rows, columns) {
  const guards = (FK_GUARDS[spec.table] ?? []).filter(([col]) => columns.has(col));
  if (!guards.length || !rows.length) return { rows, skipped: 0 };
  let out = rows;
  let skipped = 0;
  for (const [col, refTable, action] of guards) {
    const ids = [...new Set(out.map((r) => r[col]).filter(Boolean).map(String))];
    if (!ids.length) continue;
    const found = await client
      .query(`SELECT id::text AS id FROM ${refTable} WHERE id::text = ANY($1::text[])`, [ids])
      .catch(() => ({ rows: [] }));
    const present = new Set(found.rows.map((r) => String(r.id)));
    // Rows in this same batch may satisfy each other only via a
    // different table, never self-reference here, so a plain
    // existence check is exact.
    const next = [];
    for (const row of out) {
      const v = row[col];
      if (v == null || present.has(String(v))) {
        next.push(row);
      } else if (action === "null") {
        next.push({ ...row, [col]: null });
      } else {
        skipped++;
      }
    }
    out = next;
    if (!out.length) break;
  }
  return { rows: out, skipped };
}

// Newer-wins on pull (owner Dec 22): a local row edited after
// the incoming live row is never clobbered by an older pull —
// the local change pushes up (or stays, when push is OFF) and
// the conflict is logged. Excluded: stock_batches (snapshot
// quantity rules), retail_cash_counts (bucket merge) and
// tenant_settings (per-column owner-toggle preservation).
const NEWER_WINS_EXCLUDE = new Set([
  "stock_batches", "retail_cash_counts", "tenant_settings",
]);

async function dropOlderIncoming(client, spec, rows, columns) {
  if (
    !rows.length ||
    NEWER_WINS_EXCLUDE.has(spec.table) ||
    !columns.has("updated_at") ||
    spec.pk.length !== 1
  ) {
    return { rows, conflicts: 0 };
  }
  const pk = spec.pk[0];
  const ids = rows.map((r) => String(r[pk]));
  const local = await client
    .query(
      `SELECT ${pk}::text AS pk, updated_at FROM ${spec.table}
        WHERE ${pk}::text = ANY($1::text[])`,
      [ids],
    )
    .catch(() => ({ rows: [] }));
  if (!local.rows.length) return { rows, conflicts: 0 };
  const localAt = new Map(local.rows.map((r) => [String(r.pk), r.updated_at]));
  const out = [];
  let conflicts = 0;
  for (const row of rows) {
    const mine = localAt.get(String(row[pk]));
    const mineMs = Date.parse(mine ?? "");
    const theirsMs = Date.parse(row.updated_at ?? "");
    if (Number.isFinite(mineMs) && Number.isFinite(theirsMs) && mineMs > theirsMs) {
      conflicts++;
      await logSyncConflict(client, {
        category: categoryForPullTable(spec.table),
        entity: spec.table,
        entityId: String(row[pk]),
        winner: "offline",
        winnerAt: mine,
        loserAt: row.updated_at,
        detail: { direction: "pull", note: "local change is newer; live row not applied" },
      });
      continue;
    }
    out.push(row);
  }
  return { rows: out, conflicts };
}

/** Sale mirrors (owner Dec 22): the live copy of a bill already
 *  recorded offline (same client_ref, different id) is skipped
 *  with its lines; a live bill whose invoice number collides
 *  with a different offline bill keeps the number as its
 *  printed reference instead of failing the whole import. */
async function transformSales(client, tenantId, rows, idMaps) {
  const out = [];
  for (const row of rows) {
    if (row.client_ref) {
      const local = await client
        .query(
          `SELECT id FROM retail_sales
            WHERE tenant_id = $1 AND client_ref = $2 AND id::text <> $3 LIMIT 1`,
          [tenantId, row.client_ref, String(row.id)],
        )
        .catch(() => ({ rows: [] }));
      if (local.rows[0]) {
        idMaps.sales.set(String(row.id), String(local.rows[0].id));
        continue;
      }
    }
    let next = row;
    if (row.invoice_no != null) {
      // Series scope (owner Dec 24): a pulled bill only clashes
      // with a local bill in the SAME invoice series — a live
      // series #50 and an offline series #50 on one counter are
      // different bills' numbers and both keep them.
      const clash = await client
        .query(
          `SELECT id FROM retail_sales
            WHERE tenant_id = $1 AND branch_id IS NOT DISTINCT FROM $2
              AND counter_no = $3 AND invoice_no = $4 AND id::text <> $5
              AND invoice_series = $6 LIMIT 1`,
          [tenantId, row.branch_id ?? null, row.counter_no, row.invoice_no, String(row.id), row.invoice_series ?? "live"],
        )
        .catch(() => ({ rows: [] }));
      if (clash.rows[0]) {
        next = {
          ...row,
          printed_invoice_no: row.printed_invoice_no ?? row.invoice_no,
          invoice_no: null,
        };
      }
    }
    out.push(next);
  }
  return out;
}

async function transformSaleItems(client, rows, idMaps) {
  const out = [];
  let skipped = 0;
  for (const row of rows) {
    if (idMaps.sales.has(String(row.sale_id))) continue; // mirror lines
    out.push(row);
  }
  return { rows: out, skipped };
}

async function transformSaleReturns(client, tenantId, rows, idMaps) {
  const out = [];
  for (const row of rows) {
    const localSaleId = idMaps.sales.get(String(row.sale_id));
    // A return already recorded offline carries the same
    // return_no against the local copy of the bill: mirror.
    const byNo = await client
      .query(
        `SELECT id, sale_id FROM retail_sale_returns
          WHERE tenant_id = $1 AND return_no = $2 AND id::text <> $3 LIMIT 1`,
        [tenantId, row.return_no, String(row.id)],
      )
      .catch(() => ({ rows: [] }));
    if (byNo.rows[0] && localSaleId && String(byNo.rows[0].sale_id) === localSaleId) {
      idMaps.saleReturns.set(String(row.id), String(byNo.rows[0].id));
      continue;
    }
    let next = row;
    if (localSaleId) next = { ...next, sale_id: localSaleId };
    if (byNo.rows[0]) {
      // Same number, different bill: keep both, mark the live one.
      next = { ...next, return_no: `${row.return_no}-LIVE` };
    }
    out.push(next);
  }
  return out;
}

async function transformSaleReturnItems(client, rows, idMaps) {
  const out = [];
  for (const row of rows) {
    const localReturnId = idMaps.saleReturns.get(String(row.return_id));
    if (localReturnId) continue; // mirror return lines
    let next = row;
    // A live return against an offline-origin bill: its lines
    // name live sale-item ids, while the local bill lines carry
    // offline ids. Remap by product on the local bill so the
    // return lands whole instead of parking on the FK guard.
    if (row.__sale_client_ref && row.__product_id) {
      const localSale = await client
        .query(
          `SELECT id FROM retail_sales WHERE client_ref = $1 LIMIT 1`,
          [row.__sale_client_ref],
        )
        .catch(() => ({ rows: [] }));
      if (localSale.rows[0]) {
        const item = await client
          .query(
            `SELECT id FROM retail_sale_items
              WHERE sale_id = $1 AND product_id = $2
              ORDER BY created_at, id LIMIT 1`,
            [localSale.rows[0].id, row.__product_id],
          )
          .catch(() => ({ rows: [] }));
        if (item.rows[0]) next = { ...next, sale_item_id: item.rows[0].id };
      }
    }
    out.push(next);
  }
  return out;
}

async function upsertBatch(client, spec, tenantId, rows, idMaps) {
  if (!rows.length) return { upserted: 0, skipped: 0 };
  const columns = await localColumns(client, spec.table);
  if (!columns.size) throw new Error(`local table missing: ${spec.table}`);
  let incoming = rows;
  let skipped = 0;
  if (spec.table === "retail_cash_counts" && idMaps) {
    incoming = await mergeCashCountMirrors(client, tenantId, incoming, idMaps);
  }
  if (
    (spec.table === "expenses" || spec.table === "retail_cash_movements") &&
    idMaps
  ) {
    incoming = await dropCloseLinkedMirrors(client, spec, incoming, idMaps);
    if (!incoming.length) return { upserted: 0, skipped };
  }
  if (spec.table === "credit_transactions") {
    incoming = await dropLocalKhataMirrors(client, incoming);
    if (!incoming.length) return { upserted: 0, skipped };
  }
  if (spec.table === "retail_sales" && idMaps) {
    incoming = await transformSales(client, tenantId, incoming, idMaps);
    if (!incoming.length) return { upserted: 0, skipped };
  }
  if (spec.table === "retail_sale_items" && idMaps) {
    const t = await transformSaleItems(client, incoming, idMaps);
    incoming = t.rows;
    skipped += t.skipped;
    if (!incoming.length) return { upserted: 0, skipped };
  }
  if (spec.table === "retail_sale_returns" && idMaps) {
    incoming = await transformSaleReturns(client, tenantId, incoming, idMaps);
    if (!incoming.length) return { upserted: 0, skipped };
  }
  if (spec.table === "retail_sale_return_items" && idMaps) {
    incoming = await transformSaleReturnItems(client, incoming, idMaps);
    if (!incoming.length) return { upserted: 0, skipped };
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
  const newer = await dropOlderIncoming(client, spec, incoming, columns);
  incoming = newer.rows;
  if (!incoming.length) return { upserted: 0, skipped };
  const guarded = await applyFkGuards(client, spec, incoming, columns);
  incoming = guarded.rows;
  skipped += guarded.skipped;
  if (!incoming.length) return { upserted: 0, skipped };
  let prepared = incoming.map((row) => rowValues(spec, row, columns, tenantId));
  if (spec.table === "users") {
    prepared = dedupeUserNames(dedupeTillCounterNos(prepared));
  }
  // Per-PC device columns never travel down: dropping them from
  // the column list leaves the local printer name / lockout
  // state exactly as this computer set it.
  const deviceCols = new Set(DEVICE_SETTING_COLUMNS[spec.table] ?? []);
  // The local shop slug identifies this computer's tenant;
  // a live slug must never rename it out from under the app.
  if (spec.table === "tenants" && columns.has("slug")) {
    const local = await client
      .query(`SELECT slug FROM tenants WHERE id = $1`, [tenantId])
      .catch(() => ({ rows: [] }));
    if (local.rows[0]) {
      for (const row of prepared) row.slug = local.rows[0].slug;
    }
  }
  const cols = Object.keys(prepared[0]).filter(
    (c) => columns.has(c) && !deviceCols.has(c),
  );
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
  return { upserted: prepared.length, skipped };
}

// fetchPage(table, { since, until, cursor, limit }) must resolve
// to the pull API response { rows, hasMore, nextCursor,
// snapshotAt, sourceTenantId }.
/**
 * Was a full import ever STARTED (and not yet completed)?
 * (Owner Dec 28, 2026.) True when the saved progress carries
 * the start marker, or any per-table progress at all. Before
 * the marker existed, an import that died before its first
 * page committed — at "Preparing…" — left no trace: the sync
 * gate then claimed the owner had never made his first sync
 * choice and automatic runs waited forever instead of
 * resuming the import he had already asked for.
 */
export function importWasStarted(progress) {
  if (!progress || typeof progress !== "object") return false;
  if (progress.startedAt) return true;
  return Object.keys(progress.tables ?? {}).length > 0;
}

export async function importLiveData({
  client,
  fetchPage,
  log = () => {},
  pageSize = 1000,
  categories = null,
  reconcileLedgers = true,
  reconcileHeld = true,
  skipStockSnapshot = false,
  forceFull = false,
  // Settings-only fetch (checking for a live Import All request)
  // must not mark the first import complete or archive the seed.
  markFullComplete = true,
  // This computer's login.txt contents (owner Dec 28, 2026):
  // the end-of-import heal must judge password and PIN against
  // the file separately, and must protect the file's owner
  // entry — without it the heal only had the password-blind
  // path that stranded the owner at the PIN step.
  loginFileText = null,
  // Called with the new login name when the heal had to retire
  // this PC's owner login for the live same-name account — the
  // caller persists the notice next to login.txt.
  onLoginNameChanged = null,
  // Per-page progress heartbeat (owner Dec 27, 2026): called
  // with the running received total after EVERY committed page.
  // The desktop shell kills a sync worker after 15 minutes
  // without a progress-file update; the old import only let the
  // reporter write at run start and run end, so a long, slow
  // first import (tens of thousands of rows over a weak PC disk)
  // could be killed mid-import even while it was moving — and
  // the owner saw the run die at "Preparing…". A page callback
  // keeps the heartbeat honest: it fires only when a page has
  // actually committed.
  onProgress = null,
}) {
  const cats = normalizeCategorySettings(categories);
  await client.query(
    `ALTER TABLE offline_sync_state
       ADD COLUMN IF NOT EXISTS source_tenant_id uuid,
       ADD COLUMN IF NOT EXISTS full_import_completed_at timestamptz,
       ADD COLUMN IF NOT EXISTS import_progress jsonb,
       ADD COLUMN IF NOT EXISTS tombstone_cursor jsonb,
       ADD COLUMN IF NOT EXISTS category_pull_at jsonb`,
  );
  await client.query(
    `ALTER TABLE stock_batches
       ADD COLUMN IF NOT EXISTS offline_imported boolean NOT NULL DEFAULT false`,
  ).catch(() => {});
  await client.query(
    `ALTER TABLE retail_held_receipts
       ADD COLUMN IF NOT EXISTS offline_imported boolean NOT NULL DEFAULT false`,
  ).catch(() => {});
  await client.query(
    `ALTER TABLE retail_branch_prices
       ADD COLUMN IF NOT EXISTS offline_imported boolean NOT NULL DEFAULT false`,
  ).catch(() => {});
  await client.query(
    `ALTER TABLE retail_customer_prices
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
      `SELECT last_pull_at, source_tenant_id, full_import_completed_at,
              import_progress, category_pull_at, tombstone_cursor
         FROM offline_sync_state WHERE id = 1`,
    )
  ).rows[0] ?? {};
  // forceFull = owner pressed Import All / Full Everything:
  // pull every ticked table from the start again (upserts by id,
  // so nothing duplicates) instead of only the changed delta.
  const mode = forceFull
    ? "full"
    : state.full_import_completed_at && state.last_pull_at ? "delta" : "full";
  // Per-category pull watermarks (owner Dec 22): a category
  // whose pull was OFF keeps its old watermark, so turning it
  // back ON pulls the exact missed delta. A category never
  // pulled has no watermark and pulls in full.
  const categoryPullAt = { ...(state.category_pull_at ?? {}) };
  const sinceFor = (spec) => {
    if (spec.fullSnapshot || mode === "full") return null;
    const cat = categoryForPullTable(spec.table);
    if (!cat) {
      return state.last_pull_at ? new Date(state.last_pull_at).toISOString() : null;
    }
    const mark = categoryPullAt[cat];
    return mark ? new Date(mark).toISOString() : null;
  };
  let progress =
    state.import_progress && state.import_progress.mode === mode &&
    // A completed first import leaves no progress; a forced full
    // re-import must start fresh, not skip "done" tables. An
    // interrupted forced run keeps its progress and resumes.
    !(forceFull && state.full_import_completed_at &&
      state.import_progress?.forced !== true)
      ? state.import_progress
      : { mode, snapshotAt: null, tables: {}, forced: forceFull === true };
  // Import-start marker (owner Dec 28, 2026): a full import
  // records that it STARTED before anything is fetched or
  // archived, so a worker that dies at "Preparing…" — before
  // the first page could commit any progress — still leaves
  // proof the owner chose and the import began. The next
  // automatic run resumes from it (sync-worker) instead of
  // reporting a first choice that was in fact already made.
  if (
    mode === "full" &&
    markFullComplete &&
    !state.full_import_completed_at &&
    !progress.startedAt
  ) {
    progress = { ...progress, startedAt: new Date().toISOString() };
    await client
      .query(
        `UPDATE offline_sync_state SET import_progress = $1 WHERE id = 1`,
        [JSON.stringify(progress)],
      )
      .catch(() => {});
  }
  let snapshotAt = progress.snapshotAt ?? null;
  let sourceTenantId = state.source_tenant_id ?? null;
  const counts = {};
  let receivedTotal = 0;
  const idMaps = {
    retail_cash_counts: new Map(),
    sales: new Map(),
    saleReturns: new Map(),
  };
  const skippedCategories = new Set();
  const heldCategories = new Set(); // FK-skipped rows: watermark stays
  const completedCategories = new Set();

  if (mode === "full" && markFullComplete && !state.full_import_completed_at &&
      !Object.keys(progress.tables).length) {
    await archiveDemoSeed(client, localTenantId);
  }

  for (const spec of IMPORT_TABLES) {
    const key = spec.key ?? spec.table;
    const cat = categoryForPullTable(spec.table);
    if (!pullEnabled(cats, spec.table)) {
      if (cat) skippedCategories.add(cat);
      counts[key] = 0;
      continue;
    }
    if (spec.table === "stock_batches" && skipStockSnapshot) {
      // Offline bills/adjustments are still waiting to push:
      // pulling live quantities now would resurrect stock they
      // already moved. Other categories still sync.
      skippedCategories.add("stock");
      heldCategories.add("stock");
      counts[key] = 0;
      continue;
    }
    const saved = progress.tables[key] ?? { cursor: null, done: false, count: 0 };
    if (saved.done) {
      counts[key] = saved.count;
      if (cat) completedCategories.add(cat);
      continue;
    }
    let cursor = saved.cursor ?? null;
    let count = saved.count ?? 0;
    let snapshotIds = saved.ids ?? [];
    for (;;) {
      const page = await fetchPage(spec.table, {
        since: sinceFor(spec),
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
        // Imported rows must not echo back as offline changes:
        // the master capture triggers skip app.sync_import=1.
        await client.query("SELECT set_config('app.sync_import', '1', true)")
          .catch(() => {});
        const result = await upsertBatch(client, spec, localTenantId, page.rows ?? [], idMaps);
        count += result.upserted;
        receivedTotal += result.upserted;
        if (result.skipped > 0 && cat) heldCategories.add(cat);
        // Ledger full-snapshot reconcile (owner Dec 21, 2026):
        // rows deleted on live must also leave the offline
        // ledger, or the old balance stays forever. Guarded
        // (owner Dec 22): when offline ledger entries are still
        // waiting to push — or ledger push is OFF — a local row
        // missing from live is unpushed work, never a deletion,
        // so reconcile waits instead of deleting money.
        if (
          spec.fullSnapshot &&
          done &&
          reconcileLedgers &&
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
        if (
          spec.fullSnapshot &&
          done &&
          (spec.table === "retail_branch_prices" ||
            spec.table === "retail_customer_prices")
        ) {
          // Price override reconcile (owner Dec 27, 2026): an
          // override removed (or re-saved under a new identity)
          // on live leaves this computer in the same sync.
          // Only rows that ARRIVED from live reconcile away —
          // an override created here and not yet pushed is
          // never deleted by a pull.
          await client.query(
            `DELETE FROM ${spec.table}
              WHERE tenant_id = $1 AND offline_imported = true
                AND NOT (id::text = ANY($2::text[]))`,
            [localTenantId, snapshotIds],
          ).catch(() => {});
        }
        if (spec.fullSnapshot && done && spec.table === "retail_held_receipts" && reconcileHeld) {
          // A hold resumed/discarded on live leaves offline too.
          // Only rows that arrived from live reconcile away; an
          // offline-created hold that has not pushed yet is
          // never deleted by a pull.
          await client.query(
            `DELETE FROM retail_held_receipts
              WHERE tenant_id = $1 AND offline_imported = true
                AND NOT (id::text = ANY($2::text[]))`,
            [localTenantId, snapshotIds],
          ).catch(() => {});
        }
        progress = {
          mode,
          forced: forceFull === true,
          snapshotAt,
          ...(progress.startedAt ? { startedAt: progress.startedAt } : {}),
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
      // Heartbeat AFTER the page commit — the progress file may
      // only claim movement that is safely in the local DB.
      if (typeof onProgress === "function") {
        try { onProgress(receivedTotal); } catch { /* display only */ }
      }
      if (done) break;
    }
    counts[key] = count;
    if (cat) completedCategories.add(cat);
  }

  // Live -> offline deletes (owner Dec 27, 2026): after the
  // rows, apply the tombstones recorded on live inside this
  // same snapshot, so a record deleted on live leaves this
  // computer in the same sync it would have arrived in. The
  // settings-only probe (every pull OFF) never deletes.
  let tombstoneStats = { applied: 0, gone: 0, keptNewer: 0, skippedTable: 0 };
  if (snapshotAt && IMPORT_TABLES.some((s) => pullEnabled(cats, s.table))) {
    const applied = await applyPulledTombstones({
      client,
      fetchPage,
      log,
      snapshotAt,
      sourceTenantId,
      storedCursor: state.tombstone_cursor ?? null,
      localTenantId,
    });
    tombstoneStats = applied.stats;
  }

  // Advance watermarks only for categories that pulled whole
  // with no FK-held rows. Skipped/held categories keep their
  // watermark and catch up exact on a later sync.
  if (snapshotAt) {
    for (const cat of completedCategories) {
      if (!skippedCategories.has(cat) && !heldCategories.has(cat)) {
        categoryPullAt[cat] = snapshotAt;
      }
    }
  }

  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.sync_import', '1', true)")
      .catch(() => {});
    if (mode === "full" && markFullComplete) {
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
    const healed = await healLocalLogins(client, localTenantId, loginFileText);
    // Login-name-changed notice (owner Dec 28, 2026): persist
    // which login name works now, so the login screen can say
    // "Your login name is now …" instead of a silent change.
    const noticeMarker = healed.find((h) => h.startsWith("notice:login-name:"));
    if (noticeMarker) {
      const loginName = noticeMarker.slice("notice:login-name:".length);
      log(`[import] login name changed: ${loginName}`);
      if (onLoginNameChanged) {
        await onLoginNameChanged(loginName).catch(() => {});
      }
    }
    // Branch mapping (owner Dec 16): rows still pointing at the
    // archived seed branch (or no branch) map onto live Branch 1,
    // so no screen can land on "Branch not found" after import.
    await repairBranchMapping(client, localTenantId);
    await client.query(
      `UPDATE offline_sync_state
          SET last_pull_at = CASE WHEN $4 THEN COALESCE($1, last_pull_at) ELSE last_pull_at END,
              import_progress = CASE WHEN $4 THEN NULL ELSE import_progress END,
              source_tenant_id = $2,
              category_pull_at = $3,
              full_import_completed_at = CASE WHEN $4
                THEN COALESCE(full_import_completed_at, $1)
                ELSE full_import_completed_at END
        WHERE id = 1`,
      [snapshotAt, sourceTenantId, JSON.stringify(categoryPullAt), markFullComplete],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  }
  const imported = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    mode,
    imported,
    counts,
    tombstones: tombstoneStats,
    snapshotAt,
    sourceTenantId,
    skippedCategories: [...skippedCategories],
    heldCategories: [...heldCategories],
    categoryPullAt,
  };
}
