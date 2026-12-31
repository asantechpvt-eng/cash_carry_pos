// Retail Data Reset + Month Closing (183) — store tests.
//
// Proved through the REAL store functions (runDataReset /
// restoreLastReset in lib/retail-data-reset-store.ts,
// closeRetailMonth / reopenRetailMonth / assertRetailMonthOpen /
// computeMonthSummary in lib/retail-month-close-store.ts) against
// a fake in-memory PoolClient in the D3 style: the fake answers
// the exact SQL the stores issue and mutates its tables like
// Postgres would, so the assertions are on the fake's tables.
//
// The rules under test:
//   * a reset deletes ONLY the selected categories in scope —
//     master data (products/customers) is never touched;
//   * the snapshot is written before the delete and restore
//     brings the rows (and batch quantities) back;
//   * a posted GRN reset reverses its stock (clamped at 0);
//   * an expense reset reverses its journal instead of deleting
//     journal lines (the DB trigger forbids that);
//   * a closed month refuses records dated inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  DATA_RESET_ROLES,
  MASTER_TABLES_NEVER_RESET,
  RESET_CATEGORIES,
  ZERO_START_CATEGORIES,
  parseDataResetBody,
} from "./retail-data-reset.ts";
import {
  fetchLastReset,
  fetchResetCounts,
  restoreLastReset,
  runDataReset,
} from "./retail-data-reset-store.ts";
import {
  assertRetailMonthOpen,
  closeRetailMonth,
  computeMonthSummary,
  reopenRetailMonth,
} from "./retail-month-close-store.ts";
import type { SessionClaims } from "./api.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OWNER = "14141414-1414-4141-8141-414141414141";
const P1 = "66666666-6666-4666-8666-666666666666";
const CUST1 = "77777777-7777-4777-8777-777777777777";
const BATCH1 = "88888888-8888-4888-8888-888888888888";
const ACCT_EXP = "99999999-9999-4999-8999-999999999999";
const ACCT_CASH = "12121212-1212-4121-8121-121212121212";

type Row = Record<string, unknown>;

function session(): SessionClaims {
  return { userId: OWNER, tenantId: TENANT, role: "owner" };
}

const num = (v: unknown): number =>
  typeof v === "string" ? Number(v) : (v as number);

/** Date value of a row for range filtering (fixtures use ISO). */
function rowDate(table: string, row: Row): string {
  const col =
    table === "retail_sales"
      ? "sale_date"
      : table === "expenses"
        ? "expense_date"
        : table === "retail_cash_counts" || table === "retail_cash_movements"
          ? "business_date"
          : table === "retail_manual_profits"
            ? "profit_date"
            : table === "till_sessions"
              ? "opened_at"
              : "created_at";
  return String(row[col] ?? "").slice(0, 10);
}

class FakeDb {
  seq = 0;
  tables: Record<string, Row[]> = {
    retail_sales: [],
    retail_sale_items: [],
    retail_sale_batches: [],
    retail_sale_returns: [],
    retail_sale_return_items: [],
    retail_sale_return_batches: [],
    credit_transactions: [],
    supplier_transactions: [],
    retail_grns: [],
    retail_grn_items: [],
    retail_grn_vendor_benefits: [],
    retail_stock_counts: [],
    retail_stock_count_lines: [],
    retail_stock_adjustments: [],
    expenses: [],
    journal_entries: [],
    journal_lines: [],
    retail_cash_counts: [],
    retail_manual_profits: [],
    retail_cash_movements: [],
    retail_loyalty_transactions: [],
    retail_held_receipts: [],
    retail_purchase_returns: [],
    retail_purchase_return_lines: [],
    retail_sale_schemes: [],
    retail_fbr_queue: [],
    retail_opening_stock: [],
    retail_opening_stock_lines: [],
    h_office_accounts: [],
    till_sessions: [],
    suppliers: [],
    khata_entries: [],
    khata_reminders: [],
    retail_customer_prices: [],
    product_units: [],
    product_barcodes: [],
    retail_schemes: [],
    retail_branch_prices: [],
    retail_price_tiers: [],
    retail_product_bom: [],
    retail_purchase_order_items: [],
    retail_missed_sales: [],
    stock_batches: [],
    retail_data_reset_snapshots: [],
    retail_closed_months: [],
    offline_outbox: [] as Row[],
    offline_sync_state: [
      {
        id: 1,
        import_progress: { mode: "full", tables: { products: { done: false } } },
        category_pull_at: { products: "2026-12-20T00:00:00Z" },
        tombstone_cursor: { at: "2026-12-20T00:00:00Z" },
        last_pull_at: "2026-12-20T00:00:00Z",
        full_import_completed_at: "2026-12-19T00:00:00Z",
      },
    ] as Row[],
    products: [{ id: P1, tenant_id: TENANT, name: "Sugar 1kg" }],
    customers: [{ id: CUST1, tenant_id: TENANT, name: "Bilal Kiryana" }],
    audit_log: [],
  };

  nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  asClient(): PoolClient {
    return {
      query: (sql: string, params?: unknown[]) => this.query(sql, params ?? []),
    } as unknown as PoolClient;
  }

  private q(rows: Row[]) {
    return { rows, rowCount: rows.length };
  }

  async query(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    const p = params as never[];

    // ---- offline sync queue (Dec 27, 2026: reset clears it) ----
    if (s.startsWith("SELECT to_regclass('offline_outbox')")) {
      return this.q([{ t: "offline_outbox" }]);
    }
    if (s.startsWith("SELECT to_regclass('offline_sync_state')")) {
      return this.q([{ t: "offline_sync_state" }]);
    }
    if (s.startsWith("DELETE FROM offline_outbox")) {
      const tables = new Set((p[1] as unknown as string[]).map(String));
      const entities = new Set((p[2] as unknown as string[]).map(String));
      const before = this.tables.offline_outbox.length;
      this.tables.offline_outbox = this.tables.offline_outbox.filter((r) => {
        if (String(r.tenant_id) !== String(p[0])) return true;
        if (r.synced_at || r.parked_at) return true;
        const payload = (r.payload ?? {}) as Row;
        const hit =
          (r.entity === "master" && tables.has(String(payload.table))) ||
          entities.has(String(r.entity));
        return !hit;
      });
      return { rows: [], rowCount: before - this.tables.offline_outbox.length };
    }
    if (s.startsWith("UPDATE offline_sync_state") && s.includes("import_progress = NULL")) {
      const st = this.tables.offline_sync_state[0];
      if (st) {
        st.import_progress = null;
        st.category_pull_at = {};
        st.tombstone_cursor = null;
        st.last_pull_at = null;
      }
      return this.q([]);
    }

    if (s.includes("INSERT INTO audit_log")) {
      this.tables.audit_log.push({
        tenant_id: p[0],
        actor_user_id: p[1],
        action: p[2],
        entity_type: p[3],
        entity_id: p[4],
        details: p[5],
      });
      return this.q([]);
    }

    // ---- month closing ----
    if (s.startsWith("SELECT id FROM retail_closed_months")) {
      const rows = this.tables.retail_closed_months.filter(
        (r) => r.month === p[0] && !r.reopened_at,
      );
      return this.q(rows.map((r) => ({ id: r.id })));
    }
    if (s.startsWith("INSERT INTO retail_closed_months")) {
      const row: Row = {
        id: this.nextId("cm"),
        tenant_id: p[0],
        month: p[1],
        summary: JSON.parse(String(p[2])),
        closed_by: p[3],
        closed_at: "2026-11-29T00:00:00Z",
        reopened_by: null,
        reopened_at: null,
      };
      this.tables.retail_closed_months.push(row);
      return this.q([row]);
    }
    if (s.startsWith("UPDATE retail_closed_months")) {
      const row = this.tables.retail_closed_months.find(
        (r) => r.month === p[1] && !r.reopened_at,
      );
      if (!row) return this.q([]);
      row.reopened_by = p[0];
      row.reopened_at = "2026-11-29T01:00:00Z";
      return this.q([row]);
    }
    if (s.startsWith("SELECT id, month, summary")) {
      return this.q([...this.tables.retail_closed_months]);
    }
    // Month summary aggregates.
    if (s.includes("FROM retail_sales") && s.includes("count(*)")) {
      const rows = this.tables.retail_sales.filter(
        (r) =>
          r.status === "completed" &&
          String(r.sale_date) >= String(p[0]) &&
          String(r.sale_date) <= String(p[1]),
      );
      return this.q([
        { n: rows.length, total: rows.reduce((a, r) => a + num(r.total_paisa), 0) },
      ]);
    }
    if (s.includes("FROM retail_sale_batches rsb")) {
      let cost = 0;
      for (const rsb of this.tables.retail_sale_batches) {
        const item = this.tables.retail_sale_items.find((i) => i.id === rsb.sale_item_id);
        const sale = item && this.tables.retail_sales.find((x) => x.id === item.sale_id);
        const batch = this.tables.stock_batches.find((b) => b.id === rsb.batch_id);
        if (
          sale?.status === "completed" &&
          String(sale.sale_date) >= String(p[0]) &&
          String(sale.sale_date) <= String(p[1]) &&
          batch
        ) {
          cost += num(rsb.qty) * num(batch.cost_paisa);
        }
      }
      return this.q([{ cost }]);
    }
    if (s.includes("FROM expenses") && s.includes("sum(amount_paisa)")) {
      const rows = this.tables.expenses.filter(
        (r) =>
          r.status === "active" &&
          String(r.expense_date) >= String(p[0]) &&
          String(r.expense_date) <= String(p[1]),
      );
      return this.q([{ total: rows.reduce((a, r) => a + num(r.amount_paisa), 0) }]);
    }
    // (207) Month Close other income = manual profits in range
    // (Cash Extra hits included).
    if (s.includes("FROM retail_manual_profits") && s.includes("sum(amount_paisa)")) {
      const rows = this.tables.retail_manual_profits.filter(
        (r) =>
          String(r.profit_date) >= String(p[0]) &&
          String(r.profit_date) <= String(p[1]),
      );
      return this.q([{ total: rows.reduce((a, r) => a + num(r.amount_paisa), 0) }]);
    }
    if (s.includes("FROM retail_cash_counts") && s.includes("count(*)")) {
      // (207) Latest counted row per counter/day/branch only — a
      // re-save inserts a new row and must not double the variance.
      const inRange = this.tables.retail_cash_counts.filter(
        (r) =>
          String(r.business_date) >= String(p[0]) &&
          String(r.business_date) <= String(p[1]) &&
          r.counted_cash_paisa !== null &&
          r.counted_cash_paisa !== undefined,
      );
      const latest = new Map<string, Row>();
      for (const r of inRange) {
        const key = `${r.counter_no}|${r.business_date}|${r.branch_id ?? ""}`;
        const prev = latest.get(key);
        if (!prev || String(r.created_at) >= String(prev.created_at)) {
          latest.set(key, r);
        }
      }
      const rows = [...latest.values()];
      return this.q([
        {
          n: rows.length,
          variance: rows.reduce((a, r) => a + num(r.variance_paisa ?? 0), 0),
        },
      ]);
    }
    if (s.includes("FROM credit_transactions") && s.includes("sum(amount_paisa)")) {
      const rows = this.tables.credit_transactions.filter(
        (r) => String(r.created_at).slice(0, 10) <= String(p[0]),
      );
      return this.q([{ total: rows.reduce((a, r) => a + num(r.amount_paisa), 0) }]);
    }
    if (s.includes("FROM retail_grns") && s.includes("sum(total_cost_paisa)")) {
      const rows = this.tables.retail_grns.filter(
        (r) =>
          r.status === "posted" &&
          String(r.posted_at ?? "").slice(0, 10) <= String(p[0]),
      );
      return this.q([{ total: rows.reduce((a, r) => a + num(r.total_cost_paisa), 0) }]);
    }
    if (s.includes("FROM supplier_transactions") && s.includes("sum(amount_paisa)")) {
      const rows = this.tables.supplier_transactions.filter(
        (r) => String(r.created_at).slice(0, 10) <= String(p[0]),
      );
      return this.q([{ total: rows.reduce((a, r) => a + num(r.amount_paisa), 0) }]);
    }
    if (s.includes("FROM retail_purchase_returns") && s.includes("sum(total_claim_paisa)")) {
      const rows = this.tables.retail_purchase_returns.filter(
        (r) =>
          r.status === "sent" &&
          String(r.sent_at ?? "").slice(0, 10) <= String(p[0]),
      );
      return this.q([{ total: rows.reduce((a, r) => a + num(r.total_claim_paisa), 0) }]);
    }

    // ---- journals (insertJournalEntry / fetchJournalEntry) ----
    if (s.startsWith("INSERT INTO journal_entries")) {
      const row: Row = {
        id: this.nextId("je"),
        tenant_id: p[0],
        branch_id: p[1],
        entry_date: p[2],
        trading_day: p[3],
        source: p[4],
        source_ref: p[5],
        memo: p[6],
        reverses_entry_id: p[7],
        posted_by: p[8],
        created_at: "2026-11-29T00:00:00Z",
      };
      this.tables.journal_entries.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.startsWith("INSERT INTO journal_lines")) {
      this.tables.journal_lines.push({
        id: this.nextId("jl"),
        tenant_id: p[0],
        entry_id: p[1],
        account_id: p[2],
        debit_paisa: p[3],
        credit_paisa: p[4],
      });
      return this.q([]);
    }
    if (s.includes("FROM journal_entries e") && s.includes("WHERE e.id = $1")) {
      const entry = this.tables.journal_entries.find((e) => e.id === p[0]);
      if (!entry) return this.q([]);
      return this.q([
        {
          ...entry,
          branch_name: null,
          posted_by_name: "Owner",
          is_reversed: this.tables.journal_entries.some(
            (r) => r.reverses_entry_id === entry.id,
          ),
        },
      ]);
    }
    if (s.includes("FROM journal_lines l JOIN accounts")) {
      const lines = this.tables.journal_lines
        .filter((l) => l.entry_id === p[0])
        .map((l) => ({
          ...l,
          account_code: "1000",
          account_name: "Acct",
          account_type: "expense",
        }));
      return this.q(lines);
    }
    if (s.startsWith("SELECT * FROM journal_entries WHERE id = $1")) {
      return this.q(this.tables.journal_entries.filter((e) => e.id === p[0]));
    }
    if (s.startsWith("SELECT * FROM journal_lines WHERE entry_id = $1")) {
      return this.q(this.tables.journal_lines.filter((l) => l.entry_id === p[0]));
    }
    if (s.startsWith("SELECT id FROM journal_entries WHERE reverses_entry_id = $1")) {
      return this.q(
        this.tables.journal_entries
          .filter((e) => e.reverses_entry_id === p[0])
          .map((e) => ({ id: e.id })),
      );
    }
    if (s.includes("AT TIME ZONE 'Asia/Karachi')::date::text AS today")) {
      return this.q([{ today: "2026-11-29" }]);
    }

    // ---- snapshots ----
    if (s.startsWith("INSERT INTO retail_data_reset_snapshots")) {
      const row: Row = {
        id: this.nextId("snap"),
        tenant_id: p[0],
        created_by: p[1],
        categories: JSON.parse(String(p[2])),
        scope: JSON.parse(String(p[3])),
        counts: JSON.parse(String(p[4])),
        payload: JSON.parse(String(p[5])),
        restored_by: null,
        restored_at: null,
        created_at: "2026-11-29T00:00:00Z",
      };
      this.tables.retail_data_reset_snapshots.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.startsWith("SELECT id, categories, scope, counts")) {
      const rows = [...this.tables.retail_data_reset_snapshots].reverse();
      return this.q(rows.slice(0, 1));
    }
    if (s.startsWith("SELECT id, categories, payload FROM retail_data_reset_snapshots")) {
      const rows = [...this.tables.retail_data_reset_snapshots]
        .reverse()
        .filter((r) => !r.restored_at);
      return this.q(rows.slice(0, 1));
    }
    if (s.startsWith("UPDATE retail_data_reset_snapshots")) {
      const row = this.tables.retail_data_reset_snapshots.find((r) => r.id === p[1]);
      if (row) {
        row.restored_by = p[0];
        row.restored_at = "2026-11-29T02:00:00Z";
      }
      return this.q([]);
    }

    // ---- stock batches ----
    if (s.startsWith("SELECT id, qty_on_hand::text")) {
      return this.q(
        this.tables.stock_batches
          .filter((b) => num(b.qty_on_hand) !== 0)
          .map((b) => ({ id: b.id, qty_on_hand: String(b.qty_on_hand) })),
      );
    }
    if (s.startsWith("SELECT id, qty_on_hand FROM stock_batches")) {
      const rows = this.tables.stock_batches.filter(
        (b) =>
          b.product_id === p[0] &&
          b.batch_no === p[1] &&
          (b.expiry_date ?? null) === (p[2] ?? null),
      );
      return this.q(rows.map((b) => ({ id: b.id, qty_on_hand: b.qty_on_hand })));
    }
    if (s.startsWith("UPDATE stock_batches SET qty_on_hand = 0")) {
      for (const b of this.tables.stock_batches) b.qty_on_hand = 0;
      return this.q([]);
    }
    if (s.startsWith("UPDATE stock_batches SET qty_on_hand = qty_on_hand -")) {
      const batch = this.tables.stock_batches.find((b) => b.id === p[1]);
      if (batch) batch.qty_on_hand = num(batch.qty_on_hand) - num(p[0]);
      return this.q([]);
    }
    if (s.startsWith("UPDATE stock_batches SET qty_on_hand = $1")) {
      const batch = this.tables.stock_batches.find((b) => b.id === p[1]);
      if (batch) batch.qty_on_hand = num(p[0]);
      return this.q([]);
    }

    if (
      s.startsWith("SAVEPOINT") ||
      s.startsWith("RELEASE SAVEPOINT") ||
      s.startsWith("ROLLBACK TO SAVEPOINT") ||
      s.includes("set_config('app.data_reset'")
    ) {
      return this.q([]);
    }

    // ---- generic table ops ----
    const selectStar = s.match(/^SELECT (\*|id) FROM (\w+)(.*)$/);
    if (selectStar) {
      const [, cols, table, rest] = selectStar;
      let rows = [...(this.tables[table] ?? [])];
      const anyMatch = rest.match(/WHERE (\w+) = ANY\(\$1::uuid\[\]\)/);
      if (anyMatch) {
        const ids = new Set((p[0] as unknown as string[]).map(String));
        rows = rows.filter((r) => ids.has(String(r[anyMatch[1]])));
      } else {
        if (rest.includes("kind IN ('receiving', 'owner_cash_out')")) {
          rows = rows.filter((r) =>
            ["receiving", "owner_cash_out"].includes(String(r.kind)),
          );
        }
        const dateMatch = rest.match(/>= \$(\d+)::date AND .*<= \$(\d+)::date/);
        if (dateMatch) {
          rows = rows.filter((r) => {
            const d = rowDate(table, r);
            return d >= String(p[Number(dateMatch[1]) - 1]) && d <= String(p[Number(dateMatch[2]) - 1]);
          });
        }
        const branchMatch = rest.match(/branch_id = \$(\d+)::uuid/);
        if (branchMatch) {
          rows = rows.filter(
            (r) => String(r.branch_id) === String(p[Number(branchMatch[1]) - 1]),
          );
        }
      }
      return this.q(cols === "id" ? rows.map((r) => ({ id: r.id })) : rows);
    }
    const deleteMatch = s.match(/^DELETE FROM (\w+) WHERE id::text = ANY\(\$1::text\[\]\)/);
    if (deleteMatch) {
      const table = deleteMatch[1];
      const ids = new Set((p[0] as unknown as string[]).map(String));
      const before = this.tables[table].length;
      this.tables[table] = this.tables[table].filter((r) => !ids.has(String(r.id)));
      return { rows: [], rowCount: before - this.tables[table].length };
    }
    const insertMatch = s.match(/^INSERT INTO (\w+) \(([^)]+)\) OVERRIDING SYSTEM VALUE VALUES/);
    if (insertMatch) {
      const table = insertMatch[1];
      const cols = insertMatch[2].split(",").map((c) => c.trim().replace(/"/g, ""));
      let inserted = 0;
      for (let i = 0; i < p.length; i += cols.length) {
        const row: Row = {};
        cols.forEach((col, j) => {
          row[col] = p[i + j];
        });
        if (this.tables[table].some((r) => r.id === row.id)) continue;
        this.tables[table].push(row);
        inserted += 1;
      }
      return { rows: [], rowCount: inserted };
    }

    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 140)}`);
  }
}

function seedSale(db: FakeDb, id: string, saleDate: string, totalPaisa: number) {
  db.tables.retail_sales.push({
    id,
    tenant_id: TENANT,
    status: "completed",
    sale_date: saleDate,
    total_paisa: totalPaisa,
    created_at: `${saleDate}T10:00:00Z`,
  });
  db.tables.retail_sale_items.push({
    id: `${id}-item`,
    tenant_id: TENANT,
    sale_id: id,
    product_id: P1,
    qty: 1,
    line_total_paisa: totalPaisa,
    created_at: `${saleDate}T10:00:00Z`,
  });
  db.tables.retail_sale_batches.push({
    id: `${id}-batch`,
    tenant_id: TENANT,
    sale_item_id: `${id}-item`,
    batch_id: BATCH1,
    qty: 1,
    created_at: `${saleDate}T10:00:00Z`,
  });
}

// ------------------------------------------------------------------
// Pure parsing + plan safety
// ------------------------------------------------------------------

test("parseDataResetBody: valid body, dedupes categories", () => {
  const parsed = parseDataResetBody({
    categories: ["sales", "sales", "held"],
    scope: { type: "range", from: "2026-11-01", to: "2026-11-30" },
    confirm: "RESET",
    password: "4709",
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.deepEqual(parsed.categories, ["sales", "held"]);
    assert.deepEqual(parsed.scope, { type: "range", from: "2026-11-01", to: "2026-11-30" });
  }
});

test("parseDataResetBody: refuses missing category / scope / confirm / password", () => {
  const base = { scope: { type: "all" }, confirm: "RESET", password: "4709" };
  assert.ok("error" in parseDataResetBody({ ...base, categories: [] }));
  assert.ok("error" in parseDataResetBody({ ...base, categories: ["nope"] }));
  assert.ok("error" in parseDataResetBody({ categories: ["sales"], confirm: "RESET", password: "4709" }));
  assert.ok(
    "error" in
      parseDataResetBody({
        categories: ["sales"],
        scope: { type: "range", from: "2026-11-30", to: "2026-11-01" },
        confirm: "RESET",
        password: "4709",
      }),
  );
  assert.ok(
    "error" in
      parseDataResetBody({ categories: ["sales"], scope: { type: "all" }, confirm: "reset", password: "4709" }),
  );
  assert.ok(
    "error" in
      parseDataResetBody({ categories: ["sales"], scope: { type: "all" }, confirm: "RESET", password: "" }),
  );
  // Any non-empty password parses — the route verifies it against
  // the owner's account; there is no PIN format any more.
  assert.ok(
    !("error" in parseDataResetBody({ categories: ["sales"], scope: { type: "all" }, confirm: "RESET", password: "12" })),
  );
});

test("plans never touch protected tables and list parents before children", () => {
  const planned = new Set<string>();
  for (const category of RESET_CATEGORIES) {
    const seen = new Set<string>();
    for (const step of category.tables) {
      planned.add(step.table);
      if (step.parentTable) {
        assert.ok(
          seen.has(step.parentTable),
          `${category.key}: ${step.table} lists parent ${step.parentTable} before it appears`,
        );
      }
      seen.add(step.table);
    }
  }
  for (const master of MASTER_TABLES_NEVER_RESET) {
    assert.ok(!planned.has(master), `master table ${master} must never be in a reset plan`);
  }
});

test("data reset gate: owner only — pinned", () => {
  // Owner order Dec 14, 2026: Data Reset is for the owner only
  // (supersedes Nov 29 owner + manager). Every Data Reset API
  // surface gates on this one list.
  assert.deepEqual([...DATA_RESET_ROLES], ["owner"]);
  for (const refused of ["supervisor", "cashier", "salesman", "stock_keeper", "karigar", "accountant", "purchaser"]) {
    assert.ok(
      !(DATA_RESET_ROLES as readonly string[]).includes(refused),
      `${refused} must stay refused by the data reset gate`,
    );
  }
});

// ------------------------------------------------------------------
// Store round-trips
// ------------------------------------------------------------------

test("reset: range-scoped sales wipe, masters + credit intact, restore brings rows back", async () => {
  const db = new FakeDb();
  seedSale(db, "sale-in", "2026-11-10", 14500);
  seedSale(db, "sale-out", "2026-10-05", 20000);
  db.tables.credit_transactions.push(
    { id: "ct-in", tenant_id: TENANT, customer_id: CUST1, amount_paisa: 5000, created_at: "2026-11-10T10:00:00Z" },
    { id: "ct-out", tenant_id: TENANT, customer_id: CUST1, amount_paisa: 7000, created_at: "2026-10-05T10:00:00Z" },
  );
  const client = db.asClient();

  const result = await runDataReset(client, session(), {
    categories: ["sales"],
    scope: { type: "range", from: "2026-11-01", to: "2026-11-30" },
    branchId: null,
    password: "4709",
  });

  // Only the in-range sale + its children are gone; credit stays.
  assert.deepEqual(db.tables.retail_sales.map((r) => r.id), ["sale-out"]);
  assert.deepEqual(db.tables.retail_sale_items.map((r) => r.id), ["sale-out-item"]);
  assert.deepEqual(db.tables.retail_sale_batches.map((r) => r.id), ["sale-out-batch"]);
  assert.deepEqual(
    db.tables.credit_transactions.map((r) => r.id).sort(),
    ["ct-in", "ct-out"],
  );
  assert.equal(result.counts["retail_sales"], 1);
  // Masters untouched.
  assert.equal(db.tables.products.length, 1);
  assert.equal(db.tables.customers.length, 1);
  // Snapshot + audit written.
  assert.equal(db.tables.retail_data_reset_snapshots.length, 1);
  const snap = db.tables.retail_data_reset_snapshots[0];
  assert.equal((snap.payload as Row)["retail_sales"] instanceof Array, true);
  assert.ok(db.tables.audit_log.some((a) => a.action === "retail.data_reset"));
  const last = await fetchLastReset(client);
  assert.equal(last?.restorable, true);
  assert.equal(last?.id, result.snapshotId);

  // Restore brings everything back.
  const restored = await restoreLastReset(client, session());
  assert.ok(!("error" in restored));
  assert.deepEqual(
    db.tables.retail_sales.map((r) => r.id).sort(),
    ["sale-in", "sale-out"],
  );
  assert.deepEqual(
    db.tables.credit_transactions.map((r) => r.id).sort(),
    ["ct-in", "ct-out"],
  );
  assert.ok(db.tables.retail_data_reset_snapshots[0].restored_at);
  assert.ok(db.tables.audit_log.some((a) => a.action === "retail.data_reset.restore"));
  // A second restore has nothing to restore.
  const again = await restoreLastReset(client, session());
  assert.ok("error" in again && again.status === 404);
});

test("reset: GRN reset never changes stock quantities (owner Dec 21 zero-start)", async () => {
  const db = new FakeDb();
  db.tables.stock_batches.push({
    id: BATCH1,
    tenant_id: TENANT,
    product_id: P1,
    batch_no: "BN-1",
    expiry_date: "2027-11-28",
    qty_on_hand: 15,
    cost_paisa: 10000,
  });
  db.tables.retail_grns.push({
    id: "grn-1",
    tenant_id: TENANT,
    status: "posted",
    total_cost_paisa: 100000,
    created_at: "2026-11-05T09:00:00Z",
    posted_at: "2026-11-05T09:00:00Z",
  });
  db.tables.retail_grn_items.push({
    id: "grni-1",
    tenant_id: TENANT,
    grn_id: "grn-1",
    product_id: P1,
    qty: 10,
    cost_paisa: 10000,
    batch_no: "BN-1",
    // node-pg returns DATE columns as JS Date objects — the
    // reversal must normalize this, not String().slice() it
    // (regression: staging drive R4.4, "Sun Nov 28" 500).
    expiry_date: new Date(2027, 10, 28),
    created_at: "2026-11-05T09:00:00Z",
  });
  const client = db.asClient();

  const result = await runDataReset(client, session(), {
    categories: ["grns"],
    scope: { type: "all" },
    branchId: null,
    password: "4709",
  });
  assert.equal(db.tables.retail_grns.length, 0);
  assert.equal(db.tables.retail_grn_items.length, 0);
  // Stock unticked = quantities stay exactly (15), even though
  // the deleted GRN had brought 10 of them in.
  assert.equal(num(db.tables.stock_batches[0].qty_on_hand), 15);
  assert.equal(result.stockShortfall, 0);

  const restored = await restoreLastReset(client, session());
  assert.ok(!("error" in restored));
  assert.equal(db.tables.retail_grns.length, 1);
  assert.equal(num(db.tables.stock_batches[0].qty_on_hand), 15);
});

test("reset: stock category zeroes batches, restore puts quantities back", async () => {
  const db = new FakeDb();
  db.tables.stock_batches.push({
    id: BATCH1,
    tenant_id: TENANT,
    product_id: P1,
    batch_no: "BN-1",
    expiry_date: null,
    qty_on_hand: 42,
    cost_paisa: 10000,
  });
  const client = db.asClient();

  await runDataReset(client, session(), {
    categories: ["stock"],
    scope: { type: "all" },
    branchId: null,
    password: "4709",
  });
  assert.equal(num(db.tables.stock_batches[0].qty_on_hand), 0);
  assert.equal(db.tables.stock_batches.length, 1); // row kept, never deleted

  const restored = await restoreLastReset(client, session());
  assert.ok(!("error" in restored));
  assert.equal(num(db.tables.stock_batches[0].qty_on_hand), 42);
});

test("reset: expense journal is reversed (not deleted); restore re-posts it", async () => {
  const db = new FakeDb();
  db.tables.journal_entries.push({
    id: "je-1",
    tenant_id: TENANT,
    branch_id: null,
    entry_date: "2026-11-10",
    trading_day: null,
    source: "expense",
    source_ref: null,
    memo: null,
    reverses_entry_id: null,
    posted_by: OWNER,
    created_at: "2026-11-10T10:00:00Z",
  });
  db.tables.journal_lines.push(
    { id: "jl-1", tenant_id: TENANT, entry_id: "je-1", account_id: ACCT_EXP, debit_paisa: 5000, credit_paisa: 0 },
    { id: "jl-2", tenant_id: TENANT, entry_id: "je-1", account_id: ACCT_CASH, debit_paisa: 0, credit_paisa: 5000 },
  );
  db.tables.expenses.push({
    id: "exp-1",
    tenant_id: TENANT,
    expense_date: "2026-11-10",
    amount_paisa: 5000,
    status: "active",
    journal_entry_id: "je-1",
    created_at: "2026-11-10T10:00:00Z",
  });
  const client = db.asClient();

  await runDataReset(client, session(), {
    categories: ["expenses"],
    scope: { type: "all" },
    branchId: null,
    password: "4709",
  });
  assert.equal(db.tables.expenses.length, 0);
  // Original entry + one reversal; lines swapped, ledger nets zero.
  assert.equal(db.tables.journal_entries.length, 2);
  const reversal = db.tables.journal_entries[1];
  assert.equal(reversal.source, "reversal");
  assert.equal(reversal.reverses_entry_id, "je-1");
  const reversalLines = db.tables.journal_lines.filter((l) => l.entry_id === reversal.id);
  assert.equal(reversalLines.length, 2);
  assert.equal(
    reversalLines.find((l) => l.account_id === ACCT_EXP)?.credit_paisa,
    5000,
  );

  const restored = await restoreLastReset(client, session());
  assert.ok(!("error" in restored));
  assert.equal(db.tables.expenses.length, 1);
  // Restored expense links a FRESH expense journal (3rd entry).
  assert.equal(db.tables.journal_entries.length, 3);
  const fresh = db.tables.journal_entries[2];
  assert.equal(fresh.source, "expense");
  assert.equal(db.tables.expenses[0].journal_entry_id, fresh.id);
});

// ------------------------------------------------------------------
// Month closing
// ------------------------------------------------------------------

test("month close: summary math, enforcement, double-close, reopen", async () => {
  const db = new FakeDb();
  seedSale(db, "sale-oct", "2026-10-10", 14500);
  seedSale(db, "sale-nov", "2026-11-02", 99900);
  db.tables.stock_batches.push({
    id: BATCH1,
    tenant_id: TENANT,
    product_id: P1,
    batch_no: "BN-1",
    expiry_date: null,
    qty_on_hand: 50,
    cost_paisa: 10000,
  });
  db.tables.expenses.push({
    id: "exp-oct",
    tenant_id: TENANT,
    expense_date: "2026-10-12",
    amount_paisa: 3000,
    status: "active",
    journal_entry_id: null,
    created_at: "2026-10-12T10:00:00Z",
  });
  db.tables.credit_transactions.push({
    id: "ct-oct",
    tenant_id: TENANT,
    customer_id: CUST1,
    amount_paisa: 1254000,
    created_at: "2026-10-15T10:00:00Z",
  });
  db.tables.retail_grns.push({
    id: "grn-oct",
    tenant_id: TENANT,
    status: "posted",
    total_cost_paisa: 14146000,
    created_at: "2026-10-03T09:00:00Z",
    posted_at: "2026-10-03T09:00:00Z",
  });
  db.tables.supplier_transactions.push({
    id: "st-oct",
    tenant_id: TENANT,
    amount_paisa: -100000,
    created_at: "2026-10-20T10:00:00Z",
  });
  const client = db.asClient();

  const summary = await computeMonthSummary(client, "2026-10");
  assert.equal(summary.sales_count, 1);
  assert.equal(summary.sales_total_paisa, 14500);
  assert.equal(summary.profit_paisa, 14500 - 10000); // 1 unit × Rs 100 cost
  assert.equal(summary.expenses_paisa, 3000);
  assert.equal(summary.receivables_paisa, 1254000);
  assert.equal(summary.payables_paisa, 14146000 - 100000);

  const closed = await closeRetailMonth(client, session(), "2026-10");
  assert.ok(!("error" in closed));
  assert.ok(db.tables.audit_log.some((a) => a.action === "retail.month.close"));

  // Enforcement: October dates refused, November dates pass.
  const refused = await assertRetailMonthOpen(client, "2026-10-15");
  assert.ok(refused && refused.includes("Month is closed"));
  assert.equal(await assertRetailMonthOpen(client, "2026-11-01"), null);

  // Double close refused; reopen works once.
  const again = await closeRetailMonth(client, session(), "2026-10");
  assert.ok("error" in again && again.status === 409);
  const reopened = await reopenRetailMonth(client, session(), "2026-10");
  assert.ok(!("error" in reopened));
  assert.equal(await assertRetailMonthOpen(client, "2026-10-15"), null);
  const reopenAgain = await reopenRetailMonth(client, session(), "2026-10");
  assert.ok("error" in reopenAgain && reopenAgain.status === 404);
});

test("parse: products tick auto-ticks dependencies; master + branch refused", () => {
  const parsed = parseDataResetBody({
    categories: ["products"],
    scope: { type: "all" },
    confirm: "RESET",
    password: "4709",
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.deepEqual(parsed.categories, [
      "products",
      "sales",
      "purchase_returns",
      "grns",
      "stock",
    ]);
  }
  const refused = parseDataResetBody({
    categories: ["products"],
    scope: { type: "all" },
    branchId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    confirm: "RESET",
    password: "4709",
  });
  assert.ok("error" in refused);
});

test("reset: sales only — products, stock, customers stay exact", async () => {
  const db = new FakeDb();
  seedSale(db, "sale-1", "2026-12-01", 10000);
  db.tables.stock_batches.push({
    id: BATCH1, tenant_id: TENANT, product_id: P1, batch_no: "B1",
    expiry_date: null, qty_on_hand: 7,
  });
  const counts = await fetchResetCounts(db.asClient(), { type: "all" }, null);
  // Badge = primary records only (owner Dec 21: "Products
  // 75046" was products + barcodes + units + batches).
  assert.equal(counts.sales, 1);
  assert.equal(counts.products, 1);
  await runDataReset(db.asClient(), session(), {
    categories: ["sales"],
    scope: { type: "all" },
    branchId: null,
    password: "4709",
  });
  assert.equal(db.tables.retail_sales.length, 0);
  assert.equal(db.tables.products.length, 1);
  assert.equal(db.tables.customers.length, 1);
  assert.equal(num(db.tables.stock_batches[0].qty_on_hand), 7);
});

test("reset: stock only zeroes quantities, products and sales stay", async () => {
  const db = new FakeDb();
  seedSale(db, "sale-1", "2026-12-01", 10000);
  db.tables.stock_batches.push({
    id: BATCH1, tenant_id: TENANT, product_id: P1, batch_no: "B1",
    expiry_date: null, qty_on_hand: 7,
  });
  await runDataReset(db.asClient(), session(), {
    categories: ["stock"],
    scope: { type: "all" },
    branchId: null,
    password: "4709",
  });
  assert.equal(num(db.tables.stock_batches[0].qty_on_hand), 0);
  assert.equal(db.tables.products.length, 1);
  assert.equal(db.tables.retail_sales.length, 1);
});

test("reset: fresh start (all ticks) zeroes every category, restore works", async () => {
  const db = new FakeDb();
  seedSale(db, "sale-1", "2026-12-01", 10000);
  db.tables.stock_batches.push({
    id: BATCH1, tenant_id: TENANT, product_id: P1, batch_no: "B1",
    expiry_date: null, qty_on_hand: 7,
  });
  db.tables.suppliers.push({ id: "sup-1", tenant_id: TENANT, name: "Amin" });
  db.tables.supplier_transactions.push({
    id: "st-1", tenant_id: TENANT, supplier_id: "sup-1",
    created_at: "2026-12-01T10:00:00Z", amount_paisa: 500,
  });
  db.tables.credit_transactions.push({
    id: "ct-1", tenant_id: TENANT, customer_id: CUST1,
    created_at: "2026-12-01T10:00:00Z", amount_paisa: 300,
  });
  const all = RESET_CATEGORIES.map((c) => c.key);
  await runDataReset(db.asClient(), session(), {
    categories: all,
    scope: { type: "all" },
    branchId: null,
    password: "4709",
  });
  for (const table of [
    "products", "customers", "suppliers", "retail_sales",
    "credit_transactions", "supplier_transactions", "stock_batches",
  ]) {
    assert.equal(db.tables[table].length, 0, `${table} must be empty`);
  }
  const restored = await restoreLastReset(db.asClient(), session());
  assert.ok(!("error" in restored));
  assert.equal(db.tables.products.length, 1);
  assert.equal(db.tables.customers.length, 1);
  assert.equal(db.tables.suppliers.length, 1);
  assert.equal(db.tables.retail_sales.length, 1);
  assert.equal(num(db.tables.stock_batches[0].qty_on_hand), 7);
});

test("migration 256 grants pos_app DELETE on khata_reminders (Dec 21 live 500)", async () => {
  // Owner Dec 21, 2026: live Data Reset died with 42501
  // "permission denied for table khata_reminders" because
  // migration 203 granted only SELECT, INSERT. The reset
  // DELETEs this table (Customers + Credit tick), so the
  // grant must exist in the migration chain forever.
  const { readFileSync } = await import("node:fs");
  const sql = readFileSync(
    new URL(
      "../../../infra/db/init/256_retail_data_reset_khata_reminders_grant.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(sql, /GRANT UPDATE, DELETE ON khata_reminders TO pos_app/);
  const credit = RESET_CATEGORIES.find((c) => c.key === "credit")!;
  assert.ok(credit.tables.some((t) => t.table === "khata_reminders"));
});


test("zero-start preset keeps Products + Stock, clears everything else", () => {
  assert.ok(!ZERO_START_CATEGORIES.includes("products"));
  assert.ok(!ZERO_START_CATEGORIES.includes("stock"));
  for (const key of [
    "credit", "supplier", "sales", "purchase_returns", "grns",
    "expenses", "cash", "loyalty", "held", "audit",
  ] as const) {
    assert.ok(ZERO_START_CATEGORIES.includes(key), key);
  }
  assert.equal(ZERO_START_CATEGORIES.length, RESET_CATEGORIES.length - 2);
});

test("reset: FULL reset clears the pending sync queue with the data (owner Dec 27)", async () => {
  const db = new FakeDb();
  seedSale(db, "sale-q", "2026-11-10", 5000);
  const outboxRow = (entity: string, table: string | null, extra: Row = {}): Row => ({
    tenant_id: TENANT,
    entity,
    entity_id: `${entity}-${table ?? "x"}`,
    action: "upsert",
    payload: table ? { table } : {},
    synced_at: null,
    parked_at: null,
    ...extra,
  });
  db.tables.offline_outbox.push(
    outboxRow("master", "products"),
    outboxRow("master", "customers"),
    outboxRow("sale", null),
    outboxRow("expense", null),
    // Users are never reset — their queue entries stay.
    outboxRow("master", "users"),
    // Parked rows stay visible with their reason.
    outboxRow("expense", null, { entity_id: "expense-parked", parked_at: "2026-12-20T00:00:00Z" }),
    // Synced history stays — it records what once travelled.
    outboxRow("sale", null, { entity_id: "sale-old", synced_at: "2026-12-20T00:00:00Z" }),
  );
  const client = db.asClient();
  await runDataReset(client, session(), {
    categories: RESET_CATEGORIES.map((c) => c.key),
    scope: { type: "all" },
    branchId: null,
    password: "4709",
  });
  const left = db.tables.offline_outbox;
  assert.deepEqual(
    left.map((r) => r.entity_id).sort(),
    ["expense-parked", "master-users", "sale-old"],
  );
  // Full reset also restarts the pull bookkeeping; the first
  // import completion stamp (the owner's choice) stays.
  const st = db.tables.offline_sync_state[0];
  assert.equal(st.import_progress, null);
  assert.equal(st.last_pull_at, null);
  assert.deepEqual(st.category_pull_at, {});
  assert.equal(st.full_import_completed_at, "2026-12-19T00:00:00Z");
});

test("reset: range-scoped reset never touches the sync queue", async () => {
  const db = new FakeDb();
  seedSale(db, "sale-r", "2026-11-10", 5000);
  db.tables.offline_outbox.push({
    tenant_id: TENANT,
    entity: "sale",
    entity_id: "sale-r",
    action: "upsert",
    payload: {},
    synced_at: null,
    parked_at: null,
  });
  const client = db.asClient();
  await runDataReset(client, session(), {
    categories: ["sales"],
    scope: { type: "range", from: "2026-11-01", to: "2026-11-30" },
    branchId: null,
    password: "4709",
  });
  assert.equal(db.tables.offline_outbox.length, 1);
  assert.ok(db.tables.offline_sync_state[0].import_progress);
});
