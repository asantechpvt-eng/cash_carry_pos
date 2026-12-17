// Mix3 slice A (Dec 18, 2026): void refund paying-drawer
// partition (migration 248) + closed-session / branch guards on
// retro money edits. Exact figures: a cross-day void must leave
// the sale day's counted cash untouched and charge the paying
// drawer the same rupees — net zero across days, farq nowhere.
// Run: node --test --import ./test-loader.mjs lib/retail-mix3-a-dec18.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import {
  summarizeDayClose,
  voidCashRefundPaisa,
  type DayCloseSaleRow,
} from "./retail-day-close.ts";
import {
  closedDrawerBucketError,
  crossBranchMoneyError,
} from "./retail-drawer-guard-store.ts";

const B1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CASHIER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function row(part: Partial<DayCloseSaleRow>): DayCloseSaleRow {
  return {
    branch_id: B1,
    branch_name: "Branch 1",
    counter_no: 1,
    cashier_user_id: CASHIER,
    cashier_name: "Counter 1",
    status: "completed",
    payment_method: "cash",
    subtotal_paisa: 100000,
    discount_paisa: 0,
    total_paisa: 100000,
    amount_received_paisa: 100000,
    ...part,
  };
}

test("void cash refund: only drawer cash, exact per method", () => {
  // Full cash sale Rs 1,000: refund Rs 1,000.
  assert.equal(
    voidCashRefundPaisa({
      payment_method: "cash",
      total_paisa: 100000,
      amount_received_paisa: 150000,
    }),
    100000,
  );
  // Partial cash: received Rs 400 of Rs 1,000 — only Rs 400 cash
  // leaves; the Rs 600 debt reverses on the khata.
  assert.equal(
    voidCashRefundPaisa({
      payment_method: "cash",
      total_paisa: 100000,
      amount_received_paisa: 40000,
    }),
    40000,
  );
  // Split cash Rs 300 + card Rs 700: only the cash leg.
  assert.equal(
    voidCashRefundPaisa({
      payment_method: "split",
      total_paisa: 100000,
      split_legs: [
        { method: "cash", amountPaisa: 30000 },
        { method: "card", amountPaisa: 70000 },
      ],
    }),
    30000,
  );
  // Card / credit / JazzCash: no drawer cash ever entered.
  for (const method of ["card", "credit", "jazzcash", "bank_transfer"]) {
    assert.equal(
      voidCashRefundPaisa({ payment_method: method, total_paisa: 100000 }),
      0,
      method,
    );
  }
  // Earlier line return already refunded Rs 250 cash: the void
  // hands back only the remaining Rs 750 — never twice.
  assert.equal(
    voidCashRefundPaisa({
      payment_method: "cash",
      total_paisa: 100000,
      amount_received_paisa: 100000,
      returned_refund_paisa: 25000,
    }),
    75000,
  );
});

test("cross-day void: sale day keeps counted cash, paying drawer charged, net zero", () => {
  // Day 1 Counter 1: cash sale Rs 1,000 + another Rs 500 sale.
  // Day 2 Counter 2 voids the Rs 1,000 bill, refund from its drawer.
  const saleDay = summarizeDayClose([
    row({
      status: "void",
      void_cash_refund_paisa: 100000,
      void_refund_elsewhere_paisa: 100000,
    }),
    row({ subtotal_paisa: 50000, total_paisa: 50000, amount_received_paisa: 50000 }),
  ]);
  // Sales figures exclude the void; drawer cash keeps the
  // Rs 1,000 that was physically counted that day.
  assert.equal(saleDay.consolidated.bills, 1);
  assert.equal(saleDay.consolidated.total_paisa, 50000);
  assert.equal(saleDay.consolidated.voids_count, 1);
  assert.equal(saleDay.consolidated.voids_paisa, 100000);
  assert.equal(saleDay.consolidated.cash_paisa, 150000);
  assert.equal(saleDay.consolidated.expected_cash_paisa, 150000);

  // Day 2 Counter 2: own cash sale Rs 200, void refund Rs 1,000
  // cash-only out of this drawer.
  const voidDay = summarizeDayClose(
    [
      row({
        counter_no: 2,
        subtotal_paisa: 20000,
        total_paisa: 20000,
        amount_received_paisa: 20000,
      }),
    ],
    [
      {
        cashier_user_id: CASHIER,
        cashier_name: "Counter 2",
        counter_no: 2,
        branch_id: B1,
        total_paisa: 100000,
        refund_paisa: 100000,
        cash_only: true,
      },
    ],
  );
  assert.equal(voidDay.consolidated.cash_paisa, -80000);
  assert.equal(voidDay.counters[0].cash_paisa, -80000);
  // Across both days the voided bill nets to zero cash.
  assert.equal(
    saleDay.consolidated.cash_paisa + voidDay.consolidated.cash_paisa,
    70000, // Rs 500 + Rs 200 real sales only
  );
});

test("same-day same-counter void nets to zero in its one drawer", () => {
  const day = summarizeDayClose([
    row({ status: "void", void_cash_refund_paisa: 100000 }),
    row({ subtotal_paisa: 50000, total_paisa: 50000, amount_received_paisa: 50000 }),
  ]);
  assert.equal(day.consolidated.cash_paisa, 50000);
  assert.equal(day.consolidated.voids_paisa, 100000);
});

test("cross-branch void: Branch 1 keeps cash, Branch 2 drawer charged", () => {
  const saleDay = summarizeDayClose([
    row({
      status: "void",
      void_cash_refund_paisa: 60000,
      void_refund_elsewhere_paisa: 60000,
      subtotal_paisa: 60000,
      total_paisa: 60000,
      amount_received_paisa: 60000,
    }),
  ]);
  assert.equal(saleDay.branches[0].branch_id, B1);
  assert.equal(saleDay.branches[0].cash_paisa, 60000);
  const voidDay = summarizeDayClose(
    [],
    [
      {
        cashier_user_id: CASHIER,
        cashier_name: "Owner",
        counter_no: 99,
        branch_id: B2,
        total_paisa: 60000,
        refund_paisa: 60000,
        cash_only: true,
      },
    ],
  );
  assert.equal(voidDay.branches[0].branch_id, B2);
  assert.equal(voidDay.branches[0].cash_paisa, -60000);
});

class GuardFake {
  counted: { counter_no: number }[] = [];
  userBranch: string | null = null;
  mainBranch: string | null = B1;
  async query(sql: string) {
    if (sql.includes("retail_cash_counts")) {
      return { rows: this.counted, rowCount: this.counted.length };
    }
    if (sql.includes("user_branch_id")) {
      return {
        rows: [
          { user_branch_id: this.userBranch, main_branch_id: this.mainBranch },
        ],
        rowCount: 1,
      };
    }
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  }
}

test("closed-session guard: counted bucket refuses, open bucket allows", async () => {
  const fake = new GuardFake();
  const client = fake as unknown as PoolClient;
  assert.equal(
    await closedDrawerBucketError(client, {
      businessDate: "2026-12-17",
      counterNo: 1,
      branchId: B1,
    }),
    null,
  );
  fake.counted = [{ counter_no: 1 }];
  const err = await closedDrawerBucketError(client, {
    businessDate: "2026-12-17",
    counterNo: 1,
    branchId: B1,
  });
  assert.match(err ?? "", /Counter 1 session for 2026-12-17 is already closed/);
  assert.match(err ?? "", /Re-open the session/);
});

test("branch lock: staff bound (NULL = Branch 1), owner free", async () => {
  const fake = new GuardFake();
  const client = fake as unknown as PoolClient;
  const base = { tenantId: "t", userId: "u", entryBranchId: B2 };
  assert.match(
    (await crossBranchMoneyError(client, { ...base, role: "supervisor" })) ?? "",
    /another branch/,
  );
  assert.equal(
    await crossBranchMoneyError(client, { ...base, role: "owner" }),
    null,
  );
  fake.userBranch = B2;
  assert.equal(
    await crossBranchMoneyError(client, { ...base, role: "supervisor" }),
    null,
  );
  assert.match(
    (await crossBranchMoneyError(client, {
      ...base,
      role: "cashier",
      entryBranchId: B1,
    })) ?? "",
    /another branch/,
  );
});

test("migration 248 stamps void facts and backfills from audit", () => {
  const sql = readFileSync(
    new URL(
      "../../../infra/db/init/248_void_refund_stamp.sql",
      import.meta.url,
    ),
    "utf8",
  );
  for (const col of [
    "voided_at",
    "voided_by",
    "void_till_counter_no",
    "void_branch_id",
    "void_cash_refund_paisa",
  ]) {
    assert.ok(sql.includes(col), col);
  }
  assert.ok(sql.includes("retail.sale.void"));
  assert.ok(sql.includes("VALUES (248,"));
});
