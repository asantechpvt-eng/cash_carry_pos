import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ownerDayCloseCsvRows,
  ownerDayCloseRange,
} from "./retail-owner-day-close.ts";

// 2026-12-09 is a Wednesday.
test("presets: today / yesterday / week (Mon) / month / custom", () => {
  assert.deepEqual(ownerDayCloseRange("today", "2026-12-09"), {
    from: "2026-12-09",
    to: "2026-12-09",
  });
  assert.deepEqual(ownerDayCloseRange("yesterday", "2026-12-09"), {
    from: "2026-12-08",
    to: "2026-12-08",
  });
  assert.deepEqual(ownerDayCloseRange("week", "2026-12-09"), {
    from: "2026-12-07",
    to: "2026-12-09",
  });
  assert.deepEqual(ownerDayCloseRange("month", "2026-12-09"), {
    from: "2026-12-01",
    to: "2026-12-09",
  });
  assert.equal(ownerDayCloseRange("custom", "2026-12-09"), null);
  // Month boundary: yesterday of the 1st is last month's last day.
  assert.deepEqual(ownerDayCloseRange("yesterday", "2026-12-01"), {
    from: "2026-11-30",
    to: "2026-11-30",
  });
  // Sunday belongs to the week that started the Monday before.
  assert.deepEqual(ownerDayCloseRange("week", "2026-12-13"), {
    from: "2026-12-07",
    to: "2026-12-13",
  });
});

test("csv rows carry the screen figures, minus stays minus", () => {
  const rows = ownerDayCloseCsvRows({
    from: "2026-12-09",
    to: "2026-12-09",
    branchLabel: "All branches",
    bills: 7,
    grossPaisa: 1077200,
    discountPaisa: 16000,
    totalSalePaisa: 1061200,
    returnsCount: 1,
    returnsPaisa: 59500,
    voidsCount: 0,
    voidsPaisa: 0,
    cashPaisa: -7500,
    cardPaisa: 536700,
    cardBankName: "Card Bank",
    bankTransferPaisa: 532000,
    bankName: "MEEZAN",
    creditPaisa: 0,
    jazzcashPaisa: 0,
    easypaisaPaisa: 0,
    codPaisa: 0,
    expensesPaisa: 0,
    supplierPaymentsPaisa: 1069500,
    customerReceiptsPaisa: 0,
    grossProfitPaisa: 200000,
    marginPercent: 18.8,
    floatPaisa: 0,
    cashYouShouldHavePaisa: -7500,
    countedPaisa: null,
    variancePaisa: null,
    banks: [
      { name: "Card Bank", channel: "Card", balancePaisa: 1359200 },
      { name: "MEEZAN", channel: "Bank", balancePaisa: 72000 },
    ],
    khataReceivablePaisa: 1478000,
    supplierPayablePaisa: 20392700,
    branches: [
      {
        name: "Branch 1",
        bills: 7,
        totalPaisa: 1061200,
        cashPaisa: -7500,
        cardPaisa: 536700,
        bankTransferPaisa: 532000,
        creditPaisa: 0,
      },
    ],
    counters: [
      {
        branchName: "Branch 1",
        counterNo: 1,
        bills: 7,
        totalPaisa: 1061200,
        cashPaisa: -7500,
      },
    ],
  });
  const flat = rows.map((r) => r.join("|"));
  assert.ok(flat.includes("How the sale was paid|Cash|-75.00"));
  assert.ok(flat.includes("How the sale was paid|Card — Card Bank|5367.00"));
  assert.ok(
    flat.includes("How the sale was paid|Bank Transfer — MEEZAN|5320.00"),
  );
  assert.ok(flat.includes("Cash drawer|Cash you should have|-75.00"));
  assert.ok(flat.includes("Bank balances|Card Bank (Card)|13592.00"));
  assert.ok(flat.includes("Bank balances|MEEZAN (Bank)|720.00"));
  // Zero tenders stay off the export, like the screen.
  assert.ok(!flat.some((r) => r.includes("JazzCash")));
});
