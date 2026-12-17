// Audit Dec 15 group 3 — stock fixes, exact figures:
//  (1) GRN Receive posts stock + payable in ONE flow (location
//      defaults to the branch main store, editable; draft stays
//      draft until Receive; legacy received finishes the same way).
//  (2) A-02 includes inactive-product batches (labelled), so an
//      audit adjustment of -13 ties exactly (-390,000 paisa).
//  (3) Transfers list: NULL-location side resolves to the tenant's
//      active main branch; the page no longer waits on the full
//      stock catalog (source pins).
//  (4) GRN draft qty PATCH applies with exact recomputed totals.
//  (5) Deleted/inactive product excluded from products search by
//      default; counter catalog stays active-only (source pins).
//
// Run: npm test (apps/app) — store modules need test-loader.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PoolClient } from "pg";
import {
  receiveAndPostGrn,
  updateGrnDraft,
} from "./retail-stock-store.ts";
import { parseGrnDraftPatchBody } from "./retail-stock.ts";
import { fetchSupplierLedger } from "./retail-supplier-ledger-store.ts";
import { fetchInventoryWorth } from "./retail-reports-a-suite-store.ts";
import { fetchTransferList } from "./retail-transfer-store.ts";
import type { SessionClaims } from "./api.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B1 = "11111111-1111-4111-8111-111111111111";
const B2 = "22222222-2222-4222-8222-222222222222";
const LOC_B1 = "33333333-3333-4333-8333-333333333333";
const LOC_B2 = "44444444-4444-4444-8444-444444444444";
const LOC_B2_GODOWN = "55555555-5555-4555-8555-555555555555";
const P1 = "66666666-6666-4666-8666-666666666666";
const P2 = "77777777-7777-4777-8777-777777777777";
const SUP1 = "13131313-1313-4131-8131-313131313131";
const OWNER = "14141414-1414-4141-8141-414141414141";
const GRN1 = "88888888-8888-4888-8888-888888888888";
const LINE1 = "99999999-9999-4999-8999-999999999999";
const LINE2 = "12121212-1212-4121-8121-121212121212";

type Row = Record<string, unknown>;
const session = (): SessionClaims => ({
  userId: OWNER,
  tenantId: TENANT,
  pinVerified: true,
  role: "owner",
});
const num = (v: unknown): number =>
  typeof v === "string" ? Number(v) : (v as number);

class FakeDb {
  seq = 0;
  branches: Row[] = [
    { id: B1, name: "Branch 1", is_active: true, created_at: "2026-01-01" },
    { id: B2, name: "Branch 2", is_active: true, created_at: "2026-01-02" },
  ];
  locations: Row[] = [
    { id: LOC_B1, name: "Main Store", kind: "store", branch_id: B1, is_active: true, created_at: "2026-01-01" },
    { id: LOC_B2_GODOWN, name: "City Godown", kind: "godown", branch_id: B2, is_active: true, created_at: "2026-01-01" },
    { id: LOC_B2, name: "Main Store — Branch 2", kind: "store", branch_id: B2, is_active: true, created_at: "2026-01-03" },
  ];
  products: Row[] = [
    { id: P1, name: "Audit Item", sku: "AUD-1", category: "General", base_unit: "pcs", retail_price_paisa: 50000, cost_paisa: 30000, is_active: true, purchase_tax_percent: null, purchase_tax_basis: "purchase" },
    { id: P2, name: "Second Item", sku: "AUD-2", category: "General", base_unit: "pcs", retail_price_paisa: 15000, cost_paisa: 10000, is_active: true, purchase_tax_percent: null, purchase_tax_basis: "purchase" },
  ];
  batches: Row[] = [];
  grns: Row[] = [];
  grnItems: Row[] = [];
  suppliers: Row[] = [
    { id: SUP1, name: "Ali Traders", phone: "", address: "", contact_name: "", is_active: true },
  ];
  accounts = new Map<string, string>();
  journalLines: Row[] = [];
  transfers: Row[] = [];
  transferItems: Row[] = [];

  stamp(): string {
    this.seq += 1;
    return new Date(Date.UTC(2026, 11, 15, 0, 0, this.seq)).toISOString();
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

  seedGrn(status = "draft", branchId: string | null = B2): Row {
    const row: Row = {
      id: GRN1, tenant_id: TENANT, branch_id: branchId,
      supplier_id: SUP1, supplier_name: "Ali Traders", grn_no: "GRN-1",
      status, received_by: null, received_at: null,
      posted_by: null, posted_at: null,
      total_cost_paisa: 3000000, invoice_no: null, invoice_amount_paisa: null,
      bill_no: null, bill_date: null, due_date: null, payment_mode: null,
      comments: null, po_id: null, loading_expense_paisa: 0,
      freight_expense_paisa: 0, other_expense_paisa: 0,
      discount_total_paisa: 0, purchase_tax_total_paisa: 0,
      advance_tax_percent: null, advance_tax_paisa: 0, adj_amount_paisa: 0,
      grand_total_paisa: 3000000, journal_entry_id: null,
      created_by: OWNER, created_at: this.stamp(), updated_at: this.stamp(),
    };
    this.grns.push(row);
    this.grnItems.push({
      id: LINE1, tenant_id: TENANT, grn_id: GRN1, product_id: P1,
      product_name: "Audit Item", qty: 100, cost_paisa: 30000,
      batch_no: "BN-1", expiry_date: "2027-06-01", mfg_date: "2026-12-01",
      discount_percent: null, discount_paisa: 0, purchase_tax_percent: null,
      purchase_tax_paisa: 0, landed_cost_paisa: 0, comment: null,
      created_at: this.stamp(), updated_at: this.stamp(),
    });
    return row;
  }

  async query(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    const p = params as never[];

    if (s.includes("INSERT INTO audit_log")) return this.q([]);
    if (s.includes("FROM retail_closed_months")) return this.q([]);
    if (s.includes("FROM accounting_periods")) return this.q([]);
    if (s.includes("SELECT business_type FROM tenants WHERE id = $1")) {
      return this.q([{ business_type: "retail" }]);
    }
    if (s.includes("INSERT INTO accounts")) {
      if (!this.accounts.has(p[1] as string)) {
        this.accounts.set(p[1] as string, this.nextId("acct"));
      }
      return this.q([]);
    }
    if (s.includes("INSERT INTO expense_categories")) return this.q([]);
    if (s.includes("SELECT id FROM accounts WHERE code = $1")) {
      const id = this.accounts.get(p[0] as string);
      return this.q(id ? [{ id }] : []);
    }
    if (s.includes("INSERT INTO journal_entries")) {
      return this.q([{ id: this.nextId("je") }]);
    }
    if (s.includes("INSERT INTO journal_lines")) {
      this.journalLines.push({
        tenant_id: p[0], entry_id: p[1], account_id: p[2],
        debit_paisa: p[3], credit_paisa: p[4],
      });
      return this.q([]);
    }
    if (s.includes("FROM journal_entries e")) {
      return this.q([{
        id: p[0], tenant_id: TENANT, branch_id: B2,
        entry_date: "2026-12-15", trading_day: null, source: "manual",
        source_ref: GRN1, memo: "Purchase", posted_by: OWNER,
        reverses_entry_id: null, created_at: this.stamp(),
        branch_name: "Branch 2", posted_by_name: "Owner", is_reversed: false,
      }]);
    }
    if (s.includes("FROM journal_lines l")) return this.q([]);
    if (s === "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1") {
      return this.q([{ id: B1 }]);
    }
    // fetchMainBranchId (Mix4 A draft-edit lock also reads it).
    if (s.includes("FROM branches WHERE tenant_id = $1 AND is_active = true")) {
      return this.q([{ id: B1 }]);
    }
    if (s.includes("SELECT u.branch_id, lower(r.name) AS role_name")) {
      return this.q([{ branch_id: null, role_name: "owner" }]);
    }
    // Default receiving location: branch main store.
    if (s.includes("FROM stock_locations") && s.includes("branch_id = $1 AND is_active = true")) {
      const rows = this.locations
        .filter((l) => l.branch_id === p[0] && l.is_active === true)
        .sort((a, b) => {
          const score = (l: Row) =>
            (l.kind === "store" ? 2 : 0) +
            (String(l.name).startsWith("Main Store") ? 1 : 0);
          return score(b) - score(a);
        });
      return this.q(rows.slice(0, 1).map((l) => ({ id: l.id })));
    }
    if (s.includes("SELECT branch_id, is_active FROM stock_locations WHERE id = $1")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ branch_id: loc.branch_id, is_active: loc.is_active }] : []);
    }
    if (s.includes("SELECT branch_id FROM stock_locations WHERE id = $1 AND tenant_id = $2")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ branch_id: loc.branch_id }] : []);
    }
    if (s.includes("FROM retail_grns WHERE id = $1")) {
      const g = this.grns.find((x) => x.id === p[0]);
      return this.q(g ? [{ ...g }] : []);
    }
    // Draft-edit line load (with product tax facts).
    if (s.includes("FROM retail_grn_items i") && s.includes("LEFT JOIN products p")) {
      return this.q(
        this.grnItems
          .filter((i) => i.grn_id === p[0])
          .map((i) => {
            const prod = this.products.find((x) => x.id === i.product_id);
            return {
              ...i,
              retail_price_paisa: prod?.retail_price_paisa ?? 0,
              product_purchase_tax_percent: prod?.purchase_tax_percent ?? null,
              purchase_tax_basis: prod?.purchase_tax_basis ?? null,
            };
          }),
      );
    }
    if (s.includes("FROM retail_grn_items WHERE grn_id = $1")) {
      return this.q(
        this.grnItems.filter((i) => i.grn_id === p[0]).map((i) => ({ ...i })),
      );
    }
    if (s.includes("FROM products WHERE id = $1")) {
      const prod = this.products.find((x) => x.id === p[0]);
      return this.q(prod ? [{ id: prod.id }] : []);
    }
    if (s.includes("UPDATE retail_grn_items") && s.includes("qty = $1")) {
      const item = this.grnItems.find((x) => x.id === p[8]);
      if (item) {
        item.qty = p[0]; item.cost_paisa = p[1];
        item.discount_percent = p[2]; item.discount_paisa = p[3];
        item.purchase_tax_percent = p[4]; item.purchase_tax_paisa = p[5];
        item.landed_cost_paisa = p[6]; item.comment = p[7];
      }
      return this.q(item ? [{ id: item.id }] : []);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'received'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) { g.status = "received"; g.received_by = p[0]; g.received_at = this.stamp(); }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'posted'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) {
        g.status = "posted"; g.posted_by = p[0]; g.posted_at = this.stamp();
        if (!g.branch_id) g.branch_id = p[2];
      }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns SET journal_entry_id")) {
      const g = this.grns.find((x) => x.id === p[0]);
      if (g) g.journal_entry_id = p[1];
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("total_cost_paisa = $14")) {
      const g = this.grns.find((x) => x.id === p[17]);
      if (g) {
        g.invoice_no = p[0]; g.invoice_amount_paisa = p[1];
        g.bill_no = p[2]; g.bill_date = p[3]; g.due_date = p[4];
        g.payment_mode = p[5]; g.comments = p[6];
        g.loading_expense_paisa = p[7]; g.freight_expense_paisa = p[8];
        g.other_expense_paisa = p[9]; g.advance_tax_percent = p[10];
        g.advance_tax_paisa = p[11]; g.adj_amount_paisa = p[12];
        g.total_cost_paisa = p[13]; g.discount_total_paisa = p[14];
        g.purchase_tax_total_paisa = p[15]; g.grand_total_paisa = p[16];
      }
      return this.q([]);
    }
    if (s.includes("FROM stock_batches") && s.includes("batch_no = $2")) {
      const found = this.batches.find(
        (b) =>
          b.product_id === p[0] && b.batch_no === p[1] &&
          (b.expiry_date ?? null) === (p[2] ?? null) &&
          (b.mfg_date ?? null) === (p[3] ?? null) &&
          b.location_id === p[4],
      );
      return this.q(found ? [{ id: found.id, qty_on_hand: found.qty_on_hand, cost_paisa: found.cost_paisa }] : []);
    }
    if (s.includes("INSERT INTO stock_batches")) {
      this.batches.push({
        id: this.nextId("batch"), tenant_id: p[0], product_id: p[1],
        batch_no: p[2], expiry_date: p[3], mfg_date: p[4],
        qty_on_hand: p[5], cost_paisa: p[6], location_id: p[7],
      });
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = qty_on_hand + $1")) {
      const b = this.batches.find((x) => x.id === p[2]);
      if (b) { b.qty_on_hand = num(b.qty_on_hand) + num(p[0]); b.cost_paisa = p[1]; }
      return this.q([]);
    }
    // Supplier ledger reads.
    if (s.includes("FROM suppliers") && s.includes("WHERE is_active = true")) {
      return this.q(this.suppliers.map((x) => ({ ...x })));
    }
    if (s.includes("FROM supplier_transactions")) return this.q([]);
    if (s.includes("FROM retail_grns") && s.includes("status = 'posted'")) {
      return this.q(
        this.grns.filter((g) => g.status === "posted").map((g) => ({
          supplier_id: g.supplier_id, supplier_name: g.supplier_name,
          total_cost_paisa: g.total_cost_paisa, branch_id: g.branch_id,
          at: g.posted_at ?? g.created_at, grn_no: g.grn_no, id: g.id,
        })),
      );
    }
    if (s.includes("FROM retail_purchase_returns")) return this.q([]);
    // A-02 full report: honour the SQL's own active filter if present,
    // so this test fails on the old query and passes on the fix.
    if (s.includes("FROM products p") && s.includes("LEFT JOIN stock_batches b")) {
      const activeOnly = s.includes("p.is_active = true");
      const rows = this.products
        .filter((prod) => !activeOnly || prod.is_active === true)
        .map((prod) => {
          const batches = this.batches.filter((b) => b.product_id === prod.id);
          return {
            product_id: prod.id, sku: prod.sku, name: prod.name,
            is_active: prod.is_active, category: prod.category,
            unit: prod.base_unit,
            qty_on_hand: batches.reduce((sum, b) => sum + num(b.qty_on_hand), 0),
            cost_value_paisa: batches.reduce(
              (sum, b) => sum + Math.round(num(b.qty_on_hand) * num(b.cost_paisa)), 0,
            ),
            retail_price_paisa: prod.retail_price_paisa,
          };
        })
        .filter((r) => r.qty_on_hand > 0);
      return this.q(rows);
    }
    // Transfers list.
    if (s.includes("FROM stock_transfers t") && s.includes("item_count")) {
      const branchId = (p[0] as string | null) ?? null;
      const mainActive = [...this.branches]
        .sort((a, b) =>
          Number(b.is_active === true) - Number(a.is_active === true) ||
          String(a.created_at).localeCompare(String(b.created_at)),
        )[0]?.id;
      const branchOf = (locId: string | null) =>
        locId === null
          ? mainActive
          : (this.locations.find((l) => l.id === locId)?.branch_id ?? mainActive);
      const list = this.transfers.filter(
        (t) =>
          branchId === null ||
          branchOf(t.from_location_id as string | null) === branchId ||
          branchOf(t.to_location_id as string | null) === branchId,
      );
      return this.q(list.map((t) => ({
        ...t,
        from_location_name: "Main Store", to_location_name: "Main Store — Branch 2",
        from_branch_id: branchOf(t.from_location_id as string | null),
        to_branch_id: branchOf(t.to_location_id as string | null),
        item_count: this.transferItems.filter((i) => i.transfer_id === t.id).length,
        total_qty: this.transferItems
          .filter((i) => i.transfer_id === t.id)
          .reduce((sum, i) => sum + num(i.qty), 0),
      })));
    }
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 140)}`);
  }
}

async function payable(db: FakeDb): Promise<number> {
  const rows = await fetchSupplierLedger(db.asClient(), null);
  return rows.find((r) => r.id === SUP1)!.summary.remainingBalancePaisa;
}

test("(1) Receive alone adds stock + payable, default Branch 2 main store", async () => {
  const db = new FakeDb();
  db.seedGrn("draft", B2);
  // Draft stays draft: no stock, no payable before Receive.
  assert.equal(db.batches.length, 0);
  assert.equal(await payable(db), 0);

  const out = await receiveAndPostGrn(db.asClient(), session(), GRN1);
  assert.ok(!("error" in out), JSON.stringify(out));
  if ("error" in out) return;
  assert.equal(out.grn!.status, "posted");
  assert.equal(db.batches.length, 1);
  assert.equal(db.batches[0].qty_on_hand, 100);
  assert.equal(db.batches[0].cost_paisa, 30000);
  assert.equal(db.batches[0].location_id, LOC_B2);
  assert.equal(await payable(db), 3000000);
  const debit = db.journalLines.reduce((sum, l) => sum + num(l.debit_paisa), 0);
  const credit = db.journalLines.reduce((sum, l) => sum + num(l.credit_paisa), 0);
  assert.equal(debit, 3000000);
  assert.equal(credit, 3000000);

  // Second Receive refuses and changes nothing (no double stock).
  const again = await receiveAndPostGrn(db.asClient(), session(), GRN1);
  assert.ok("error" in again);
  assert.equal(db.batches[0].qty_on_hand, 100);
  assert.equal(await payable(db), 3000000);
});

test("(1) Receive location is editable; legacy received finishes the same way", async () => {
  const db = new FakeDb();
  db.seedGrn("received", B2);
  const out = await receiveAndPostGrn(db.asClient(), session(), GRN1, {
    locationId: LOC_B2_GODOWN,
  });
  assert.ok(!("error" in out), JSON.stringify(out));
  assert.equal(db.batches[0].location_id, LOC_B2_GODOWN);
  assert.equal(db.batches[0].qty_on_hand, 100);
  assert.equal(await payable(db), 3000000);
});

test("(4) draft qty PATCH applies with exact totals", async () => {
  const db = new FakeDb();
  const grn = db.seedGrn("draft", B1);
  // Two-line draft: line1 qty10 @30000 disc10% tax5%, line2 qty5
  // @10000; landed 15000, advance tax 2%.
  Object.assign(grn, {
    total_cost_paisa: 350000, discount_total_paisa: 30000,
    purchase_tax_total_paisa: 15000, loading_expense_paisa: 15000,
    advance_tax_percent: 2, advance_tax_paisa: 6400,
    grand_total_paisa: 356400,
  });
  Object.assign(db.grnItems[0], {
    qty: 10, discount_percent: 10, discount_paisa: 30000,
    purchase_tax_percent: 5, purchase_tax_paisa: 15000,
    landed_cost_paisa: 12857,
  });
  db.grnItems.push({
    id: LINE2, tenant_id: TENANT, grn_id: GRN1, product_id: P2,
    product_name: "Second Item", qty: 5, cost_paisa: 10000,
    batch_no: "BN-2", expiry_date: null, mfg_date: null,
    discount_percent: null, discount_paisa: 0, purchase_tax_percent: null,
    purchase_tax_paisa: 0, landed_cost_paisa: 2143, comment: null,
    created_at: db.stamp(), updated_at: db.stamp(),
  });

  const parsed = parseGrnDraftPatchBody({ items: [{ id: LINE1, qty: 13 }] });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  const out = await updateGrnDraft(db.asClient(), session(), GRN1, parsed.patch);
  assert.ok(!("error" in out), JSON.stringify(out));
  // Line 1: gross 390000, discount 39000, tax 19500, landed 13295.
  assert.equal(db.grnItems[0].qty, 13);
  assert.equal(db.grnItems[0].discount_paisa, 39000);
  assert.equal(db.grnItems[0].purchase_tax_paisa, 19500);
  assert.equal(db.grnItems[0].landed_cost_paisa, 13295);
  assert.equal(db.grnItems[1].landed_cost_paisa, 1705);
  // Header: goods 440000, discount 39000, tax 19500, advance
  // 2% of 401000 = 8020, grand 443520.
  assert.equal(grn.total_cost_paisa, 440000);
  assert.equal(grn.discount_total_paisa, 39000);
  assert.equal(grn.purchase_tax_total_paisa, 19500);
  assert.equal(grn.advance_tax_paisa, 8020);
  assert.equal(grn.grand_total_paisa, 443520);
  assert.equal(grn.status, "draft");
});

test("(4) draft PATCH parser refuses silent-ignore shapes", () => {
  assert.ok("error" in parseGrnDraftPatchBody({ items: [{ id: LINE1, qty: 0 }] }));
  assert.ok("error" in parseGrnDraftPatchBody({ items: [{ id: LINE1, bogus: 1 }] }));
  assert.ok("error" in parseGrnDraftPatchBody({ items: [] }));
  const ok = parseGrnDraftPatchBody({ items: [{ id: LINE1, qty: "13", costPaisa: 31000 }] });
  assert.ok(!("error" in ok));
  if (!("error" in ok)) {
    assert.deepEqual(ok.patch.items, [{ id: LINE1, qty: 13, cost_paisa: 31000 }]);
  }
});

test("(2) A-02 includes inactive stock; audit -13 ties exactly", async () => {
  const db = new FakeDb();
  db.products[0].is_active = false; // deleted product, stock remains
  db.batches.push(
    { id: "b1", product_id: P1, qty_on_hand: 100, cost_paisa: 30000, location_id: LOC_B1 },
    { id: "b2", product_id: P2, qty_on_hand: 10, cost_paisa: 10000, location_id: LOC_B1 },
  );
  const before = await fetchInventoryWorth(db.asClient());
  assert.equal(before.total_cost_paisa, 3100000);
  const inactiveLine = before.lines.find((l) => l.product_id === P1)!;
  assert.equal(inactiveLine.is_active, false);
  assert.equal(inactiveLine.qty_on_hand, 100);
  assert.equal(inactiveLine.cost_value_paisa, 3000000);

  db.batches[0].qty_on_hand = 87; // audit adjustment -13 @ Rs300
  const after = await fetchInventoryWorth(db.asClient());
  assert.equal(after.total_cost_paisa, 2710000);
  assert.equal(after.total_cost_paisa - before.total_cost_paisa, -390000);
});

test("(3) transfers list resolves NULL location to active main branch", async () => {
  const db = new FakeDb();
  db.branches.unshift({
    id: "00000000-0000-4000-8000-000000000001",
    name: "Old Main", is_active: false, created_at: "2025-01-01",
  });
  db.transfers.push({
    id: "trf1", transfer_no: "TRF-1", from_location_id: null,
    to_location_id: LOC_B2, status: "received",
    created_at: db.stamp(), dispatched_at: null, received_at: null,
  });
  db.transferItems.push({ id: "ti1", transfer_id: "trf1", qty: 15 });
  const all = await fetchTransferList(db.asClient());
  assert.equal(all.length, 1);
  assert.equal(all[0].from_branch_id, B1);
  assert.equal(all[0].to_branch_id, B2);
  assert.equal((await fetchTransferList(db.asClient(), { branchId: B1 })).length, 1);
  assert.equal((await fetchTransferList(db.asClient(), { branchId: B2 })).length, 1);
});

test("(3)(5) source pins: transfers page load split, search excludes inactive", () => {
  const transfersApp = read("../app/retail/transfers/TransfersApp.tsx");
  assert.ok(transfersApp.includes("Promise.allSettled"), "legs settle independently");
  assert.ok(
    !transfersApp.includes('apiGet<{ stock: StockRow[] }>("/api/retail/stock")'),
    "page load must not wait on the full stock catalog",
  );
  assert.ok(transfersApp.includes('filter: "in_stock"'), "wizard searches stock server-side");
  const transferStore = read("./retail-transfer-store.ts");
  assert.ok(transferStore.includes("tenant_id = t.tenant_id ORDER BY is_active DESC"));
  const productsRoute = read("../app/api/retail/products/route.ts");
  assert.ok(productsRoute.includes("include_inactive"));
  assert.ok(
    productsRoute.includes('(!includeInactive && (query !== "" || codesParam !== null))'),
    "products search excludes inactive by default",
  );
  const saleStore = read("./retail-sale-store.ts");
  assert.ok(
    saleStore.includes("WHERE is_active = true AND is_sellable = true"),
    "counter catalog is active-only",
  );
  const receiveRoute = read("../app/api/retail/grns/[id]/receive/route.ts");
  assert.ok(receiveRoute.includes("receiveAndPostGrn"), "Receive is one flow");
});
