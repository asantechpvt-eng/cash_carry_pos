// Unit tests for the Bill Search (Searching-and-Printing) query
// logic in lib/retail-sale-store.ts: the transaction-ID / item
// filter clauses shared by the sales list + summary queries, the
// extended summary fetch (counter / cashier / branch fields,
// paging), and the per-bill profit estimate the detail read
// gates to owner/supervisor. The functions only use
// client.query, so the tests run them against a small recording
// fake instead of a database.
// Run: node --test lib/retail-bill-search.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchRetailSaleProfitPaisa,
  fetchRetailSaleSummaries,
  saleSearchClauses,
  sanitizeBillRefInput,
} from "./retail-sale-store.ts";

const SALE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

/** Records every query and answers from a canned row set. */
class FakeClient {
  calls: { sql: string; params: unknown[] }[] = [];
  rows: Record<string, unknown>[];

  constructor(rows: Record<string, unknown>[] = []) {
    this.rows = rows;
  }

  async query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number }> {
    this.calls.push({ sql, params: params ?? [] });
    return { rows: this.rows, rowCount: this.rows.length };
  }
}

function pushRecorder() {
  const values: unknown[] = [];
  const push = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };
  return { values, push };
}

test("sanitizeBillRefInput keeps only bill-ref characters", () => {
  assert.equal(sanitizeBillRefInput("AAAA-AAAA"), "AAAAAAAA");
  assert.equal(sanitizeBillRefInput("  aaaa aaaa "), "aaaaaaaa");
  assert.equal(sanitizeBillRefInput("569930"), "569930");
  assert.equal(sanitizeBillRefInput("%_'; DROP"), "DROP");
  assert.equal(sanitizeBillRefInput(""), "");
});

test("saleSearchClauses: hex transaction ID matches the bill ref prefix only", () => {
  const { values, push } = pushRecorder();
  const clauses = saleSearchClauses(push, "s", { txn: "AAAA-AAAA" });
  assert.equal(clauses.length, 1);
  assert.match(clauses[0], /replace\(s\.id::text, '-', ''\) ILIKE \$1 \|\| '%'/);
  assert.deepEqual(values, ["AAAAAAAA"]);
});

test("saleSearchClauses: numeric transaction ID matches the counter number exactly, never the UUID prefix", () => {
  const { values, push } = pushRecorder();
  const clauses = saleSearchClauses(push, "retail_sales", { txn: "569930" });
  assert.equal(clauses.length, 1);
  assert.doesNotMatch(clauses[0], /id::text/);
  assert.match(clauses[0], /retail_sales\.counter_no = \$1/);
  assert.deepEqual(values, [569930]);
});

test("saleSearchClauses: a typed slip number finds the bill by invoice_no / printed_invoice_no (Dec 30)", () => {
  // The cashier types the number printed on the customer's
  // slip into Transaction ID: it must match the live invoice
  // number AND the printed (pre-renumber) number.
  const { values, push } = pushRecorder();
  const clauses = saleSearchClauses(push, "s", { txn: "105" });
  assert.equal(clauses.length, 1);
  assert.match(clauses[0], /OR s\.invoice_no = \$1/);
  assert.match(clauses[0], /OR s\.printed_invoice_no = \$1/);
  assert.deepEqual(values, [105]);
});

test("saleSearchClauses: searching 35 finds bill 35 only — no UUID-prefix strays (owner, Jan 2 2027)", () => {
  // Owner's report: Transaction ID 35 also surfaced bills 101
  // and 165 because their internal UUIDs start with "35". A
  // typed number is a slip number: exact counter / invoice /
  // printed-invoice matches only, no id-prefix term at all.
  const { values, push } = pushRecorder();
  const clauses = saleSearchClauses(push, "s", { txn: "35" });
  assert.equal(clauses.length, 1);
  assert.doesNotMatch(clauses[0], /id::text/);
  assert.doesNotMatch(clauses[0], /ILIKE/);
  assert.match(clauses[0], /s\.counter_no = \$1 OR s\.invoice_no = \$1 OR s\.printed_invoice_no = \$1/);
  assert.deepEqual(values, [35]);
});

test("saleSearchClauses: searching 165 finds bill 165 only (owner, Jan 2 2027)", () => {
  const { values, push } = pushRecorder();
  const clauses = saleSearchClauses(push, "s", { txn: "165" });
  assert.equal(clauses.length, 1);
  assert.doesNotMatch(clauses[0], /id::text/);
  assert.match(clauses[0], /s\.counter_no = \$1 OR s\.invoice_no = \$1 OR s\.printed_invoice_no = \$1/);
  assert.deepEqual(values, [165]);
});

test("saleSearchClauses: an 8-character transaction reference still finds its bill by id prefix", () => {
  // The short ref printed on the slip (first 8 of the bill id)
  // is alphanumeric/hex, not a bare number: the id-prefix match
  // keeps working exactly as before.
  const { values, push } = pushRecorder();
  const clauses = saleSearchClauses(push, "s", { txn: "50A87A94" });
  assert.equal(clauses.length, 1);
  assert.match(clauses[0], /replace\(s\.id::text, '-', ''\) ILIKE \$1 \|\| '%'/);
  assert.doesNotMatch(clauses[0], /counter_no/);
  assert.deepEqual(values, ["50A87A94"]);
});

test("saleSearchClauses: item ID and item name filters are EXISTS contains-matches", () => {
  const { values, push } = pushRecorder();
  const clauses = saleSearchClauses(push, "s", {
    itemId: "SUGAR-1KG",
    itemName: "sugar",
  });
  assert.equal(clauses.length, 2);
  assert.match(clauses[0], /EXISTS \(SELECT 1 FROM retail_sale_items i2/);
  assert.match(clauses[0], /LEFT JOIN products p2 ON p2\.id = i2\.product_id/);
  assert.match(clauses[0], /POSITION\(LOWER\(\$1\) IN LOWER\(COALESCE\(p2\.sku, i2\.product_sku, ''\)\)\) > 0/);
  assert.match(clauses[0], /POSITION\(LOWER\(\$1\) IN LOWER\(COALESCE\(p2\.barcode, ''\)\)\) > 0/);
  assert.match(clauses[1], /POSITION\(LOWER\(\$2\) IN LOWER\(i2\.product_name\)\) > 0/);
  assert.deepEqual(values, ["SUGAR-1KG", "sugar"]);
});

test("saleSearchClauses: blank filters add no clauses and no params", () => {
  const { values, push } = pushRecorder();
  assert.deepEqual(saleSearchClauses(push, "s", {}), []);
  assert.deepEqual(
    saleSearchClauses(push, "s", { txn: "  ", itemId: "", itemName: null }),
    [],
  );
  assert.deepEqual(values, []);
});

test("saleSearchClauses: placeholders continue the caller's numbering", () => {
  const values: unknown[] = ["2026-11-27"];
  const push = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };
  const clauses = saleSearchClauses(push, "s", { itemName: "rice" });
  assert.match(clauses[0], /LOWER\(\$2\)/);
  assert.deepEqual(values, ["2026-11-27", "rice"]);
});

function summaryRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: SALE,
    created_at: "2026-11-27T12:29:05.000Z",
    sale_date: "2026-11-27",
    customer_id: null,
    customer_name: null,
    status: "completed",
    payment_method: "cash",
    payment_status: "paid",
    amount_received_paisa: "22000",
    rate_type: "retail",
    salesperson_name: null,
    subtotal_paisa: "26000",
    discount_paisa: "4000",
    total_paisa: "22000",
    returned_paisa: "0",
    counter_no: 1,
    cashier_name: "Admin User",
    branch_name: "Main Branch",
    item_count: 1,
    units: "0.5",
    cost_paisa: "18000",
    ...over,
  };
}

test("fetchRetailSaleSummaries: search filters, paging and the new fields ride the one query", async () => {
  const fake = new FakeClient([
    summaryRow({ invoice_no: "140", printed_invoice_no: "105" }),
  ]);
  const rows = await fetchRetailSaleSummaries(fake as unknown as PoolClient, {
    from: "2026-11-27",
    to: "2026-11-27",
    date: null,
    counterNo: null,
    limit: 50,
    txn: "AAAAAAAA",
    itemName: "chany",
    offset: 100,
  });
  assert.equal(fake.calls.length, 1);
  const { sql, params } = fake.calls[0];
  assert.match(sql, /LEFT JOIN users u ON u\.id = s\.cashier_user_id/);
  assert.match(sql, /LEFT JOIN branches b ON b\.id = s\.branch_id/);
  assert.match(sql, /s\.counter_no/);
  assert.match(sql, /EXISTS \(SELECT 1 FROM retail_sale_items i2/);
  assert.match(sql, /ORDER BY s\.created_at DESC LIMIT \$5 OFFSET \$6/);
  assert.deepEqual(params, ["2026-11-27", "2026-11-27", "AAAAAAAA", "chany", 50, 100]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].counter_no, 1);
  assert.equal(rows[0].cashier_name, "Admin User");
  assert.equal(rows[0].branch_name, "Main Branch");
  // (Dec 30, 2026) The invoice numbers ride the summary too —
  // without them every bill list fell back to the hex ref and
  // the slip number never showed.
  assert.match(sql, /s\.invoice_no, s\.printed_invoice_no/);
  assert.equal(rows[0].invoice_no, 140);
  assert.equal(rows[0].printed_invoice_no, 105);
  // Profit estimate unchanged: total − current cost.
  assert.equal(rows[0].profit_paisa, 22000 - 18000);
});

test("fetchRetailSaleSummaries: existing callers (no search args) page from offset 0", async () => {
  const fake = new FakeClient([summaryRow({ status: "void" })]);
  const rows = await fetchRetailSaleSummaries(fake as unknown as PoolClient, {
    from: null,
    to: null,
    date: null,
    counterNo: null,
    limit: 10,
  });
  const { sql, params } = fake.calls[0];
  assert.match(sql, /LIMIT \$1 OFFSET \$2/);
  assert.deepEqual(params, [10, 0]);
  // A voided bill reports 0 profit, as before.
  assert.equal(rows[0].profit_paisa, 0);
});

test("fetchRetailSaleProfitPaisa: total minus current cost; void is 0", async () => {
  const fake = new FakeClient([{ cost_paisa: "18000" }]);
  const profit = await fetchRetailSaleProfitPaisa(fake as unknown as PoolClient, {
    id: SALE,
    status: "completed",
    total_paisa: 22000,
  });
  assert.equal(profit, 4000);
  assert.equal(fake.calls.length, 1);
  assert.deepEqual(fake.calls[0].params, [SALE]);

  const voidFake = new FakeClient([{ cost_paisa: "18000" }]);
  const voidProfit = await fetchRetailSaleProfitPaisa(
    voidFake as unknown as PoolClient,
    { id: SALE, status: "void", total_paisa: 22000 },
  );
  assert.equal(voidProfit, 0);
  // A voided bill never even asks for its cost.
  assert.equal(voidFake.calls.length, 0);
});
