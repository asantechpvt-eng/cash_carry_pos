// Unit tests for the retail ledgers core (lib/retail-ledgers.ts,
// Xona parity Phase 4): date ranges, customer summary +
// reconciliation with the credit ledger, supplier payable rule,
// row status and the CSV report builders.
// Run: node --test lib/retail-ledgers.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  LEDGER_RANGE_LABELS,
  ageSupplierPayable,
  buildCustomerLedgerCsv,
  buildSupplierLedgerCsv,
  customerLedgerColumns,
  ledgerBalanceDisplayPaisa,
  ledgerBalanceSummary,
  plainLedgerEntryDescription,
  plainLedgerEntryLabel,
  stripLedgerUuids,
  ledgerColumnTotals,
  ledgerDebitCredit,
  ledgerDebitCreditTotals,
  supplierLedgerColumns,
  customLedgerBounds,
  inRangeBounds,
  isLedgerRange,
  isRealLedgerDate,
  ledgerPartyFilename,
  ledgerRangeBounds,
  ledgerRangeLabel,
  ledgerReportFilename,
  ledgerRowStatus,
  resolveLedgerBounds,
  summarizeCustomerLedger,
  summarizeSupplierLedger,
  supplierPayableFromFacts,
  type LedgerRange,
} from "./retail-ledgers.ts";

// A Monday mid-month, local time — ranges are local-day bounds.
const NOW = new Date(2026, 10, 9, 12, 0, 0); // Mon 9 Nov 2026 12:00

test("ledger ranges parse and label exactly the seven Xona filters plus Custom Range", () => {
  assert.equal(isLedgerRange("today"), true);
  assert.equal(isLedgerRange("last-year"), true);
  assert.equal(isLedgerRange("custom"), true);
  assert.equal(isLedgerRange("last-30-days"), false);
  assert.equal(isLedgerRange(""), false);
  assert.deepEqual(Object.keys(LEDGER_RANGE_LABELS), [
    "all-time",
    "today",
    "yesterday",
    "last-7-days",
    "this-month",
    "this-year",
    "last-year",
    // (Dec 7, owner order) Custom Range added deliberately — the
    // ledger filter lets the owner pick any From/To dates.
    "custom",
  ]);
});

test("custom ledger bounds are inclusive Karachi days; bad pairs are null", () => {
  const b = customLedgerBounds("2026-12-01", "2026-12-07")!;
  // Karachi midnight = 19:00Z previous day.
  assert.equal(b.from.toISOString(), "2026-11-30T19:00:00.000Z");
  assert.equal(b.to.toISOString(), "2026-12-07T19:00:00.000Z");
  assert.equal(inRangeBounds("2026-12-07T18:59:00.000Z", b), true);
  assert.equal(inRangeBounds("2026-12-07T19:00:00.000Z", b), false);
  assert.equal(customLedgerBounds("2026-12-07", "2026-12-01"), null);
  assert.equal(customLedgerBounds("2026-02-30", "2026-03-01"), null);
  assert.equal(customLedgerBounds("01-12-2026", "2026-12-07"), null);
  assert.equal(customLedgerBounds("", ""), null);
  assert.equal(isRealLedgerDate("2026-02-29"), false); // 2026 is not a leap year
  assert.equal(isRealLedgerDate("2024-02-29"), true);
  // Presets resolve to the same bounds as ledgerRangeBounds (same
  // day — both read the current date, so compare the day, not the
  // object identity).
  const preset = resolveLedgerBounds("today")!;
  // Shift bucket starts 03:00 Karachi = 22:00Z.
  assert.equal(preset.from.getUTCHours(), 22);
  assert.equal(preset.to.getTime() - preset.from.getTime(), 86_400_000);
  assert.equal(resolveLedgerBounds("all-time"), null);
  assert.equal(resolveLedgerBounds("custom"), null); // no dates, no bounds
  assert.equal(ledgerRangeLabel("custom", "2026-12-01", "2026-12-07"), "2026-12-01 to 2026-12-07");
  assert.equal(ledgerRangeLabel("today"), "Today");
  assert.equal(ledgerReportFilename("customers", "custom", "pdf"), "retail-customers-ledger-custom.pdf");
  assert.equal(ledgerReportFilename("suppliers", "today", "xlsx"), "retail-suppliers-ledger-today.xlsx");
});

test("range bounds are Karachi shift-day [from, to) windows (mix3 B)", () => {
  // NOW = 9 Nov 2026 12:00 local; shift date 2026-11-09 in
  // Karachi either way. Bucket = [03:00 PKT, next 03:00 PKT).
  const today = ledgerRangeBounds("today", NOW)!;
  assert.equal(today.from.toISOString(), "2026-11-08T22:00:00.000Z");
  assert.equal(today.to.toISOString(), "2026-11-09T22:00:00.000Z");
  const yesterday = ledgerRangeBounds("yesterday", NOW)!;
  assert.equal(yesterday.from.toISOString(), "2026-11-07T22:00:00.000Z");
  assert.equal(yesterday.to.toISOString(), "2026-11-08T22:00:00.000Z");
  const last7 = ledgerRangeBounds("last-7-days", NOW)!;
  assert.equal(last7.from.toISOString(), "2026-11-02T22:00:00.000Z");
  assert.equal(last7.to.toISOString(), "2026-11-09T22:00:00.000Z");
  const month = ledgerRangeBounds("this-month", NOW)!;
  assert.equal(month.from.toISOString(), "2026-10-31T22:00:00.000Z");
  assert.equal(month.to.toISOString(), "2026-11-09T22:00:00.000Z"); // month-to-date
  const year = ledgerRangeBounds("this-year", NOW)!;
  assert.equal(year.from.toISOString(), "2025-12-31T22:00:00.000Z");
  assert.equal(year.to.toISOString(), "2026-11-09T22:00:00.000Z"); // year-to-date
  const lastYear = ledgerRangeBounds("last-year", NOW)!;
  assert.equal(lastYear.from.toISOString(), "2024-12-31T22:00:00.000Z");
  assert.equal(lastYear.to.toISOString(), "2025-12-31T22:00:00.000Z");
  assert.equal(ledgerRangeBounds("all-time", NOW), null);
  // 01:30 PKT on 10 Nov (20:30Z 9 Nov) is still 9 Nov's shift —
  // the drawer day — not calendar 10 Nov.
  assert.equal(inRangeBounds("2026-11-09T20:30:00.000Z", today), true);
  assert.equal(inRangeBounds("2026-11-09T22:00:00.000Z", today), false);
  assert.equal(inRangeBounds("2026-11-08T21:59:00.000Z", today), false);
  assert.equal(inRangeBounds("2025-01-01T00:00:00", null), true);
});

test("customer summary splits activity by kind and keeps the all-time remaining", () => {
  const entries = [
    { kind: "opening", amount_paisa: 50000, created_at: "2026-09-01T10:00:00" },
    { kind: "credit_sale", amount_paisa: 120000, created_at: "2026-11-09T09:00:00" },
    { kind: "payment", amount_paisa: -40000, created_at: "2026-11-09T10:00:00" },
    { kind: "adjustment", amount_paisa: 5000, created_at: "2026-11-08T10:00:00" },
    { kind: "payment", amount_paisa: -20000, created_at: "2026-11-08T11:00:00" },
  ];
  const today = summarizeCustomerLedger(
    entries,
    ledgerRangeBounds("today", NOW),
  );
  // Today only: one credit sale + one payment; the opening, the
  // adjustment and the older payment are out of range.
  assert.equal(today.salesPendingPaisa, 120000);
  assert.equal(today.manualPendingPaisa, 0);
  assert.equal(today.manualPaidPaisa, 40000);
  assert.equal(today.totalBilledPaisa, 120000);
  // Remaining is ALL-TIME: 50000 + 120000 + 5000 - 40000 - 20000.
  assert.equal(today.remainingBalancePaisa, 115000);

  const all = summarizeCustomerLedger(entries, null);
  assert.equal(all.salesPendingPaisa, 120000);
  assert.equal(all.manualPendingPaisa, 55000);
  assert.equal(all.manualPaidPaisa, 60000);
  assert.equal(all.totalBilledPaisa, 175000);
  assert.equal(all.remainingBalancePaisa, 115000);
  // Total billed - paid in range == remaining only when the range
  // is all-time (the reconciliation identity).
  assert.equal(all.totalBilledPaisa - all.manualPaidPaisa, all.remainingBalancePaisa);
});

test("customer summary reconciles with the credit ledger's signed sum", () => {
  // The credit ledger says outstanding = SUM(entries). The ledger
  // page must show the same number for every range.
  const entries = [
    { kind: "credit_sale", amount_paisa: 30000, created_at: "2026-01-05T10:00:00" },
    { kind: "payment", amount_paisa: -30000, created_at: "2026-02-05T10:00:00" },
    { kind: "credit_sale", amount_paisa: 7000, created_at: "2026-11-09T10:00:00" },
  ];
  const signedSum = entries.reduce((a, e) => a + e.amount_paisa, 0);
  for (const range of ["all-time", "today", "this-year"] as LedgerRange[]) {
    const s = summarizeCustomerLedger(entries, ledgerRangeBounds(range, NOW));
    assert.equal(s.remainingBalancePaisa, signedSum, range);
  }
  // Fully paid in the past, one open sale today.
  const today = summarizeCustomerLedger(entries, ledgerRangeBounds("today", NOW));
  assert.equal(today.salesPendingPaisa, 7000);
  assert.equal(today.manualPaidPaisa, 0);
});

test("supplier payable rule: opening + purchases - payments - returns", () => {
  assert.equal(
    supplierPayableFromFacts({
      openingAndAdjustmentsPaisa: 10000,
      purchasesPaisa: 250000,
      paidPaisa: 100000,
      returnsPaisa: 20000,
    }),
    140000,
  );
  // Overpayment goes negative (supplier owes the shop) — never
  // clamped to zero, the ledger must show the truth.
  assert.equal(
    supplierPayableFromFacts({
      openingAndAdjustmentsPaisa: 0,
      purchasesPaisa: 5000,
      paidPaisa: 9000,
      returnsPaisa: 0,
    }),
    -4000,
  );
});

test("supplier summary splits range activity and keeps the all-time payable", () => {
  const activity = [
    { kind: "opening" as const, amount_paisa: 10000, created_at: "2026-09-01T10:00:00" },
    { kind: "purchase" as const, amount_paisa: 200000, created_at: "2026-11-09T09:00:00" },
    { kind: "purchase" as const, amount_paisa: 50000, created_at: "2026-10-20T09:00:00" },
    { kind: "payment" as const, amount_paisa: 80000, created_at: "2026-11-09T10:00:00" },
    { kind: "return" as const, amount_paisa: 15000, created_at: "2026-11-09T11:00:00" },
    { kind: "adjustment" as const, amount_paisa: -3000, created_at: "2026-11-08T10:00:00" },
  ];
  const today = summarizeSupplierLedger(activity, ledgerRangeBounds("today", NOW));
  assert.equal(today.purchasePendingPaisa, 200000);
  assert.equal(today.manualPendingPaisa, 0);
  // Payments AND sent returns both leave the payable today.
  assert.equal(today.manualPaidPaisa, 95000);
  assert.equal(today.totalPaisa, 200000);
  // All-time: 10000 + 250000 - 3000 - 80000 - 15000.
  assert.equal(today.remainingBalancePaisa, 162000);

  const all = summarizeSupplierLedger(activity, null);
  assert.equal(all.purchasePendingPaisa, 250000);
  assert.equal(all.manualPendingPaisa, 7000); // 10000 opening - 3000 adjustment
  assert.equal(all.manualPaidPaisa, 95000);
  assert.equal(all.remainingBalancePaisa, 162000);
});

test("ledger row status: Paid at zero/negative, Over Limit above the limit", () => {
  assert.equal(ledgerRowStatus(0), "Paid");
  assert.equal(ledgerRowStatus(-500), "Paid");
  assert.equal(ledgerRowStatus(100), "Due");
  assert.equal(ledgerRowStatus(100, 0), "Due"); // no limit = no over-limit
  assert.equal(ledgerRowStatus(100000, 100000), "Due"); // at the limit is due
  assert.equal(ledgerRowStatus(100001, 100000), "Over Limit");
});

test("one party's report filename names the party and the range (Dec 8)", () => {
  assert.equal(
    ledgerPartyFilename("customer-ledger", "Bilal Kiryana Store", "all-time"),
    "customer-ledger-bilal-kiryana-store-all-time",
  );
  assert.equal(
    ledgerPartyFilename("supplier-ledger", "City Wholesale (Pvt) Ltd.", "custom", "2026-12-01", "2026-12-07"),
    "supplier-ledger-city-wholesale-pvt-ltd-custom-2026-12-01-to-2026-12-07",
  );
  assert.equal(
    ledgerPartyFilename("customer-ledger", "  ", "today"),
    "customer-ledger-party-today",
  );
  assert.equal(
    ledgerPartyFilename("customer-ledger", "Ali", "custom"),
    "customer-ledger-ali-custom",
  );
});

test("report filenames and CSV builders quote and total honestly", () => {
  assert.equal(ledgerReportFilename("customers", "today"), "retail-customers-ledger-today.csv");
  assert.equal(ledgerReportFilename("suppliers", "last-year"), "retail-suppliers-ledger-last-year.csv");
  const csv = buildCustomerLedgerCsv(
    [
      {
        name: 'Ali "The Shop", Traders',
        phone: "03001234567",
        customer_type: "retail",
        total_billed_paisa: 120000,
        sales_pending_paisa: 120000,
        manual_pending_paisa: 0,
        manual_paid_paisa: 40000,
        remaining_balance_paisa: 80000,
        status: "Due",
      },
    ],
    "Today",
  );
  assert.match(csv, /"Ali ""The Shop"", Traders"/);
  assert.match(csv, /1200\.00/);
  assert.match(csv, /To Receive from Customer/);
  const supplierCsv = buildSupplierLedgerCsv(
    [
      {
        name: "Bilal Bros",
        phone: "",
        total_paisa: 200000,
        purchase_pending_paisa: 200000,
        manual_pending_paisa: 0,
        manual_paid_paisa: 95000,
        remaining_balance_paisa: 105000,
        status: "Due",
      },
    ],
    "Today",
  );
  assert.match(supplierCsv, /Bilal Bros,,2000\.00,2000\.00,0\.00,950\.00,1050\.00,Due/);
});

// Supplier ageing (167, Phase 1) — FIFO: a payment pays off the
// OLDEST debt first, and the buckets always sum to the ledger's
// remaining balance.
test("ageSupplierPayable buckets by debt age and ties to the ledger", () => {
  const activity = [
    { kind: "purchase", amount_paisa: 100000, created_at: "2026-08-01T10:00:00Z" },
    { kind: "purchase", amount_paisa: 50000, created_at: "2026-10-20T10:00:00Z" },
    { kind: "purchase", amount_paisa: 30000, created_at: "2026-11-05T10:00:00Z" },
    { kind: "payment", amount_paisa: 120000, created_at: "2026-11-08T10:00:00Z" },
  ] as const;
  const now = new Date("2026-11-09T12:00:00Z");
  const aged = ageSupplierPayable(activity, now);
  // FIFO: the 120000 payment clears the 100000 Aug debt and 20000
  // of the 20 Oct debt. Remaining: 30000 (20 Oct, 20 days old →
  // current) + 30000 (5 Nov, 4 days → current) = 60000 current.
  assert.equal(aged.totalPaisa, 60000);
  assert.equal(aged.buckets.find((b) => b.key === "current")?.amountPaisa, 60000);
  assert.equal(aged.buckets.find((b) => b.key === "over_90")?.amountPaisa, 0);
  assert.equal(
    aged.totalPaisa,
    summarizeSupplierLedger(activity, null).remainingBalancePaisa,
  );
});

test("ageSupplierPayable leaves old unpaid debt in the old bucket", () => {
  const activity = [
    { kind: "purchase", amount_paisa: 100000, created_at: "2026-08-01T10:00:00Z" },
    { kind: "purchase", amount_paisa: 50000, created_at: "2026-11-05T10:00:00Z" },
    { kind: "payment", amount_paisa: 20000, created_at: "2026-11-08T10:00:00Z" },
  ] as const;
  const now = new Date("2026-11-09T12:00:00Z");
  const aged = ageSupplierPayable(activity, now);
  // Payment eats 20000 of the oldest debt: 80000 stays over 90 days,
  // 50000 is current. Total 130000 ties to the ledger.
  assert.equal(aged.buckets.find((b) => b.key === "over_90")?.amountPaisa, 80000);
  assert.equal(aged.buckets.find((b) => b.key === "current")?.amountPaisa, 50000);
  assert.equal(aged.totalPaisa, 130000);
  assert.equal(
    aged.totalPaisa,
    summarizeSupplierLedger(activity, null).remainingBalancePaisa,
  );
});

test("ageSupplierPayable: openings age by their own date, nothing owed → zeros", () => {
  const aged = ageSupplierPayable(
    [
      { kind: "opening", amount_paisa: 40000, created_at: "2026-09-01T10:00:00Z" },
      { kind: "payment", amount_paisa: 40000, created_at: "2026-09-02T10:00:00Z" },
    ],
    new Date("2026-11-09T12:00:00Z"),
  );
  assert.equal(aged.totalPaisa, 0);
  assert.ok(aged.buckets.every((b) => b.amountPaisa === 0));
});

test("A-04 columns: Payment debit minus, Supplies credit plus, Balance minus owed (Dec 15)", () => {
  // Candela A-04 reading: purchase 34,400 on credit, balance -34,400.
  const purchase = supplierLedgerColumns("purchase", 3440000, 3440000);
  assert.deepEqual(purchase, {
    payment_paisa: 0,
    supplies_paisa: 3440000,
    sales_paisa: 0,
    balance_paisa: -3440000,
  });
  const payment = supplierLedgerColumns("payment", -1000000, 2440000);
  assert.equal(payment.payment_paisa, -1000000);
  assert.equal(payment.supplies_paisa, 0);
  assert.equal(payment.balance_paisa, -2440000);
  // Purchase return nets inside Supplies, never inside Payment.
  const ret = supplierLedgerColumns("return", -440000, 2000000);
  assert.equal(ret.supplies_paisa, -440000);
  assert.equal(ret.payment_paisa, 0);
  const totals = ledgerColumnTotals([purchase, payment, ret]);
  assert.equal(totals.payment_paisa, -1000000);
  assert.equal(totals.supplies_paisa, 3000000);
  // Payment + Supplies reconciles with the outstanding balance.
  assert.equal(totals.payment_paisa + totals.supplies_paisa, 2000000);
  // Overpaid supplier: balance flips to green plus (advance).
  assert.equal(ledgerBalanceDisplayPaisa(-50000), 50000);
  assert.equal(ledgerBalanceDisplayPaisa(0), 0);
});

test("A-03 columns: Sales debit minus, Payment credit plus, Balance minus receivable (Dec 15)", () => {
  const sale = customerLedgerColumns("credit_sale", 1254000, 1254000);
  assert.deepEqual(sale, {
    payment_paisa: 0,
    supplies_paisa: 0,
    sales_paisa: -1254000,
    balance_paisa: -1254000,
  });
  const payment = customerLedgerColumns("payment", -254000, 1000000);
  assert.equal(payment.payment_paisa, 254000);
  assert.equal(payment.sales_paisa, 0);
  assert.equal(payment.balance_paisa, -1000000);
  const totals = ledgerColumnTotals([sale, payment]);
  assert.equal(totals.sales_paisa, -1254000);
  assert.equal(totals.payment_paisa, 254000);
  assert.equal(totals.payment_paisa + totals.sales_paisa, -1000000);
});

test("plain balance summary: positive amount, plain label, advance opposite (Dec 22)", () => {
  // Customer owes the shop: "To receive from customer" + positive.
  assert.deepEqual(ledgerBalanceSummary("customer", 1254000), {
    label: "To receive from customer",
    shortLabel: "To receive",
    amountPaisa: 1254000,
    tone: "outstanding",
  });
  // Customer overpaid: advance, labelled the opposite way.
  assert.deepEqual(ledgerBalanceSummary("customer", -50000), {
    label: "Advance from customer — to pay back",
    shortLabel: "Advance from customer",
    amountPaisa: 50000,
    tone: "advance",
  });
  assert.equal(ledgerBalanceSummary("customer", 0).label, "Settled — nothing to receive");
  assert.equal(ledgerBalanceSummary("customer", 0).amountPaisa, 0);
  // Supplier: same clarity the other way.
  assert.deepEqual(ledgerBalanceSummary("supplier", 3440000), {
    label: "To pay supplier",
    shortLabel: "To pay",
    amountPaisa: 3440000,
    tone: "outstanding",
  });
  assert.deepEqual(ledgerBalanceSummary("supplier", -75000), {
    label: "Advance paid to supplier — to receive back",
    shortLabel: "Advance paid",
    amountPaisa: 75000,
    tone: "advance",
  });
  assert.equal(ledgerBalanceSummary("supplier", 0).label, "Settled — nothing to pay");
  // The amount is always the exact magnitude — no formula change.
  for (const b of [1254000, -50000, 0, 3440000, -75000]) {
    assert.equal(ledgerBalanceSummary("customer", b).amountPaisa, Math.abs(b));
    assert.equal(ledgerBalanceSummary("supplier", b).amountPaisa, Math.abs(b));
  }
});

test("void / return adjustment reads plain English, never a UUID (Dec 22)", () => {
  const uuid = "3f9c2b7a-1234-4abc-9def-0123456789ab";
  assert.equal(
    plainLedgerEntryDescription({
      partyKind: "customer",
      kind: "adjustment",
      amountPaisa: -1254000,
      note: `Void of sale ${uuid}: credit reversed`,
    }),
    "Bill voided — amount removed from customer balance",
  );
  assert.equal(
    plainLedgerEntryLabel("adjustment", `Void of sale ${uuid}: credit reversed`),
    "Void Adjustment",
  );
  assert.equal(
    plainLedgerEntryDescription({
      partyKind: "customer",
      kind: "adjustment",
      amountPaisa: -254000,
      note: `Return RET-1042 of sale ${uuid}: credit reversed`,
    }),
    "Return RET-1042 — amount removed from customer balance",
  );
  assert.equal(
    plainLedgerEntryDescription({
      partyKind: "customer",
      kind: "adjustment",
      amountPaisa: -10000,
      note: "Manual return RET-1043: credit reversed",
    }),
    "Manual return RET-1043 — amount removed from customer balance",
  );
  // A normal note keeps its words; any UUID inside it is stripped.
  assert.equal(
    plainLedgerEntryDescription({
      partyKind: "supplier",
      kind: "payment",
      amountPaisa: -100000,
      note: `Paid against GRN ${uuid} in full`,
    }),
    "Paid against GRN in full",
  );
  assert.equal(stripLedgerUuids(uuid), "");
  assert.equal(stripLedgerUuids(`Ref (${uuid}) paid`), "Ref paid");
  // Empty adjustments still explain which way the balance moved.
  assert.equal(
    plainLedgerEntryDescription({ partyKind: "customer", kind: "adjustment", amountPaisa: 5000, note: null }),
    "Adjustment — amount added to customer balance",
  );
  assert.equal(
    plainLedgerEntryDescription({ partyKind: "supplier", kind: "adjustment", amountPaisa: -5000, note: "" }),
    "Adjustment — amount removed from supplier balance",
  );
});

test("list CSV header says To Receive / To Pay, figures unchanged (Dec 22)", () => {
  const csv = buildCustomerLedgerCsv(
    [{
      name: "Bilal", phone: "", customer_type: "retail",
      total_billed_paisa: 1254000, sales_pending_paisa: 1254000,
      manual_pending_paisa: 0, manual_paid_paisa: 254000,
      remaining_balance_paisa: 1000000, status: "Due",
    }],
    "All Time",
  );
  assert.match(csv, /To Receive from Customer \(Rs, All Time; negative = advance\)/);
  assert.match(csv, /10000\.00,Due/);
  const supplierCsv = buildSupplierLedgerCsv(
    [{
      name: "City Wholesale", phone: "",
      total_paisa: 3440000, purchase_pending_paisa: 3440000,
      manual_pending_paisa: 0, manual_paid_paisa: 1000000,
      remaining_balance_paisa: 2440000, status: "Due",
    }],
    "All Time",
  );
  assert.match(supplierCsv, /To Pay Supplier \(Rs, All Time; negative = advance paid\)/);
  assert.match(supplierCsv, /24400\.00,Due/);
});

test("Debit/Credit khata columns: owner figures tie exact (Dec 22)", () => {
  // Owner screenshot: credit sales 1850 + 1850 + 300 + 320,
  // void adjustments 300 + 320 back -> To receive Rs 3,700.
  const customerAmounts = [185000, 185000, 30000, 32000, -30000, -32000];
  const rows = customerAmounts.map((a) => ledgerDebitCredit("customer", a));
  assert.deepEqual(rows[0], { debit_paisa: 185000, credit_paisa: 0 });
  assert.deepEqual(rows[4], { debit_paisa: 0, credit_paisa: 30000 });
  const totals = ledgerDebitCreditTotals(rows);
  assert.deepEqual(totals, { debit_paisa: 432000, credit_paisa: 62000 });
  assert.equal(totals.debit_paisa - totals.credit_paisa, 370000);
  // Running balance oldest-first reads 1850, 3700, 4000, 4320,
  // 4020, 3700 — each step beside its Debit/Credit row.
  let bal = 0;
  const running = rows.map((r) => (bal += r.debit_paisa - r.credit_paisa));
  assert.deepEqual(running, [185000, 370000, 400000, 432000, 402000, 370000]);
  // Supplier: purchase = Credit, payment / return = Debit.
  assert.deepEqual(ledgerDebitCredit("supplier", 2700000), { debit_paisa: 0, credit_paisa: 2700000 });
  assert.deepEqual(ledgerDebitCredit("supplier", -500000), { debit_paisa: 500000, credit_paisa: 0 });
  const sup = ledgerDebitCreditTotals([
    ledgerDebitCredit("supplier", 2700000),
    ledgerDebitCredit("supplier", -500000),
  ]);
  assert.equal(sup.credit_paisa - sup.debit_paisa, 2200000);
});
