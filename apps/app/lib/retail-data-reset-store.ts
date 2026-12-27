// Retail Data Reset — DB access (owner order Nov 29, 2026).
//
// Safety shape (non-negotiable, all inside ONE tenant transaction
// opened by the route's withTenant):
//   1. SNAPSHOT FIRST — every row about to be deleted is copied
//      into retail_data_reset_snapshots.payload (183), together
//      with the stock-batch quantities the reset is about to
//      change. If anything later in the transaction fails, the
//      snapshot rolls back with everything else — a reset either
//      happens completely, with its backup, or not at all.
//   2. DELETE BY CAPTURED IDS — deletes use exactly the ids the
//      snapshot captured (children first, FK-safe), so the backup
//      and the wipe can never disagree about scope.
//   3. AUDIT — who, when, categories, scope, per-table counts.
//   4. RESTORE — the latest unrestored snapshot re-inserts its
//      rows (parents first, ON CONFLICT DO NOTHING) and puts the
//      batch quantities back.
//
// Category side-effects (see lib/retail-data-reset.ts):
//   * stock: batch quantities zeroed (rows kept — sale batch
//     records RESTRICT-reference them).
//   * grns: purchase records only — stock quantities are never
//     changed by a GRN reset (owner Dec 21, 2026 zero-start:
//     Products + Stock preserved, everything else 0). Only the
//     Stock tick zeroes quantities.
//   * expenses: each expense's journal is reversed (mirror entry,
//     ledger nets to zero — journal lines cannot be deleted, a
//     deferred trigger protects them) and only the expense rows
//     are deleted. Restore posts a fresh expense journal from the
//     snapshotted lines and links it.
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "./api.ts";
import { insertJournalEntry, isFailure } from "./accounting.ts";
import {
  RESET_CATEGORIES,
  describeScope,
  type ParsedDataReset,
  type ResetCategory,
  type ResetScope,
  type ResetTableStep,
} from "./retail-data-reset.ts";

type Row = Record<string, unknown>;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

/** Normalize a pg date value to YYYY-MM-DD. node-pg returns DATE
 *  columns as JS Date objects (local midnight), so String(value)
 *  is "Sun Nov 28 ..." — never slice that. Local components are
 *  the calendar date pg parsed. */
function dateText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

const ID_CHUNK = 500;

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function rootPredicate(
  step: ResetTableStep,
  scope: ResetScope,
  branchId: string | null,
): { sql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (scope.type === "range" && step.dateColumn) {
    const col =
      step.dateKind === "timestamptz"
        ? `(${step.dateColumn} AT TIME ZONE 'Asia/Karachi')::date`
        : step.dateColumn;
    params.push(scope.from, scope.to);
    clauses.push(`${col} >= $${params.length - 1}::date AND ${col} <= $${params.length}::date`);
  }
  if (branchId && step.branchColumn) {
    params.push(branchId);
    clauses.push(`${step.branchColumn} = $${params.length}::uuid`);
  }
  if (step.extraWhere) clauses.push(`(${step.extraWhere})`);
  return {
    sql: clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "",
    params,
  };
}

/** Canonical category order (restore insert order), filtered to
 *  the ticked set — deletes run in the exact reverse so FK
 *  references from transactional rows to master rows clear first. */
function canonicalCategories(keys: string[]) {
  return RESET_CATEGORIES.filter((c) => keys.includes(c.key));
}

async function selectRootRows(
  client: PoolClient,
  step: ResetTableStep,
  scope: ResetScope,
  branchId: string | null,
): Promise<Row[]> {
  const { sql, params } = rootPredicate(step, scope, branchId);
  const res = await client.query(`SELECT * FROM ${step.table}${sql}`, params);
  return res.rows as Row[];
}

async function selectChildRows(
  client: PoolClient,
  step: ResetTableStep,
  parentIds: string[],
): Promise<Row[]> {
  if (parentIds.length === 0) return [];
  const rows: Row[] = [];
  for (const part of chunks(parentIds, ID_CHUNK)) {
    const res = await client.query(
      `SELECT * FROM ${step.table} WHERE ${step.parentColumn} = ANY($1::uuid[])`,
      [part],
    );
    rows.push(...(res.rows as Row[]));
  }
  return rows;
}

async function deleteByIds(
  client: PoolClient,
  table: string,
  ids: string[],
): Promise<number> {
  let deleted = 0;
  for (const part of chunks(ids, ID_CHUNK)) {
    const res = await client.query(
      `DELETE FROM ${table} WHERE id::text = ANY($1::text[])`,
      [part],
    );
    deleted += res.rowCount ?? 0;
  }
  return deleted;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function insertRows(
  client: PoolClient,
  table: string,
  rows: Row[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const cols = Object.keys(rows[0]);
  const colSql = cols.map(quoteIdent).join(", ");
  let inserted = 0;
  for (const part of chunks(rows, 200)) {
    const params: unknown[] = [];
    const tuples = part.map((row) => {
      const placeholders = cols.map((col) => {
        const value = row[col] ?? null;
        // JSON/JSONB columns (e.g. retail_sales.split_legs, an
        // array): node-pg would send a JS array as a Postgres
        // array literal, which is invalid JSON and killed the
        // whole restore (staging drive Dec 21, 2026).
        params.push(
          value !== null && typeof value === "object" && !(value instanceof Date)
            ? JSON.stringify(value)
            : value,
        );
        return `$${params.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    const res = await client.query(
      `INSERT INTO ${table} (${colSql}) OVERRIDING SYSTEM VALUE VALUES ${tuples.join(", ")} ON CONFLICT DO NOTHING`,
      params,
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

interface BatchQtyRecord {
  id: string;
  qty_on_hand: string;
}

interface ExpenseJournalRecord {
  expense_id: string;
  entry: Row;
  lines: Row[];
  already_reversed: boolean;
}

export interface DataResetResult {
  snapshotId: string;
  counts: Record<string, number>;
  categoryCounts: Record<string, number>;
  stockShortfall: number;
}

/** Non-master sync entities each reset category produces in
 *  the offline outbox (master-data entries are matched by
 *  their payload table instead — see clearSyncQueueForReset). */
const RESET_SYNC_ENTITIES: Record<string, string[]> = {
  sales: ["sale", "sale_void"],
  credit: ["customer_entry"],
  supplier: ["supplier_entry"],
  purchase_returns: ["purchase_return"],
  grns: ["grn", "stock_transfer"],
  stock: ["stock_adjustment", "stock_count"],
  expenses: ["expense", "cash_movement"],
  cash: ["session_open", "session_close", "cash_movement"],
  held: ["held_receipt"],
};

/** Clear this tenant's pending offline sync queue for a FULL
 *  reset (see step 3b in runDataReset). Only rows still waiting
 *  (never synced, never parked) are removed; synced history is
 *  the record that the data once travelled and stays. When the
 *  reset covers EVERY category, the local sync state also
 *  restarts its pull bookkeeping (progress, per-category
 *  watermarks, tombstone cursor, last pull) so the next Import
 *  All is one clean full pull of the fresh live data — the
 *  completion stamp and the chosen server stay untouched, so
 *  the owner's first-sync choice is never asked again. */
async function clearSyncQueueForReset(
  client: PoolClient,
  ordered: ResetCategory[],
  tenantId: string,
): Promise<void> {
  const outbox = await client.query(
    `SELECT to_regclass('offline_outbox') AS t`,
  );
  if (!outbox.rows[0]?.t) return;
  const tables = [...new Set(ordered.flatMap((c) => c.tables.map((s) => s.table)))];
  const entities = [
    ...new Set(ordered.flatMap((c) => RESET_SYNC_ENTITIES[c.key] ?? [])),
  ];
  await client.query(
    `DELETE FROM offline_outbox
      WHERE tenant_id = $1 AND synced_at IS NULL AND parked_at IS NULL
        AND (
          (entity = 'master' AND payload ->> 'table' = ANY($2::text[]))
          OR entity = ANY($3::text[])
        )`,
    [tenantId, tables, entities],
  );
  if (ordered.length >= RESET_CATEGORIES.length) {
    const state = await client.query(
      `SELECT to_regclass('offline_sync_state') AS t`,
    );
    if (state.rows[0]?.t) {
      await client.query(
        `UPDATE offline_sync_state
            SET import_progress = NULL, category_pull_at = '{}'::jsonb,
                tombstone_cursor = NULL, last_pull_at = NULL
          WHERE id = 1`,
      );
    }
  }
}

export async function runDataReset(
  client: PoolClient,
  session: SessionClaims,
  parsed: ParsedDataReset,
): Promise<DataResetResult> {
  // Data Reset stays strictly per-side (owner Dec 27, 2026):
  // its deletes must never enter the sync tombstone log
  // (migration 265), or one side's reset would wipe the other
  // side on the next sync. The flag is transaction-local and
  // this whole reset runs in the caller's one transaction.
  await client
    .query("SELECT set_config('app.sync_tombstone_mute', '1', true)")
    .catch(() => {});
  const { categories, scope } = parsed;
  const branchId = parsed.branchId ?? null;
  const ordered = canonicalCategories(categories);

  // ---- 1. Snapshot: collect every row in scope, plan order. ----
  const payload: Record<string, Row[]> = {};
  const counts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};

  for (const category of ordered) {
    let categoryTotal = 0;
    for (const step of category.tables) {
      const rows = step.parentTable
        ? await selectChildRows(
            client,
            step,
            (payload[step.parentTable] ?? []).map((r) => String(r.id)),
          )
        : await selectRootRows(client, step, scope, branchId);
      // A table can appear in two categories (cash movements in
      // Expenses/Receiving and in Day Close) — union by id so the
      // snapshot holds each row once.
      const existing = payload[step.table] ?? [];
      const seen = new Set(existing.map((r) => String(r.id)));
      payload[step.table] = [
        ...existing,
        ...rows.filter((r) => !seen.has(String(r.id))),
      ];
      counts[step.table] = payload[step.table].length;
      categoryTotal += rows.length;
    }
    categoryCounts[category.key] = categoryTotal;
  }

  // Stock quantities the reset is about to change (zeroing and/or
  // GRN reversal) — captured before any UPDATE.
  let batchQtyBefore: BatchQtyRecord[] = [];
  if (categories.includes("stock")) {
    const res = await client.query(
      `SELECT id, qty_on_hand::text AS qty_on_hand FROM stock_batches WHERE qty_on_hand <> 0`,
    );
    batchQtyBefore = res.rows as BatchQtyRecord[];
  }

  // Expense journals (for reversal now + rebuild on restore).
  const expenseJournals: ExpenseJournalRecord[] = [];
  if (categories.includes("expenses")) {
    for (const expense of payload["expenses"] ?? []) {
      const entryId = expense.journal_entry_id as string | null;
      if (!entryId) continue;
      const entryRes = await client.query(
        `SELECT * FROM journal_entries WHERE id = $1`,
        [entryId],
      );
      if (!entryRes.rows[0]) continue;
      const linesRes = await client.query(
        `SELECT * FROM journal_lines WHERE entry_id = $1`,
        [entryId],
      );
      const reversedRes = await client.query(
        `SELECT id FROM journal_entries WHERE reverses_entry_id = $1 LIMIT 1`,
        [entryId],
      );
      expenseJournals.push({
        expense_id: String(expense.id),
        entry: entryRes.rows[0] as Row,
        lines: linesRes.rows as Row[],
        already_reversed: (reversedRes.rowCount ?? 0) > 0,
      });
    }
  }

  const snapshotPayload: Record<string, unknown> = { ...payload };
  if (batchQtyBefore.length > 0) {
    snapshotPayload["stock_batches_qty"] = batchQtyBefore;
  }
  if (expenseJournals.length > 0) {
    snapshotPayload["expense_journals"] = expenseJournals;
  }

  const snapshotRes = await client.query(
    `INSERT INTO retail_data_reset_snapshots
       (tenant_id, created_by, categories, scope, counts, payload)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      session.tenantId,
      session.userId,
      JSON.stringify(categories),
      JSON.stringify(scope),
      JSON.stringify(counts),
      JSON.stringify(snapshotPayload),
    ],
  );
  const snapshotId = String(snapshotRes.rows[0].id);

  // ---- 2. Side-effects. ----
  let stockShortfall = 0;

  // No GRN stock reversal: unticked Stock quantities stay
  // exactly as they are (owner Dec 21, 2026 zero-start).

  // Stock zeroing — only when the Stock tick is selected.
  if (categories.includes("stock")) {
    if (branchId) {
      await client.query(
        `UPDATE stock_batches SET qty_on_hand = 0, updated_at = now()
          WHERE qty_on_hand <> 0
            AND location_id IN (SELECT id FROM stock_locations WHERE branch_id = $1)`,
        [branchId],
      );
    } else {
      await client.query(
        `UPDATE stock_batches SET qty_on_hand = 0, updated_at = now() WHERE qty_on_hand <> 0`,
      );
    }
  }

  // Expense journal reversals (ledger nets to zero; the original
  // entries stay — journal lines cannot be deleted by design).
  if (categories.includes("expenses") && expenseJournals.length > 0) {
    const todayRes = await client.query(
      `SELECT (now() AT TIME ZONE 'Asia/Karachi')::date::text AS today`,
    );
    const today = String(todayRes.rows[0].today);
    for (const record of expenseJournals) {
      if (record.already_reversed) continue;
      const entry = record.entry;
      const mirror = await insertJournalEntry(client, session, {
        branchId: (entry.branch_id as string | null) ?? null,
        entryDate: today,
        tradingDay: dateText(entry.trading_day),
        source: "reversal",
        sourceRef: (entry.source_ref as string | null) ?? null,
        memo: `Data reset reversal of expense journal ${entry.id}`,
        reversesEntryId: String(entry.id),
        lines: record.lines.map((l) => ({
          accountId: String(l.account_id),
          debit: num(l.credit_paisa),
          credit: num(l.debit_paisa),
        })),
      });
      if (isFailure(mirror)) {
        throw new Error(
          `Expense journal reversal failed: ${JSON.stringify(mirror.payload)}`,
        );
      }
    }
  }

  // ---- 3. Deletes, children first (reverse plan order). ----
  // audit_log is append-only (165); migration 238 allows its DELETE
  // only inside this transaction via the app.data_reset flag.
  await client.query(`SELECT set_config('app.data_reset', '1', true)`);
  for (const category of [...ordered].reverse()) {
    for (const step of [...category.tables].reverse()) {
      const ids = (payload[step.table] ?? []).map((r) => String(r.id));
      if (ids.length > 0) await deleteByIds(client, step.table, ids);
    }
  }

  // ---- 3b. Sync queue leaves with the data (owner Dec 27,
  // 2026). A FULL reset (all dates, all branches) used to clear
  // the rows but leave their pending sync-queue entries behind:
  // the owner reset his offline data and "Waiting to sync"
  // still showed 74,246 — the dead entries then sat in front of
  // every sync run. The reset is per-side, so its queue entries
  // must die with it, in this same transaction: master entries
  // for the reset categories' tables and the record/money
  // entries those categories produce. A partial (date-range or
  // branch) reset does NOT touch the queue — its entries carry
  // no reliable date/branch scope, and the sync worker's stale
  // sweep settles entries whose rows vanished, set-based, on
  // the next run. The offline queue tables exist only in the
  // offline app's local database; on the live server this is a
  // no-op, and any failure here must never fail the reset.
  if (scope.type === "all" && !branchId) {
    await clearSyncQueueForReset(client, ordered, session.tenantId).catch(() => {});
  }

  await audit(client, session, "retail.data_reset", "retail_data_reset_snapshot", snapshotId, {
    categories,
    scope,
    branch_id: branchId,
    scope_label: describeScope(scope),
    counts,
    category_counts: categoryCounts,
    stock_shortfall_qty: stockShortfall,
  });

  return { snapshotId, counts, categoryCounts, stockShortfall };
}

/** One reset (or restore) per tenant at a time. A transaction-level
 *  advisory lock keyed by tenant: a second caller in a concurrent
 *  transaction gets false at once instead of queueing behind a
 *  minutes-long reset. The lock releases with the transaction. */
export async function tryDataResetLock(
  client: PoolClient,
  tenantId: string,
): Promise<boolean> {
  const res = await client.query(
    `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked`,
    [`retail-data-reset:${tenantId}`],
  );
  return Boolean(res.rows[0]?.locked);
}

export const DATA_RESET_RUNNING_MESSAGE =
  "A data reset or restore is already running. Please wait for it to finish — do not start it again.";

/** Retry guard (owner live, Dec 24, 2026): the reset page timed out
 *  at 45 s while the server kept working and committed, so the
 *  owner pressed Reset again and the whole reset ran a second time.
 *  An identical reset (same categories + scope) that already
 *  completed inside this window is NOT run again — its original
 *  result is returned, so a retry is harmless. */
export const DUPLICATE_RESET_WINDOW_MINUTES = 15;

export async function findRecentDuplicateReset(
  client: PoolClient,
  parsed: ParsedDataReset,
): Promise<(DataResetResult & { alreadyDone: true }) | null> {
  const res = await client.query(
    `SELECT s.id, s.counts, a.details
       FROM retail_data_reset_snapshots s
       LEFT JOIN audit_log a
         ON a.action = 'retail.data_reset'
        AND a.entity_id = s.id::text
      WHERE s.restored_at IS NULL
        AND s.created_at > now() - ($3 || ' minutes')::interval
        AND s.categories @> $1::jsonb
        AND s.categories <@ $1::jsonb
        AND s.scope = $2::jsonb
        AND (a.details ->> 'branch_id') IS NOT DISTINCT FROM $4
      ORDER BY s.created_at DESC
      LIMIT 1`,
    [
      JSON.stringify(parsed.categories),
      JSON.stringify(parsed.scope),
      String(DUPLICATE_RESET_WINDOW_MINUTES),
      parsed.branchId ?? null,
    ],
  );
  if (!res.rows[0]) return null;
  const row = res.rows[0];
  const details = (row.details ?? {}) as Record<string, unknown>;
  return {
    snapshotId: String(row.id),
    counts: (row.counts ?? {}) as Record<string, number>,
    categoryCounts: (details.category_counts ?? {}) as Record<
      string,
      number
    >,
    stockShortfall: Number(details.stock_shortfall_qty ?? 0),
    alreadyDone: true,
  };
}

export interface LastResetInfo {
  id: string;
  categories: string[];
  scope: ResetScope;
  counts: Record<string, number>;
  created_at: string;
  restored_at: string | null;
  restorable: boolean;
}

export async function fetchLastReset(
  client: PoolClient,
): Promise<LastResetInfo | null> {
  const res = await client.query(
    `SELECT id, categories, scope, counts, created_at, restored_at
       FROM retail_data_reset_snapshots
      ORDER BY created_at DESC
      LIMIT 1`,
  );
  if (!res.rows[0]) return null;
  const row = res.rows[0];
  return {
    id: String(row.id),
    categories: row.categories as string[],
    scope: row.scope as ResetScope,
    counts: row.counts as Record<string, number>,
    created_at: String(row.created_at),
    restored_at: row.restored_at ? String(row.restored_at) : null,
    restorable: !row.restored_at,
  };
}

export type RestoreOutcome =
  | { snapshotId: string; restoredCounts: Record<string, number> }
  | { error: string; status: number };

export async function restoreLastReset(
  client: PoolClient,
  session: SessionClaims,
): Promise<RestoreOutcome> {
  // Same per-side rule as the reset itself: a restore clears
  // and re-inserts this side's rows only — its deletes never
  // enter the sync tombstone log.
  await client
    .query("SELECT set_config('app.sync_tombstone_mute', '1', true)")
    .catch(() => {});
  const res = await client.query(
    `SELECT id, categories, payload FROM retail_data_reset_snapshots
      WHERE restored_at IS NULL
      ORDER BY created_at DESC
      LIMIT 1
      FOR UPDATE`,
  );
  if (!res.rows[0]) {
    return { error: "There is no data reset to restore", status: 404 };
  }
  const snapshotId = String(res.rows[0].id);
  const categories = res.rows[0].categories as string[];
  const payload = res.rows[0].payload as Record<string, unknown>;

  const restoredCounts: Record<string, number> = {};

  // Expense journals are rebuilt BEFORE the expense rows so each
  // restored expense can link its fresh journal entry.
  const freshJournalByExpense = new Map<string, string>();
  const expenseJournals = (payload["expense_journals"] ?? []) as ExpenseJournalRecord[];
  for (const record of expenseJournals) {
    const entry = record.entry;
    const fresh = await insertJournalEntry(client, session, {
      branchId: (entry.branch_id as string | null) ?? null,
      entryDate: dateText(entry.entry_date) ?? "",
      tradingDay: dateText(entry.trading_day),
      source: "expense",
      sourceRef: (entry.source_ref as string | null) ?? null,
      memo: `Data reset restore of expense journal ${entry.id}`,
      lines: record.lines.map((l) => ({
        accountId: String(l.account_id),
        debit: num(l.debit_paisa),
        credit: num(l.credit_paisa),
      })),
    });
    if (isFailure(fresh)) {
      throw new Error(
        `Expense journal rebuild failed: ${JSON.stringify(fresh.payload)}`,
      );
    }
    freshJournalByExpense.set(record.expense_id, String(fresh.id));
  }

  // Rows back, parents first (canonical order), with retry
  // passes: a few cross-category references point "backwards"
  // (credit rows reference sales, purchase returns reference
  // GRNs), so a table whose FK parent is not back yet is retried
  // on the next pass. Each attempt runs under a savepoint so an
  // FK failure does not abort the whole restore transaction.
  const pending = new Map<string, Row[]>();
  for (const category of canonicalCategories(categories)) {
    for (const step of category.tables) {
      let rows = (payload[step.table] ?? []) as Row[];
      if (step.table === "expenses") {
        rows = rows.map((row) => {
          const freshId = freshJournalByExpense.get(String(row.id));
          return freshId ? { ...row, journal_entry_id: freshId } : row;
        });
      }
      if (rows.length > 0 && !pending.has(step.table)) {
        pending.set(step.table, rows);
      }
    }
  }
  for (let pass = 0; pending.size > 0; pass++) {
    if (pass > 6) {
      throw new Error(
        `Restore could not insert: ${[...pending.keys()].join(", ")}`,
      );
    }
    let progressed = false;
    for (const [table, rows] of [...pending]) {
      await client.query("SAVEPOINT data_reset_restore");
      try {
        restoredCounts[table] = await insertRows(client, table, rows);
        console.error("data-reset restore inserted", table, restoredCounts[table], "of", rows.length);
        await client.query("RELEASE SAVEPOINT data_reset_restore");
        pending.delete(table);
        progressed = true;
      } catch (err) {
        console.error(
          "data-reset restore retry",
          table,
          (err as { code?: string })?.code,
          (err as { constraint?: string })?.constraint,
          (err as Error)?.message,
        );
        await client.query("ROLLBACK TO SAVEPOINT data_reset_restore");
        await client.query("RELEASE SAVEPOINT data_reset_restore");
        if (pass === 6) throw err;
      }
    }
    if (!progressed && pending.size > 0 && pass === 6) {
      throw new Error(
        `Restore could not insert: ${[...pending.keys()].join(", ")}`,
      );
    }
  }

  // Batch quantities back to their pre-reset values.
  const batchQty = (payload["stock_batches_qty"] ?? []) as BatchQtyRecord[];
  for (const record of batchQty) {
    await client.query(
      `UPDATE stock_batches SET qty_on_hand = $1, updated_at = now() WHERE id = $2`,
      [record.qty_on_hand, record.id],
    );
  }

  await client.query(
    `UPDATE retail_data_reset_snapshots
        SET restored_by = $1, restored_at = now()
      WHERE id = $2`,
    [session.userId, snapshotId],
  );
  await audit(client, session, "retail.data_reset.restore", "retail_data_reset_snapshot", snapshotId, {
    categories,
    restored_counts: restoredCounts,
    batch_quantities_restored: batchQty.length,
  });

  return { snapshotId, restoredCounts };
}

/** Preview counts per category for the tick list — same scope and
 *  branch predicates as the reset itself, ids only. The badge
 *  number is the category's PRIMARY record count (first table:
 *  products, customers, bills, GRNs...), not every child row —
 *  owner Dec 21, 2026 read "Products 75046" as duplicate
 *  products when it was products + barcodes + units + batches. */
export async function fetchResetCounts(
  client: PoolClient,
  scope: ResetScope,
  branchId: string | null,
): Promise<Record<string, number>> {
  const idsByTable: Record<string, string[]> = {};
  const counts: Record<string, number> = {};
  for (const category of RESET_CATEGORIES) {
    let total = 0;
    for (const step of category.tables) {
      let ids: string[];
      if (step.parentTable) {
        const parentIds = idsByTable[step.parentTable] ?? [];
        ids = [];
        for (const part of chunks(parentIds, ID_CHUNK)) {
          const res = await client.query(
            `SELECT id FROM ${step.table} WHERE ${step.parentColumn} = ANY($1::uuid[])`,
            [part],
          );
          ids.push(...res.rows.map((r: Row) => String(r.id)));
        }
      } else {
        const { sql, params } = rootPredicate(step, scope, branchId);
        const res = await client.query(`SELECT id FROM ${step.table}${sql}`, params);
        ids = res.rows.map((r: Row) => String(r.id));
      }
      const existing = idsByTable[step.table] ?? [];
      const seen = new Set(existing);
      idsByTable[step.table] = [...existing, ...ids.filter((id) => !seen.has(id))];
      if (step === category.tables[0]) total += ids.length;
    }
    counts[category.key] = total;
  }
  return counts;
}
