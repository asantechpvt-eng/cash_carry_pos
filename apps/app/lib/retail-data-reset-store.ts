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
//   * grns: posted GRN quantities are subtracted back out of
//     stock_batches by the same (product, batch_no, expiry) key
//     posting merged on, clamped at 0; any shortfall (stock
//     already sold) is recorded in the audit details. Batch cost
//     (weighted average) is left as-is — quantities are what the
//     reset owns.
//   * expenses: each expense's journal is reversed (mirror entry,
//     ledger nets to zero — journal lines cannot be deleted, a
//     deferred trigger protects them) and only the expense rows
//     are deleted. Restore posts a fresh expense journal from the
//     snapshotted lines and links it.
import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "./api.ts";
import { insertJournalEntry, isFailure } from "./accounting.ts";
import { NO_BATCH } from "./retail-stock.ts";
import {
  RESET_CATEGORIES,
  describeScope,
  resetCategory,
  type ParsedDataReset,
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
): { sql: string; params: unknown[] } {
  if (scope.type === "all" || !step.dateColumn) return { sql: "", params: [] };
  const col =
    step.dateKind === "timestamptz"
      ? `(${step.dateColumn} AT TIME ZONE 'Asia/Karachi')::date`
      : step.dateColumn;
  return {
    sql: ` WHERE ${col} >= $1::date AND ${col} <= $2::date`,
    params: [scope.from, scope.to],
  };
}

async function selectRootRows(
  client: PoolClient,
  step: ResetTableStep,
  scope: ResetScope,
): Promise<Row[]> {
  const { sql, params } = rootPredicate(step, scope);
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
      `DELETE FROM ${table} WHERE id = ANY($1::uuid[])`,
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
        params.push(row[col] ?? null);
        return `$${params.length}`;
      });
      return `(${placeholders.join(", ")})`;
    });
    const res = await client.query(
      `INSERT INTO ${table} (${colSql}) VALUES ${tuples.join(", ")} ON CONFLICT (id) DO NOTHING`,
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

export async function runDataReset(
  client: PoolClient,
  session: SessionClaims,
  parsed: ParsedDataReset,
): Promise<DataResetResult> {
  const { categories, scope } = parsed;

  // ---- 1. Snapshot: collect every row in scope, plan order. ----
  const payload: Record<string, Row[]> = {};
  const counts: Record<string, number> = {};
  const categoryCounts: Record<string, number> = {};

  for (const key of categories) {
    const category = resetCategory(key)!;
    let categoryTotal = 0;
    for (const step of category.tables) {
      const rows = step.parentTable
        ? await selectChildRows(
            client,
            step,
            (payload[step.parentTable] ?? []).map((r) => String(r.id)),
          )
        : await selectRootRows(client, step, scope);
      payload[step.table] = rows;
      counts[step.table] = rows.length;
      categoryTotal += rows.length;
    }
    categoryCounts[key] = categoryTotal;
  }

  // Stock quantities the reset is about to change (zeroing and/or
  // GRN reversal) — captured before any UPDATE.
  let batchQtyBefore: BatchQtyRecord[] = [];
  if (categories.includes("stock") || categories.includes("grns")) {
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

  // GRN reversal: subtract posted GRN quantities back out of the
  // batches they merged into (same key as postGrn), clamped at 0.
  if (categories.includes("grns") && !categories.includes("stock")) {
    const postedGrnIds = new Set(
      (payload["retail_grns"] ?? [])
        .filter((g) => g.status === "posted")
        .map((g) => String(g.id)),
    );
    const perBatchKey = new Map<
      string,
      { productId: string; batchNo: string; expiry: string | null; qty: number }
    >();
    for (const item of payload["retail_grn_items"] ?? []) {
      if (!postedGrnIds.has(String(item.grn_id))) continue;
      const batchNo = (item.batch_no as string | null)?.trim() || NO_BATCH;
      const expiry = dateText(item.expiry_date);
      const key = `${item.product_id}|${batchNo}|${expiry ?? ""}`;
      const existing = perBatchKey.get(key);
      if (existing) existing.qty += num(item.qty);
      else
        perBatchKey.set(key, {
          productId: String(item.product_id),
          batchNo,
          expiry,
          qty: num(item.qty),
        });
    }
    for (const plan of perBatchKey.values()) {
      let remaining = plan.qty;
      const piles = await client.query(
        `SELECT id, qty_on_hand FROM stock_batches
          WHERE product_id = $1 AND batch_no = $2
            AND expiry_date IS NOT DISTINCT FROM $3::date
          ORDER BY qty_on_hand DESC
          FOR UPDATE`,
        [plan.productId, plan.batchNo, plan.expiry],
      );
      for (const pile of piles.rows) {
        if (remaining <= 0) break;
        const onHand = num(pile.qty_on_hand);
        const take = Math.min(onHand, remaining);
        if (take > 0) {
          await client.query(
            `UPDATE stock_batches SET qty_on_hand = qty_on_hand - $1, updated_at = now() WHERE id = $2`,
            [take, pile.id],
          );
          remaining -= take;
        }
      }
      stockShortfall += remaining;
    }
  }

  // Stock zeroing (after reversal, so a both-selected reset simply
  // ends at zero everywhere).
  if (categories.includes("stock")) {
    await client.query(
      `UPDATE stock_batches SET qty_on_hand = 0, updated_at = now() WHERE qty_on_hand <> 0`,
    );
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
  for (const key of categories) {
    const category = resetCategory(key)!;
    for (const step of [...category.tables].reverse()) {
      const ids = (payload[step.table] ?? []).map((r) => String(r.id));
      if (ids.length > 0) await deleteByIds(client, step.table, ids);
    }
  }

  await audit(client, session, "retail.data_reset", "retail_data_reset_snapshot", snapshotId, {
    categories,
    scope,
    scope_label: describeScope(scope),
    counts,
    category_counts: categoryCounts,
    stock_shortfall_qty: stockShortfall,
  });

  return { snapshotId, counts, categoryCounts, stockShortfall };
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

  // Rows back, parents first (plan order).
  for (const key of categories) {
    const category = resetCategory(key);
    if (!category) continue;
    for (const step of category.tables) {
      let rows = (payload[step.table] ?? []) as Row[];
      if (step.table === "expenses") {
        rows = rows.map((row) => {
          const freshId = freshJournalByExpense.get(String(row.id));
          return freshId ? { ...row, journal_entry_id: freshId } : row;
        });
      }
      restoredCounts[step.table] = await insertRows(client, step.table, rows);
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
