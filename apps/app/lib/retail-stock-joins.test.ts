// Ambiguous-column regression (Nov 9 2026 — live Stock Adjustments 500):
// fetchAdjustments, fetchCountDetail and fetchReturnDetail all SELECTed
// a bare shared column list (ADJ_COLS / LINE_COLS) from a JOIN of
// tables that each carry id/created_at/updated_at, so Postgres threw
// 42702 "column reference \"id\" is ambiguous" on EVERY call — the
// Stock Adjustments section had never loaded since 057, and a count
// create/save/finalize (which return fetchCountDetail) and a purchase
// return detail/create (fetchReturnDetail) 500d the same way. The fix
// qualifies the JOINed SELECT lists (ADJ_SELECT_COLS / LINE_SELECT_COLS);
// the bare lists stay for single-table INSERT ... RETURNING / reads.
//
// These tests drive the REAL store functions against a fake PoolClient
// that simulates Postgres name resolution: any bare selected column
// present on two or more joined tables throws exactly like the server
// (42702). A test that only asserted "returns rows" would pass on the
// broken SQL against a lenient fake — the simulation is the point.
//
// Run: npm test (apps/app/package.json) — this file imports store
// modules, which needs test-loader.mjs (see its header).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { fetchAdjustments, fetchCountDetail } from "./retail-stock-counts-store.ts";
import { fetchReturnDetail } from "./retail-returns-store.ts";

type Row = Record<string, unknown>;

// Columns each joined table really carries (from the migrations —
// only the names that can collide matter, but the sets are complete
// for the tables the three queries touch).
const COLUMNS: Record<string, Set<string>> = {
  retail_stock_adjustments: new Set([
    "id", "tenant_id", "product_id", "batch_id", "location_id", "count_id",
    "qty_delta", "reason_code", "note", "created_by", "approved_by", "created_at",
  ]),
  retail_stock_count_lines: new Set([
    "id", "tenant_id", "count_id", "product_id", "batch_id",
    "expected_qty", "counted_qty", "variance_qty", "created_at", "updated_at",
  ]),
  retail_purchase_return_lines: new Set([
    "id", "tenant_id", "return_id", "product_id", "batch_id", "qty",
    "cost_paisa", "claim_paisa", "created_at", "updated_at",
  ]),
  retail_stock_counts: new Set([
    "id", "tenant_id", "location_id", "count_type", "blind", "status",
    "created_by", "finalized_by", "finalized_at", "created_at", "updated_at",
  ]),
  retail_purchase_returns: new Set([
    "id", "tenant_id", "supplier_id", "supplier_name", "return_no", "status",
    "total_claim_paisa", "created_by", "sent_by", "sent_at", "created_at", "updated_at",
  ]),
  products: new Set([
    "id", "tenant_id", "category_id", "name", "name_ur", "description",
    "image_url", "sku", "barcode", "base_unit", "cost_paisa",
    "retail_price_paisa", "wholesale_price_paisa", "is_active", "sort_order",
    "low_stock_alert", "created_at", "updated_at",
  ]),
  stock_batches: new Set([
    "id", "tenant_id", "product_id", "batch_no", "qty_on_hand", "cost_paisa",
    "location_id", "expiry_date", "received_at", "created_at", "updated_at", "bin_code",
  ]),
  stock_locations: new Set([
    "id", "tenant_id", "branch_id", "name", "code", "created_at", "updated_at",
  ]),
  branches: new Set([
    "id", "tenant_id", "name", "code", "address", "phone", "is_active",
    "created_at", "updated_at",
  ]),
  users: new Set([
    "id", "tenant_id", "email", "full_name", "role_id", "branch_id",
    "is_active", "created_at", "updated_at",
  ]),
};

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim() !== "") parts.push(cur);
  return parts;
}

/** Throw like Postgres (42702) when a JOINed SELECT lists a bare column
 *  that exists on two or more of the joined tables. Single-table
 *  queries and qualified (alias.col) references never throw. */
export function assertNoAmbiguousColumns(sql: string): void {
  if (!/\bJOIN\b/i.test(sql)) return;
  const fromIdx = sql.search(/\bFROM\b/i);
  if (fromIdx < 0) return;
  const selectList = sql.slice("SELECT".length, fromIdx);
  // alias -> table for every FROM / JOIN source (alias optional).
  const sources = new Map<string, string>();
  for (const m of sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_]*)(?:\s+(?:AS\s+)?([a-z_][a-z0-9_]*))?/gi)) {
    sources.set((m[2] ?? m[1]).toLowerCase(), m[1].toLowerCase());
  }
  const tables = [...new Set(sources.values())];
  for (const rawItem of splitTopLevel(selectList)) {
    let item = rawItem.trim();
    if (item === "") continue;
    // Strip "AS alias" / trailing alias.
    item = item.replace(/\s+AS\s+[a-z_][a-z0-9_]*$/i, "").trim();
    const noCast = item.split("::")[0].trim();
    if (noCast === "*" || noCast.endsWith(".*")) continue;
    if (/^[a-z_][a-z0-9_]*\./i.test(noCast)) continue; // qualified
    const bare = noCast.match(/^([a-z_][a-z0-9_]*)$/i)?.[1]?.toLowerCase();
    if (!bare) continue;
    const holders = tables.filter((t) => COLUMNS[t]?.has(bare));
    if (holders.length >= 2) {
      const err = new Error(`column reference "${bare}" is ambiguous`) as Error & { code?: string };
      err.code = "42702";
      throw err;
    }
  }
}

const P = "11111111-1111-4111-8111-111111111111";
const COUNT = "22222222-2222-4222-8222-222222222222";
const RET = "33333333-3333-4333-8333-333333333333";

class FakeDb {
  adjustmentRows: Row[] = [
    {
      id: "adj-1", product_id: P, batch_id: null, location_id: null, count_id: null,
      qty_delta: "-2.5", reason_code: "damage", note: "torn bag",
      created_by: "u1", approved_by: null, created_at: "2026-11-09T10:00:00",
      product_name: "Sugar 1kg", product_sku: "8964000010011", base_unit: "kg", batch_no: null,
    },
  ];
  countHead: Row[] = [
    { id: COUNT, location_id: null, count_type: "full", blind: false, status: "draft",
      created_by: "u1", finalized_by: null, finalized_at: null,
      created_at: "2026-11-09T09:00:00", updated_at: "2026-11-09T09:00:00" },
  ];
  countLines: Row[] = [
    { id: "line-1", count_id: COUNT, product_id: P, batch_id: null,
      expected_qty: "10", counted_qty: "8", variance_qty: "-2",
      created_at: "2026-11-09T09:00:00", updated_at: "2026-11-09T09:00:00",
      product_name: "Sugar 1kg", product_sku: "8964000010011", base_unit: "kg", batch_no: null },
  ];
  returnHead: Row[] = [
    { id: RET, supplier_id: null, supplier_name: "Ali Traders", return_no: "RTV-1",
      status: "draft", total_claim_paisa: 5000, created_by: null, sent_by: null,
      sent_at: null, created_at: "2026-11-09T09:00:00", updated_at: "2026-11-09T09:00:00" },
  ];

  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  private q(rows: Row[]) {
    return Promise.resolve({ rows, rowCount: rows.length });
  }
  async query(text: string, _params?: unknown[]) {
    const s = String(text);
    assertNoAmbiguousColumns(s);
    if (s.includes("FROM retail_stock_adjustments a")) return this.q(this.adjustmentRows);
    if (s.includes("FROM retail_stock_count_lines l")) return this.q(this.countLines);
    if (s.includes("FROM retail_stock_counts WHERE id")) return this.q(this.countHead);
    if (s.includes("FROM retail_purchase_return_lines l")) return this.q([]);
    // (211) fetchReturnDetail now LEFT JOINs retail_grns for grn_no
    // (aliased head) — answer it with the canned head row (+ null grn_no).
    if (s.includes("FROM retail_purchase_returns r") && s.includes("LEFT JOIN retail_grns")) return this.q(this.returnHead.map((r) => ({ ...r, grn_no: null })));
    if (s.includes("FROM retail_purchase_returns WHERE id")) return this.q(this.returnHead);
    if (s.includes("FROM branches ORDER BY")) return this.q([{ id: "branch-1" }]);
    if (s.includes("FROM users WHERE id")) return this.q([]);
    throw new Error(`FakeDb: unhandled query: ${s.slice(0, 120)}`);
  }
}

test("the ambiguity simulation reproduces 42702 on the old bare-column SQL", () => {
  const oldAdj = `SELECT id, product_id, batch_id, location_id, count_id, qty_delta, reason_code, note, created_by, approved_by, created_at, p.name AS product_name, p.sku AS product_sku, p.base_unit, b.batch_no AS batch_no FROM retail_stock_adjustments a JOIN products p ON p.id = a.product_id LEFT JOIN stock_batches b ON b.id = a.batch_id ORDER BY a.created_at DESC LIMIT 200`;
  assert.throws(() => assertNoAmbiguousColumns(oldAdj), /column reference "id" is ambiguous/);
  const oldLines = `SELECT id, count_id, product_id, batch_id, expected_qty, counted_qty, variance_qty, created_at, updated_at, p.name AS product_name FROM retail_stock_count_lines l JOIN products p ON p.id = l.product_id LEFT JOIN stock_batches b ON b.id = l.batch_id WHERE l.count_id = $1`;
  assert.throws(() => assertNoAmbiguousColumns(oldLines), /column reference "id" is ambiguous/);
  // A qualified SELECT list passes the same check.
  const fixedAdj = `SELECT a.id, a.product_id, a.batch_id, a.location_id, a.count_id, a.qty_delta, a.reason_code, a.note, a.created_by, a.approved_by, a.created_at, p.name AS product_name FROM retail_stock_adjustments a JOIN products p ON p.id = a.product_id LEFT JOIN stock_batches b ON b.id = a.batch_id ORDER BY a.created_at DESC LIMIT 200`;
  assert.doesNotThrow(() => assertNoAmbiguousColumns(fixedAdj));
});

test("fetchAdjustments resolves and keeps the row shape (was 500 on every call)", async () => {
  const db = new FakeDb();
  const rows = await fetchAdjustments(db.asClient());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].product_name, "Sugar 1kg");
  assert.equal(rows[0].product_sku, "8964000010011");
  assert.equal(rows[0].qty_delta, -2.5);
  assert.equal(rows[0].reason_code, "damage");
});

test("fetchCountDetail resolves with lines (was 500: create/save/finalize return it)", async () => {
  const db = new FakeDb();
  const detail = await fetchCountDetail(db.asClient(), COUNT);
  assert.ok(detail);
  assert.equal(detail.id, COUNT);
  assert.equal(detail.lines.length, 1);
  assert.equal(detail.lines[0].expected_qty, 10);
  assert.equal(detail.lines[0].counted_qty, 8);
  assert.equal(detail.lines[0].variance_qty, -2);
});

test("fetchReturnDetail resolves with items (was 500 on the same pattern)", async () => {
  const db = new FakeDb();
  const detail = await fetchReturnDetail(db.asClient(), RET);
  assert.ok(detail);
  assert.equal(detail.id, RET);
  assert.equal(detail.return_no, "RTV-1");
  assert.deepEqual(detail.items, []);
  assert.equal(detail.branch_id, null);
});
