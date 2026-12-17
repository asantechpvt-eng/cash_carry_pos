// Exact per-branch supplier payables (177, DoE Train B).
// Until 177 a per-branch payable was only "attributable" activity:
// GRNs carry branch_id, but supplier_transactions (opening /
// payment / adjustment) and retail_purchase_returns carried none,
// so the D3 per-branch ledger deliberately excluded the manual
// rows and batch-attributed the returns. These tests drive the
// REAL store functions against a fake PoolClient and pin the
// exact figures — manual rows included, stored-branch returns
// preferred over batch attribution, legacy NULL-branch rows
// consolidated-only with the reconciliation identity
// consolidated = Σ branches + unattributed holding exactly.
//
// Branches: Main + Branch 2. Suppliers: Ali Traders + Bilal
// Super Store. Pinned figures (paisa):
//   Main:  Ali 120000 (GRN 150000 − payment 20000 − return 10000
//          via batch fallback) + Bilal 50000 (NULL-branch GRN
//          belongs to Main) = 170000.
//   Br2:   Ali 55000 (GRN 80000 + opening 5000 − return 30000
//          stored-branch) = 55000.
//   Consolidated: Ali 175000 + Bilal 35000 (GRN 50000 − legacy
//          payment 10000 − legacy return 5000) = 210000.
//   Unattributed = 210000 − 225000 = −15000: the legacy NULL
//          manual rows (−15000) no branch can claim, while the
//          NULL GRN (+50000) was claimed by Main.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchPerBranchSupplierPayables,
  fetchSupplierLedger,
  insertSupplierEntry,
  resolveSupplierEntryBranchId,
} from "./retail-supplier-ledger-store.ts";

const MAIN = "11111111-1111-4111-8111-111111111111";
const BR2 = "22222222-2222-4222-8222-222222222222";
const ALI = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BILAL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type Row = Record<string, unknown>;

class FakeDb {
  branches: Row[] = [
    { id: MAIN, name: "Main Branch", is_active: true },
    { id: BR2, name: "Branch 2", is_active: true },
  ];
  suppliers: Row[] = [
    { id: ALI, name: "Ali Traders", phone: "03001111111", address: "", contact_name: "", email: "", is_active: true },
    { id: BILAL, name: "Bilal Super Store", phone: "03002222222", address: "", contact_name: "", email: "", is_active: true },
  ];
  supplierTx: Row[] = [
    { id: "tx-ali-pay", supplier_id: ALI, kind: "payment", amount_paisa: -20000, branch_id: MAIN, note: "Payment by Cash", created_at: "2026-11-09T10:00:00" },
    { id: "tx-ali-open-br2", supplier_id: ALI, kind: "opening", amount_paisa: 5000, branch_id: BR2, note: "Opening", created_at: "2026-11-08T09:00:00" },
    // Legacy NULL-branch payment: consolidated-only, never guessed.
    { id: "tx-bilal-pay", supplier_id: BILAL, kind: "payment", amount_paisa: -10000, branch_id: null, note: "Payment by Cash", created_at: "2026-11-09T09:00:00" },
  ];
  grns: Row[] = [
    { id: "grn-ali-main", supplier_id: ALI, supplier_name: "Ali Traders", total_cost_paisa: 150000, branch_id: MAIN, received_at: "2026-11-07T09:00:00", posted_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-1", status: "posted" },
    { id: "grn-ali-br2", supplier_id: ALI, supplier_name: "Ali Traders", total_cost_paisa: 80000, branch_id: BR2, received_at: "2026-11-07T09:00:00", posted_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-2", status: "posted" },
    // Legacy NULL-branch GRN: belongs to the Main Branch.
    { id: "grn-bilal-null", supplier_id: BILAL, supplier_name: "Bilal Super Store", total_cost_paisa: 50000, branch_id: null, received_at: "2026-11-07T09:00:00", posted_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-3", status: "posted" },
  ];
  returns: Row[] = [
    { id: "rtv-ali-br2", supplier_id: ALI, supplier_name: "Ali Traders", total_claim_paisa: 30000, branch_id: BR2, sent_at: "2026-11-08T10:00:00", created_at: "2026-11-08T10:00:00", return_no: "RTV-1", status: "sent" },
    // Legacy NULL-branch return: falls back to batch attribution
    // (its line names a Main-branch batch).
    { id: "rtv-ali-null", supplier_id: ALI, supplier_name: "Ali Traders", total_claim_paisa: 10000, branch_id: null, sent_at: "2026-11-08T11:00:00", created_at: "2026-11-08T11:00:00", return_no: "RTV-2", status: "sent" },
    // Legacy NULL-branch return with no named batch: unattributable.
    { id: "rtv-bilal-null", supplier_id: BILAL, supplier_name: "Bilal Super Store", total_claim_paisa: 5000, branch_id: null, sent_at: "2026-11-08T12:00:00", created_at: "2026-11-08T12:00:00", return_no: "RTV-3", status: "sent" },
  ];
  returnLines: Row[] = [
    { return_id: "rtv-ali-null", batch_id: "batch-main-1", batch_branch_id: MAIN },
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
    if (s.includes("INSERT INTO supplier_transactions")) {
      this.supplierTx.push({
        id: `tx-new-${this.supplierTx.length}`,
        supplier_id: p[1],
        kind: p[2],
        amount_paisa: p[3],
        note: p[4],
        created_by: p[5],
        branch_id: p[6],
        created_at: "2026-11-10T09:00:00",
      });
      return this.q([{ id: this.supplierTx[this.supplierTx.length - 1].id }]);
    }
    if (s.includes("FROM retail_purchase_return_lines")) {
      return this.q(this.returnLines.map((r) => ({ ...r })));
    }
    if (s.includes("FROM supplier_transactions")) {
      const scoped = p.length === 1 ? (p[0] as string | null) : null;
      const rows = this.supplierTx.filter(
        (t) => scoped === null || t.branch_id === scoped,
      );
      return this.q(
        rows.map((t) => ({
          ...t,
          ref: `TX-${(t.id as string).slice(0, 8)}`,
        })),
      );
    }
    if (s.includes("FROM retail_grns")) {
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
    if (s.includes("FROM retail_purchase_returns")) {
      return this.q(
        this.returns
          .filter((r) => r.status === "sent")
          .map((r) => ({
            supplier_id: r.supplier_id,
            supplier_name: r.supplier_name,
            total_claim_paisa: r.total_claim_paisa,
            branch_id: r.branch_id,
            at: (r.sent_at as string | null) ?? (r.created_at as string),
            return_no: r.return_no,
            id: r.id,
          })),
      );
    }
    if (s.includes("FROM branches WHERE id = $1 AND is_active = true")) {
      const br = this.branches.find((b) => b.id === p[0] && b.is_active === true);
      return this.q(br ? [{ id: br.id }] : []);
    }
    if (s.includes("FROM branches") && s.includes("WHERE is_active = true")) {
      return this.q(this.branches.map((b) => ({ id: b.id, name: b.name })));
    }
    if (s.includes("FROM branches") && s.includes("LIMIT 1")) {
      return this.q([{ id: MAIN }]);
    }
    if (s.includes("FROM suppliers") && s.includes("WHERE id = $1 AND is_active = true")) {
      const sup = this.suppliers.find((x) => x.id === p[0] && x.is_active === true);
      return this.q(sup ? [{ ...sup }] : []);
    }
    if (s.includes("FROM suppliers") && s.includes("WHERE is_active = true")) {
      return this.q(
        this.suppliers
          .filter((x) => x.is_active === true)
          .sort((a, b) => ((a.name as string) < (b.name as string) ? -1 : 1))
          .map((x) => ({ ...x })),
      );
    }
    if (s.includes("SELECT u.till_counter_no")) {
      // (Mixfix A4) insertSupplierEntry ensures the actor till
      // before insert: owner already owns 99.
      return this.q([{ till_counter_no: 99, role_name: "owner", email: null, full_name: "Owner" }]);
    }
    throw new Error(`FakeDb: unexpected query: ${s.slice(0, 120)}`);
  }
}

function payable(rows: { id: string; summary: { remainingBalancePaisa: number } }[], id: string): number {
  const row = rows.find((r) => r.id === id);
  assert.ok(row, `row ${id} present`);
  return row!.summary.remainingBalancePaisa;
}

test("per-branch ledger counts manual rows: exact Main and Branch 2 payables", async () => {
  const db = new FakeDb();
  const main = await fetchSupplierLedger(db.asClient(), null, { branchId: MAIN });
  assert.equal(payable(main, ALI), 120000);
  assert.equal(payable(main, BILAL), 50000);
  const br2 = await fetchSupplierLedger(db.asClient(), null, { branchId: BR2 });
  assert.equal(payable(br2, ALI), 55000);
  // Bilal has no Branch 2 activity: a zero row, never a guessed figure.
  assert.equal(payable(br2, BILAL), 0);
});

test("legacy NULL-branch manual rows stay consolidated-only", async () => {
  const db = new FakeDb();
  const main = await fetchSupplierLedger(db.asClient(), null, { branchId: MAIN });
  // Bilal's legacy −10000 payment must NOT reduce Main's payable:
  // Main Bilal is the NULL GRN alone (50000), not 40000.
  assert.equal(payable(main, BILAL), 50000);
  const consolidated = await fetchSupplierLedger(db.asClient(), null);
  assert.equal(payable(consolidated, BILAL), 35000);
});

test("stored-branch return wins; legacy return falls back to batch attribution", async () => {
  const db = new FakeDb();
  const br2 = await fetchSupplierLedger(db.asClient(), null, { branchId: BR2 });
  // The stored-branch RTV-1 (30000) is in Branch 2; the
  // NULL-branch RTV-2 (10000) is NOT — it falls back to Main.
  assert.equal(payable(br2, ALI), 55000);
  const main = await fetchSupplierLedger(db.asClient(), null, { branchId: MAIN });
  assert.equal(payable(main, ALI), 120000);
  // The unattributable RTV-3 (5000, no named batch) is in neither
  // branch — only in the consolidated figure.
  const consolidated = await fetchSupplierLedger(db.asClient(), null);
  assert.equal(payable(consolidated, BILAL), 35000);
});

test("per-branch report reconciles: consolidated = Σ branches + unattributed", async () => {
  const db = new FakeDb();
  const report = await fetchPerBranchSupplierPayables(db.asClient());
  const main = report.branches.find((b) => b.branch_id === MAIN);
  const br2 = report.branches.find((b) => b.branch_id === BR2);
  assert.ok(main && br2);
  assert.equal(main!.total_payable_paisa, 170000);
  assert.equal(br2!.total_payable_paisa, 55000);
  assert.equal(report.total_payable_paisa, 225000);
  assert.equal(report.consolidated_total_paisa, 210000);
  assert.equal(report.unattributed_paisa, -15000);
  assert.equal(
    report.total_payable_paisa + report.unattributed_paisa,
    report.consolidated_total_paisa,
  );
});

test("insertSupplierEntry stores the branch, and the payable follows it", async () => {
  const db = new FakeDb();
  const next = await insertSupplierEntry(db.asClient(), {
    tenantId: "tenant-1",
    supplierId: BILAL,
    kind: "opening",
    amountPaisa: 40000,
    note: "Opening",
    createdBy: "user-1",
    branchId: BR2,
  });
  // Consolidated Bilal: 35000 + 40000 = 75000.
  assert.equal(next.payable_paisa, 75000);
  const br2 = await fetchSupplierLedger(db.asClient(), null, { branchId: BR2 });
  assert.equal(payable(br2, BILAL), 40000);
  const main = await fetchSupplierLedger(db.asClient(), null, { branchId: MAIN });
  assert.equal(payable(main, BILAL), 50000);
});

test("resolveSupplierEntryBranchId validates the branch", async () => {
  const db = new FakeDb();
  const client = db.asClient();
  assert.deepEqual(await resolveSupplierEntryBranchId(client, undefined), { branchId: null });
  assert.deepEqual(await resolveSupplierEntryBranchId(client, ""), { branchId: null });
  assert.deepEqual(await resolveSupplierEntryBranchId(client, BR2), { branchId: BR2 });
  assert.deepEqual(await resolveSupplierEntryBranchId(client, "not-a-uuid"), {
    error: "branchId must be a valid id",
  });
  assert.deepEqual(
    await resolveSupplierEntryBranchId(client, "33333333-3333-4333-8333-333333333333"),
    { error: "Unknown branch" },
  );
});
