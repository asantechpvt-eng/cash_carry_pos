// Unit tests for the retail Expenses pure rules
// (lib/retail-expenses.ts, Xona full-parity Nov 2026): the 8
// date-filter presets, their ranges, footer labels, and the
// 3-field add-form validation. Run:
// node --test lib/retail-expenses.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXPENSE_FILTERS,
  EXPENSE_FILTER_FOOTER_LABELS,
  EXPENSE_FILTER_LABELS,
  MANUAL_EXPENSE_CATEGORY_SQL,
  buildManualExpenseTotalQuery,
  buildRetailExpensesListQuery,
  formatPKR,
  isExpenseFilter,
  isExpenseFormComplete,
  resolveExpenseFilterRange,
  summarizeRetailExpenseRows,
  validateExpenseForm,
} from "./retail-expenses.ts";

// A Monday mid-month — ranges are calendar bounds, not local time.
const TODAY = "2026-11-09";

test("the eight Xona filter presets exist, in order", () => {
  assert.deepEqual([...EXPENSE_FILTERS], [
    "all",
    "today",
    "yesterday",
    "last7",
    "thisMonth",
    "lastMonth",
    "thisYear",
    "lastYear",
  ]);
  for (const f of EXPENSE_FILTERS) {
    assert.equal(typeof EXPENSE_FILTER_LABELS[f], "string");
    assert.equal(typeof EXPENSE_FILTER_FOOTER_LABELS[f], "string");
  }
  assert.equal(EXPENSE_FILTER_LABELS.thisMonth, "This Month");
  assert.equal(EXPENSE_FILTER_FOOTER_LABELS.today, "TODAY TOTAL EXPENSE");
  assert.equal(
    EXPENSE_FILTER_FOOTER_LABELS.thisMonth,
    "THIS MONTH TOTAL EXPENSE",
  );
  assert.equal(EXPENSE_FILTER_FOOTER_LABELS.all, "ALL TOTAL EXPENSE");
  assert.equal(isExpenseFilter("thisMonth"), true);
  assert.equal(isExpenseFilter("last-30-days"), false);
  assert.equal(isExpenseFilter(""), false);
  assert.equal(isExpenseFilter(null), false);
});

test("preset ranges for a mid-month Monday", () => {
  assert.deepEqual(resolveExpenseFilterRange("all", TODAY), {
    from: null,
    to: null,
  });
  assert.deepEqual(resolveExpenseFilterRange("today", TODAY), {
    from: "2026-11-09",
    to: "2026-11-09",
  });
  assert.deepEqual(resolveExpenseFilterRange("yesterday", TODAY), {
    from: "2026-11-08",
    to: "2026-11-08",
  });
  assert.deepEqual(resolveExpenseFilterRange("last7", TODAY), {
    from: "2026-11-03",
    to: "2026-11-09",
  });
  assert.deepEqual(resolveExpenseFilterRange("thisMonth", TODAY), {
    from: "2026-11-01",
    to: "2026-11-09",
  });
  assert.deepEqual(resolveExpenseFilterRange("lastMonth", TODAY), {
    from: "2026-10-01",
    to: "2026-10-31",
  });
  assert.deepEqual(resolveExpenseFilterRange("thisYear", TODAY), {
    from: "2026-01-01",
    to: "2026-11-09",
  });
  assert.deepEqual(resolveExpenseFilterRange("lastYear", TODAY), {
    from: "2025-01-01",
    to: "2025-12-31",
  });
});

test("preset ranges at month and year boundaries", () => {
  // 1 January: last month / last year cross the year boundary.
  assert.deepEqual(resolveExpenseFilterRange("lastMonth", "2026-01-15"), {
    from: "2025-12-01",
    to: "2025-12-31",
  });
  assert.deepEqual(resolveExpenseFilterRange("yesterday", "2026-01-01"), {
    from: "2025-12-31",
    to: "2025-12-31",
  });
  // February in a leap year has 29 days; last7 crosses into January.
  assert.deepEqual(resolveExpenseFilterRange("lastMonth", "2024-03-10"), {
    from: "2024-02-01",
    to: "2024-02-29",
  });
  assert.deepEqual(resolveExpenseFilterRange("last7", "2024-03-02"), {
    from: "2024-02-25",
    to: "2024-03-02",
  });
  // 1st of a month: this month is a single day.
  assert.deepEqual(resolveExpenseFilterRange("thisMonth", "2026-11-01"), {
    from: "2026-11-01",
    to: "2026-11-01",
  });
});

test("PKR formatting matches Xona's KPI style", () => {
  assert.equal(formatPKR(0), "PKR 0");
  assert.equal(formatPKR(500000), "PKR 5,000");
  assert.equal(formatPKR(12500000), "PKR 125,000");
  assert.equal(formatPKR(38050), "PKR 380.50");
  assert.equal(formatPKR(-100), "PKR -1");
});

test("the add form is complete only when all three fields are valid", () => {
  const valid = { name: "Office Rent", amount: "5000", date: "2026-11-09" };
  assert.deepEqual(validateExpenseForm(valid, TODAY), {});
  assert.equal(isExpenseFormComplete(valid, TODAY), true);
  // A numeric amount (not a string) is accepted too.
  assert.equal(
    isExpenseFormComplete({ name: "Rent", amount: 5000, date: TODAY }, TODAY),
    true,
  );
});

test("save stays disabled while any required field is empty", () => {
  assert.equal(
    isExpenseFormComplete({ name: "", amount: "5000", date: TODAY }, TODAY),
    false,
  );
  assert.equal(
    isExpenseFormComplete({ name: "   ", amount: "5000", date: TODAY }, TODAY),
    false,
  );
  assert.equal(
    isExpenseFormComplete({ name: "Rent", amount: "", date: TODAY }, TODAY),
    false,
  );
  assert.equal(
    isExpenseFormComplete({ name: "Rent", amount: "5000", date: "" }, TODAY),
    false,
  );
  assert.deepEqual(validateExpenseForm(
    { name: "", amount: "", date: "" },
    TODAY,
  ), {
    name: "Enter an expense name.",
    amount: "Enter an amount greater than 0.",
    date: "Pick a valid expense date.",
  });
});

test("form validation rejects bad amounts, long names and bad dates", () => {
  assert.equal(
    validateExpenseForm({ name: "Rent", amount: "0", date: TODAY }, TODAY)
      .amount,
    "Enter an amount greater than 0.",
  );
  assert.equal(
    validateExpenseForm({ name: "Rent", amount: "-50", date: TODAY }, TODAY)
      .amount,
    "Enter an amount greater than 0.",
  );
  assert.equal(
    validateExpenseForm({ name: "Rent", amount: "abc", date: TODAY }, TODAY)
      .amount,
    "Enter an amount greater than 0.",
  );
  assert.equal(
    validateExpenseForm(
      { name: "x".repeat(101), amount: "5000", date: TODAY },
      TODAY,
    ).name,
    "Expense name must be 100 characters or fewer.",
  );
  assert.equal(
    validateExpenseForm(
      { name: "x".repeat(100), amount: "5000", date: TODAY },
      TODAY,
    ).name,
    undefined,
  );
  assert.equal(
    validateExpenseForm({ name: "Rent", amount: "5000", date: "2026-11-10" }, TODAY)
      .date,
    "Expense date cannot be in the future.",
  );
  assert.equal(
    validateExpenseForm({ name: "Rent", amount: "5000", date: "2026-02-30" }, TODAY)
      .date,
    "Pick a valid expense date.",
  );
  assert.equal(
    validateExpenseForm({ name: "Rent", amount: "5000", date: "09-11-2026" }, TODAY)
      .date,
    "Pick a valid expense date.",
  );
});

// ---------------------------------------------------------------------------
// Shared SQL + totals (the dashboard reconciliation, at query level)
// ---------------------------------------------------------------------------

const LIST_COLS = "e.id, e.expense_date::text AS expense_date";

test("the manual-only list query carries the manual predicate", () => {
  const q = buildRetailExpensesListQuery({
    listCols: LIST_COLS,
    from: "2026-11-01",
    to: "2026-11-09",
    manualOnly: true,
  });
  assert.ok(q.text.includes(MANUAL_EXPENSE_CATEGORY_SQL));
  assert.match(q.text, /salaries.*stock purchases/s);
  assert.deepEqual(q.values, ["2026-11-01", "2026-11-09"]);
  assert.match(q.text, /ORDER BY e\.expense_date DESC, e\.created_at DESC/);
});

test("the default list query has no manual predicate (Reports unchanged)", () => {
  const q = buildRetailExpensesListQuery({
    listCols: LIST_COLS,
    from: "2026-11-01",
    to: "2026-11-09",
  });
  assert.equal(q.text.includes("salaries"), false);
  assert.deepEqual(q.values, ["2026-11-01", "2026-11-09"]);
});

test("the manual month-total query is the dashboard KPI definition", () => {
  const q = buildManualExpenseTotalQuery({
    from: "2026-11-01",
    to: "2026-11-09",
  });
  assert.ok(q.text.includes(MANUAL_EXPENSE_CATEGORY_SQL));
  assert.match(q.text, /e\.status = 'active'/);
  assert.match(q.text, /COALESCE\(SUM\(e\.amount_paisa\), 0\)/);
  assert.deepEqual(q.values, ["2026-11-01", "2026-11-09"]);
});

test("dashboard month total equals the Expenses page This Month total", () => {
  // The reconciliation, at the query level: both queries carry
  // the IDENTICAL manual predicate fragment and the identical
  // date bounds, and the page's row fold counts exactly the rows
  // that SUM counts — active manual rows in [from, to]. A canned
  // November: two manual actives (500,000 + 250,000), one voided
  // manual (never counts), one active AUTO row (excluded by the
  // predicate before the fold ever sees it).
  const month = resolveExpenseFilterRange("thisMonth", TODAY);
  assert.deepEqual(month, { from: "2026-11-01", to: "2026-11-09" });
  const listQ = buildRetailExpensesListQuery({
    listCols: LIST_COLS,
    from: month.from ?? "",
    to: month.to ?? "",
    manualOnly: true,
  });
  const sumQ = buildManualExpenseTotalQuery({
    from: month.from ?? "",
    to: month.to ?? "",
  });
  assert.ok(listQ.text.includes(MANUAL_EXPENSE_CATEGORY_SQL));
  assert.ok(sumQ.text.includes(MANUAL_EXPENSE_CATEGORY_SQL));
  assert.deepEqual(listQ.values, sumQ.values);
  // Rows the manual-only list returns (AUTO already excluded):
  const rows = [
    { amount_paisa: 500000, status: "active", category_name: "Other" },
    { amount_paisa: 250000, status: "active", category_name: "Other" },
    { amount_paisa: 99900, status: "voided", category_name: "Other" },
  ];
  const { by_category, total_paisa } = summarizeRetailExpenseRows(rows);
  assert.equal(total_paisa, 750000);
  assert.deepEqual(by_category, [
    { category: "Other", total_paisa: 750000, count: 2 },
  ]);
  // And the dashboard SUM over the same set is 750,000 by the
  // same definition — the two surfaces cannot disagree.
});

test("row totals exclude voided rows but keep them listed", () => {
  const { total_paisa, by_category } = summarizeRetailExpenseRows([
    { amount_paisa: 100000, status: "active", category_name: "Rent" },
    { amount_paisa: 50000, status: "voided", category_name: "Rent" },
    { amount_paisa: 200000, status: "active", category_name: "Other" },
  ]);
  assert.equal(total_paisa, 300000);
  assert.deepEqual(by_category, [
    { category: "Other", total_paisa: 200000, count: 1 },
    { category: "Rent", total_paisa: 100000, count: 1 },
  ]);
});
