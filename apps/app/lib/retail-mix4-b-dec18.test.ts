// Mix4 slice B (Dec 18, 2026): ledger / journal / bank tie-out.
// Exact figures: ageing buckets must sum to the outstanding,
// payment allocation must respect adjustments, Head Office bank
// money must appear in A-21/A-27, and a journal owned by a
// ledger flow must never reverse away from that flow.
// Run: node --test --import ./test-loader.mjs lib/retail-mix4-b-dec18.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeAging } from "./retail-credit.ts";
import {
  allocatePayment,
  outstandingPurchases,
} from "./retail-payment-allocation.ts";
import { summarizeBankDays } from "./retail-reports-a-suite.ts";
import { summarizeBankDeposits } from "./retail-reports-c7.ts";

const NOW = new Date("2026-12-18T12:00:00+05:00");
const src = (p: string) =>
  readFileSync(new URL(p, import.meta.url), "utf8");

test("customer ageing: an advance (return credit) settles the next sale", () => {
  // Sale Rs 1,000, paid Rs 1,000, return credit Rs 500 (advance),
  // new sale Rs 800. Outstanding = Rs 300 and the buckets must
  // sum to exactly Rs 300 — never Rs 800.
  const r = computeAging(
    [
      { kind: "credit_sale", amount_paisa: 100_000, created_at: "2026-11-01T00:00:00Z" },
      { kind: "payment", amount_paisa: -100_000, created_at: "2026-11-05T00:00:00Z" },
      { kind: "adjustment", amount_paisa: -50_000, created_at: "2026-11-10T00:00:00Z" },
      { kind: "credit_sale", amount_paisa: 80_000, created_at: "2026-12-15T00:00:00Z" },
    ],
    NOW,
  );
  assert.equal(r.outstandingPaisa, 30_000);
  assert.equal(
    r.buckets.days0to30 + r.buckets.days31to60 + r.buckets.over60,
    30_000,
  );
  assert.equal(r.buckets.days0to30, 30_000);
});

test("customer ageing: overpaid customer ages to zero, not negative lots", () => {
  const r = computeAging(
    [
      { kind: "credit_sale", amount_paisa: 40_000, created_at: "2026-12-01T00:00:00Z" },
      { kind: "payment", amount_paisa: -40_000, created_at: "2026-12-02T00:00:00Z" },
      { kind: "adjustment", amount_paisa: -10_000, created_at: "2026-12-03T00:00:00Z" },
    ],
    NOW,
  );
  assert.equal(r.outstandingPaisa, -10_000);
  assert.equal(
    r.buckets.days0to30 + r.buckets.days31to60 + r.buckets.over60,
    0,
  );
});

test("allocation: a negative adjustment reduces what a payment settles", () => {
  // Opening Rs 1,000, write-off adjustment -Rs 400: payable is
  // Rs 600. Paying Rs 600 settles it exactly — remaining after
  // must be Rs 0, never Rs 400.
  const out = outstandingPurchases(
    [
      { kind: "opening", amount_paisa: 100_000, ref: "Opening balance", created_at: "2026-11-01T00:00:00Z" },
      { kind: "adjustment", amount_paisa: -40_000, ref: "Adjustment", created_at: "2026-11-02T00:00:00Z" },
    ],
    ["credit_sale", "opening", "adjustment"],
    ["payment", "adjustment"],
  );
  assert.equal(out.reduce((s, p) => s + p.remaining_paisa, 0), 60_000);
  const lines = allocatePayment(out, 60_000);
  assert.equal(lines[0].remaining_after_paisa, 0);
});

test("allocation: a positive adjustment is a debt a payment can settle", () => {
  // Purchase Rs 1,000 + adjustment Rs 200 = Rs 1,200 payable.
  // Paying Rs 1,100 leaves exactly Rs 100.
  const out = outstandingPurchases(
    [
      { kind: "purchase", amount_paisa: 100_000, ref: "GRN-1", created_at: "2026-11-01T00:00:00Z" },
      { kind: "adjustment", amount_paisa: 20_000, ref: "Adjustment", created_at: "2026-11-02T00:00:00Z" },
    ],
    ["purchase", "opening", "adjustment"],
    ["payment", "return", "adjustment"],
  );
  assert.equal(out.reduce((s, p) => s + p.remaining_paisa, 0), 120_000);
  const lines = allocatePayment(out, 110_000);
  assert.equal(lines.reduce((s, l) => s + l.allocated_paisa, 0), 110_000);
  assert.equal(lines[lines.length - 1].remaining_after_paisa, 10_000);
});

test("allocation: oldest first even when created_at arrives as Date objects", () => {
  // pg hands timestamptz back as Date objects; sorting their
  // String() form ("Fri Dec..." vs "Mon Jan...") is not
  // chronological and would settle the newer bill first.
  const entries = [
    { kind: "purchase", amount_paisa: 50_000, ref: "GRN-NEW", created_at: new Date("2026-12-14T00:00:00Z") },
    { kind: "purchase", amount_paisa: 70_000, ref: "GRN-OLD", created_at: new Date("2026-11-04T00:00:00Z") },
  ] as unknown as Parameters<typeof outstandingPurchases>[0];
  const out = outstandingPurchases(entries, ["purchase"], ["payment"]);
  assert.equal(out[0].ref, "GRN-OLD");
  assert.equal(out[1].ref, "GRN-NEW");
});

test("payment routes allocate against adjustments too", () => {
  const customer = src("../app/api/retail/credit/[customerId]/payments/route.ts");
  const supplier = src("../app/api/retail/ledgers/suppliers/[supplierId]/payments/route.ts");
  assert.ok(customer.includes('["credit_sale", "opening", "adjustment"]'));
  assert.ok(customer.includes('["payment", "adjustment"]'));
  assert.ok(supplier.includes('["purchase", "opening", "adjustment"]'));
  assert.ok(supplier.includes('["payment", "return", "adjustment"]'));
});

test("A-27 bank summary: Head Office bank/card payments are bank money out", () => {
  // Head Office paid Rs 1,000 by Bank Transfer and Rs 500 by
  // Card: bank channel -Rs 1,000, card channel -Rs 500, total
  // -Rs 1,500 — the same movement fetchBankBalances shows.
  const s = summarizeBankDays([
    { date: "2026-12-18", bank_id: "b1", bank_name: "MEEZAN", kind: "head_office_payment", amount_paisa: -100_000 },
    { date: "2026-12-18", bank_id: "cb", bank_name: "Card Bank", kind: "card_head_office_payment", amount_paisa: -50_000 },
  ] as Parameters<typeof summarizeBankDays>[0]);
  assert.equal(s.totals.bank_total_paisa, -100_000);
  assert.equal(s.totals.card_total_paisa, -50_000);
  assert.equal(s.totals.total_paisa, -150_000);
  assert.equal(
    (s.totals as Record<string, number>).head_office_payment_paisa,
    -100_000,
  );
  assert.equal(
    (s.totals as Record<string, number>).card_head_office_payment_paisa,
    -50_000,
  );
});

test("A-21 bank deposits: Head Office legs keep their channel", () => {
  const s = summarizeBankDeposits([
    { date: "2026-12-18", bank_id: "b1", bank_name: "MEEZAN", amount_paisa: -100_000, source: "head_office_bank_payment" },
    { date: "2026-12-18", bank_id: "cb", bank_name: "Card Bank", amount_paisa: -50_000, source: "head_office_card_payment" },
  ]);
  assert.equal(s.bank_total_paisa, -100_000);
  assert.equal(s.card_total_paisa, -50_000);
  assert.equal(s.grand_total_paisa, -150_000);
});

test("A-21/A-27 fetches read Head Office bank/card movements", () => {
  const c7 = src("./retail-reports-c7-store.ts");
  const aSuite = src("./retail-reports-a-suite-store.ts");
  assert.ok(c7.includes("head_office_bank_payment"));
  assert.ok(c7.includes("head_office_card_payment"));
  assert.ok(aSuite.includes("head_office_payment"));
  assert.ok(aSuite.includes("card_head_office_payment"));
});

test("account-transaction reversal refuses ledger-owned journals", () => {
  const store = src("./retail-accounts-store.ts");
  for (const table of [
    "supplier_transactions",
    "credit_transactions",
    "expenses",
    "retail_manual_profits",
  ]) {
    assert.ok(
      store.includes(`FROM ${table} WHERE journal_entry_id`),
      `reverse guard must check ${table}`,
    );
  }
});

test("payment POSTs serialize per party and guard counted cash buckets", () => {
  for (const p of [
    "../app/api/retail/credit/[customerId]/payments/route.ts",
    "../app/api/retail/ledgers/suppliers/[supplierId]/payments/route.ts",
  ]) {
    const route = src(p);
    const post = route.slice(0, route.indexOf("export async function DELETE"));
    assert.ok(post.includes("pg_advisory_xact_lock"), `${p} must lock per party`);
    assert.ok(
      post.includes("closedDrawerBucketError"),
      `${p} POST must guard a counted cash bucket`,
    );
  }
});

test("Head Office entries read only expenses paid from Head Office", () => {
  const store = src("./retail-h-office-store.ts");
  const entries = store.slice(store.indexOf("fetchHOfficeEntries"));
  assert.ok(
    (entries.match(/paid_from = 'h_office'/g) ?? []).length >= 2,
    "before-range and in-range expense reads must filter paid_from",
  );
});

test("expenses list is branch-scoped like the ledgers", () => {
  const route = src("../app/api/retail/expenses/route.ts");
  assert.ok(route.includes("resolveBoundBranch"));
  assert.ok(route.includes("branchId: branch.branchId"));
});

test("opening balances land in a branch, never consolidated-only", () => {
  const customer = src("../app/api/retail/credit/[customerId]/opening/route.ts");
  const supplier = src("../app/api/retail/ledgers/suppliers/[supplierId]/opening/route.ts");
  assert.ok(customer.includes("resolveEntryBranchId"));
  assert.ok(customer.includes("branchId,"));
  assert.ok(supplier.includes("branchLockRefused"));
  assert.ok(supplier.includes("resolveEntryBranchId"));
});

test("cash expense create guards a counted drawer bucket", () => {
  const store = src("./retail-expenses-store.ts");
  const create = store.slice(store.indexOf("createRetailExpense"));
  assert.ok(create.includes("closedDrawerBucketError"));
});

test("Head Office opening balance changes are owner-only", () => {
  const route = src("../app/api/retail/h-office/route.ts");
  assert.ok(route.includes("openingDenied"));
  assert.ok(route.includes("previous_opening_balance_paisa"));
});

test("supplier ageing is branch-scoped like the supplier ledger", () => {
  const route = src("../app/api/retail/ledgers/suppliers/[supplierId]/ageing/route.ts");
  assert.ok(route.includes("resolveBoundBranch"));
  assert.ok(route.includes("{ branchId: branch.branchId }"));
});
