// Candela final (180) — Goods Receipts Posting tests.
//
// The two-step GRN flow, proved through the REAL store functions
// (receiveGrn / postGrn / fetchGrnLastCosts in
// lib/retail-stock-store.ts, fetchSupplierLedger in
// lib/retail-supplier-ledger-store.ts) against a fake in-memory
// PoolClient in the D3 style: the fake answers the exact SQL the
// stores issue and mutates its tables like Postgres would, so the
// assertions below are on the fake's tables, not on a simulation.
//
// The rule under test: receive RECORDS the delivery only — no
// stock lands, no payable moves. Posting is what adds the stock
// (weighted-average batch merge) and moves the payable, and it
// refuses a draft and refuses a second post, so stock can never
// be doubled by a retry.
//
// Run: npm test (apps/app/package.json) — this file imports store
// modules, which need test-loader.mjs (see its header); the plain
// `node --test 'lib/*.test.ts'` command does not load the loader.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchGrnLastCosts,
  postGrn,
  receiveGrn,
} from "./retail-stock-store.ts";
import { fetchSupplierLedger } from "./retail-supplier-ledger-store.ts";
import type { SessionClaims } from "./api.ts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAIN = "11111111-1111-4111-8111-111111111111";
const BRANCH2 = "22222222-2222-4222-8222-222222222222";
const LOC_MAIN = "33333333-3333-4333-8333-333333333333";
const LOC_B = "55555555-5555-4555-8555-555555555555";
const P1 = "66666666-6666-4666-8666-666666666666";
const SUP1 = "13131313-1313-4131-8131-313131313131";
const HO_USER = "14141414-1414-4141-8141-414141414141";
const SUP_A = "15151515-1515-4151-8151-515151515151"; // supervisor, Main Branch
const SUP_B = "16161616-1616-4161-8161-616161616161"; // supervisor, Branch 2

type Row = Record<string, unknown>;

function session(userId: string, role = "cashier"): SessionClaims {
  return { userId, tenantId: TENANT, pinVerified: true, role };
}

const num = (v: unknown): number =>
  typeof v === "string" ? Number(v) : (v as number);

class FakeDb {
  businessType = "retail";
  seq = 0;
  branches: Row[] = [
    { id: MAIN, name: "Main Branch", created_at: "2026-01-01T00:00:00Z" },
    { id: BRANCH2, name: "Branch 2", created_at: "2026-01-02T00:00:00Z" },
  ];
  users: Row[] = [
    // Branch staff are cashiers: owner/supervisor are head-office
    // (Dec 8, 2026 — never branch-bound, even with a branch_id on
    // the row), so the branch-bound fixtures must not be
    // supervisors.
    { id: HO_USER, branch_id: null, role_name: "owner" },
    { id: SUP_A, branch_id: MAIN, role_name: "cashier" },
    { id: SUP_B, branch_id: BRANCH2, role_name: "cashier" },
  ];
  locations: Row[] = [
    { id: LOC_MAIN, branch_id: MAIN, is_active: true },
    { id: LOC_B, branch_id: BRANCH2, is_active: true },
  ];
  products: Row[] = [{ id: P1, name: "Sugar 1kg", cost_paisa: 10000 }];
  batches: Row[] = [];
  grns: Row[] = [];
  grnItems: Row[] = [];
  suppliers: Row[] = [
    { id: SUP1, name: "Ali Traders", phone: "", address: "", contact_name: "", is_active: true },
  ];
  supplierTx: Row[] = [];
  returns: Row[] = [];
  auditLog: Row[] = [];
  journalAccounts = new Map<string, string>();

  stamp(): string {
    this.seq += 1;
    return new Date(Date.UTC(2026, 10, 9, 0, 0, this.seq)).toISOString();
  }

  nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  asClient(): PoolClient {
    return { query: (sql: string, params?: unknown[]) => this.query(sql, params ?? []) } as unknown as PoolClient;
  }

  private q(rows: Row[]) {
    return { rows, rowCount: rows.length };
  }

  seedGrn(id: string, totalCostPaisa: number, branchId: string | null = null): Row {
    const row: Row = {
      id,
      tenant_id: TENANT,
      branch_id: branchId,
      supplier_id: SUP1,
      supplier_name: "Ali Traders",
      grn_no: `GRN-${this.grns.length + 1}`,
      status: "draft",
      total_cost_paisa: totalCostPaisa,
      created_by: HO_USER,
      received_by: null,
      received_at: null,
      posted_by: null,
      posted_at: null,
      created_at: this.stamp(),
      updated_at: this.stamp(),
    };
    this.grns.push(row);
    return row;
  }

  seedItem(grnId: string, qty: number, costPaisa: number, batchNo = "BN-1"): Row {
    const row: Row = {
      id: this.nextId("grni"),
      tenant_id: TENANT,
      grn_id: grnId,
      product_id: P1,
      qty,
      cost_paisa: costPaisa,
      batch_no: batchNo,
      expiry_date: "2027-06-01",
      // (234, owner Dec 12 sticker MFG) The seeded line carries an
      // MFG, like a real GRN line parsed by parseGrnBody.
      mfg_date: "2026-11-01",
      discount_paisa: 0,
      landed_cost_paisa: 0,
      created_at: this.stamp(),
      updated_at: this.stamp(),
    };
    this.grnItems.push(row);
    return row;
  }

  seedBatch(qty: number, costPaisa: number, locationId: string | null = null): Row {
    const row: Row = {
      id: this.nextId("batch"),
      tenant_id: TENANT,
      product_id: P1,
      batch_no: "BN-1",
      expiry_date: "2027-06-01",
      mfg_date: "2026-11-01",
      qty_on_hand: qty,
      cost_paisa: costPaisa,
      location_id: locationId,
      created_at: this.stamp(),
      updated_at: this.stamp(),
    };
    this.batches.push(row);
    return row;
  }

  async query(sql: string, params: unknown[] = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    const p = params as never[];


    // -- money journal (228): chart + entry + lines ---------------
    if (s.includes("FROM accounting_periods")) return this.q([]);
    if (s.includes("INSERT INTO accounts")) {
      const code = p[1] as string;
      if (!this.journalAccounts.has(code)) {
        this.journalAccounts.set(code, this.nextId("acct"));
      }
      return this.q([]);
    }
    if (s.includes("INSERT INTO expense_categories")) return this.q([]);
    if (s.includes("SELECT id FROM accounts WHERE code = $1")) {
      const id = this.journalAccounts.get(p[0] as string);
      return this.q(id ? [{ id }] : []);
    }
    if (s.includes("INSERT INTO journal_entries")) {
      return this.q([{ id: this.nextId("je") }]);
    }
    if (s.includes("INSERT INTO journal_lines")) return this.q([]);
    if (s.includes("FROM journal_entries e")) {
      return this.q([{
        id: p[0], tenant_id: TENANT, branch_id: null,
        entry_date: "2026-12-15", trading_day: null, source: "manual",
        source_ref: null, memo: "", posted_by: null,
        reverses_entry_id: null, created_at: this.stamp(),
        branch_name: null, posted_by_name: null, is_reversed: false,
      }]);
    }
    if (s.includes("FROM journal_lines l")) return this.q([]);
    if (s.includes("SET journal_entry_id")) return this.q([]);
    if (s.includes("INSERT INTO audit_log")) {
      this.auditLog.push({ action: p[2], entity_id: p[4] });
      return this.q([]);
    }
    // Month closing (183): no closed months in this fake.
    if (s.includes("FROM retail_closed_months")) {
      return this.q([]);
    }
    if (s.includes("SELECT business_type FROM tenants WHERE id = $1")) {
      return this.q([{ business_type: this.businessType }]);
    }
    if (s === "SELECT id FROM branches WHERE tenant_id = $1 ORDER BY created_at, name LIMIT 1") {
      return this.q([{ id: MAIN }]);
    }
    // fetchMainBranchId (branch-stock).
    if (s.includes("FROM branches WHERE tenant_id = $1 AND is_active = true")) {
      return this.q([{ id: MAIN }]);
    }
    if (s.includes("SELECT branch_id FROM users WHERE id = $1")) {
      const u = this.users.find((x) => x.id === p[0]);
      return this.q(u ? [{ branch_id: u.branch_id }] : []);
    }
    // (Dec 8, 2026 — Branch Switcher) The stores read the actor's
    // branch AND role in one query: owner/supervisor are head-office
    // (never branch-bound), everyone else keeps their user-row
    // branch (see effectiveActorBranchId). The fixture carries the
    // role on the user row as role_name.
    if (s.includes("SELECT u.branch_id, lower(r.name) AS role_name")) {
      const u = this.users.find((x) => x.id === p[0]);
      return this.q(
        u ? [{ branch_id: u.branch_id, role_name: (u.role_name as string | null) ?? null }] : [],
      );
    }
    if (s.includes("SELECT branch_id, is_active FROM stock_locations WHERE id = $1")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ branch_id: loc.branch_id, is_active: loc.is_active }] : []);
    }
    if (s.includes("SELECT branch_id FROM stock_locations WHERE id = $1 AND tenant_id = $2")) {
      const loc = this.locations.find((l) => l.id === p[0]);
      return this.q(loc ? [{ branch_id: loc.branch_id }] : []);
    }
    if (s.includes("FROM products WHERE id = $1")) {
      const prod = this.products.find((x) => x.id === p[0]);
      return this.q(prod ? [{ id: prod.id }] : []);
    }
    if (s.includes("FROM retail_grns WHERE id = $1 FOR UPDATE")) {
      const g = this.grns.find((x) => x.id === p[0]);
      return this.q(g ? [{ ...g }] : []);
    }
    if (s.includes("FROM retail_grns WHERE id = $1")) {
      const g = this.grns.find((x) => x.id === p[0]);
      return this.q(g ? [{ ...g }] : []);
    }
    if (s.includes("FROM retail_grn_items WHERE grn_id = $1")) {
      return this.q(
        this.grnItems
          .filter((i) => i.grn_id === p[0])
          .sort((a, b) => ((a.created_at as string) < (b.created_at as string) ? -1 : 1))
          .map((i) => ({ ...i })),
      );
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'received'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) { g.status = "received"; g.received_by = p[0]; g.received_at = this.stamp(); }
      return this.q([]);
    }
    if (s.includes("UPDATE retail_grns") && s.includes("status = 'posted'")) {
      const g = this.grns.find((x) => x.id === p[1]);
      if (g) { g.status = "posted"; g.posted_by = p[0]; g.posted_at = this.stamp(); }
      return this.q([]);
    }
    // GRN merge lookup: same product + batch_no + expiry + MFG (+ location).
    // (234, owner Dec 12 MFG) The merge now matches the MFG too —
    // param $4 is the MFG, so the location moved to $5.
    if (
      s.includes("FROM stock_batches") &&
      s.includes("batch_no = $2") &&
      s.includes("expiry_date IS NOT DISTINCT FROM $3::date") &&
      s.includes("mfg_date IS NOT DISTINCT FROM $4::date")
    ) {
      const exactLocation = s.includes("AND location_id = $5");
      const nullLocation = s.includes("AND location_id IS NULL");
      const found = this.batches.find(
        (b) =>
          b.product_id === p[0] &&
          b.batch_no === p[1] &&
          (b.expiry_date ?? null) === (p[2] ?? null) &&
          (b.mfg_date ?? null) === (p[3] ?? null) &&
          (!exactLocation || b.location_id === p[4]) &&
          (!nullLocation || (b.location_id ?? null) === null),
      );
      return this.q(
        found ? [{ id: found.id, qty_on_hand: found.qty_on_hand, cost_paisa: found.cost_paisa }] : [],
      );
    }
    if (s.includes("INSERT INTO stock_batches")) {
      const row: Row = {
        id: this.nextId("batch"),
        tenant_id: p[0],
        product_id: p[1],
        batch_no: p[2],
        expiry_date: p[3],
        mfg_date: p[4],
        qty_on_hand: p[5],
        cost_paisa: p[6],
        location_id: p[7],
        created_at: this.stamp(),
        updated_at: this.stamp(),
      };
      this.batches.push(row);
      return this.q([]);
    }
    if (s.includes("UPDATE stock_batches") && s.includes("qty_on_hand = qty_on_hand + $1, cost_paisa = $2")) {
      const b = this.batches.find((x) => x.id === p[2]);
      if (b) {
        b.qty_on_hand = Math.round((num(b.qty_on_hand) + num(p[0])) * 1000) / 1000;
        b.cost_paisa = p[1];
      }
      return this.q([]);
    }
    // Last posted cost (fetchGrnLastCosts).
    if (s.includes("FROM retail_grn_items i") && s.includes("JOIN retail_grns g")) {
      const ids = new Set(p[0] as string[]);
      const posted = this.grns.filter((g) => g.status === "posted");
      const out: Row[] = [];
      for (const pid of ids) {
        const lines = this.grnItems
          .filter((i) => i.product_id === pid && posted.some((g) => g.id === i.grn_id))
          .map((i) => ({ item: i, grn: posted.find((g) => g.id === i.grn_id)! }))
          .sort((a, b) =>
            ((a.grn.posted_at as string) < (b.grn.posted_at as string) ? 1 : -1),
          );
        if (lines.length > 0) {
          out.push({
            product_id: pid,
            cost_paisa: lines[0].item.cost_paisa,
            grn_no: lines[0].grn.grn_no,
            received_at: lines[0].grn.posted_at,
          });
        }
      }
      return this.q(out);
    }
    // Supplier ledger reads.
    if (s.includes("FROM suppliers") && s.includes("WHERE is_active = true")) {
      return this.q(this.suppliers.filter((x) => x.is_active === true).map((x) => ({ ...x })));
    }
    if (s.includes("FROM supplier_transactions")) {
      return this.q(this.supplierTx.map((t) => ({ ...t, ref: `TX-${(t.id as string).slice(0, 8)}` })));
    }
    if (s.includes("FROM retail_grns") && s.includes("status = 'posted'")) {
      return this.q(
        this.grns
          .filter((g) => g.status === "posted")
          .map((g) => ({
            supplier_id: g.supplier_id,
            supplier_name: g.supplier_name,
            total_cost_paisa: g.total_cost_paisa,
            branch_id: g.branch_id,
            at: (g.posted_at as string | null) ?? (g.created_at as string),
            grn_no: g.grn_no,
            id: g.id,
          })),
      );
    }
    if (s.includes("FROM retail_purchase_returns") && s.includes("status = 'sent'")) {
      return this.q(
        this.returns.filter((r) => r.status === "sent").map((r) => ({
          supplier_id: r.supplier_id,
          supplier_name: r.supplier_name,
          total_claim_paisa: r.total_claim_paisa,
          at: (r.sent_at as string | null) ?? (r.created_at as string),
          return_no: r.return_no,
          id: r.id,
        })),
      );
    }
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 120)}`);
  }
}

function payable(rows: { id: string; summary: { remainingBalancePaisa: number } }[]): number {
  const row = rows.find((r) => r.id === SUP1);
  assert.ok(row, "supplier row present");
  return row!.summary.remainingBalancePaisa;
}

test("receive records the GRN only: no stock lands and no payable moves", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  const grn = db.seedGrn("grn-1", 50000);
  db.seedItem(grn.id as string, 5, 10000);

  const out = await receiveGrn(client, session(HO_USER, "owner"), grn.id as string);
  assert.ok(!("error" in out), JSON.stringify(out));
  if ("error" in out) return;
  assert.equal(out.grn!.status, "received");

  // No batch was created.
  assert.equal(db.batches.length, 0);
  // The supplier ledger sees no purchase yet.
  const ledger = await fetchSupplierLedger(client, null);
  assert.equal(payable(ledger), 0);
  // And the "last posted cost" is still empty — a received GRN
  // has no cost on the shelf yet.
  assert.deepEqual(await fetchGrnLastCosts(client, [P1]), []);
});

test("post adds stock (weighted-average merge) and moves the payable", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  // 5 units already on hand @ Rs 100, at the Main Store. Retail is
  // branch-scoped since Dec 8, 2026, so the post takes the
  // receiving location and merges within it.
  db.seedBatch(5, 10000, LOC_MAIN);
  const grn = db.seedGrn("grn-1", 100000);
  db.seedItem(grn.id as string, 5, 20000);

  const received = await receiveGrn(client, session(HO_USER, "owner"), grn.id as string);
  assert.ok(!("error" in received));
  assert.equal(db.batches.length, 1);
  assert.equal(num(db.batches[0].qty_on_hand), 5);

  const posted = await postGrn(client, session(HO_USER, "owner"), grn.id as string, { locationId: LOC_MAIN });
  assert.ok(!("error" in posted), JSON.stringify(posted));
  if ("error" in posted) return;
  assert.equal(posted.grn!.status, "posted");
  // Weighted average: 5 @ 10000 + 5 @ 20000 → 10 @ 15000.
  assert.equal(db.batches.length, 1);
  assert.equal(num(db.batches[0].qty_on_hand), 10);
  assert.equal(num(db.batches[0].cost_paisa), 15000);
  // The payable now includes the GRN.
  const ledger = await fetchSupplierLedger(client, null);
  assert.equal(payable(ledger), 100000);
  // And the last posted cost is the posted GRN's cost.
  const last = await fetchGrnLastCosts(client, [P1]);
  assert.equal(last.length, 1);
  assert.equal(last[0].cost_paisa, 20000);
  assert.equal(last[0].grn_no, "GRN-1");
});

test("double-post refuses and changes nothing; a second receive refuses too", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  const grn = db.seedGrn("grn-1", 50000);
  db.seedItem(grn.id as string, 5, 10000);

  const received = await receiveGrn(client, session(HO_USER, "owner"), grn.id as string);
  assert.ok(!("error" in received));
  const again = await receiveGrn(client, session(HO_USER, "owner"), grn.id as string);
  assert.ok("error" in again);
  if (!("error" in again)) return;
  assert.match(again.error, /cannot be received again/);

  const posted = await postGrn(client, session(HO_USER, "owner"), grn.id as string, { locationId: LOC_MAIN });
  assert.ok(!("error" in posted));
  const qtyAfterFirstPost = num(db.batches[0].qty_on_hand);
  assert.equal(qtyAfterFirstPost, 5);

  const reposted = await postGrn(client, session(HO_USER, "owner"), grn.id as string);
  assert.ok("error" in reposted);
  if (!("error" in reposted)) return;
  assert.match(reposted.error, /already been posted/);
  // Stock and payable are exactly as after the first post.
  assert.equal(num(db.batches[0].qty_on_hand), 5);
  assert.equal(db.batches.length, 1);
  const ledger = await fetchSupplierLedger(client, null);
  assert.equal(payable(ledger), 50000);
});

test("post refuses a draft", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  const grn = db.seedGrn("grn-1", 50000);
  db.seedItem(grn.id as string, 5, 10000);

  const out = await postGrn(client, session(HO_USER, "owner"), grn.id as string);
  assert.ok("error" in out);
  if (!("error" in out)) return;
  assert.match(out.error, /still a draft/);
  assert.equal(db.batches.length, 0);
  const ledger = await fetchSupplierLedger(client, null);
  assert.equal(payable(ledger), 0);
});

test("branch location rule is enforced at post, not at receive (department_store)", async () => {
  const db = new FakeDb();
  db.businessType = "department_store";
  const client = db.asClient();
  const grn = db.seedGrn("grn-1", 40000, MAIN);
  db.seedItem(grn.id as string, 4, 10000);

  // Receive needs no location now — it records only.
  const received = await receiveGrn(client, session(SUP_A), grn.id as string);
  assert.ok(!("error" in received), JSON.stringify(received));
  assert.equal(db.batches.length, 0);

  // Post with no location: refused.
  const noLoc = await postGrn(client, session(SUP_A), grn.id as string);
  assert.ok("error" in noLoc);
  if (!("error" in noLoc)) return;
  assert.match(noLoc.error, /receiving location/);
  // Post into the other branch's location: refused.
  const wrongLoc = await postGrn(client, session(SUP_A), grn.id as string, { locationId: LOC_B });
  assert.ok("error" in wrongLoc);
  assert.equal(db.batches.length, 0);
  // Post into the own branch's location: lands there.
  const posted = await postGrn(client, session(SUP_A), grn.id as string, { locationId: LOC_MAIN });
  assert.ok(!("error" in posted), JSON.stringify(posted));
  if ("error" in posted) return;
  assert.equal(posted.grn!.status, "posted");
  assert.equal(db.batches.length, 1);
  assert.equal(db.batches[0].location_id, LOC_MAIN);
  assert.equal(num(db.batches[0].qty_on_hand), 4);
});

test("post refuses a missing GRN; receive validates its lines", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  const missing = await postGrn(client, session(HO_USER, "owner"), "00000000-0000-4000-8000-000000000000");
  assert.ok("error" in missing);
  if (!("error" in missing)) return;
  assert.match(missing.error, /not found/);

  // A draft with no lines cannot be received.
  const empty = db.seedGrn("grn-empty", 0);
  const out = await receiveGrn(client, session(HO_USER, "owner"), empty.id as string);
  assert.ok("error" in out);
  if (!("error" in out)) return;
  assert.match(out.error, /no lines/);
});
