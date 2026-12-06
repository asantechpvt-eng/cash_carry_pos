/**
 * Complete expense management (36B, 072) — the pure seams, proven
 * without a database:
 *
 *   - the P&L composition: Sales − Food cost = Gross; Gross −
 *     (manual + salaries) = Net — and stock purchases are NOT an
 *     input to the expense line at all (combineExpenseTotals keeps
 *     them visible but out of pnl_expenses_paisa, the design's
 *     double-counting rule);
 *   - the salary attribution rule: a finalized sheet counts only
 *     when its whole month lies inside the period;
 *   - recurring drafts: due only on/after the template's day, only
 *     while unresolved — the decision that makes lazy generation
 *     idempotent across reads and users;
 *   - draft dates clamp to the month's real length;
 *   - AUTO categories are exactly the two seeded system categories;
 *     a tenant's own same-named category is not auto.
 *
 * The DB halves (seed idempotency, movement/sheet reads) are thin
 * SQL around these seams and are staging-drive territory.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampDayToMonth,
  combineExpenseTotals,
  composePnl,
  isAutoCategory,
  isDraftDue,
  monthBounds,
  monthFullyWithin,
  resolveDraft,
  type RecurringTemplateLike,
} from "./expense-management-core.ts";

test("composePnl: sales − food cost = gross; gross − (manual + salaries) = net", () => {
  const p = composePnl({
    sales_paisa: 1_000_000,
    food_cost_paisa: 300_000,
    manual_expenses_paisa: 150_000,
    salaries_paisa: 200_000,
  });
  assert.equal(p.gross_profit_paisa, 700_000);
  assert.equal(p.expenses_paisa, 350_000);
  assert.equal(p.net_profit_paisa, 350_000);
});

test("composePnl: a loss stays negative and exact", () => {
  const p = composePnl({
    sales_paisa: 100_000,
    food_cost_paisa: 60_000,
    manual_expenses_paisa: 30_000,
    salaries_paisa: 50_000,
  });
  assert.equal(p.net_profit_paisa, -40_000);
});

test("combineExpenseTotals: stock purchases never enter the P&L expense line", () => {
  const t = combineExpenseTotals({
    manual_paisa: 150_000,
    stock_purchases_paisa: 900_000,
    salaries_paisa: 200_000,
  });
  assert.equal(t.stock_purchases_paisa, 900_000); // still visible
  assert.equal(t.pnl_expenses_paisa, 350_000); // manual + salaries only
});

test("monthFullyWithin: the salary-sheet attribution rule", () => {
  // A month view of exactly the sheet's month counts it.
  assert.equal(monthFullyWithin("2026-09", "2026-09-01", "2026-09-30"), true);
  // A period ending mid-month does not (the sheet is a monthly figure).
  assert.equal(monthFullyWithin("2026-09", "2026-09-01", "2026-09-15"), false);
  // A period starting mid-month does not.
  assert.equal(monthFullyWithin("2026-09", "2026-09-10", "2026-10-15"), false);
  // A wider custom range containing the whole month counts it.
  assert.equal(monthFullyWithin("2026-09", "2026-08-15", "2026-10-15"), true);
  // A neighbouring month never leaks in.
  assert.equal(monthFullyWithin("2026-10", "2026-09-01", "2026-09-30"), false);
});

test("monthBounds: leap-aware month ends", () => {
  assert.deepEqual(monthBounds("2026-02"), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(monthBounds("2028-02"), { start: "2028-02-01", end: "2028-02-29" });
  assert.deepEqual(monthBounds("2026-10"), { start: "2026-10-01", end: "2026-10-31" });
});

test("clampDayToMonth: a 31st-of-month template drafts on the real last day", () => {
  assert.equal(clampDayToMonth("2026-02", 31), "2026-02-28");
  assert.equal(clampDayToMonth("2028-02", 31), "2028-02-29");
  assert.equal(clampDayToMonth("2026-10", 5), "2026-10-05");
  assert.equal(clampDayToMonth("2026-10", 31), "2026-10-31");
});

test("isDraftDue: due on the day itself, not before", () => {
  assert.equal(isDraftDue(5, "2026-10-04"), false);
  assert.equal(isDraftDue(5, "2026-10-05"), true);
  assert.equal(isDraftDue(5, "2026-10-21"), true);
  assert.equal(isDraftDue(1, "2026-10-01"), true);
});

const template: RecurringTemplateLike = {
  id: "tpl-1",
  branch_id: "br-1",
  category_id: "cat-rent",
  category_name: "Rent",
  amount_paisa: 4_500_000,
  day_of_month: 5,
  note: "Flat rent",
  paid_from: "bank",
  is_active: true,
};

test("resolveDraft: a due, unresolved template yields exactly one draft shape", () => {
  const d = resolveDraft(template, "2026-10-05", new Set());
  assert.ok(d);
  assert.equal(d.month, "2026-10");
  assert.equal(d.expense_date, "2026-10-05");
  assert.equal(d.amount_paisa, 4_500_000);
  assert.equal(d.paid_from, "bank");
});

test("resolveDraft: idempotent — a resolved month never drafts again", () => {
  // The confirm/dismiss write path stores a resolution row for the
  // month; every later read sees it and produces no draft.
  assert.equal(resolveDraft(template, "2026-10-05", new Set(["2026-10"])), null);
  assert.equal(resolveDraft(template, "2026-10-31", new Set(["2026-10"])), null);
  // Next month is a fresh draft again.
  assert.ok(resolveDraft(template, "2026-11-05", new Set(["2026-10"])));
});

test("resolveDraft: not due before the day, never for a paused template", () => {
  assert.equal(resolveDraft(template, "2026-10-04", new Set()), null);
  assert.equal(
    resolveDraft({ ...template, is_active: false }, "2026-10-05", new Set()),
    null,
  );
});

test("resolveDraft: the draft date clamps for short months", () => {
  const d = resolveDraft(
    { ...template, day_of_month: 31 },
    "2026-02-28",
    new Set(),
  );
  assert.ok(d);
  assert.equal(d.expense_date, "2026-02-28");
});

test("isAutoCategory: only the seeded system categories are auto", () => {
  assert.equal(isAutoCategory({ name: "Salaries", is_system: true }), true);
  assert.equal(isAutoCategory({ name: "Stock Purchases", is_system: true }), true);
  assert.equal(isAutoCategory({ name: "salaries", is_system: true }), true);
  // A tenant's own category with the same name is manual money.
  assert.equal(isAutoCategory({ name: "Salaries", is_system: false }), false);
  // Other system categories (Rent etc.) are ordinary manual expenses.
  assert.equal(isAutoCategory({ name: "Rent", is_system: true }), false);
});
