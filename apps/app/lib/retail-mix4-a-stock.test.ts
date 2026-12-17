// Mix4 slice A (Dec 18, 2026) — STOCK / PURCHASE hisaab mix.
// Exact-figure guards for the bugs this audit found:
//  (1) Purchase-return send deducted line 1, failed line 2, and
//      withTenant COMMITTED the partial deduction (return still
//      draft, retry deducted line 1 again). Same shape in stock
//      count finalize. Preflight must refuse before any write.
//  (2) Stock adjustment had NO branch scope: a Branch 1 counter's
//      pooled -5 drained Branch 2's earlier-expiry batch; a named
//      Branch 2 batch could be adjusted from Branch 1.
//  (3) Batch cost edit + GRN draft edit had no branch lock.
//  (4) Opening stock merge repriced the whole pile to the newest
//      cost (10 @ Rs 100 + 10 @ Rs 120 showed Rs 2,400, not
//      Rs 2,200) instead of the weighted average every other
//      merge uses.
//  (5) PO receive without a location left a received-but-unposted
//      GRN committed (retry raised a second GRN; posting the
//      orphan later doubles stock + payable). It must land in
//      the PO branch's main store in one flow.
// Run: npm test (apps/app) — store modules need test-loader.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PoolClient } from "pg";
import { sendPurchaseReturn } from "./retail-returns-store.ts";
import {
  createAdjustment,
  finalizeCount,
  updateBatchDetails,
} from "./retail-stock-counts-store.ts";
import { updateGrnDraft } from "./retail-stock-store.ts";
import { createOpeningStock } from "./retail-assembly-store.ts";
import { receivePo } from "./retail-purchase-orders-store.ts";
import type { SessionClaims } from "./api.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B1 = "11111111-1111-4111-8111-111111111111";
const B2 = "22222222-2222-4222-8222-222222222222";
const LOC_B1 = "33333333-3333-4333-8333-333333333333";
const LOC_B2 = "44444444-4444-4444-8444-444444444444";
const P1 = "66666666-6666-4666-8666-666666666666";
const P2 = "77777777-7777-4777-8777-777777777777";
const OWNER = "14141414-1414-4141-8141-414141414141";
const CASHIER_B1 = "15151515-1515-4151-8151-515151515151";
const SUP1 = "13131313-1313-4131-8131-313131313131";

type Row = Record<string, unknown>;
const num = (v: unknown): number =>
  typeof v === "string" ? Number(v) : (v as number);
const ownerSession = (): SessionClaims => ({
  userId: OWNER, tenantId: TENANT, pinVerified: true, role: "owner",
});
const cashierB1Session = (): SessionClaims => ({
  userId: CASHIER_B1, tenantId: TENANT, pinVerified: true, role: "cashier",
});

class FakeDb {
  seq = 0;
  branches: Row[] = [
    { id: B1, name: "Branch 1", code: "MAIN", is_active: true, created_at: "2026-01-01" },
    { id: B2, name: "Branch 2", code: null, is_active: true, created_at: "2026-01-02" },
  ];
  locations: Row[] = [
    { id: LOC_B1, name: "Main Store", kind: "store", branch_id: B1, is_active: true, created_at: "2026-01-01" },
    { id: LOC_B2, name: "Main Store — Branch 2", kind: "store", branch_id: B2, is_active: true, created_at: "2026-01-02" },
  ];
  users: Row[] = [
    { id: OWNER, branch_id: B1, role_name: "owner", full_name: "Owner" },
    { id: CASHIER_B1, branch_id: B1, role_name: "cashier", full_name: "Counter 1" },
  ];
  products: Row[] = [
    { id: P1, name: "Item One", sku: "I-1", base_unit: "pcs", retail_price_paisa: 20000, cost_paisa: 10000, is_active: true, purchase_tax_percent: null, purchase_tax_basis: "purchase", not_for_discount: false },
    { id: P2, name: "Item Two", sku: "I-2", base_unit: "pcs", retail_price_paisa: 40000, cost_paisa: 20000, is_active: true, purchase_tax_percent: null, purchase_tax_basis: "purchase", not_for_discount: false },
  ];
  batches: Row[] = [];
  returns: Row[] = [];
  returnLines: Row[] = [];
  counts: Row[] = [];
  countLines: Row[] = [];
  adjustments: Row[] = [];
  grns: Row[] = [];
  grnItems: Row[] = [];
  pos: Row[] = [];
  poItems: Row[] = [];
  opening: Row[] = [];
  accounts = new Map<string, string>();
  journalLines: Row[] = [];

  stamp(): string {
    this.seq += 1;
    return new Date(Date.UTC(2026, 11, 18, 0, 0, this.seq)).toISOString();
  }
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
  batch(id: string): Row {
    return this.batches.find((b) => b.id === id)!;
  }

  async query(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    const p = params as never[];

    if (s.includes("INSERT INTO audit_log")) return this.q([]);
    if (s.includes("FROM retail_closed_months")) return this.q([]);
    if (s.includes("FROM accounting_periods")) return this.q([]);
    if (s === "SELECT id FROM tenants WHERE id = $1 FOR UPDATE") return this.q([{ id: TENANT }]);
    if (s.includes("SELECT business_type FROM tenants WHERE id = $1")) {
      return this.q([{ business_type: "retail" }]);
    }
    if (s.includes("INSERT INTO accounts")) {
      if (!this.accounts.has(p[1] as string)) this.accounts.set(p[1] as string, this.nextId("acct"));
      return this.q([]);
    }
    if (s.includes("INSERT INTO expense_categories")) return this.q([]);
    if (s.includes("SELECT id FROM accounts WHERE code = $1")) {
      const id = this.accounts.get(p[0] as string);
      return this.q(id ? [{ id }] : []);
    }
    if (s.includes("INSERT INTO journal_entries")) return this.q([{ id: this.nextId("je") }]);
    if (s.includes("INSERT INTO journal_lines")) {
      this.journalLines.push({ debit_paisa: p[3], credit_paisa: p[4] });
      return this.q([]);
    }
    if (s.includes("FROM journal_entries e")) {
      return this.q([{
        id: p[0], tenant_id: TENANT, branch_id: B1, entry_date: "2026-12-18",
        trading_day: null, source: "manual", source_ref: null, memo: "Purchase",
        posted_by: OWNER, reverses_entry_id: null, created_at: this.stamp(),
        branch_name: "Branch 1", posted_by_name: "Owner", is_reversed: false,
      }]);
    }
    if (s.includes("FROM journal_lines l")) return this.q([]);
    // Actor branch/role reads (several shapes).
    if (s.includes("FROM users u") && s.includes("role_name")) {
      const u = this.users.find((x) => x.id === p[0]);
      return this.q(u ? [{ branch_id: u.branch_id, role_name: u.role_name }] : []);
    }
    if (s.includes("SELECT branch_id FROM users WHERE id = $1")) {
      const u = this.users.find((x) => x.id === p[0]);
      return this.q(u ? [{ branch_id: u.branch_id }] : []);
    }
    if (s.includes("SELECT full_name FROM users WHERE id = $1")) {
      const u = this.users.find((x) => x.id === p[0]);
      return this.q(u ? [{ full_name: u.full_name }] : []);
    }
    // Main branch (fetchMainBranchId / branchOfLocation NULL pool).
    if (s.includes("FROM branches WHERE tenant_id = $1 AND is_active = true")) {
      return this.q([{ id: B1 }]);
    }
    if (s.includes("SELECT id FROM branches ORDER BY created_at, name LIMIT 1")) {
      return this.q([{ id: B1 }]);
    }
    if (s.includes("SELECT id FROM branches WHERE id = $1")) {
      const b = this.branches.find((x) => x.id === p[0]);
      return this.q(b ? [{ id: b.id }] : []);
    }
    if (s.includes("FROM branches WHERE tenant_id = $1 ORDER BY created_at, name")) {
      return this.q(this.branches.map((b) => ({ ...b })));
    }
    if (s.includes("SELECT id, branch_id FROM stock_locations WHERE tenant_id = $1")) {
      return this.q(this.locations.map((l) => ({ id: l.id, branch_id: l.branch_id })));
    }
    if (s.includes("FROM stock_locations") && s.includes("branch_id = $1 AND is_active = true")) {
      const rows = this.locations.filter((l) => l.branch_id === p[0] && l.is_active === true);
      return this.q(rows.slice(0, 1).map((l) => ({ id: l.id })));
    }
    if (s.includes("SELECT branch_id, is_active FROM stock_locations WHERE id = $1")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ branch_id: loc.branch_id, is_active: loc.is_active }] : []);
    }
    if (s.includes("SELECT branch_id FROM stock_locations WHERE id = $1")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ branch_id: loc.branch_id }] : []);
    }
    if (s.includes("SELECT id FROM stock_locations WHERE id = $1")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ id: loc.id }] : []);
    }
    if (s.includes("SELECT id FROM suppliers WHERE id = $1")) {
      return this.q(p[0] === SUP1 ? [{ id: SUP1 }] : []);
    }
    // Products.
    if (s.includes("FROM products WHERE id = $1")) {
      const prod = this.products.find((x) => x.id === p[0]);
      return this.q(prod ? [{ ...prod }] : []);
    }
    if (s.includes("SELECT name, base_unit FROM products WHERE id = $1")) {
      const prod = this.products.find((x) => x.id === p[0]);
      return this.q(prod ? [{ name: prod.name, base_unit: prod.base_unit }] : []);
    }
    // ---- Purchase returns ----
    if (s.includes("FROM retail_purchase_returns WHERE id = $1")) {
      const r = this.returns.find((x) => x.id === p[0]);
      return this.q(r ? [{ ...r }] : []);
    }
    if (s.includes("FROM retail_purchase_return_lines WHERE return_id = $1")) {
      return this.q(this.returnLines.filter((l) => l.return_id === p[0]).map((l) => ({ ...l })));
    }
    if (s.includes("UPDATE retail_purchase_returns") && s.includes("status = 'sent'")) {
      const r = this.returns.find((x) => x.id === p[1]);
      if (r) { r.status = "sent"; r.sent_by = p[0]; r.branch_id = p[2]; }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_purchase_returns SET journal_entry_id")) return this.q([]);
    // ---- Stock counts ----
    if (s.includes("FROM retail_stock_counts WHERE id = $1")) {
      const c = this.counts.find((x) => x.id === p[0]);
      return this.q(c ? [{ ...c }] : []);
    }
    if (s.includes("FROM retail_stock_count_lines WHERE count_id = $1")) {
      return this.q(this.countLines.filter((l) => l.count_id === p[0]).map((l) => ({ ...l })));
    }
    if (s.includes("FROM retail_stock_count_lines l")) {
      return this.q(this.countLines.filter((l) => l.count_id === p[0]).map((l) => {
        const prod = this.products.find((x) => x.id === l.product_id);
        const b = this.batches.find((x) => x.id === l.batch_id);
        return { ...l, product_name: prod?.name, product_sku: prod?.sku, base_unit: prod?.base_unit, batch_no: b?.batch_no ?? null };
      }));
    }
    if (s.includes("UPDATE retail_stock_counts") && s.includes("status = 'finalized'")) {
      const c = this.counts.find((x) => x.id === p[1]);
      if (c) c.status = "finalized";
      return this.q([]);
    }
    if (s.includes("INSERT INTO retail_stock_adjustments")) {
      const row = { id: this.nextId("adj"), product_id: p[1], batch_id: p[2], qty_delta: p[5] ?? p[4] };
      this.adjustments.push(row);
      return this.q([{ ...row, location_id: null, count_id: null, reason_code: "x", note: null, created_by: OWNER, approved_by: null, created_at: this.stamp() }]);
    }
    // ---- GRNs ----
    if (s.includes("FROM retail_grns WHERE po_id = $1")) {
      return this.q(this.grns.filter((g) => g.po_id === p[0]).map((g) => ({ id: g.id, grn_no: g.grn_no, status: g.status })));
    }
    if (s.includes("FROM retail_grns WHERE id = $1")) {
      const g = this.grns.find((x) => x.id === p[0]);
      return this.q(g ? [{ ...g }] : []);
    }
    if (s.includes("MAX((substring(grn_no FROM 5))::bigint)")) {
      return this.q([{ n: String(this.grns.length + 1) }]);
    }
    if (s.includes("INSERT INTO retail_grns")) {
      const row: Row = {
        id: this.nextId("grn"), tenant_id: p[0], branch_id: p[1], supplier_id: p[2],
        supplier_name: p[3], grn_no: p[4], status: "draft", total_cost_paisa: p[5],
        invoice_no: p[6], invoice_amount_paisa: p[7], bill_no: p[8], bill_date: p[9],
        due_date: p[10], payment_mode: p[11], comments: p[12], po_id: p[13],
        loading_expense_paisa: p[14], freight_expense_paisa: p[15], other_expense_paisa: p[16],
        discount_total_paisa: p[17], purchase_tax_total_paisa: p[18],
        advance_tax_percent: p[19], advance_tax_paisa: p[20], adj_amount_paisa: p[21],
        grand_total_paisa: p[22], journal_entry_id: null, created_by: p[23],
        received_by: null, received_at: null, posted_by: null, posted_at: null,
        created_at: this.stamp(), updated_at: this.stamp(),
      };
      this.grns.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.includes("INSERT INTO retail_grn_items")) {
      this.grnItems.push({
        id: this.nextId("grn-item"), tenant_id: p[0], grn_id: p[1], product_id: p[2],
        qty: p[3], cost_paisa: p[4], batch_no: p[5], expiry_date: p[6], mfg_date: p[7],
        discount_percent: p[8], discount_paisa: p[9], purchase_tax_percent: p[10],
        purchase_tax_paisa: p[11], landed_cost_paisa: p[12], comment: p[13],
        created_at: this.stamp(), updated_at: this.stamp(),
      });
      return this.q([]);
    }
    if (s.includes("FROM retail_grn_items i") && s.includes("LEFT JOIN products p")) {
      return this.q(this.grnItems.filter((i) => i.grn_id === p[0]).map((i) => {
        const prod = this.products.find((x) => x.id === i.product_id);
        return { ...i, retail_price_paisa: prod?.retail_price_paisa ?? 0, product_purchase_tax_percent: null, purchase_tax_basis: "purchase" };
      }));
    }
    if (s.includes("FROM retail_grn_items WHERE grn_id = $1")) {
      return this.q(this.grnItems.filter((i) => i.grn_id === p[0]).map((i) => ({ ...i })));
    }
    if (s.includes("UPDATE retail_grn_items") && s.includes("qty = $1")) {
      const item = this.grnItems.find((x) => x.id === p[8]);
      if (item) { item.qty = p[0]; item.cost_paisa = p[1]; }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'received'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) { g.status = "received"; g.received_by = p[0]; }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'posted'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) { g.status = "posted"; g.posted_by = p[0]; if (!g.branch_id) g.branch_id = p[2]; }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns SET journal_entry_id")) return this.q([]);
    if (s.includes("UPDATE retail_grns SET po_id")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) g.po_id = p[0];
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("total_cost_paisa = $14")) {
      const g = this.grns.find((x) => x.id === p[17]);
      if (g) { g.total_cost_paisa = p[13]; g.grand_total_paisa = p[16]; }
      return this.q([]);
    }
    // ---- Purchase orders ----
    if (s.includes("FROM retail_purchase_orders WHERE id = $1")) {
      const po = this.pos.find((x) => x.id === p[0]);
      return this.q(po ? [{ ...po }] : []);
    }
    if (s.includes("FROM retail_purchase_order_items l")) {
      return this.q(this.poItems.filter((l) => l.po_id === p[0]).map((l) => {
        const prod = this.products.find((x) => x.id === l.product_id);
        return { ...l, product_name: prod?.name, sku: prod?.sku, base_unit: prod?.base_unit };
      }));
    }
    if (s.includes("UPDATE retail_purchase_order_items")) {
      const l = this.poItems.find((x) => x.id === p[1]);
      if (l) l.qty_received = num(l.qty_received) + num(p[0]);
      return this.q([]);
    }
    if (s.includes("UPDATE retail_purchase_orders SET status")) {
      const po = this.pos.find((x) => x.id === p[1]);
      if (po) po.status = p[0];
      return this.q([]);
    }
    // ---- Opening stock ----
    if (s.includes("MAX((substring(reference FROM 6))::bigint)")) {
      return this.q([{ n: String(this.opening.length + 1) }]);
    }
    if (s.includes("INSERT INTO retail_opening_stock (")) {
      const row = { id: this.nextId("open"), reference: p[1], note: p[2], created_by: p[3], created_at: this.stamp(), lines: [] as Row[] };
      this.opening.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.includes("INSERT INTO retail_opening_stock_lines")) {
      const head = this.opening.find((o) => o.id === p[1]);
      (head?.lines as Row[] | undefined)?.push({ product_id: p[2], qty: p[3], cost_paisa: p[4] });
      return this.q([]);
    }
    if (s.includes("FROM retail_opening_stock o")) {
      return this.q(this.opening.map((o) => ({
        id: o.id, reference: o.reference, note: o.note, created_at: o.created_at,
        created_by_name: "Owner",
        line_count: (o.lines as Row[]).length,
        total_qty: (o.lines as Row[]).reduce((sum, l) => sum + num(l.qty), 0),
        total_cost_paisa: (o.lines as Row[]).reduce((sum, l) => sum + num(l.qty) * num(l.cost_paisa), 0),
      })));
    }
    // ---- Batches ----
    if (s.includes("FROM stock_batches") && s.includes("batch_no = $2")) {
      const found = this.batches.find((b) =>
        b.product_id === p[0] && b.batch_no === p[1] &&
        (b.expiry_date ?? null) === (p[2] ?? null) &&
        // Opening-stock merge has no mfg param: its $4 is location.
        (s.includes("mfg_date IS NOT DISTINCT FROM $4")
          ? (b.mfg_date ?? null) === (p[3] ?? null) && b.location_id === p[4]
          : b.location_id === p[3]));
      return this.q(found ? [{ id: found.id, qty_on_hand: found.qty_on_hand, cost_paisa: found.cost_paisa, location_id: found.location_id }] : []);
    }
    if (s.includes("INSERT INTO stock_batches")) {
      // Shapes: GRN (tenant,product,batch,expiry,mfg,qty,cost,location)
      //         opening (tenant,product,batch,expiry,qty,cost,location)
      //         pooled delta (tenant,product,batch,qty,cost,location)
      const isGrn = s.includes("mfg_date");
      const row: Row = {
        id: this.nextId("batch"), tenant_id: p[0], product_id: p[1], batch_no: p[2],
        expiry_date: isGrn ? p[3] : (s.includes("expiry_date") ? p[3] : null),
        mfg_date: isGrn ? p[4] : null,
        qty_on_hand: isGrn ? p[5] : p[4] ?? p[3],
        cost_paisa: isGrn ? p[6] : p[5] ?? p[4],
        location_id: isGrn ? p[7] : p[6] ?? p[5],
        bin_code: null, received_at: this.stamp(),
      };
      if (!s.includes("expiry_date")) {
        row.qty_on_hand = p[3]; row.cost_paisa = p[4]; row.location_id = p[5];
      }
      this.batches.push(row);
      return this.q([{ id: row.id }]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = qty_on_hand + $1, cost_paisa = $2")) {
      const b = this.batches.find((x) => x.id === p[2]);
      if (b) { b.qty_on_hand = num(b.qty_on_hand) + num(p[0]); b.cost_paisa = p[1]; }
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = qty_on_hand + $2")) {
      const b = this.batches.find((x) => x.id === p[0]);
      if (b) b.qty_on_hand = num(b.qty_on_hand) + num(p[1]);
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches SET qty_on_hand = $2")) {
      const b = this.batches.find((x) => x.id === p[0]);
      if (b) b.qty_on_hand = p[1];
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches SET") && s.includes("RETURNING")) {
      const b = this.batches.find((x) => x.id === p[p.length - 1]);
      if (b) {
        if (s.includes("cost_paisa = $")) b.cost_paisa = p[0];
        if (s.includes("bin_code = $1")) b.bin_code = p[0];
      }
      return this.q(b ? [{ ...b }] : []);
    }
    if (s.includes("FROM stock_batches WHERE id = $1 AND product_id = $2")) {
      const b = this.batches.find((x) => x.id === p[0] && x.product_id === p[1]);
      return this.q(b ? [{ id: b.id, qty_on_hand: b.qty_on_hand, location_id: b.location_id, cost_paisa: b.cost_paisa }] : []);
    }
    if (s.includes("FROM stock_batches WHERE id = $1")) {
      const b = this.batches.find((x) => x.id === p[0]);
      return this.q(b ? [{ ...b }] : []);
    }
    if (s.includes("FROM stock_batches") && s.includes("product_id = $1")) {
      // Pooled FEFO pool, honouring the branch clause when present:
      // location_id = ANY($2) [OR location_id IS NULL].
      let rows = this.batches.filter((b) => b.product_id === p[0]);
      if (s.includes("location_id = ANY")) {
        const ids = new Set(p[1] as string[]);
        rows = rows.filter((b) =>
          (b.location_id !== null && ids.has(b.location_id as string)) ||
          (b.location_id === null && s.includes("OR location_id IS NULL")));
      }
      if (s.includes("AND FALSE")) rows = [];
      rows = [...rows].sort((a, b) =>
        String(a.expiry_date ?? "9999").localeCompare(String(b.expiry_date ?? "9999")));
      return this.q(rows.map((b) => ({ id: b.id, qty_on_hand: b.qty_on_hand, cost_paisa: b.cost_paisa, location_id: b.location_id })));
    }
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 160)}`);
  }
}

test("(1) purchase-return send refuses whole when line 2 is short — line 1 untouched", async () => {
  const db = new FakeDb();
  db.batches.push(
    { id: "bat-1", product_id: P1, batch_no: "A", expiry_date: "2027-01-01", mfg_date: null, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B1 },
    { id: "bat-2", product_id: P2, batch_no: "B", expiry_date: "2027-01-01", mfg_date: null, qty_on_hand: 3, cost_paisa: 20000, location_id: LOC_B1 },
  );
  db.returns.push({
    id: "rtv-1", supplier_id: SUP1, supplier_name: "Ali Traders", return_no: "RTV-1",
    status: "draft", total_claim_paisa: 5 * 10000 + 5 * 20000, created_by: OWNER,
    sent_by: null, sent_at: null, created_at: db.stamp(), updated_at: db.stamp(),
    reason: null, grn_id: null, branch_id: B1, journal_entry_id: null,
    cancelled_by: null, cancelled_at: null, cancel_reason: null,
  });
  db.returnLines.push(
    { id: "rl-1", return_id: "rtv-1", product_id: P1, batch_id: null, qty: 5, cost_paisa: 10000, claim_paisa: 50000, grn_item_id: null, created_at: db.stamp(), updated_at: db.stamp() },
    { id: "rl-2", return_id: "rtv-1", product_id: P2, batch_id: null, qty: 5, cost_paisa: 20000, claim_paisa: 100000, grn_item_id: null, created_at: db.stamp(), updated_at: db.stamp() },
  );
  const out = await sendPurchaseReturn(db.asClient(), ownerSession(), "rtv-1");
  assert.ok("error" in out, JSON.stringify(out));
  // Exact: nothing deducted, claim Rs 1,500 never moved.
  assert.equal(db.batch("bat-1").qty_on_hand, 10);
  assert.equal(db.batch("bat-2").qty_on_hand, 3);
  assert.equal(db.returns[0].status, "draft");
  assert.equal(db.journalLines.length, 0);
});

test("(1) stock-count finalize refuses whole when a later variance cannot apply", async () => {
  const db = new FakeDb();
  db.batches.push(
    { id: "bat-1", product_id: P1, batch_no: "A", expiry_date: null, mfg_date: null, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B1 },
    { id: "bat-2", product_id: P2, batch_no: "B", expiry_date: null, mfg_date: null, qty_on_hand: 4, cost_paisa: 20000, location_id: LOC_B1 },
  );
  db.counts.push({
    id: "cnt-1", location_id: LOC_B1, count_type: "full", blind: false, status: "draft",
    created_by: OWNER, finalized_by: null, finalized_at: null,
    created_at: db.stamp(), updated_at: db.stamp(),
  });
  db.countLines.push(
    { id: "cl-1", count_id: "cnt-1", product_id: P1, batch_id: "bat-1", expected_qty: 10, counted_qty: 5, variance_qty: -5, adjusted_at: null, adjusted_by: null, created_at: db.stamp(), updated_at: db.stamp() },
    { id: "cl-2", count_id: "cnt-1", product_id: P2, batch_id: "bat-2", expected_qty: 10, counted_qty: 0, variance_qty: -10, adjusted_at: null, adjusted_by: null, created_at: db.stamp(), updated_at: db.stamp() },
  );
  const out = await finalizeCount(db.asClient(), ownerSession(), "cnt-1");
  assert.ok("error" in out, JSON.stringify(out));
  assert.equal(db.batch("bat-1").qty_on_hand, 10);
  assert.equal(db.batch("bat-2").qty_on_hand, 4);
  assert.equal(db.adjustments.length, 0);
  assert.equal(db.counts[0].status, "draft");
});

test("(2) Branch 1 counter pooled adjustment drains Branch 1 only, never Branch 2", async () => {
  const db = new FakeDb();
  db.batches.push(
    { id: "bat-b2", product_id: P1, batch_no: "B2", expiry_date: "2026-12-20", mfg_date: null, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B2 },
    { id: "bat-b1", product_id: P1, batch_no: "B1", expiry_date: "2027-06-01", mfg_date: null, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B1 },
  );
  const out = await createAdjustment(db.asClient(), cashierB1Session(), {
    product_id: P1, batch_id: null, location_id: null, qty_delta: -5,
    reason_code: "damage", note: null,
  });
  assert.ok(!("error" in out), JSON.stringify(out));
  assert.equal(db.batch("bat-b1").qty_on_hand, 5);
  assert.equal(db.batch("bat-b2").qty_on_hand, 10);
});

test("(2) Branch 1 counter cannot adjust a named Branch 2 batch", async () => {
  const db = new FakeDb();
  db.batches.push(
    { id: "bat-b2", product_id: P1, batch_no: "B2", expiry_date: null, mfg_date: null, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B2 },
  );
  const out = await createAdjustment(db.asClient(), cashierB1Session(), {
    product_id: P1, batch_id: "bat-b2", location_id: null, qty_delta: -5,
    reason_code: "damage", note: null,
  });
  assert.ok("error" in out, JSON.stringify(out));
  assert.equal(db.batch("bat-b2").qty_on_hand, 10);
  assert.equal(db.adjustments.length, 0);
});

test("(3) Branch 1 counter cannot reprice a Branch 2 batch", async () => {
  const db = new FakeDb();
  db.batches.push(
    { id: "bat-b2", product_id: P1, batch_no: "B2", expiry_date: null, mfg_date: null, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B2, bin_code: null },
  );
  const out = await updateBatchDetails(db.asClient(), cashierB1Session(), "bat-b2", {
    batch_id: "bat-b2", cost_paisa: 99900,
  });
  assert.ok("error" in out, JSON.stringify(out));
  assert.equal(db.batch("bat-b2").cost_paisa, 10000);
});

test("(3) Branch 1 staff cannot edit a Branch 2 draft GRN", async () => {
  const db = new FakeDb();
  db.grns.push({
    id: "grn-b2", tenant_id: TENANT, branch_id: B2, supplier_id: SUP1,
    supplier_name: "Ali Traders", grn_no: "GRN-9", status: "draft",
    total_cost_paisa: 100000, grand_total_paisa: 100000, journal_entry_id: null,
    invoice_no: null, invoice_amount_paisa: null, bill_no: null, bill_date: null,
    due_date: null, payment_mode: null, comments: null, po_id: null,
    loading_expense_paisa: 0, freight_expense_paisa: 0, other_expense_paisa: 0,
    discount_total_paisa: 0, purchase_tax_total_paisa: 0, advance_tax_percent: null,
    advance_tax_paisa: 0, adj_amount_paisa: 0, created_by: OWNER,
    created_at: db.stamp(), updated_at: db.stamp(),
  });
  db.grnItems.push({
    id: "gi-1", grn_id: "grn-b2", product_id: P1, qty: 10, cost_paisa: 10000,
    batch_no: "A", expiry_date: null, mfg_date: null, discount_percent: null,
    discount_paisa: 0, purchase_tax_percent: null, purchase_tax_paisa: 0,
    landed_cost_paisa: 0, comment: null, created_at: db.stamp(), updated_at: db.stamp(),
  });
  const out = await updateGrnDraft(db.asClient(), cashierB1Session(), "grn-b2", {
    items: [{ id: "gi-1", qty: 99 }],
  });
  assert.ok("error" in out, JSON.stringify(out));
  assert.equal(db.grnItems[0].qty, 10);
  assert.equal(db.grns[0].total_cost_paisa, 100000);
});

test("(4) opening stock merge takes the weighted average: 10 @ Rs 100 + 10 @ Rs 120 = Rs 110", async () => {
  const db = new FakeDb();
  db.batches.push(
    { id: "bat-1", product_id: P1, batch_no: "OPENING", expiry_date: null, mfg_date: null, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B1 },
  );
  const out = await createOpeningStock(db.asClient(), ownerSession(), {
    locationId: LOC_B1,
    lines: [{ productId: P1, qty: 10, costPaisa: 12000, batchNo: "OPENING", expiryDate: null }],
  });
  assert.ok(out.ok, JSON.stringify(out));
  assert.equal(db.batch("bat-1").qty_on_hand, 20);
  assert.equal(db.batch("bat-1").cost_paisa, 11000);
  assert.equal(num(db.batch("bat-1").qty_on_hand) * num(db.batch("bat-1").cost_paisa), 220000);
});

test("(5) PO receive with no location posts into the PO branch main store — no orphan GRN", async () => {
  const db = new FakeDb();
  db.pos.push({
    id: "po-1", branch_id: B1, supplier_id: SUP1, supplier_name: "Ali Traders",
    po_no: "PO-1", status: "ordered", note: null, total_cost_paisa: 500000,
    created_by: OWNER, created_at: db.stamp(), updated_at: db.stamp(),
  });
  db.poItems.push({
    id: "poi-1", po_id: "po-1", product_id: P1, qty: 10, qty_received: 0,
    cost_paisa: 50000, batch_no: "PB-1", expiry_date: null,
    created_at: db.stamp(), updated_at: db.stamp(),
  });
  const out = await receivePo(db.asClient(), ownerSession(), "po-1", {
    lines: [{ lineId: "poi-1", qtyReceived: 10 }],
    locationId: null,
  });
  assert.ok(!("error" in out), JSON.stringify(out));
  assert.equal(db.grns.length, 1);
  assert.equal(db.grns[0].status, "posted");
  assert.equal(db.grns[0].branch_id, B1);
  assert.equal(db.batches.length, 1);
  assert.equal(db.batches[0].qty_on_hand, 10);
  assert.equal(db.batches[0].cost_paisa, 50000);
  assert.equal(db.batches[0].location_id, LOC_B1);
  assert.equal(db.poItems[0].qty_received, 10);
  assert.equal(db.pos[0].status, "received");
  const debit = db.journalLines.reduce((sum, l) => sum + num(l.debit_paisa), 0);
  assert.equal(debit, 500000);
});

test("(5) PO receive duplicate lines cannot over-receive: 10 + 10 against 10 outstanding", async () => {
  const db = new FakeDb();
  db.pos.push({
    id: "po-1", branch_id: B1, supplier_id: SUP1, supplier_name: "Ali Traders",
    po_no: "PO-1", status: "ordered", note: null, total_cost_paisa: 500000,
    created_by: OWNER, created_at: db.stamp(), updated_at: db.stamp(),
  });
  db.poItems.push({
    id: "poi-1", po_id: "po-1", product_id: P1, qty: 10, qty_received: 0,
    cost_paisa: 50000, batch_no: "PB-1", expiry_date: null,
    created_at: db.stamp(), updated_at: db.stamp(),
  });
  const out = await receivePo(db.asClient(), ownerSession(), "po-1", {
    lines: [
      { lineId: "poi-1", qtyReceived: 10 },
      { lineId: "poi-1", qtyReceived: 10 },
    ],
    locationId: LOC_B1,
  });
  assert.ok("error" in out, JSON.stringify(out));
  assert.equal(db.grns.length, 0);
  assert.equal(db.batches.length, 0);
  assert.equal(db.poItems[0].qty_received, 0);
});

test("(3) GRN detail route branch-locks a bound reader (source pin)", () => {
  const route = read("../app/api/retail/grns/[id]/route.ts");
  assert.ok(route.includes("fetchReportScopeMeta"), "detail route resolves actor branch");
  assert.ok(route.includes("notFound(\"GRN not found\")"), "other-branch GRN is a 404");
});
