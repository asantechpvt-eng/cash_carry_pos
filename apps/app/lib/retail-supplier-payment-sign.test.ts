// Supplier payment-sign regression (Nov 9 fix — the bug D3 flagged
// and left open): supplier_transactions stores a payment NEGATIVE,
// but summarizeSupplierLedger + signedDelta take a POSITIVE payment
// magnitude. Before the fix the store passed the stored value
// through, so a payment INCREASED the payable: purchases 150000 +
// a 20000 payment showed 170000 (correct 130000) — overstated by
// 2x the payment — and manualPaidPaisa went negative. These tests
// drive the REAL store functions (fetchSupplierLedger /
// fetchSupplierDetail / fetchSupplierPayable) against a fake
// PoolClient whose supplier_transactions rows carry the stored
// negative sign, exactly as POST .../payments writes them.
//
// Run: npm test (apps/app/package.json) — this file imports a
// store module, which needs test-loader.mjs (see its header).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  fetchSupplierDetail,
  fetchSupplierLedger,
  fetchSupplierPayable,
} from "./retail-supplier-ledger-store.ts";

const ALI = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BILAL = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CAROL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

type Row = Record<string, unknown>;

class FakeDb {
  suppliers: Row[] = [
    { id: ALI, name: "Ali Traders", phone: "", address: "", contact_name: "", email: "", is_active: true },
    { id: BILAL, name: "Bilal Super Store", phone: "", address: "", contact_name: "", email: "", is_active: true },
    { id: CAROL, name: "Carol Wholesale", phone: "", address: "", contact_name: "", email: "", is_active: true },
  ];
  // Stored exactly as POST .../payments writes them: NEGATIVE.
  supplierTx: Row[] = [
    { id: "alipay01", supplier_id: ALI, kind: "payment", amount_paisa: -20000, note: "Payment by Cash", created_at: "2026-11-09T10:00:00" },
    { id: "tx-open-bilal", supplier_id: BILAL, kind: "opening", amount_paisa: 5000, note: null, created_at: "2026-11-08T09:00:00" },
    { id: "tx-adj-bilal", supplier_id: BILAL, kind: "adjustment", amount_paisa: -2000, note: "Correction", created_at: "2026-11-08T10:00:00" },
    { id: "tx-pay-bilal", supplier_id: BILAL, kind: "payment", amount_paisa: -10000, note: "Payment by Cash", created_at: "2026-11-09T09:00:00" },
    // A payment stored POSITIVE (legacy / tolerant read): the fix
    // must still deduct exactly its magnitude, never add it.
    { id: "tx-pay-carol", supplier_id: CAROL, kind: "payment", amount_paisa: 8000, note: "Payment by Cash", created_at: "2026-11-09T09:30:00" },
  ];
  grns: Row[] = [
    { id: "grn-ali-1", supplier_id: ALI, supplier_name: "Ali Traders", total_cost_paisa: 150000, branch_id: null, received_at: "2026-11-07T09:00:00", posted_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-1", status: "posted" },
    { id: "grn-carol-1", supplier_id: CAROL, supplier_name: "Carol Wholesale", total_cost_paisa: 10000, branch_id: null, received_at: "2026-11-07T09:00:00", posted_at: "2026-11-07T09:00:00", created_at: "2026-11-07T09:00:00", grn_no: "GRN-2", status: "posted" },
  ];
  returns: Row[] = [];

  asClient(): PoolClient {
    return this as unknown as PoolClient;
  }
  private q(rows: Row[]) {
    return Promise.resolve({ rows, rowCount: rows.length });
  }
  async query(text: string, params?: unknown[]) {
    const s = String(text);
    const p = (params ?? []) as unknown[];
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
    if (s.includes("FROM supplier_transactions")) {
      return this.q(
        this.supplierTx.map((t) => ({
          ...t,
          ref: `TX-${(t.id as string).slice(0, 8)}`,
        })),
      );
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
        this.returns
          .filter((r) => r.status === "sent")
          .map((r) => ({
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

function aliRow(rows: { id: string; summary: { remainingBalancePaisa: number; manualPaidPaisa: number } }[]) {
  const row = rows.find((r) => r.id === ALI);
  assert.ok(row, "Ali Traders row present");
  return row!;
}

test("stored-negative payment reduces the payable by exactly its amount (pinned live example)", async () => {
  const db = new FakeDb();
  const rows = await fetchSupplierLedger(db.asClient(), null);
  const ali = aliRow(rows);
  // Pinned example: purchases 150000 + a 20000 payment stored as
  // -20000. Before the fix this showed 170000 with paid -20000;
  // correct is 130000 with paid exactly 20000 — never 2x.
  assert.equal(ali.summary.remainingBalancePaisa, 130000);
  assert.equal(ali.summary.manualPaidPaisa, 20000);
  assert.equal(ali.summary.totalPaisa, 150000);
  assert.equal(ali.summary.purchasePendingPaisa, 150000);
  assert.equal(ali.summary.manualPendingPaisa, 0);
  assert.equal(await fetchSupplierPayable(db.asClient(), ALI), 130000);
});

test("a second payment deducts exactly its own amount, and the detail running balance falls", async () => {
  const db = new FakeDb();
  db.supplierTx.push({
    id: "alipay02", supplier_id: ALI, kind: "payment",
    amount_paisa: -10000, note: "Payment by Bank", created_at: "2026-11-09T11:00:00",
  });
  const rows = await fetchSupplierLedger(db.asClient(), null);
  const ali = aliRow(rows);
  // 150000 - 20000 - 10000 = 120000; paid 30000. Never 170000/180000.
  assert.equal(ali.summary.remainingBalancePaisa, 120000);
  assert.equal(ali.summary.manualPaidPaisa, 30000);

  const detail = await fetchSupplierDetail(db.asClient(), ALI, null);
  assert.ok(detail);
  assert.equal(detail!.summary.remainingBalancePaisa, 120000);
  const payment = detail!.entries.filter((e) => e.kind === "payment");
  assert.equal(payment.length, 2);
  // Each entry carries the SIGNED delta (negative) and the running
  // balance falls by exactly the payment at each step.
  assert.deepEqual(
    payment.map((e) => e.amount_paisa).sort((a, b) => a - b),
    [-20000, -10000],
  );
  const byRef = new Map(detail!.entries.map((e) => [e.ref, e]));
  assert.equal(byRef.get("TX-alipay01")?.balance_after_paisa, 130000);
  assert.equal(byRef.get("TX-alipay02")?.balance_after_paisa, 120000);
  // Newest first: the second payment's running balance is the last one.
  assert.equal(detail!.entries[0].balance_after_paisa, 120000);
  assert.equal(detail!.entries[detail!.entries.length - 1].balance_after_paisa, 150000);
});

test("openings/adjustments stay signed while payments reduce exactly (Bilal + Carol)", async () => {
  const db = new FakeDb();
  const rows = await fetchSupplierLedger(db.asClient(), null);
  const bilal = rows.find((r) => r.id === BILAL);
  assert.ok(bilal);
  // Opening 5000 + adjustment -2000 - payment 10000 = -7000.
  // Negative is the truth (supplier owes the shop) — never clamped.
  assert.equal(bilal!.summary.remainingBalancePaisa, -7000);
  assert.equal(bilal!.summary.manualPendingPaisa, 3000);
  assert.equal(bilal!.summary.manualPaidPaisa, 10000);

  const carol = rows.find((r) => r.id === CAROL);
  assert.ok(carol);
  // A payment stored POSITIVE must still deduct exactly its
  // magnitude: 10000 - 8000 = 2000, never 18000.
  assert.equal(carol!.summary.remainingBalancePaisa, 2000);
  assert.equal(carol!.summary.manualPaidPaisa, 8000);
});
