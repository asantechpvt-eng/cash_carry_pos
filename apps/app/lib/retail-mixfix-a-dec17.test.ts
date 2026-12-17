// Mixfix slice A guard tests (Dec 17, 2026 deep audit A1-A10).
// Exact paisa figures: a guard that only checks shape would not
// catch a drawer charging the wrong counter by Rs 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { ensureTillCounterNo } from "./retail-till-identity-store.ts";
import { resolveEntryBranchId } from "./branch-stock.ts";
import { resolveSubmitFloatPaisa } from "./retail-cash-counts.ts";
import { summarizeDayClose, type DayCloseSaleRow } from "./retail-day-close.ts";
import { insertCreditEntry } from "./retail-credit-store.ts";
import { insertSupplierEntry } from "./retail-supplier-ledger-store.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

// --- Fake users table for ensureTillCounterNo -------------------
interface FakeUser {
  id: string;
  till: number | null;
  role: string;
  email?: string;
  name?: string;
}
class FakeUsers {
  queries: string[] = [];
  users: FakeUser[];
  constructor(users: FakeUser[]) {
    this.users = users;
  }
  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];
    this.queries.push(s);
    const me = this.users.find((u) => u.id === p[0]);
    if (s.includes("SELECT u.till_counter_no")) {
      return {
        rows: me
          ? [{ till_counter_no: me.till, role_name: me.role, email: me.email ?? null, full_name: me.name ?? null }]
          : [],
        rowCount: me ? 1 : 0,
      };
    }
    if (s.includes("SET till_counter_no = NULL")) {
      if (me && me.till === p[2]) me.till = null;
      return { rows: [], rowCount: 1 };
    }
    if (s.includes("SELECT till_counter_no FROM users\n      WHERE tenant_id")) {
      const rows = this.users
        .filter((u) => u.till !== null && u.till >= (p[1] as number) && u.till <= (p[2] as number))
        .map((u) => ({ till_counter_no: u.till }));
      return { rows, rowCount: rows.length };
    }
    if (s.includes("SET till_counter_no = $3")) {
      const candidate = p[2] as number;
      const taken = this.users.some((u) => u.id !== p[0] && u.till === candidate);
      if (!me || me.till !== null || taken) return { rows: [], rowCount: 0 };
      me.till = candidate;
      return { rows: [{ till_counter_no: candidate }], rowCount: 1 };
    }
    if (s.includes("SELECT till_counter_no FROM users WHERE id")) {
      return { rows: [{ till_counter_no: me?.till ?? null }], rowCount: 1 };
    }
    throw new Error(`FakeUsers: unexpected query ${s.slice(0, 100)}`);
  }
}

test("A3: accountant/purchaser/salesman own no till seat, stale seat cleared", async () => {
  // Accountant left with Counter 1's seat from a previous role:
  // his Rs 40,000 supplier payment must not charge Counter 1.
  const db = new FakeUsers([{ id: "acc", till: 1, role: "accountant" }]);
  assert.equal(await ensureTillCounterNo(db.asClient(), "t1", "acc"), null);
  assert.equal(db.users[0].till, null);
  for (const role of ["purchaser", "salesman", "stock_keeper"]) {
    const fresh = new FakeUsers([{ id: "u", till: null, role }]);
    assert.equal(await ensureTillCounterNo(fresh.asClient(), "t1", "u"), null, role);
    assert.equal(fresh.users[0].till, null, role);
  }
  // Till roles still get their own ranges.
  const cashier = new FakeUsers([
    { id: "c1", till: 1, role: "cashier" },
    { id: "c2", till: null, role: "counter", email: "counter2@shop", name: "Counter 2" },
  ]);
  assert.equal(await ensureTillCounterNo(cashier.asClient(), "t1", "c2"), 2);
  const sup = new FakeUsers([{ id: "s", till: null, role: "supervisor" }]);
  assert.equal(await ensureTillCounterNo(sup.asClient(), "t1", "s"), 89);
});

test("A10: race winner identity revalidated against role range", async () => {
  // Cashier's first candidate claim loses a race and the row
  // momentarily carries the owner's 99 (concurrent role change):
  // it must be cleared and a 1-79 seat assigned, never returned.
  const db = new FakeUsers([{ id: "c", till: null, role: "cashier" }]);
  const orig = db.query.bind(db);
  let raced = false;
  db.query = async (text: string, params?: unknown[]) => {
    const s = String(text);
    if (!raced && s.includes("SET till_counter_no = $3")) {
      raced = true;
      db.users[0].till = 99; // concurrent stamp lands first
      return { rows: [], rowCount: 0 };
    }
    return orig(text, params);
  };
  const till = await ensureTillCounterNo(db.asClient(), "t1", "c");
  assert.ok(till !== null && till >= 1 && till <= 79, `till ${till}`);
  assert.equal(db.users[0].till, till);
});

test("A2: entry branch session -> user -> main, never NULL with a branch", () => {
  const main = "branch-1";
  const br2 = "branch-2";
  // Owner page payment Rs 5,000, no branch picked, owner session
  // open in Branch 2: stamps Branch 2, not NULL (vanished) and
  // not main.
  assert.equal(
    resolveEntryBranchId({ lockedBranchId: null, sessionBranchId: br2, userBranchId: main, mainBranchId: main }),
    br2,
  );
  assert.equal(
    resolveEntryBranchId({ lockedBranchId: null, sessionBranchId: null, userBranchId: br2, mainBranchId: main }),
    br2,
  );
  assert.equal(
    resolveEntryBranchId({ lockedBranchId: null, sessionBranchId: null, userBranchId: null, mainBranchId: main }),
    main,
  );
  assert.equal(
    resolveEntryBranchId({ lockedBranchId: br2, sessionBranchId: main, userBranchId: main, mainBranchId: main }),
    br2,
  );
  assert.equal(resolveEntryBranchId({}), null);
});

// --- A4: ensure-before-insert + explicit stamp ------------------
class FakeLedger extends FakeUsers {
  inserts: { sql: string; params: unknown[] }[] = [];
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    if (s.includes("INSERT INTO credit_transactions") || s.includes("INSERT INTO supplier_transactions")) {
      this.inserts.push({ sql: s, params: (params ?? []) as unknown[] });
      this.queries.push(s);
      return { rows: [{ id: "entry-1" }], rowCount: 1 };
    }
    if (s.includes("FROM credit_transactions") || s.includes("FROM supplier_transactions")) {
      return { rows: [{ outstanding: 0, payable: 0, total: 0 }], rowCount: 1 };
    }
    if (s.trimStart().startsWith("SELECT") && !s.includes("FROM users")) {
      // Payable/activity reads after the insert: empty ledger.
      return { rows: [], rowCount: 0 };
    }
    return super.query(text, params);
  }
}

test("A4: first customer receipt ensures till before insert and stamps it", async () => {
  const db = new FakeLedger([{ id: "owner", till: null, role: "owner" }]);
  await insertCreditEntry(db.asClient(), {
    tenantId: "t1",
    customerId: "cust-1",
    kind: "payment",
    amountPaisa: -500000, // Rs 5,000 received
    note: null,
    createdBy: "owner",
    branchId: "branch-1",
  });
  assert.equal(db.users[0].till, 99);
  assert.equal(db.inserts.length, 1);
  assert.ok(db.inserts[0].sql.includes("till_counter_no"));
  assert.ok(db.inserts[0].params.includes(99), "stamp 99 on the row, not NULL");
  const ensureAt = db.queries.findIndex((q) => q.includes("SELECT u.till_counter_no"));
  const insertAt = db.queries.findIndex((q) => q.includes("INSERT INTO credit_transactions"));
  assert.ok(ensureAt >= 0 && ensureAt < insertAt, "ensure ran before insert");
});

test("A4: first supplier payment ensures till before insert and stamps it", async () => {
  const db = new FakeLedger([{ id: "c2", till: null, role: "cashier", email: "counter2@shop" }]);
  await insertSupplierEntry(db.asClient(), {
    tenantId: "t1",
    supplierId: "sup-1",
    kind: "payment",
    amountPaisa: -4000000, // Rs 40,000 paid
    note: null,
    createdBy: "c2",
    branchId: "branch-1",
  });
  assert.equal(db.inserts[0].params.includes(2), true, "stamp Counter 2");
});

test("A5: close/blind float cannot rewrite the session float", () => {
  // Session opened with Rs 500 float; cashier close submits
  // Rs 900 float to hide a Rs 400 shortage: float stays Rs 500.
  assert.equal(
    resolveSubmitFloatPaisa({
      submittedFloatPaisa: 90000,
      existingFloatPaisa: 50000,
      existingOpenedAt: "2026-12-17T02:00:00Z",
      countedCashPaisa: 100000,
      floatCorrectionAllowed: false,
    }),
    50000,
  );
  // Owner/supervisor correction may set Rs 900.
  assert.equal(
    resolveSubmitFloatPaisa({
      submittedFloatPaisa: 90000,
      existingFloatPaisa: 50000,
      existingOpenedAt: "2026-12-17T02:00:00Z",
      countedCashPaisa: 100000,
      floatCorrectionAllowed: true,
    }),
    90000,
  );
  // Blind float-only submit on the open session: untouched.
  assert.equal(
    resolveSubmitFloatPaisa({
      submittedFloatPaisa: 90000,
      existingFloatPaisa: 50000,
      existingOpenedAt: "2026-12-17T02:00:00Z",
      countedCashPaisa: null,
      preserveOpenFloat: true,
    }),
    50000,
  );
  // Carried row not yet opened: declaring Rs 700 float is fine.
  assert.equal(
    resolveSubmitFloatPaisa({
      submittedFloatPaisa: 70000,
      existingFloatPaisa: 50000,
      existingOpenedAt: null,
      countedCashPaisa: null,
      preserveOpenFloat: true,
    }),
    70000,
  );
  // No session row: submitted float is the opening declaration.
  assert.equal(
    resolveSubmitFloatPaisa({
      submittedFloatPaisa: 50000,
      existingFloatPaisa: null,
      existingOpenedAt: null,
      countedCashPaisa: 150000,
    }),
    50000,
  );
});

// --- A1/A9: refund partition ------------------------------------
function saleRow(over: Partial<DayCloseSaleRow>): DayCloseSaleRow {
  return {
    branch_id: "branch-1",
    branch_name: "Branch 1",
    counter_no: 1,
    cashier_user_id: "c1",
    cashier_name: "Counter 1",
    status: "completed",
    payment_method: "cash",
    subtotal_paisa: 100000,
    discount_paisa: 0,
    total_paisa: 100000,
    amount_received_paisa: 100000,
    ...over,
  };
}

test("A9+A1: split cash leg nets refund; cross refund leaves paying drawer", () => {
  // Split bill Rs 1,000 (cash Rs 600 + card Rs 400), Rs 200 cash
  // refund same day same counter: drawer cash = 600 - 200 = Rs 400.
  const sameDay = summarizeDayClose([
    saleRow({
      payment_method: "split",
      split_legs: [
        { method: "cash", amountPaisa: 60000 },
        { method: "card", amountPaisa: 40000 },
      ],
      returned_paisa: 20000,
      returned_refund_paisa: 20000,
    }),
  ]).consolidated;
  assert.equal(sameDay.cash_paisa, 40000);
  assert.equal(sameDay.card_paisa, 40000);

  // Same bill, refund paid NEXT day by Counter 2: sale day cash
  // stays Rs 600 (refund not subtracted here), paying day cash
  // drops Rs 200 with no returns/net double-count.
  const saleDay = summarizeDayClose([
    saleRow({
      payment_method: "split",
      split_legs: [
        { method: "cash", amountPaisa: 60000 },
        { method: "card", amountPaisa: 40000 },
      ],
      returned_paisa: 20000,
      returned_refund_paisa: 20000,
      returned_refund_elsewhere_paisa: 20000,
    }),
  ]).consolidated;
  assert.equal(saleDay.cash_paisa, 60000);
  const payingDay = summarizeDayClose(
    [],
    [
      {
        cashier_user_id: "c2",
        cashier_name: "Counter 2",
        counter_no: 2,
        branch_id: "branch-1",
        total_paisa: 20000,
        refund_paisa: 20000,
        cash_only: true,
      },
    ],
  ).consolidated;
  assert.equal(payingDay.cash_paisa, -20000);
  assert.equal(payingDay.returns_paisa, 0);
  assert.equal(payingDay.net_sales_paisa, 0);
  // Across both days the refund is subtracted exactly once.
  assert.equal(saleDay.cash_paisa + payingDay.cash_paisa, 40000);
});

test("A1: cash sale cross-day refund exact, same-day unchanged", () => {
  // Rs 1,000 cash sale, Rs 300 refund next day: sale day Rs 1,000.
  const cross = summarizeDayClose([
    saleRow({ returned_paisa: 30000, returned_refund_paisa: 30000, returned_refund_elsewhere_paisa: 30000 }),
  ]).consolidated;
  assert.equal(cross.cash_paisa, 100000);
  // Same-day refund: Rs 700, exactly as before the fix.
  const same = summarizeDayClose([
    saleRow({ returned_paisa: 30000, returned_refund_paisa: 30000 }),
  ]).consolidated;
  assert.equal(same.cash_paisa, 70000);
});

test("A6/A7/A8: source guards — CSV till clear, bucket locks, return stamp", () => {
  const csv = read("./module-csv-server.ts");
  assert.ok(csv.includes("till_counter_no = CASE WHEN $10::boolean THEN NULL"));
  const dashboard = read("../app/api/retail/dashboard/route.ts");
  assert.ok(dashboard.includes("lower(arole.name) IN ('counter', 'cashier') AND actor.till_counter_no BETWEEN 1 AND 79"));
  assert.ok(dashboard.includes("returnedRefundElsewhereExprSql"));
  const counts = read("./retail-cash-counts-store.ts");
  assert.ok(counts.includes("lockCashSessionBucket("));
  assert.ok(counts.includes("cash-session:${tenantId}:${businessDate}:${counterNo}"));
  const movements = read("./retail-cash-movements-store.ts");
  assert.ok(movements.includes("await lockCashSessionBucket("));
  const returns = read("./retail-sale-return-store.ts");
  assert.ok(returns.includes("resolveReturnStamp"));
  assert.ok(returns.includes("stamp.tillCounterNo"));
  assert.ok(returns.includes("stamp.branchId"));
  const close = read("../app/api/retail/day-close/close/route.ts");
  assert.ok(close.includes("drawer.session_exists && !floatCorrectionAllowed"));
});
