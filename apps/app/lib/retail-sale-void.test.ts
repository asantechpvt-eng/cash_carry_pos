// Unit tests for voidRetailSale (lib/retail-sale-void.ts): stock
// restore plus the credit-ledger reversal — a voided credit or
// partial sale must return the customer's outstanding to its
// pre-sale value. The function only uses client.query, so the tests
// run it against a small in-memory fake instead of a database.
// Run: node --test lib/retail-sale-void.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { voidRetailSale } from "./retail-sale-void.ts";

const SALE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_SALE = "99999999-9999-4999-8999-999999999999";
const TENANT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CUSTOMER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CASHIER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BATCH = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

interface FakeEntry {
  kind: string;
  amount_paisa: number;
  sale_id: string | null;
}

interface FakeLoyaltyTx {
  type: "earn" | "redeem" | "adjust";
  points: number;
  /** Which sale this row belongs to — defaults to SALE. A redeem
   *  on ANOTHER sale must not come back on this sale's void. */
  saleId?: string;
}

class FakeClient {
  sale: Record<string, unknown>;
  batches: { batch_id: string; qty: number }[];
  creditEntries: FakeEntry[];
  loyaltyTxs: FakeLoyaltyTx[];
  stockUpdates: { batch_id: string; qty: number }[] = [];
  creditInserts: FakeEntry[] = [];
  loyaltyInserts: { type: string; points: number; sale_id: string | null }[] = [];
  statusUpdates = 0;

  constructor(args: {
    status?: string;
    customerId?: string | null;
    totalPaisa?: number;
    batches?: { batch_id: string; qty: number; returned_qty?: number }[];
    creditEntries?: FakeEntry[];
    /** Cash already refunded by earlier line returns (C5). */
    returnedRefundPaisa?: number;
    /** Retail loyalty ledger rows for this customer (all of them
     *  belong to this sale in the tests). */
    loyaltyTxs?: FakeLoyaltyTx[];
  }) {
    this.sale = {
      id: SALE,
      tenant_id: TENANT,
      // Explicit null is a real no-customer sale (?? would turn it
      // back into CUSTOMER and the test would prove nothing).
      customer_id: args.customerId === undefined ? CUSTOMER : args.customerId,
      status: args.status ?? "completed",
      total_paisa: String(args.totalPaisa ?? 20000),
      counter_no: 1,
      cashier_user_id: CASHIER,
      returned_refund_paisa: String(args.returnedRefundPaisa ?? 0),
    };
    this.batches = args.batches ?? [{ batch_id: BATCH, qty: 2 }];
    this.creditEntries = args.creditEntries ?? [];
    this.loyaltyTxs = args.loyaltyTxs ?? [];
  }

  outstanding(): number {
    return this.creditEntries.reduce((a, e) => a + e.amount_paisa, 0);
  }

  loyaltyBalance(): number {
    return this.loyaltyTxs.reduce((a, t) => a + t.points, 0);
  }

  async query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    if (sql.includes("FROM retail_sales WHERE id")) {
      return { rows: [this.sale], rowCount: 1 };
    }
    if (sql.includes("FROM retail_sale_batches")) {
      return {
        rows: this.batches.map((b) => ({
          ...b,
          returned_qty: String(b.returned_qty ?? 0),
        })) as unknown as Record<string, unknown>[],
        rowCount: this.batches.length,
      };
    }
    if (sql.includes("FROM credit_transactions") && sql.includes("kind = 'credit_sale'")) {
      const sum = this.creditEntries
        .filter((e) => e.sale_id === SALE && e.kind === "credit_sale")
        .reduce((a, e) => a + e.amount_paisa, 0);
      // pg returns SUM(bigint) as a string — keep that shape.
      return { rows: [{ credit_amount: String(sum) }], rowCount: 1 };
    }
    if (sql.includes("FROM credit_transactions") && sql.includes("kind = 'adjustment'")) {
      const sum = this.creditEntries
        .filter((e) => e.sale_id === SALE && e.kind === "adjustment")
        .reduce((a, e) => a + e.amount_paisa, 0);
      return { rows: [{ reversed: String(sum) }], rowCount: 1 };
    }
    if (sql.includes("FROM retail_loyalty_transactions") && sql.includes("type = 'earn'")) {
      const sum = this.loyaltyTxs
        .filter((t) => t.type === "earn")
        .reduce((a, t) => a + t.points, 0);
      return { rows: [{ earned: String(sum) }], rowCount: 1 };
    }
    if (sql.includes("FROM retail_loyalty_transactions") && sql.includes("type = 'redeem'")) {
      const saleId = (params?.[0] as string) ?? SALE;
      const sum = this.loyaltyTxs
        .filter((t) => t.type === "redeem" && (t.saleId ?? SALE) === saleId)
        .reduce((a, t) => a + -t.points, 0);
      return { rows: [{ redeemed: String(sum) }], rowCount: 1 };
    }
    if (
      sql.includes("FROM retail_loyalty_transactions") &&
      sql.includes("type = 'adjust'") &&
      sql.includes("points > 0")
    ) {
      const saleId = (params?.[0] as string) ?? SALE;
      const sum = this.loyaltyTxs
        .filter((t) => t.type === "adjust" && t.points > 0 && (t.saleId ?? SALE) === saleId)
        .reduce((a, t) => a + t.points, 0);
      return { rows: [{ returned: String(sum) }], rowCount: 1 };
    }
    if (sql.includes("FROM retail_loyalty_transactions") && sql.includes("type = 'adjust'")) {
      const sum = this.loyaltyTxs
        .filter((t) => t.type === "adjust" && t.points < 0)
        .reduce((a, t) => a + -t.points, 0);
      return { rows: [{ reversed: String(sum) }], rowCount: 1 };
    }
    if (sql.includes("FROM retail_loyalty_transactions") && sql.includes("WHERE customer_id")) {
      // fetchLoyaltyBalance: one row per ledger entry.
      return {
        rows: this.loyaltyTxs.map((t) => ({ points: String(t.points) })),
        rowCount: this.loyaltyTxs.length,
      };
    }
    if (sql.startsWith("INSERT INTO retail_loyalty_transactions")) {
      const tx: FakeLoyaltyTx = {
        type: params?.[3] as FakeLoyaltyTx["type"],
        points: params?.[4] as number,
      };
      this.loyaltyInserts.push({ ...tx, sale_id: params?.[2] as string });
      this.loyaltyTxs.push(tx);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE stock_batches")) {
      this.stockUpdates.push({
        batch_id: params?.[0] as string,
        qty: params?.[1] as number,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO credit_transactions")) {
      const entry: FakeEntry = {
        kind: "adjustment",
        amount_paisa: params?.[2] as number,
        sale_id: params?.[3] as string,
      };
      this.creditInserts.push(entry);
      this.creditEntries.push(entry);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE retail_sales SET status")) {
      this.sale.status = "void";
      this.statusUpdates += 1;
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
  }
}

function asClient(fake: FakeClient): PoolClient {
  return fake as unknown as PoolClient;
}

test("void of a credit sale reverses the full debt: outstanding returns to its pre-sale value", async () => {
  const fake = new FakeClient({
    totalPaisa: 20000,
    batches: [
      { batch_id: BATCH, qty: 2 },
      { batch_id: BATCH, qty: 1.5 },
    ],
    creditEntries: [
      { kind: "opening", amount_paisa: 5000, sale_id: null },
      { kind: "credit_sale", amount_paisa: 20000, sale_id: SALE },
    ],
  });
  assert.equal(fake.outstanding(), 25000);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  assert.equal(outcome.creditReversedPaisa, 20000);
  // Stock: the same batch under two lines restores once, summed.
  assert.equal(outcome.restoredBatches, 1);
  assert.equal(outcome.restoredQty, 3.5);
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH, qty: 3.5 }]);
  // Ledger: exactly one negative adjustment, linked to the sale.
  assert.equal(fake.creditInserts.length, 1);
  assert.equal(fake.creditInserts[0].amount_paisa, -20000);
  assert.equal(fake.creditInserts[0].sale_id, SALE);
  assert.equal(fake.creditInserts[0].kind, "adjustment");
  // Outstanding is back to the pre-sale opening balance only.
  assert.equal(fake.outstanding(), 5000);
  assert.equal(fake.statusUpdates, 1);
});

test("void of a partial sale reverses only the remainder booked on credit", async () => {
  const fake = new FakeClient({
    totalPaisa: 15000,
    creditEntries: [{ kind: "credit_sale", amount_paisa: 5000, sale_id: SALE }],
  });
  assert.equal(fake.outstanding(), 5000);
  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  assert.equal(outcome.creditReversedPaisa, 5000);
  assert.equal(fake.creditInserts[0].amount_paisa, -5000);
  assert.equal(fake.outstanding(), 0);
});

test("void of a cash-only sale reverses nothing on the ledger", async () => {
  const fake = new FakeClient({ customerId: null, creditEntries: [] });
  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  assert.equal(outcome.creditReversedPaisa, 0);
  assert.equal(fake.creditInserts.length, 0);
  assert.equal(fake.outstanding(), 0);
});

test("void of an already-voided sale writes nothing (no double reversal)", async () => {
  const fake = new FakeClient({
    status: "void",
    creditEntries: [{ kind: "credit_sale", amount_paisa: 20000, sale_id: SALE }],
  });
  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok("error" in outcome);
  assert.equal(outcome.status, 400);
  assert.equal(fake.creditInserts.length, 0);
  assert.equal(fake.stockUpdates.length, 0);
  assert.equal(fake.statusUpdates, 0);
  assert.equal(fake.outstanding(), 20000);
});

test("void after a partial return reverses only the remainder — no double reversal, no double restore (C5)", async () => {
  // Rs 680 credit sale; the customer paid Rs 500 cash, then
  // returned Rs 200 of goods (Rs 180 reversed the remaining debt,
  // Rs 20 came back as cash). 1 kg of the 2 kg batch is already back.
  const fake = new FakeClient({
    totalPaisa: 68000,
    batches: [{ batch_id: BATCH, qty: 2, returned_qty: 1 }],
    creditEntries: [
      { kind: "credit_sale", amount_paisa: 68000, sale_id: SALE },
      { kind: "payment", amount_paisa: -50000, sale_id: null },
      { kind: "adjustment", amount_paisa: -18000, sale_id: SALE },
    ],
    returnedRefundPaisa: 2000,
  });
  assert.equal(fake.outstanding(), 0);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  // 68000 - 18000 (return reversal) - 2000 (cash already refunded)
  // = 48000 still to reverse.
  assert.equal(outcome.creditReversedPaisa, 48000);
  assert.equal(fake.creditInserts[0].amount_paisa, -48000);
  // The customer paid 50000, got 2000 back, kept nothing: the shop
  // owes exactly 48000 as a khata credit.
  assert.equal(fake.outstanding(), -48000);
  // Stock: only the 1 kg still out comes back.
  assert.equal(outcome.restoredQty, 1);
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH, qty: 1 }]);
});

test("void after a FULL return reverses nothing on the ledger", async () => {
  const fake = new FakeClient({
    totalPaisa: 20000,
    batches: [{ batch_id: BATCH, qty: 2, returned_qty: 2 }],
    creditEntries: [
      { kind: "credit_sale", amount_paisa: 20000, sale_id: SALE },
      { kind: "adjustment", amount_paisa: -20000, sale_id: SALE },
    ],
    returnedRefundPaisa: 0,
  });
  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  assert.equal(outcome.creditReversedPaisa, 0);
  assert.equal(fake.creditInserts.length, 0);
  assert.equal(outcome.restoredQty, 0);
  assert.equal(fake.stockUpdates.length, 0);
});

// ---------------------------------------------------------------------------
// DoE money train A — void reverses the sale's earned loyalty points.
// ---------------------------------------------------------------------------

test("void reverses the sale's earned points in full, in the ledger", async () => {
  const fake = new FakeClient({
    loyaltyTxs: [{ type: "earn", points: 15 }],
  });
  assert.equal(fake.loyaltyBalance(), 15);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReversed, 15);
  // Exactly one negative adjust row, linked to the sale.
  assert.equal(fake.loyaltyInserts.length, 1);
  assert.equal(fake.loyaltyInserts[0].type, "adjust");
  assert.equal(fake.loyaltyInserts[0].points, -15);
  assert.equal(fake.loyaltyInserts[0].sale_id, SALE);
  assert.equal(fake.loyaltyBalance(), 0);
});

test("void claws only the points still held — balance floors at zero, never negative", async () => {
  // The sale earned 15; the customer has since redeemed 10 on a
  // LATER sale, so only 5 are left to claw back. The 10 already
  // spent stay spent — and the other sale's redeem is NOT returned
  // by this sale's void (only this sale's own redeem comes back).
  const fake = new FakeClient({
    loyaltyTxs: [
      { type: "earn", points: 15 },
      { type: "redeem", points: -10, saleId: OTHER_SALE },
    ],
  });
  assert.equal(fake.loyaltyBalance(), 5);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReversed, 5);
  assert.equal(outcome.loyaltyPointsReturned, 0);
  assert.equal(fake.loyaltyInserts.length, 1);
  assert.equal(fake.loyaltyInserts[0].points, -5);
  assert.equal(fake.loyaltyBalance(), 0);
});

test("void of a sale that earned nothing writes no loyalty row", async () => {
  const fake = new FakeClient({ loyaltyTxs: [] });
  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReversed, 0);
  assert.equal(fake.loyaltyInserts.length, 0);
});

test("void of a sale with no customer writes no loyalty row", async () => {
  const fake = new FakeClient({
    customerId: null,
    loyaltyTxs: [{ type: "earn", points: 15 }],
  });
  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReversed, 0);
  assert.equal(fake.loyaltyInserts.length, 0);
  assert.equal(fake.loyaltyBalance(), 15);
});

test("void after a partial loyalty reversal takes only the remainder", async () => {
  // Earned 15, with 6 already reversed by an earlier adjust row.
  const fake = new FakeClient({
    loyaltyTxs: [
      { type: "earn", points: 15 },
      { type: "adjust", points: -6 },
    ],
  });
  assert.equal(fake.loyaltyBalance(), 9);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReversed, 9);
  assert.equal(fake.loyaltyBalance(), 0);
});

// DoE combined — a void returns the points the sale REDEEMED in
// full: the sale no longer exists, so nothing spent on it stays
// spent. Unlike the earn claw there is no balance clamp (this is
// a credit, never a debit).
// ---------------------------------------------------------------------------

test("void returns this sale's redeemed points in full, in the ledger", async () => {
  // The customer redeemed 10 points on this sale and earned
  // nothing: balance -10 before the void, 0 after — one positive
  // adjust row, linked to the sale.
  const fake = new FakeClient({
    loyaltyTxs: [{ type: "redeem", points: -10 }],
  });
  assert.equal(fake.loyaltyBalance(), -10);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReturned, 10);
  assert.equal(outcome.loyaltyPointsReversed, 0);
  assert.equal(fake.loyaltyInserts.length, 1);
  assert.equal(fake.loyaltyInserts[0].type, "adjust");
  assert.equal(fake.loyaltyInserts[0].points, 10);
  assert.equal(fake.loyaltyInserts[0].sale_id, SALE);
  assert.equal(fake.loyaltyBalance(), 0);
});

test("void returns redeemed points and claws earned points together", async () => {
  // This sale redeemed 10 and earned 15 (balance 5): the earn claw
  // is clamped at the live balance (5), the redeem comes back in
  // full (10) — two adjust rows, and the customer ends with the 10
  // points they had before this sale ever happened.
  const fake = new FakeClient({
    loyaltyTxs: [
      { type: "redeem", points: -10 },
      { type: "earn", points: 15 },
    ],
  });
  assert.equal(fake.loyaltyBalance(), 5);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReversed, 5);
  assert.equal(outcome.loyaltyPointsReturned, 10);
  assert.equal(fake.loyaltyInserts.length, 2);
  assert.deepEqual(
    fake.loyaltyInserts.map((i) => i.points),
    [-5, 10],
  );
  assert.equal(fake.loyaltyBalance(), 10);
});

test("void after a partial redeem return takes only the remainder", async () => {
  // Redeemed 10 on this sale, with 4 already returned by an
  // earlier adjust row: only the remaining 6 come back.
  const fake = new FakeClient({
    loyaltyTxs: [
      { type: "redeem", points: -10 },
      { type: "adjust", points: 4 },
    ],
  });
  assert.equal(fake.loyaltyBalance(), -6);

  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReturned, 6);
  assert.equal(fake.loyaltyInserts.length, 1);
  assert.equal(fake.loyaltyInserts[0].points, 6);
  assert.equal(fake.loyaltyBalance(), 0);
});

test("void of a sale that redeemed nothing returns no points", async () => {
  const fake = new FakeClient({
    loyaltyTxs: [{ type: "earn", points: 15 }],
  });
  const outcome = await voidRetailSale(asClient(fake), SALE, "Test void");
  assert.ok(!("error" in outcome));
  if ("error" in outcome) return;
  assert.equal(outcome.loyaltyPointsReturned, 0);
  assert.equal(outcome.loyaltyPointsReversed, 15);
  // Only the earn-claw row — no redeem-return row.
  assert.equal(fake.loyaltyInserts.length, 1);
  assert.equal(fake.loyaltyInserts[0].points, -15);
});
