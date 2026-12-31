// Cash short/extra hits the books (207, owner order Dec 8, 2026
// ~18:01 PKT: "Ye record hona chahye yrr hit krna chahye").
//
// Pins the whole rule against a fake PoolClient driving the REAL
// syncCashVarianceHit:
//   short    -> exactly one active Cash Shortage expense + journal
//   extra    -> exactly one Cash Extra manual-profit income + journal
//   re-save  -> still ONE entry (relinked to the newest count row),
//               variance/entry unchanged — never a double hit
//   edit     -> amount updates in place; short<->extra flips the
//               head; balanced removes the entry
//   branch   -> a Branch 2 count hits Branch 2 only
//   closed   -> a closed retail month refuses the hit loudly (409)
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  planCashVarianceHit,
} from "./retail-cash-variance-hit.ts";
import {
  CashVarianceHitError,
  syncCashVarianceHit,
  type CashCountForHit,
} from "./retail-cash-variance-hit-store.ts";

const MAIN = "11111111-1111-4111-8111-111111111111";
const BR2 = "22222222-2222-4222-8222-222222222222";
const DATE = "2026-12-08";
const SESSION = { tenantId: "tenant-1", userId: "user-1", pinVerified: false, role: "owner" };

type Row = Record<string, unknown>;

class FakeDb {
  counts: Row[] = [];
  expenses: Row[] = [];
  extras: Row[] = [];
  journals: Row[] = [];
  journalLines: Row[] = [];
  audits: Row[] = [];
  closedMonths = new Set<string>();
  private seq = 0;

  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  private q(rows: Row[]) {
    return Promise.resolve({ rows, rowCount: rows.length });
  }
  private id(prefix: string) {
    return `${prefix}-${++this.seq}`;
  }

  addCount(over: Partial<CashCountForHit> = {}): CashCountForHit {
    const count: CashCountForHit = {
      id: this.id("count"),
      branch_id: MAIN,
      counter_no: 1,
      business_date: DATE,
      variance_paisa: 0,
      counted_by: "user-1",
      ...over,
    };
    this.counts.push({ ...count });
    return count;
  }

  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];

    // --- existing-hit lookup (join through the count key) ---
    if (s.includes("FROM expenses e") && s.includes("JOIN retail_cash_counts")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const rows = this.expenses.filter((e) => {
        if (e.status !== "active") return false;
        const c = this.counts.find((x) => x.id === e.source_cash_count_id);
        return c && c.business_date === date && c.counter_no === counterNo &&
          (c.branch_id ?? null) === (branchId ?? null);
      });
      return this.q(rows.map((r) => ({ ...r })));
    }
    if (s.includes("FROM retail_manual_profits m") && s.includes("JOIN retail_cash_counts")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const rows = this.extras.filter((m) => {
        const c = this.counts.find((x) => x.id === m.source_cash_count_id);
        return c && c.business_date === date && c.counter_no === counterNo &&
          (c.branch_id ?? null) === (branchId ?? null);
      });
      return this.q(rows.map((r) => ({ ...r })));
    }
    // --- direct-hit lookup by the count row itself (Dec 31,
    // idempotent close): a hit already linked to THIS count is
    // found and updated, never re-inserted against the unique
    // source index.
    if (s.includes("FROM expenses e") && s.includes("e.source_cash_count_id = $1")) {
      const rows = this.expenses.filter(
        (e) => e.source_cash_count_id === p[0] && e.status === "active",
      );
      return this.q(rows.map((r) => ({ ...r })));
    }
    if (s.includes("FROM retail_manual_profits m") && s.includes("m.source_cash_count_id = $1")) {
      const rows = this.extras.filter((m) => m.source_cash_count_id === p[0]);
      return this.q(rows.map((r) => ({ ...r })));
    }
    // --- guards ---
    if (s.includes("FROM retail_closed_months")) {
      return this.q(this.closedMonths.has(p[0] as string) ? [{ id: "closed-1" }] : []);
    }
    if (s.includes("FROM accounting_periods")) return this.q([]);
    if (s.includes("FROM users WHERE id")) {
      return this.q([{ branch_id: MAIN, full_name: "Usman" }]);
    }
    if (s.includes("FROM branches WHERE is_active")) {
      return this.q([{ id: MAIN }]);
    }
    // --- chart seeding (idempotent no-ops here) ---
    if (s.includes("INSERT INTO accounts")) return this.q([]);
    if (s.includes("INSERT INTO expense_categories")) return this.q([]);
    if (s.includes("FROM expense_categories")) {
      return this.q([{ id: "cat-shortage", account_id: "acc-5060" }]);
    }
    if (s.includes("SELECT id FROM accounts WHERE code")) {
      return this.q([{ id: `acc-${p[0]}` }]);
    }
    // --- journal ---
    if (s.includes("INSERT INTO journal_entries")) {
      const row: Row = {
        id: this.id("journal"),
        tenant_id: p[0], branch_id: p[1], entry_date: p[2],
        trading_day: p[3], source: p[4], source_ref: p[5],
        memo: p[6], reverses_entry_id: p[7], posted_by: p[8],
      };
      this.journals.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.includes("INSERT INTO journal_lines")) {
      this.journalLines.push({
        tenant_id: p[0], entry_id: p[1], account_id: p[2],
        debit_paisa: p[3], credit_paisa: p[4],
      });
      return this.q([]);
    }
    if (s.includes("FROM journal_entries e")) {
      const head = this.journals.find((j) => j.id === p[0]);
      if (!head) return this.q([]);
      const isReversed = this.journals.some((j) => j.reverses_entry_id === head.id);
      return this.q([{ ...head, branch_name: null, posted_by_name: "Usman", is_reversed: isReversed }]);
    }
    if (s.includes("FROM journal_lines l")) {
      const rows = this.journalLines
        .filter((l) => l.entry_id === p[0])
        .map((l) => ({ ...l, account_code: "x", account_name: "x", account_type: "expense" }));
      return this.q(rows);
    }
    if (s.includes("Asia/Karachi')::date::text AS d")) {
      return this.q([{ d: DATE }]);
    }
    // --- expenses write path ---
    if (s.includes("INSERT INTO expenses")) {
      const row: Row = {
        id: p[0], tenant_id: p[1], branch_id: p[2], category_id: p[3],
        account_id: p[4], amount_paisa: p[5], expense_date: p[6],
        note: p[7], paid_from: "cash", status: "active",
        journal_entry_id: p[8], created_by: p[9], source_cash_count_id: p[10],
      };
      this.expenses.push(row);
      return this.q([{ ...row }]);
    }
    if (s.includes("SET category_id")) {
      const row = this.expenses.find((e) => e.id === p[0]);
      assert.ok(row);
      row!.category_id = p[1]; row!.account_id = p[2];
      row!.amount_paisa = p[3]; row!.expense_date = p[4];
      row!.note = p[5]; row!.journal_entry_id = p[6]; row!.paid_from = p[7];
      return this.q([{ ...row! }]);
    }
    if (s.includes("SET status = 'voided'")) {
      const row = this.expenses.find((e) => e.id === p[0]);
      assert.ok(row);
      row!.status = "voided";
      return this.q([{ ...row! }]);
    }
    if (s.includes("UPDATE expenses") && s.includes("source_cash_count_id = $2")) {
      const row = this.expenses.find((e) => e.id === p[0]);
      assert.ok(row);
      row!.source_cash_count_id = p[1];
      if (p[2] !== undefined) row!.branch_id = p[2];
      return this.q([{ ...row! }]);
    }
    // --- manual profits (Cash Extra) write path ---
    if (s.includes("INSERT INTO retail_manual_profits")) {
      const row: Row = {
        id: p[0], tenant_id: p[1], branch_id: p[2], profit_date: p[3],
        source: p[4], note: p[5], amount_paisa: p[6], created_by: p[7],
        source_cash_count_id: p[8], journal_entry_id: p[9],
      };
      this.extras.push(row);
      return this.q([{ ...row }]);
    }
    if (s.includes("UPDATE retail_manual_profits")) {
      const row = this.extras.find((m) => m.id === p[0]);
      assert.ok(row);
      if (s.includes("SET source_cash_count_id")) {
        row!.source_cash_count_id = p[1];
      } else {
        row!.branch_id = p[1]; row!.profit_date = p[2]; row!.source = p[3];
        row!.note = p[4]; row!.amount_paisa = p[5];
        row!.journal_entry_id = p[6]; row!.source_cash_count_id = p[7];
      }
      return this.q([{ ...row! }]);
    }
    if (s.includes("DELETE FROM retail_manual_profits")) {
      this.extras = this.extras.filter((m) => m.id !== p[0]);
      return this.q([]);
    }
    if (s.includes("pg_advisory_xact_lock")) {
      // Reversal serialization lock (mix3 A) — no-op in the fake.
      return this.q([]);
    }
    if (s.includes("INSERT INTO audit_log")) {
      this.audits.push({ action: p[2], entity_id: p[4] });
      return this.q([]);
    }
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 140)}`);
  }
}

test("plan: short / extra / balanced / uncounted", () => {
  assert.deepEqual(planCashVarianceHit(-7300), { kind: "shortage", amount_paisa: 7300 });
  assert.deepEqual(planCashVarianceHit(5000), { kind: "extra", amount_paisa: 5000 });
  assert.deepEqual(planCashVarianceHit(0), { kind: "none" });
  assert.deepEqual(planCashVarianceHit(null), { kind: "none" });
});

test("short count creates exactly one Cash Shortage expense + journal", async () => {
  const db = new FakeDb();
  const count = db.addCount({ variance_paisa: -7300 });
  await syncCashVarianceHit(db.asClient(), SESSION, count);
  assert.equal(db.expenses.length, 1);
  assert.equal(db.expenses[0].amount_paisa, 7300);
  assert.equal(db.expenses[0].branch_id, MAIN);
  assert.equal(db.expenses[0].expense_date, DATE);
  assert.equal(db.expenses[0].source_cash_count_id, count.id);
  assert.match(String(db.expenses[0].note), /Cash shortage — Counter 1/);
  assert.equal(db.extras.length, 0);
  // Journal: Dr shortage account / Cr Cash, balanced.
  const lines = db.journalLines.filter((l) => l.entry_id === db.expenses[0].journal_entry_id);
  assert.equal(lines.length, 2);
  assert.equal(lines.reduce((s, l) => s + (l.debit_paisa as number), 0), 7300);
  assert.equal(lines.reduce((s, l) => s + (l.credit_paisa as number), 0), 7300);
});

test("extra count creates exactly one Cash Extra income + journal", async () => {
  const db = new FakeDb();
  const count = db.addCount({ variance_paisa: 5000 });
  await syncCashVarianceHit(db.asClient(), SESSION, count);
  assert.equal(db.expenses.length, 0);
  assert.equal(db.extras.length, 1);
  assert.equal(db.extras[0].amount_paisa, 5000);
  assert.equal(db.extras[0].branch_id, MAIN);
  assert.match(String(db.extras[0].source), /Cash Extra — Counter 1/);
  const lines = db.journalLines.filter((l) => l.entry_id === db.extras[0].journal_entry_id);
  assert.equal(lines.length, 2);
  assert.equal(lines.reduce((s, l) => s + (l.debit_paisa as number), 0), 5000);
  assert.equal(lines.reduce((s, l) => s + (l.credit_paisa as number), 0), 5000);
});

test("re-save (new count row, same variance) never double-hits", async () => {
  const db = new FakeDb();
  const first = db.addCount({ variance_paisa: -7300 });
  await syncCashVarianceHit(db.asClient(), SESSION, first);
  const journalsAfterFirst = db.journals.length;
  // Re-save inserts a NEW count row for the same counter/day/branch.
  const second = db.addCount({ variance_paisa: -7300 });
  await syncCashVarianceHit(db.asClient(), SESSION, second);
  assert.equal(db.expenses.filter((e) => e.status === "active").length, 1);
  assert.equal(db.expenses[0].amount_paisa, 7300);
  assert.equal(db.expenses[0].source_cash_count_id, second.id);
  assert.equal(db.journals.length, journalsAfterFirst);
});

test("edit updates the same entry; flip short->extra flips the head; balanced removes it", async () => {
  const db = new FakeDb();
  await syncCashVarianceHit(db.asClient(), SESSION, db.addCount({ variance_paisa: -7300 }));
  // Edit: short grows to Rs 100 — same one expense, new amount.
  await syncCashVarianceHit(db.asClient(), SESSION, db.addCount({ variance_paisa: -10000 }));
  assert.equal(db.expenses.filter((e) => e.status === "active").length, 1);
  assert.equal(db.expenses.find((e) => e.status === "active")!.amount_paisa, 10000);
  // Flip: now extra Rs 20 — expense voided, one income entry.
  await syncCashVarianceHit(db.asClient(), SESSION, db.addCount({ variance_paisa: 2000 }));
  assert.equal(db.expenses.filter((e) => e.status === "active").length, 0);
  assert.equal(db.extras.length, 1);
  assert.equal(db.extras[0].amount_paisa, 2000);
  // Balanced: income entry removed, nothing left hitting.
  await syncCashVarianceHit(db.asClient(), SESSION, db.addCount({ variance_paisa: 0 }));
  assert.equal(db.expenses.filter((e) => e.status === "active").length, 0);
  assert.equal(db.extras.length, 0);
});

test("Branch 2 count hits Branch 2 only", async () => {
  const db = new FakeDb();
  await syncCashVarianceHit(db.asClient(), SESSION, db.addCount({ branch_id: MAIN, variance_paisa: -1000 }));
  await syncCashVarianceHit(db.asClient(), SESSION, db.addCount({ branch_id: BR2, variance_paisa: -2000 }));
  const active = db.expenses.filter((e) => e.status === "active");
  assert.equal(active.length, 2);
  assert.equal(active.find((e) => e.branch_id === MAIN)!.amount_paisa, 1000);
  assert.equal(active.find((e) => e.branch_id === BR2)!.amount_paisa, 2000);
});

test("closed retail month refuses the hit loudly", async () => {
  const db = new FakeDb();
  db.closedMonths.add("2026-12");
  const count = db.addCount({ variance_paisa: -7300 });
  await assert.rejects(
    syncCashVarianceHit(db.asClient(), SESSION, count),
    (err: unknown) => err instanceof CashVarianceHitError && err.status === 409,
  );
  assert.equal(db.expenses.length, 0);
});
