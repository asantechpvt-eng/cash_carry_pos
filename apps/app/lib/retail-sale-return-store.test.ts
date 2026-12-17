// Unit tests for createSaleReturn (lib/retail-sale-return-store.ts):
// refund split (cash vs credit), stock restore from the original
// batches capped by earlier returns, and the validation gates. The
// function only uses client.query, so the tests run it against a
// small in-memory fake instead of a database.
// Run: node --test lib/retail-sale-return-store.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  createManualReturn,
  createSaleReturn,
  planManualReturn,
  planMixedReturn,
} from "./retail-sale-return-store.ts";

const SALE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TENANT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CUSTOMER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CASHIER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BATCH1 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BATCH2 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const ITEM_SUGAR = "11111111-1111-4111-8111-111111111111";
const ITEM_RICE = "22222222-2222-4222-8222-222222222222";

interface FakeEntry {
  kind: string;
  amount_paisa: number;
  sale_id: string | null;
}

class FakeClient {
  sale: Record<string, unknown>;
  items: Record<string, unknown>[];
  batchesByItem: Record<string, { batch_id: string; qty: number; returned_qty: number }[]>;
  creditEntries: FakeEntry[];
  stockUpdates: { batch_id: string; qty: number }[] = [];
  creditInserts: FakeEntry[] = [];
  returnInserts: Record<string, unknown>[] = [];
  returnItemInserts: Record<string, unknown>[] = [];
  returnBatchInserts: Record<string, unknown>[] = [];
  saleUpdates: Record<string, unknown>[] = [];
  existingReturns = 0;

  constructor(args: {
    status?: string;
    paymentMethod?: string;
    customerId?: string | null;
    totalPaisa?: number;
    discountPaisa?: number;
    taxPaisa?: number;
    taxInclusive?: boolean;
    creditEntries?: FakeEntry[];
    existingReturns?: number;
  }) {
    this.sale = {
      id: SALE,
      tenant_id: TENANT,
      customer_id: args.customerId ?? CUSTOMER,
      status: args.status ?? "completed",
      payment_method: args.paymentMethod ?? "cash",
      subtotal_paisa: String(68000),
      discount_paisa: String(args.discountPaisa ?? 0),
      total_paisa: String(args.totalPaisa ?? 68000),
      tax_paisa: String(args.taxPaisa ?? 0),
      tax_inclusive: args.taxInclusive ?? false,
    };
    // Sugar: 2 kg @ Rs 150, no discount. Rice: 1 kg @ Rs 380, Rs 20 disc.
    this.items = [
      {
        id: ITEM_SUGAR,
        qty: "2",
        factor_to_base: "1",
        base_qty: "2",
        line_total_paisa: "30000",
        discount_paisa: "0",
        tax_paisa: "0",
        returned_qty: "0",
      },
      {
        id: ITEM_RICE,
        qty: "1",
        factor_to_base: "1",
        base_qty: "1",
        line_total_paisa: "36000",
        discount_paisa: "2000",
        tax_paisa: "0",
        returned_qty: "0",
      },
    ];
    this.batchesByItem = {
      [ITEM_SUGAR]: [{ batch_id: BATCH1, qty: 2, returned_qty: 0 }],
      [ITEM_RICE]: [{ batch_id: BATCH2, qty: 1, returned_qty: 0 }],
    };
    this.creditEntries = args.creditEntries ?? [];
    this.existingReturns = args.existingReturns ?? 0;
  }

  outstanding(): number {
    return this.creditEntries.reduce((a, e) => a + e.amount_paisa, 0);
  }

  async query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    // Month closing (183): no closed months in this fake.
    if (sql.includes("FROM retail_closed_months")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM retail_sales WHERE id")) {
      return { rows: [this.sale], rowCount: 1 };
    }
    if (sql.includes("FROM retail_sale_items")) {
      return { rows: this.items, rowCount: this.items.length };
    }
    if (
      sql.includes("FROM credit_transactions") &&
      sql.includes("WHERE customer_id = $1")
    ) {
      // The split uses the customer's AGGREGATE outstanding (all
      // their ledger rows, payments included).
      const sum = this.creditEntries.reduce((a, e) => a + e.amount_paisa, 0);
      return { rows: [{ outstanding: String(sum) }], rowCount: 1 };
    }
    if (sql.includes("FROM retail_sale_returns WHERE tenant_id")) {
      return {
        rows: [{ next_no: String(this.existingReturns + 1) }],
        rowCount: 1,
      };
    }
    if (sql.startsWith("INSERT INTO retail_sale_returns")) {
      this.returnInserts.push({
        return_no: params?.[2],
        total_paisa: params?.[4],
        refund_paisa: params?.[5],
        credit_reversed_paisa: params?.[6],
        // (189) Mixed-bill link + netted share.
        new_sale_id: params?.[10] ?? null,
        netted_paisa: params?.[11] ?? 0,
      });
      return {
        rows: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            created_at: new Date("2026-11-22T00:00:00.000Z"),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.startsWith("INSERT INTO retail_sale_return_items")) {
      this.returnItemInserts.push({
        sale_item_id: params?.[2],
        qty: params?.[3],
        amount_paisa: params?.[4],
      });
      return {
        rows: [{ id: "44444444-4444-4444-8444-444444444444" }],
        rowCount: 1,
      };
    }
    if (sql.includes("FROM retail_sale_batches")) {
      const itemId = params?.[0] as string;
      const rows = (this.batchesByItem[itemId] ?? []).map((b) => ({
        batch_id: b.batch_id,
        qty: String(b.qty),
        returned_qty: String(b.returned_qty),
      }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith("UPDATE stock_batches")) {
      this.stockUpdates.push({
        batch_id: params?.[0] as string,
        qty: params?.[1] as number,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO retail_sale_return_batches")) {
      this.returnBatchInserts.push({
        batch_id: params?.[2],
        qty: params?.[3],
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
    if (sql.startsWith("UPDATE retail_sales")) {
      this.saleUpdates.push({
        returned_paisa: params?.[1],
        returned_refund_paisa: params?.[2],
        returned_credit_paisa: params?.[3],
      });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`FakeClient: unhandled query: ${sql.slice(0, 80)}`);
  }
}

const asClient = (fake: FakeClient): PoolClient =>
  fake as unknown as PoolClient;

test("cash sale: full line return refunds cash and restores the batch", async () => {
  const fake = new FakeClient({});
  const out = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Customer changed mind",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 2 }],
    createdBy: CASHIER,
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.returnNo, "RET-1");
  assert.equal(out.totalPaisa, 30000);
  assert.equal(out.refundPaisa, 30000);
  assert.equal(out.creditReversedPaisa, 0);
  assert.equal(out.restoredBatches, 1);
  assert.equal(out.restoredQty, 2);
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH1, qty: 2 }]);
  assert.equal(fake.creditInserts.length, 0);
  assert.equal(fake.saleUpdates[0].returned_paisa, 30000);
  assert.equal(fake.saleUpdates[0].returned_refund_paisa, 30000);
});

test("credit sale: return reverses outstanding first, no cash back", async () => {
  const fake = new FakeClient({
    paymentMethod: "credit",
    creditEntries: [
      { kind: "credit_sale", amount_paisa: 68000, sale_id: SALE },
    ],
  });
  const out = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Damaged item",
    lines: [{ saleItemId: ITEM_RICE, qty: 1 }],
    createdBy: CASHIER,
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.totalPaisa, 36000);
  assert.equal(out.creditReversedPaisa, 36000);
  assert.equal(out.refundPaisa, 0);
  assert.equal(fake.outstanding(), 68000 - 36000);
  assert.equal(fake.creditInserts[0].amount_paisa, -36000);
});

test("partial sale where the customer already paid part: reversal caps at the remaining debt", async () => {
  const fake = new FakeClient({
    paymentMethod: "credit",
    creditEntries: [
      { kind: "credit_sale", amount_paisa: 68000, sale_id: SALE },
      { kind: "payment", amount_paisa: -50000, sale_id: null },
    ],
  });
  const out = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Wrong item",
    lines: [
      { saleItemId: ITEM_SUGAR, qty: 2 },
      { saleItemId: ITEM_RICE, qty: 1 },
    ],
    createdBy: CASHIER,
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  // Total return 66000; remaining debt is 18000, the rest is cash back.
  assert.equal(out.totalPaisa, 66000);
  assert.equal(out.creditReversedPaisa, 18000);
  assert.equal(out.refundPaisa, 48000);
  assert.equal(fake.outstanding(), 68000 - 50000 - 18000);
});

test("second return of the same line restores only the remaining batch qty", async () => {
  const fake = new FakeClient({});
  // 1 kg of the 2 kg sugar line was already returned from BATCH1.
  fake.items[0].returned_qty = "1";
  fake.batchesByItem[ITEM_SUGAR] = [
    { batch_id: BATCH1, qty: 2, returned_qty: 1 },
  ];
  const out = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Rest of it too",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    createdBy: CASHIER,
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.totalPaisa, 15000);
  assert.equal(out.restoredQty, 1);
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH1, qty: 1 }]);
});

test("C5 over-refund (DoE money A): the bill pool lands on discountable lines only, via the stored snapshot", async () => {
  const fake = new FakeClient({ discountPaisa: 5000 });
  // Rice is Not For Discount at sale time (the 176 snapshot); sugar
  // is discountable. Header discount 5000 = Rs 30 bill pool + Rs 20
  // rice line discount. The Rs 30 pool belongs to sugar alone.
  fake.items[1].not_for_discount = true;
  const out = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Discounted line back",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    createdBy: CASHIER,
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  // Half the sugar line: gross 15000, pool share 1500 → 13500 back.
  // The old all-lines allocation refunded 14318 here.
  assert.equal(out.totalPaisa, 13500);
  assert.equal(out.lines[0].discountPaisa, 1500);
  assert.equal(out.refundPaisa, 13500);
});

test("gates: missing reason, voided sale, over-return", async () => {
  const fake = new FakeClient({});
  const noReason = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "   ",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    createdBy: CASHIER,
  });
  assert.ok("error" in noReason && noReason.status === 400);

  const voided = new FakeClient({ status: "void" });
  const voidOut = await createSaleReturn(asClient(voided), {
    saleId: SALE,
    reason: "Late return",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    createdBy: CASHIER,
  });
  assert.ok("error" in voidOut && voidOut.status === 400);

  const over = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Too much",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 5 }],
    createdBy: CASHIER,
  });
  assert.ok("error" in over && over.status === 400);
  assert.equal(fake.returnInserts.length, 0);
});

// ---------------------------------------------------------------------------
// (189, Candela completion T6) Mixed bill: planMixedReturn plans
// the carried return (no writes) and createSaleReturn records it
// with the agreed settlement (khata reversal first, then netted,
// then cash back), linked to the new sale.
// ---------------------------------------------------------------------------

const NEW_SALE = "99999999-9999-4999-8999-999999999999";

test("mixed plan: a walk-in bill's return plans with no khata reversal", async () => {
  const fake = new FakeClient({});
  // The fake defaults customer_id to CUSTOMER (?? swallows a
  // null arg) — a walk-in bill has none.
  fake.sale.customer_id = null;
  const plan = await planMixedReturn(asClient(fake), {
    saleId: SALE,
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    billCustomerId: null,
  });
  assert.ok(!("error" in plan));
  if ("error" in plan) return;
  // Half the sugar line (2 kg @ Rs 150, no discounts) = Rs 150.
  assert.equal(plan.totalPaisa, 15000);
  assert.equal(plan.creditReversedPaisa, 0);
  assert.equal(plan.customerId, null);
  // Planning writes nothing.
  assert.equal(fake.returnInserts.length, 0);
  assert.equal(fake.stockUpdates.length, 0);
});

test("mixed plan: a customer's bill refuses a different (or no) customer on the new bill", async () => {
  const fake = new FakeClient({});
  const wrong = await planMixedReturn(asClient(fake), {
    saleId: SALE,
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    billCustomerId: "55555555-5555-4555-8555-555555555555",
  });
  assert.ok("error" in wrong && wrong.status === 400);
  const none = await planMixedReturn(asClient(fake), {
    saleId: SALE,
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    billCustomerId: null,
  });
  assert.ok("error" in none && none.status === 400);
});

test("mixed plan: the khata reversal is capped at the outstanding", async () => {
  const fake = new FakeClient({
    creditEntries: [
      { kind: "credit_sale", amount_paisa: 9000, sale_id: SALE },
    ],
  });
  const plan = await planMixedReturn(asClient(fake), {
    saleId: SALE,
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    billCustomerId: CUSTOMER,
  });
  assert.ok(!("error" in plan));
  if ("error" in plan) return;
  // Return value Rs 150; outstanding Rs 90 → Rs 90 reverses.
  assert.equal(plan.totalPaisa, 15000);
  assert.equal(plan.creditReversedPaisa, 9000);
  assert.equal(plan.customerId, CUSTOMER);
});

test("mixed record: the agreed split lands — reversal, netted, cash back", async () => {
  const fake = new FakeClient({
    creditEntries: [
      { kind: "credit_sale", amount_paisa: 9000, sale_id: SALE },
    ],
  });
  const out = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Mixed bill return",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    createdBy: CASHIER,
    newSaleId: NEW_SALE,
    splitOverride: { creditReversedPaisa: 9000, nettedPaisa: 4000 },
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  // Rs 150 = Rs 90 khata + Rs 40 netted + Rs 20 cash.
  assert.equal(out.totalPaisa, 15000);
  assert.equal(out.creditReversedPaisa, 9000);
  assert.equal(out.nettedPaisa, 4000);
  assert.equal(out.refundPaisa, 2000);
  assert.equal(out.newSaleId, NEW_SALE);
  assert.equal(fake.returnInserts[0].new_sale_id, NEW_SALE);
  assert.equal(fake.returnInserts[0].netted_paisa, 4000);
  // The khata reversal row lands (negative, linked to the
  // ORIGINAL sale) and the stock goes back to its batch.
  assert.deepEqual(fake.creditInserts, [
    { kind: "adjustment", amount_paisa: -9000, sale_id: SALE },
  ]);
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH1, qty: 1 }]);
  // The original sale's denormalized returns count only the
  // cash-out part (the C5 day-close rule): Rs 20 refund.
  assert.equal(fake.saleUpdates[0].returned_refund_paisa, 2000);
  assert.equal(fake.saleUpdates[0].returned_credit_paisa, 9000);
});

test("mixed record: a split that does not add up is refused, nothing written", async () => {
  const fake = new FakeClient({});
  fake.sale.customer_id = null;
  const out = await createSaleReturn(asClient(fake), {
    saleId: SALE,
    reason: "Bad split",
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    createdBy: CASHIER,
    newSaleId: NEW_SALE,
    // Rs 100 + Rs 100 > the Rs 150 return value.
    splitOverride: { creditReversedPaisa: 10000, nettedPaisa: 10000 },
  });
  assert.ok("error" in out && out.status === 400);
  assert.equal(fake.returnInserts.length, 0);
  assert.equal(fake.stockUpdates.length, 0);
});

test("mixed plan: a voided bill cannot be planned", async () => {
  const fake = new FakeClient({ status: "void" });
  const plan = await planMixedReturn(asClient(fake), {
    saleId: SALE,
    lines: [{ saleItemId: ITEM_SUGAR, qty: 1 }],
    billCustomerId: CUSTOMER,
  });
  assert.ok("error" in plan && plan.status === 400);
});

// ----------------------------------------------------------------------------
// (192) Manual (bill-less) returns — owner order Dec 2, 2026:
// "Return m ham khud b koi item add kr k return kr skyn bill k
// bgr b". A separate fake for the manual path's query set.
// ----------------------------------------------------------------------------

const PROD_SUGAR = "55555555-5555-4555-8555-555555555555";
const PROD_RICE = "66666666-6666-4666-8666-666666666666";
const UNIT_CARTON = "77777777-7777-4777-8777-777777777777";
const BATCH_NEW = "88888888-8888-4888-8888-888888888888";
const BATCH_CREATED = "99999999-9999-4999-8999-999999999999";

class FakeManualClient {
  products: Record<string, Record<string, unknown>>;
  units: Record<string, Record<string, unknown>>;
  /** Newest batch id per product (null = none). */
  newestBatch: Record<string, string | null>;
  creditEntries: FakeEntry[];
  priceEditEnabled: boolean;
  knownCustomer: boolean;
  /** (owner Dec 6) retail_schemes rows for the Default-Discount
   *  netting in the manual-return resolver (empty = none). */
  schemes: Record<string, unknown>[];
  stockUpdates: { batch_id: string; qty: number }[] = [];
  batchInserts: Record<string, unknown>[] = [];
  returnInserts: Record<string, unknown>[] = [];
  returnItemInserts: Record<string, unknown>[] = [];
  returnBatchInserts: Record<string, unknown>[] = [];
  creditInserts: { customer_id: string; amount_paisa: number; note: string }[] = [];
  existingReturns = 0;

  constructor(args: {
    creditEntries?: FakeEntry[];
    priceEditEnabled?: boolean;
    knownCustomer?: boolean;
    sugarAllowPriceChange?: boolean;
    sugarFloating?: boolean;
    sugarHasBatch?: boolean;
    sugarNotForDiscount?: boolean;
    schemes?: Record<string, unknown>[];
  } = {}) {
    // Sugar: Rs 150/kg retail, Rs 120 cost. Rice: Rs 380/kg.
    this.products = {
      [PROD_SUGAR]: {
        id: PROD_SUGAR,
        name: "Sugar",
        base_unit: "kg",
        retail_price_paisa: "15000",
        wholesale_price_paisa: "14000",
        cost_paisa: "12000",
        allow_price_change: args.sugarAllowPriceChange ?? true,
        floating_price: args.sugarFloating ?? false,
        not_for_discount: args.sugarNotForDiscount ?? false,
      },
      [PROD_RICE]: {
        id: PROD_RICE,
        name: "Rice",
        base_unit: "kg",
        retail_price_paisa: "38000",
        wholesale_price_paisa: "36000",
        cost_paisa: "32000",
        allow_price_change: true,
        floating_price: false,
      },
    };
    // A 12-piece carton of sugar at Rs 1,700.
    this.units = {
      [UNIT_CARTON]: {
        id: UNIT_CARTON,
        product_id: PROD_SUGAR,
        unit_name: "carton",
        factor_to_base: "12",
        retail_price_paisa: "170000",
        wholesale_price_paisa: "165000",
      },
    };
    this.newestBatch = {
      [PROD_SUGAR]: args.sugarHasBatch === false ? null : BATCH_NEW,
      [PROD_RICE]: null,
    };
    this.creditEntries = args.creditEntries ?? [];
    this.priceEditEnabled = args.priceEditEnabled ?? true;
    this.knownCustomer = args.knownCustomer ?? true;
    this.schemes = args.schemes ?? [];
  }

  async query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    if (sql.includes("FROM retail_closed_months")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM customers WHERE id")) {
      return this.knownCustomer
        ? { rows: [{ id: params?.[0] }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM tenant_settings")) {
      return {
        rows: [{ retail_cashier_price_edit_enabled: this.priceEditEnabled }],
        rowCount: 1,
      };
    }
    // (owner Dec 6) The manual-return resolver reads the active
    // schemes to net the Default Discount off the default rate.
    if (sql.includes("FROM retail_schemes")) {
      return { rows: this.schemes, rowCount: this.schemes.length };
    }
    // resolveBranchStockScope: plain retail tenant -> unscoped.
    if (sql.includes("FROM tenants WHERE id")) {
      return { rows: [{ business_type: "retail" }], rowCount: 1 };
    }
    if (sql.includes("FROM products WHERE id")) {
      const p = this.products[params?.[0] as string];
      return p ? { rows: [p], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    // Last-sale rate lookup (owner Dec 15): these fixtures were
    // never sold, so the catalog/default-discount rate stands.
    if (sql.includes("FROM retail_sale_items i") && sql.includes("rate_paisa")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("FROM product_units WHERE id")) {
      const u = this.units[params?.[0] as string];
      const ok = u && u.product_id === params?.[1];
      return ok ? { rows: [u], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (
      sql.includes("FROM credit_transactions") &&
      sql.includes("WHERE customer_id = $1")
    ) {
      const sum = this.creditEntries.reduce((a, e) => a + e.amount_paisa, 0);
      return { rows: [{ outstanding: String(sum) }], rowCount: 1 };
    }
    if (sql.includes("FROM retail_sale_returns WHERE tenant_id")) {
      return { rows: [{ next_no: String(this.existingReturns + 1) }], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO retail_sale_returns")) {
      this.returnInserts.push({
        return_no: params?.[1],
        total_paisa: params?.[3],
        refund_paisa: params?.[4],
        credit_reversed_paisa: params?.[5],
        gross_paisa: params?.[6],
        discount_paisa: params?.[7],
        new_sale_id: params?.[9],
        netted_paisa: params?.[10],
      });
      return {
        rows: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            created_at: new Date("2026-12-02T00:00:00.000Z"),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.startsWith("INSERT INTO retail_sale_return_items")) {
      this.returnItemInserts.push({
        product_id: params?.[2],
        product_name: params?.[3],
        unit_label: params?.[4],
        rate_paisa: params?.[5],
        factor_to_base: params?.[6],
        qty: params?.[7],
        amount_paisa: params?.[8],
      });
      return {
        rows: [{ id: "44444444-4444-4444-8444-444444444444" }],
        rowCount: 1,
      };
    }
    if (sql.includes("FROM stock_batches") && sql.includes("WHERE product_id")) {
      const batchId = this.newestBatch[params?.[0] as string];
      return batchId
        ? { rows: [{ id: batchId }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("INSERT INTO stock_batches")) {
      this.batchInserts.push({
        product_id: params?.[1],
        cost_paisa: params?.[2],
        location_id: params?.[3],
      });
      return { rows: [{ id: BATCH_CREATED }], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE stock_batches")) {
      this.stockUpdates.push({
        batch_id: params?.[0] as string,
        qty: params?.[1] as number,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO retail_sale_return_batches")) {
      this.returnBatchInserts.push({ batch_id: params?.[2], qty: params?.[3] });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO credit_transactions")) {
      // Manual insert: sale_id is a literal NULL in the SQL, so
      // params are [tenant, customer, amount, note, createdBy].
      this.creditInserts.push({
        customer_id: params?.[1] as string,
        amount_paisa: params?.[2] as number,
        note: params?.[3] as string,
      });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`FakeManualClient: unhandled query: ${sql.slice(0, 80)}`);
  }
}

const asManualClient = (fake: FakeManualClient): PoolClient =>
  fake as unknown as PoolClient;

test("manual return: walk-in refunds cash in full, stock to newest batch", async () => {
  const fake = new FakeManualClient({});
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Customer brought it back",
    lines: [{ productId: PROD_SUGAR, qty: 2, ratePaisa: 15000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.returnNo, "RET-1");
  assert.equal(out.saleId, null);
  assert.equal(out.totalPaisa, 30000);
  assert.equal(out.refundPaisa, 30000);
  assert.equal(out.creditReversedPaisa, 0);
  assert.equal(out.lines[0].productName, "Sugar");
  assert.equal(out.lines[0].unitLabel, "kg");
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH_NEW, qty: 2 }]);
  assert.equal(fake.returnBatchInserts.length, 1);
  assert.equal(fake.creditInserts.length, 0);
  assert.equal(fake.batchInserts.length, 0);
  assert.equal(fake.returnItemInserts[0].product_id, PROD_SUGAR);
  assert.equal(fake.returnItemInserts[0].rate_paisa, 15000);
  assert.equal(fake.returnItemInserts[0].factor_to_base, 1);
});

test("manual return: the default rate is net of the Default Discount (owner Dec 6)", async () => {
  // Sugar Rs 150 with a flat Rs 10 Default Discount — the customer
  // paid Rs 140. A cashier WITHOUT the price-edit right returning
  // at the net rate (what the counter now starts from) must pass
  // the gates; the gross rate is now the "changed" one.
  const ddScheme = {
    id: "66666666-6666-4666-8666-666666666666",
    name: "Default discount — Sugar",
    type: "flat_off",
    config: { productId: PROD_SUGAR, amountPaisa: 1000, defaultDiscount: true },
    starts_at: null,
    ends_at: null,
    is_active: true,
    created_at: "2026-12-06T00:00:00.000Z",
  };
  const netFake = new FakeManualClient({
    priceEditEnabled: false,
    schemes: [ddScheme],
  });
  const netOut = await createManualReturn(asManualClient(netFake), {
    tenantId: TENANT,
    reason: "Customer brought it back",
    lines: [{ productId: PROD_SUGAR, qty: 2, ratePaisa: 14000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in netOut), JSON.stringify(netOut));
  if ("error" in netOut) return;
  assert.equal(netOut.totalPaisa, 28000);
  assert.equal(netOut.refundPaisa, 28000);
  assert.equal(netFake.returnItemInserts[0].rate_paisa, 14000);

  const grossFake = new FakeManualClient({
    priceEditEnabled: false,
    schemes: [ddScheme],
  });
  const grossOut = await createManualReturn(asManualClient(grossFake), {
    tenantId: TENANT,
    reason: "Customer brought it back",
    lines: [{ productId: PROD_SUGAR, qty: 2, ratePaisa: 15000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok("error" in grossOut, JSON.stringify(grossOut));
  assert.equal(grossFake.returnInserts.length, 0);
});

test("manual return: customer khata absorbs first, rest is cash", async () => {
  const fake = new FakeManualClient({
    creditEntries: [{ kind: "credit_sale", amount_paisa: 20000, sale_id: SALE }],
  });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Wrong item",
    lines: [{ productId: PROD_SUGAR, qty: 2, ratePaisa: 15000 }],
    customerId: CUSTOMER,
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.totalPaisa, 30000);
  assert.equal(out.creditReversedPaisa, 20000);
  assert.equal(out.refundPaisa, 10000);
  assert.equal(fake.creditInserts.length, 1);
  assert.equal(fake.creditInserts[0].amount_paisa, -20000);
  assert.equal(fake.creditInserts[0].customer_id, CUSTOMER);
  assert.match(fake.creditInserts[0].note, /Manual return RET-1/);
});

test("manual return: outstanding covers the whole return — no cash", async () => {
  const fake = new FakeManualClient({
    creditEntries: [{ kind: "credit_sale", amount_paisa: 90000, sale_id: SALE }],
  });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Damaged",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 15000 }],
    customerId: CUSTOMER,
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.creditReversedPaisa, 15000);
  assert.equal(out.refundPaisa, 0);
});

test("manual return: no batch in scope creates a RETURN carrier batch", async () => {
  const fake = new FakeManualClient({ sugarHasBatch: false });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Brought back",
    lines: [{ productId: PROD_SUGAR, qty: 3, ratePaisa: 15000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(fake.batchInserts.length, 1);
  assert.equal(fake.batchInserts[0].product_id, PROD_SUGAR);
  assert.equal(fake.batchInserts[0].cost_paisa, 12000);
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH_CREATED, qty: 3 }]);
});

test("manual return: pack unit restores base units by its factor", async () => {
  const fake = new FakeManualClient({});
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Extra carton",
    lines: [{ productId: PROD_SUGAR, unitId: UNIT_CARTON, qty: 1, ratePaisa: 170000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.totalPaisa, 170000);
  assert.equal(out.lines[0].unitLabel, "carton");
  // 1 carton x factor 12 = 12 base units back into stock.
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH_NEW, qty: 12 }]);
  assert.equal(fake.returnItemInserts[0].factor_to_base, 12);
});

test("manual return: changed rate refused when the product forbids price change", async () => {
  const fake = new FakeManualClient({ sugarAllowPriceChange: false });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Brought back",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 14000 }],
    createdBy: CASHIER,
    cashierRole: "owner",
  });
  assert.ok("error" in out && out.status === 400);
  assert.equal(fake.returnInserts.length, 0);
  assert.equal(fake.stockUpdates.length, 0);
});

test("manual return: changed rate refused for a cashier without the price-edit right", async () => {
  const fake = new FakeManualClient({ priceEditEnabled: false });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Brought back",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 14000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok("error" in out && out.status === 400);
  assert.equal(fake.returnInserts.length, 0);
});

test("manual return: owner may return at a changed rate", async () => {
  const fake = new FakeManualClient({ priceEditEnabled: false });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Old price",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 14000 }],
    createdBy: CASHIER,
    cashierRole: "owner",
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.totalPaisa, 14000);
});

test("manual return: floating-price product is exempt from both price gates", async () => {
  const fake = new FakeManualClient({
    sugarFloating: true,
    sugarAllowPriceChange: false,
    priceEditEnabled: false,
  });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Brought back",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 9000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.totalPaisa, 9000);
});

test("manual return: validation refusals write nothing", async () => {
  const fake = new FakeManualClient({});
  const noLines = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "x",
    lines: [],
    createdBy: CASHIER,
  });
  assert.ok("error" in noLines && noLines.status === 400);

  const noReason = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "   ",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 15000 }],
    createdBy: CASHIER,
  });
  assert.ok("error" in noReason && noReason.status === 400);

  const unknownProduct = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "x",
    lines: [{ productId: "00000000-0000-4000-8000-000000000000", qty: 1, ratePaisa: 100 }],
    createdBy: CASHIER,
  });
  assert.ok("error" in unknownProduct && unknownProduct.status === 400);

  const wrongUnit = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "x",
    // UNIT_CARTON belongs to sugar, not rice.
    lines: [{ productId: PROD_RICE, unitId: UNIT_CARTON, qty: 1, ratePaisa: 38000 }],
    createdBy: CASHIER,
  });
  assert.ok("error" in wrongUnit && wrongUnit.status === 400);

  const zeroTotal = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "x",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 0 }],
    createdBy: CASHIER,
  });
  assert.ok("error" in zeroTotal && zeroTotal.status === 400);

  assert.equal(fake.returnInserts.length, 0);
  assert.equal(fake.stockUpdates.length, 0);
  assert.equal(fake.creditInserts.length, 0);
});

test("manual return: unknown customer is refused", async () => {
  const fake = new FakeManualClient({ knownCustomer: false });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "x",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 15000 }],
    customerId: CUSTOMER,
    createdBy: CASHIER,
  });
  assert.ok("error" in out && out.status === 400);
  assert.equal(fake.returnInserts.length, 0);
});

// ----------------------------------------------------------------------------
// (Dec 3, owner order) Bill returns — negative-quantity lines on
// a bill: planManualReturn sizes the bill, createManualReturn
// records with the agreed split linked to the carrying sale.
// ----------------------------------------------------------------------------

test("bill return plan: walk-in total, no khata reversal, nothing written", async () => {
  const fake = new FakeManualClient({});
  const plan = await planManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    lines: [{ productId: PROD_SUGAR, qty: 2, ratePaisa: 15000 }],
    cashierRole: "cashier",
  });
  assert.ok(!("error" in plan));
  if ("error" in plan) return;
  assert.equal(plan.totalPaisa, 30000);
  assert.equal(plan.creditReversedPaisa, 0);
  assert.equal(plan.customerId, null);
  assert.equal(fake.returnInserts.length, 0);
  assert.equal(fake.stockUpdates.length, 0);
});

test("bill return plan: the customer's khata reverses first", async () => {
  const fake = new FakeManualClient({
    creditEntries: [{ kind: "credit_sale", amount_paisa: 9000, sale_id: SALE }],
  });
  const plan = await planManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 15000 }],
    customerId: CUSTOMER,
    cashierRole: "cashier",
  });
  assert.ok(!("error" in plan));
  if ("error" in plan) return;
  // Return value Rs 150; outstanding Rs 90 → Rs 90 reverses.
  assert.equal(plan.totalPaisa, 15000);
  assert.equal(plan.creditReversedPaisa, 9000);
});

test("bill return plan: a changed rate rides the price gates, nothing written", async () => {
  const fake = new FakeManualClient({ priceEditEnabled: false });
  const plan = await planManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 14000 }],
    cashierRole: "cashier",
  });
  assert.ok("error" in plan && plan.status === 400);
  assert.equal(fake.returnInserts.length, 0);
});

test("bill return record: the agreed split lands, linked to the carrying sale", async () => {
  const fake = new FakeManualClient({
    creditEntries: [{ kind: "credit_sale", amount_paisa: 9000, sale_id: SALE }],
  });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Counter return — negative quantity line",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 15000 }],
    customerId: CUSTOMER,
    createdBy: CASHIER,
    cashierRole: "cashier",
    newSaleId: NEW_SALE,
    splitOverride: { creditReversedPaisa: 9000, nettedPaisa: 4000 },
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  // Rs 150 = Rs 90 khata + Rs 40 netted + Rs 20 cash.
  assert.equal(out.totalPaisa, 15000);
  assert.equal(out.creditReversedPaisa, 9000);
  assert.equal(out.nettedPaisa, 4000);
  assert.equal(out.refundPaisa, 2000);
  assert.equal(out.newSaleId, NEW_SALE);
  assert.equal(fake.returnInserts[0].new_sale_id, NEW_SALE);
  assert.equal(fake.returnInserts[0].netted_paisa, 4000);
  // Stock back into the newest batch; the khata credit lands.
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH_NEW, qty: 1 }]);
  assert.equal(fake.creditInserts.length, 1);
  assert.equal(fake.creditInserts[0].amount_paisa, -9000);
});

test("bill return record: a split that does not add up is refused", async () => {
  const fake = new FakeManualClient({});
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Counter return — negative quantity line",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 15000 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
    newSaleId: NEW_SALE,
    // Rs 100 + Rs 100 > the Rs 150 return value.
    splitOverride: { creditReversedPaisa: 10000, nettedPaisa: 10000 },
  });
  assert.ok("error" in out && out.status === 400);
  assert.equal(fake.returnInserts.length, 0);
  assert.equal(fake.stockUpdates.length, 0);
});

test("bill return record: the line Dis% refunds the discounted value", async () => {
  const fake = new FakeManualClient({});
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Counter return — negative quantity line",
    lines: [{ productId: PROD_SUGAR, qty: 2, ratePaisa: 15000, discountPercent: 10 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
    newSaleId: NEW_SALE,
    splitOverride: { creditReversedPaisa: 0, nettedPaisa: 27000 },
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  // 2 x Rs 150 = Rs 300 gross, 10% off → Rs 270 back.
  assert.equal(out.grossPaisa, 30000);
  assert.equal(out.discountPaisa, 3000);
  assert.equal(out.totalPaisa, 27000);
  assert.equal(out.refundPaisa, 0);
  assert.equal(fake.returnInserts[0].gross_paisa, 30000);
  assert.equal(fake.returnInserts[0].discount_paisa, 3000);
  assert.equal(fake.returnItemInserts[0].amount_paisa, 27000);
  assert.deepEqual(fake.stockUpdates, [{ batch_id: BATCH_NEW, qty: 2 }]);
});

test("bill return record: a Not For Discount product's Dis% is forced to 0", async () => {
  const fake = new FakeManualClient({ sugarNotForDiscount: true });
  const out = await createManualReturn(asManualClient(fake), {
    tenantId: TENANT,
    reason: "Counter return — negative quantity line",
    lines: [{ productId: PROD_SUGAR, qty: 1, ratePaisa: 15000, discountPercent: 10 }],
    createdBy: CASHIER,
    cashierRole: "cashier",
    newSaleId: NEW_SALE,
    splitOverride: { creditReversedPaisa: 0, nettedPaisa: 15000 },
  });
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.discountPaisa, 0);
  assert.equal(out.totalPaisa, 15000);
});
