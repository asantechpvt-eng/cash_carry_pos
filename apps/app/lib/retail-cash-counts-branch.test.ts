// Per-branch blind cash counts (178, DoE Train B).
// retail_cash_counts has carried branch_id since 062, but nothing
// ever scoped by it: the float-only lookup matched on
// (business_date, counter_no) alone, the expected-cash query
// summed a counter's cash sales across ALL branches, and the list
// had no branch filter — so branch B counter 1 silently updated
// branch A's float-only row and both branches' cash mixed into
// one expected figure. These tests drive the REAL store functions
// against a fake PoolClient and pin the scoping: two branches
// sharing counter 1 keep separate rows, and each branch's
// expected cash is its own float + its own cash sales − its own
// safe drops.
//
// Pinned figures, 2026-11-24, counter 1 (paisa):
//   Main: float 50000 + cash sales 100000 − drops 10000 = 140000.
//   Br2:  float 70000 + cash sales  60000 − drops  5000 = 125000.
// A chain-wide expected would read 215000 for Branch 2 — the bug.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchCashCounts,
  submitCashCount,
} from "./retail-cash-counts-store.ts";

const MAIN = "11111111-1111-4111-8111-111111111111";
const BR2 = "22222222-2222-4222-8222-222222222222";
const DATE = "2026-11-24";

type Row = Record<string, unknown>;

function karachiDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

class FakeDb {
  counts: Row[] = [];
  sales: Row[] = [
    { status: "completed", payment_method: "cash", counter_no: 1, branch_id: MAIN, created_at: "2026-11-24T10:00:00+05:00", total_paisa: 100000, amount_received_paisa: 100000 },
    { status: "completed", payment_method: "cash", counter_no: 1, branch_id: BR2, created_at: "2026-11-24T11:00:00+05:00", total_paisa: 60000, amount_received_paisa: 60000 },
  ];
  movements: Row[] = [
    { kind: "safe_drop", counter_no: 1, branch_id: MAIN, business_date: DATE, amount_paisa: 10000 },
    { kind: "safe_drop", counter_no: 1, branch_id: BR2, business_date: DATE, amount_paisa: 5000 },
  ];

  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  private q(rows: Row[]) {
    return Promise.resolve({ rows, rowCount: rows.length });
  }
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];
    // (Mixfix A7) Bucket advisory lock: no-op in the fake.
    if (s.includes("pg_advisory_xact_lock")) return this.q([]);
    // (Dec 19) Held-bills Shift Close guard: no pending holds here.
    if (s.includes("FROM retail_held_receipts")) return this.q([{ n: 0 }]);
    if (s.includes("UPDATE retail_cash_counts")) {
      const row = this.counts.find((c) => c.id === p[0]);
      assert.ok(row, "updated row exists");
      row!.float_paisa = p[1];
      row!.counted_cash_paisa = p[2];
      row!.expected_cash_paisa = p[3];
      row!.variance_paisa = p[4];
      row!.counted_by = p[5];
      if (p[6] !== null && p[6] !== undefined) row!.note = p[6] as string | null;
      if (p[7] !== null && p[7] !== undefined) row!.branch_id = p[7];
      return this.q([{ ...row!, counted_by_name: null }]);
    }
    if (s.includes("INSERT INTO retail_cash_counts")) {
      const row: Row = {
        id: `count-${this.counts.length + 1}`,
        tenant_id: p[0],
        branch_id: p[1],
        counter_no: p[2],
        business_date: p[3],
        float_paisa: p[4],
        counted_cash_paisa: p[5],
        expected_cash_paisa: p[6],
        variance_paisa: p[7],
        counted_by: p[8],
        note: p[9],
        created_at: `2026-11-24T0${this.counts.length + 1}:00:00Z`,
        updated_at: `2026-11-24T0${this.counts.length + 1}:00:00Z`,
      };
      this.counts.push(row);
      return this.q([{ ...row, counted_by_name: null }]);
    }
    // (Dec 12) Close-branch resolve: the latest row for this
    // (date, counter) — an open row first, the main branch's
    // session first, else the latest counted row — so a
    // branch-less close lands on the session that is actually
    // open, and a re-close on the same row.
    if (s.includes("FROM branches")) {
      // Tenant filter is load-bearing: unfiltered, the first
      // branch in the shared table belongs to another tenant and
      // "main" never matches (staging drive, Dec 12) — simulate
      // that foreign row so dropping the filter fails this test.
      return this.q([{ id: s.includes("tenant_id") ? MAIN : "foreign-tenant-branch" }]);
    }
    if (s.includes("counted_cash_paisa IS NULL) DESC")) {
      const [tenantId, date, counterNo, mainBranchId] = p as [string, string, number, string | null];
      // Faithful Postgres semantics: plain (branch_id = main) is
      // NULL for a NULL-branch row and NULL sorts FIRST in DESC —
      // the staging drive caught the close landing on the NULL
      // row that way. IS NOT DISTINCT FROM never yields NULL.
      const match = (c: Row): boolean | null =>
        s.includes("IS NOT DISTINCT FROM")
          ? (c.branch_id ?? null) === (mainBranchId ?? null)
          : c.branch_id == null || mainBranchId == null
            ? null
            : c.branch_id === mainBranchId;
      const rank = (v: boolean | null) => (v === null ? 2 : v ? 1 : 0); // DESC, nulls first
      const rows = this.counts
        .filter((c) => c.business_date === date && c.counter_no === counterNo && (c.tenant_id === undefined || c.tenant_id === tenantId))
        .sort(
          (a, b) =>
            Number(b.counted_cash_paisa === null) - Number(a.counted_cash_paisa === null) ||
            rank(match(b)) - rank(match(a)) ||
            String(b.created_at).localeCompare(String(a.created_at)),
        );
      return this.q(rows.length ? [{ branch_id: rows[0].branch_id ?? null }] : []);
    }
    if (s.includes("FROM retail_cash_counts") && s.includes("IS NOT DISTINCT FROM")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const found = this.counts
        .filter(
          (c) =>
            c.business_date === date &&
            c.counter_no === counterNo &&
            (c.branch_id ?? null) === (branchId ?? null),
        )
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return this.q(found.slice(0, 1).map((r) => ({ ...r })));
    }
    if (s.includes("split_cash_paisa")) {
      // (Dec 3, split clarity) The split cash-legs query: sum
      // the cash legs of split sales, same scoping.
      const [date, counterNo, branchId] = p as [string, number, string | undefined];
      let sum = 0;
      for (const sale of this.sales) {
        if (sale.status !== "completed" || sale.payment_method !== "split") continue;
        if (sale.counter_no !== counterNo) continue;
        if (branchId !== undefined && sale.branch_id !== branchId) continue;
        if (karachiDate(sale.created_at as string) !== date) continue;
        for (const leg of (sale.split_legs as { method: string; amountPaisa: number }[] | undefined) ?? []) {
          if (leg.method === "cash") sum += leg.amountPaisa;
        }
      }
      return this.q([{ split_cash_paisa: sum }]);
    }
    // (213) Drawer-expected queries inside submitCashCount.
    // Drawer attribution entry fetches (Dec 17 stamp): no entries
    // in this suite's fixtures.
    if (s.includes("FROM expenses e")) return this.q([]);
    if (s.includes("FROM supplier_transactions t")) return this.q([]);
    if (s.includes("FROM credit_transactions t")) return this.q([]);
    if (s.includes("opened_by IS NOT NULL")) return this.q([]);
    if (s.includes("SELECT DISTINCT cashier_user_id")) return this.q([]);
    if (s.includes("FROM retail_sale_returns")) return this.q([]);
    if (s.includes("FROM credit_transactions")) return this.q([{ received: 0 }]);
    if (s.includes("FROM supplier_transactions")) return this.q([{ paid: 0 }]);
    if (s.includes("FROM expenses WHERE")) return this.q([{ total: 0 }]);
    if (s.includes("kind = 'bank_deposit'")) return this.q([{ deposits: 0 }]);
    if (s.includes("SELECT float_paisa FROM retail_cash_counts")) {
      const [date, counterNo, branchId] = p as [string, number, string | null];
      const rows = this.counts.filter(
        (c) => c.business_date === date && c.counter_no === counterNo &&
          (c.branch_id ?? null) === (branchId ?? null),
      );
      return this.q(rows.length ? [{ float_paisa: rows[rows.length - 1].float_paisa }] : []);
    }
    if (s.includes("s.split_legs")) {
      const [date, counterNo, branchId] = p as [string, number, string | undefined];
      const rows = this.sales
        .filter((sale) =>
          sale.counter_no === counterNo &&
          (branchId === undefined || sale.branch_id === branchId) &&
          karachiDate(sale.created_at as string) === date)
        .map((sale) => ({
          branch_id: sale.branch_id, counter_no: sale.counter_no,
          cashier_user_id: "user-1", status: sale.status,
          payment_method: sale.payment_method,
          subtotal_paisa: sale.total_paisa, discount_paisa: 0,
          total_paisa: sale.total_paisa,
          amount_received_paisa: sale.amount_received_paisa ?? sale.total_paisa,
          returned_paisa: 0, returned_refund_paisa: 0,
          returned_credit_paisa: 0, returned_gross_paisa: 0,
          returned_discount_paisa: 0, return_offset_paisa: 0,
          split_legs: sale.split_legs ?? null,
        }));
      return this.q(rows);
    }
    if (s.includes("FROM retail_sales")) {
      const [date, counterNo, branchId] = p as [string, number, string | undefined];
      let sum = 0;
      for (const sale of this.sales) {
        if (sale.status !== "completed" || sale.payment_method !== "cash") continue;
        if (sale.counter_no !== counterNo) continue;
        if (branchId !== undefined && sale.branch_id !== branchId) continue;
        if (karachiDate(sale.created_at as string) !== date) continue;
        const total = sale.total_paisa as number;
        const received = (sale.amount_received_paisa as number | null) ?? total;
        sum += Math.min(received, total);
      }
      return this.q([{ cash_paisa: sum }]);
    }
    if (s.includes("FROM retail_cash_movements")) {
      const [date, counterNo, branchId] = p as [string, number, string | undefined];
      let sum = 0;
      for (const m of this.movements) {
        if (m.kind !== "safe_drop" || m.counter_no !== counterNo) continue;
        if (branchId !== undefined && m.branch_id !== branchId) continue;
        if (m.business_date !== date) continue;
        sum += m.amount_paisa as number;
      }
      return this.q([{ drops_paisa: sum }]);
    }
    if (s.includes("FROM retail_cash_counts")) {
      const [date, branchId] = p as [string, string | undefined];
      const rows = this.counts
        .filter(
          (c) =>
            c.business_date === date &&
            (branchId === undefined || c.branch_id === branchId),
        )
        .sort(
          (a, b) =>
            (a.counter_no as number) - (b.counter_no as number) ||
            String(a.created_at).localeCompare(String(b.created_at)),
        );
      return this.q(rows.map((r) => ({ ...r, counted_by_name: null })));
    }
    // (207) Cash short/extra hit sync (lib/retail-cash-variance-
    // hit-store.ts) runs inside submitCashCount. This suite pins
    // branch scoping of counts, not the hit itself (that is
    // retail-cash-variance-hit.test.ts), so the hit's queries get
    // empty/idempotent answers here.
    if (s.includes("JOIN retail_cash_counts")) return this.q([]);
    if (s.includes("FROM retail_closed_months")) return this.q([]);
    if (s.includes("FROM accounting_periods")) return this.q([]);
    if (s.includes("FROM users WHERE id")) {
      return this.q([{ branch_id: MAIN, full_name: "Usman" }]);
    }
    if (s.includes("INSERT INTO accounts")) return this.q([]);
    if (s.includes("INSERT INTO expense_categories")) return this.q([]);
    if (s.includes("FROM expense_categories")) {
      return this.q([{ id: "cat-shortage", account_id: "acc-5060" }]);
    }
    if (s.includes("SELECT id FROM accounts WHERE code")) {
      return this.q([{ id: `acc-${p[0]}` }]);
    }
    if (s.includes("INSERT INTO journal_entries")) {
      return this.q([{ id: "journal-1" }]);
    }
    if (s.includes("INSERT INTO journal_lines")) return this.q([]);
    if (s.includes("FROM journal_entries e")) {
      return this.q([{ id: "journal-1", is_reversed: false }]);
    }
    if (s.includes("FROM journal_lines l")) return this.q([]);
    if (s.includes("INSERT INTO expenses")) return this.q([]);
    if (s.includes("retail_manual_profits")) return this.q([]);
    if (s.includes("INSERT INTO audit_log")) return this.q([]);
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 120)}`);
  }
}

test("two branches sharing counter 1 keep separate float rows", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  const main = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1,
    business_date: DATE,
    branch_id: MAIN,
    float_paisa: 50000,
    counted_cash_paisa: null,
    note: null,
  });
  const br2 = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1,
    business_date: DATE,
    branch_id: BR2,
    float_paisa: 70000,
    counted_cash_paisa: null,
    note: null,
  });
  assert.notEqual(main.id, br2.id);
  assert.equal(main.branch_id, MAIN);
  assert.equal(br2.branch_id, BR2);
  assert.equal(db.counts.length, 2);
});

test("expected cash is the branch's own sales minus its own drops", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: MAIN,
    float_paisa: 50000, counted_cash_paisa: null, note: null,
  });
  await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: BR2,
    float_paisa: 70000, counted_cash_paisa: null, note: null,
  });
  // Branch 2: 70000 + 60000 − 5000 = 125000 (chain-wide would be
  // 70000 + 160000 − 15000 = 215000 — the bug).
  const br2 = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: BR2,
    float_paisa: 70000, counted_cash_paisa: 125000, note: null,
  });
  assert.equal(br2.expected_cash_paisa, 125000);
  assert.equal(br2.variance_paisa, 0);
  // Main: 50000 + 100000 − 10000 = 140000; counted 130000 → −10000.
  const main = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: MAIN,
    float_paisa: 50000, counted_cash_paisa: 130000, note: null,
  });
  assert.equal(main.expected_cash_paisa, 140000);
  assert.equal(main.variance_paisa, -10000);
});

test("expected cash includes a split bill's cash leg (Dec 3)", async () => {
  const db = new FakeDb();
  db.sales.push({
    status: "completed",
    payment_method: "split",
    counter_no: 1,
    branch_id: MAIN,
    created_at: "2026-11-24T12:00:00+05:00",
    total_paisa: 50000,
    amount_received_paisa: 50000,
    split_legs: [
      { method: "cash", amountPaisa: 20000 },
      { method: "card", amountPaisa: 30000 },
    ],
  });
  const client = db.asClient();
  const main = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: MAIN,
    float_paisa: 50000, counted_cash_paisa: 160000, note: null,
  });
  // 50000 float + 100000 cash sales + 20000 split cash leg − 10000 drops.
  assert.equal(main.expected_cash_paisa, 160000);
  assert.equal(main.variance_paisa, 0);
});

test("the count list filters by branch", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  for (const branchId of [MAIN, BR2]) {
    await submitCashCount(client, "tenant-1", "user-1", {
      counter_no: 1, business_date: DATE, branch_id: branchId,
      float_paisa: 10000, counted_cash_paisa: null, note: null,
    });
  }
  const mainOnly = await fetchCashCounts(client, DATE, MAIN);
  assert.equal(mainOnly.length, 1);
  assert.equal(mainOnly[0].branch_id, MAIN);
  const br2Only = await fetchCashCounts(client, DATE, BR2);
  assert.equal(br2Only.length, 1);
  assert.equal(br2Only[0].branch_id, BR2);
  assert.equal((await fetchCashCounts(client, DATE)).length, 2);
});

test("a branch-less close lands on the open session's branch (Dec 12)", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  // Morning: Branch 1 session opened (float Rs 500), Branch 2
  // session opened too — both counters share counter 1.
  const mainOpen = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: MAIN,
    float_paisa: 50000, counted_cash_paisa: null, note: null,
  });
  await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: BR2,
    float_paisa: 70000, counted_cash_paisa: null, note: null,
  });
  // A legacy NULL-branch session opened later the same day (the
  // exact staging shape, Dec 12): it must NOT win the close over
  // the main branch's session.
  await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: null,
    float_paisa: 500000, counted_cash_paisa: null, note: null,
  });
  // Owner Day Close with "All branches" (branch null): the close
  // must land on the open session's row — the MAIN branch's, the
  // owner's own till — NOT a new NULL-branch row — so that
  // branch's session actually closes and its counter gate appears.
  const closed = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: null,
    float_paisa: 0, counted_cash_paisa: 140000, note: null,
  });
  assert.equal(closed.branch_id, MAIN);
  assert.equal(closed.id, mainOpen.id);
  assert.equal(closed.counted_cash_paisa, 140000);
  assert.equal(db.counts.length, 3);
  // Branch 2's session is still open (untouched) — only the
  // closed branch's row carries a count.
  const br2Row = db.counts.find((c) => c.branch_id === BR2)!;
  assert.equal(br2Row.counted_cash_paisa, null);
  // Re-close ("Count again") names the branch the first close
  // landed on (the Day Close card remembers it) — same row, never
  // a second counted row for the day.
  const again = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: MAIN,
    float_paisa: 0, counted_cash_paisa: 140000, note: null,
  });
  assert.equal(again.id, closed.id);
  assert.equal(db.counts.length, 3);
  // A fresh branch-less close targets the latest session still
  // open — open rows win over counted ones (here the legacy
  // NULL-branch row, opened last; Branch 2's own cashier closes
  // theirs branch-scoped from their counter).
  const nextClose = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 1, business_date: DATE, branch_id: null,
    float_paisa: 0, counted_cash_paisa: 500000, note: null,
  });
  assert.equal(nextClose.branch_id, null);
  assert.equal(db.counts.length, 3);
  assert.equal(db.counts.find((c) => c.branch_id === BR2)!.counted_cash_paisa, null);
});

test("a legacy NULL-branch float row is updated in place, not claimed by a branch", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  const legacy = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 2, business_date: DATE, branch_id: null,
    float_paisa: 30000, counted_cash_paisa: null, note: null,
  });
  // A counted submit with no branch carries the float forward on
  // the SAME row.
  const counted = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 2, business_date: DATE, branch_id: null,
    float_paisa: 0, counted_cash_paisa: 30000, note: null,
  });
  assert.equal(counted.id, legacy.id);
  assert.equal(counted.float_paisa, 30000);
  assert.equal(counted.expected_cash_paisa, 30000);
  // A branch-scoped submit for the same counter does NOT touch
  // the legacy row — it records its own.
  const branched = await submitCashCount(client, "tenant-1", "user-1", {
    counter_no: 2, business_date: DATE, branch_id: MAIN,
    float_paisa: 10000, counted_cash_paisa: null, note: null,
  });
  assert.notEqual(branched.id, legacy.id);
  assert.equal(db.counts.length, 2);
});
