// Phase B/D5 pure tests — consolidated reports
// (lib/retail-consolidated.ts, spec §3.6). The ties the acceptance
// checks: chain P&L = Σ branches, department sales tie to the day
// total, per-branch stock value + credit outstanding exact, export
// filters filter the rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attributeCreditByBranch,
  expiryAlertsByBranch,
  filterExportRows,
  stockValueByBranch,
  summarizeConsolidatedPnL,
  summarizeDepartmentSales,
} from "./retail-consolidated.ts";

const BRANCHES = [
  { id: "11111111-1111-4111-8111-111111111111", name: "Main Branch" },
  { id: "22222222-2222-4222-8222-222222222222", name: "Branch 2" },
];
const MAIN = BRANCHES[0].id;
const B2 = BRANCHES[1].id;

test("consolidated P&L: split legs land in their own method buckets (Dec 3)", () => {
  const { per_branch, chain } = summarizeConsolidatedPnL({
    sales: [
      {
        branch_id: MAIN,
        branch_name: "Main Branch",
        status: "completed",
        payment_method: "split",
        total_paisa: 180000,
        split_legs: [
          { method: "cash", amountPaisa: 100000 },
          { method: "card", amountPaisa: 50000 },
          { method: "credit", amountPaisa: 30000 },
        ],
      },
      // A split with returns: legs scale to the net total.
      {
        branch_id: MAIN,
        branch_name: "Main Branch",
        status: "completed",
        payment_method: "split",
        total_paisa: 100000,
        returned_paisa: 20000,
        split_legs: [
          { method: "cash", amountPaisa: 60000 },
          { method: "card", amountPaisa: 40000 },
        ],
      },
    ],
    items: [],
    branches: BRANCHES,
  });
  const main = per_branch.find((b) => b.branch_id === MAIN)!;
  assert.equal(main.sales_paisa, 260000);
  assert.equal(main.cash_paisa, 100000 + 48000);
  assert.equal(main.card_paisa, 50000 + 32000);
  assert.equal(main.credit_paisa, 30000);
  assert.equal(chain.cash_paisa, main.cash_paisa);
  // Buckets tie to sales.
  assert.equal(
    main.cash_paisa + main.card_paisa + main.credit_paisa,
    main.sales_paisa,
  );
});

test("consolidated P&L = Σ branches, voids excluded, profit is the estimate", () => {
  const { per_branch, chain } = summarizeConsolidatedPnL({
    sales: [
      { branch_id: MAIN, branch_name: "Main Branch", status: "completed", payment_method: "cash", total_paisa: 100000 },
      { branch_id: MAIN, branch_name: "Main Branch", status: "completed", payment_method: "credit", total_paisa: 50000 },
      { branch_id: B2, branch_name: "Branch 2", status: "completed", payment_method: "card", total_paisa: 80000 },
      { branch_id: B2, branch_name: "Branch 2", status: "void", payment_method: "cash", total_paisa: 99999 },
    ],
    items: [
      { branch_id: MAIN, base_qty: 10, cost_paisa: 5000, line_total_paisa: 100000 },
      { branch_id: MAIN, base_qty: 5, cost_paisa: 6000, line_total_paisa: 50000 },
      { branch_id: B2, base_qty: 8, cost_paisa: 7000, line_total_paisa: 80000 },
    ],
    branches: BRANCHES,
  });
  const main = per_branch.find((b) => b.branch_id === MAIN)!;
  const b2 = per_branch.find((b) => b.branch_id === B2)!;
  assert.equal(main.sales_paisa, 150000);
  assert.equal(main.bills, 2);
  assert.equal(main.cash_paisa, 100000);
  assert.equal(main.credit_paisa, 50000);
  assert.equal(main.profit_estimate_paisa, 150000 - (10 * 5000 + 5 * 6000));
  assert.equal(b2.sales_paisa, 80000);
  assert.equal(b2.bills, 1);
  assert.equal(b2.profit_estimate_paisa, 80000 - 8 * 7000);
  // The chain tie, field by field.
  assert.equal(chain.sales_paisa, main.sales_paisa + b2.sales_paisa);
  assert.equal(chain.bills, main.bills + b2.bills);
  assert.equal(chain.profit_estimate_paisa, main.profit_estimate_paisa + b2.profit_estimate_paisa);
  assert.equal(chain.cash_paisa, main.cash_paisa + b2.cash_paisa);
  assert.equal(chain.card_paisa, b2.card_paisa);
  assert.equal(chain.credit_paisa, main.credit_paisa);
});

test("per-branch stock value is qty × batch cost, summed per branch", () => {
  const rows = stockValueByBranch(
    [
      { branch_id: MAIN, branch_name: "Main Branch", qty_on_hand: 5, cost_paisa: 8000 },
      { branch_id: MAIN, branch_name: "Main Branch", qty_on_hand: 3, cost_paisa: 9000 },
      { branch_id: B2, branch_name: "Branch 2", qty_on_hand: 10, cost_paisa: 7000 },
      { branch_id: B2, branch_name: "Branch 2", qty_on_hand: 0, cost_paisa: 7000 },
    ],
    BRANCHES,
  );
  assert.equal(rows.find((r) => r.branch_id === MAIN)!.stock_value_paisa, 5 * 8000 + 3 * 9000);
  assert.equal(rows.find((r) => r.branch_id === B2)!.stock_value_paisa, 10 * 7000);
  assert.equal(
    rows.reduce((s, r) => s + r.stock_value_paisa, 0),
    5 * 8000 + 3 * 9000 + 10 * 7000,
  );
});

test("per-branch credit: credit sales carry their branch, payments settle oldest lots first", () => {
  const { per_branch, unallocated_paisa, total_outstanding_paisa } =
    attributeCreditByBranch(
      [
        { kind: "credit_sale", amount_paisa: 100000, created_at: "2026-11-01T10:00:00Z", branch_id: MAIN, branch_name: "Main Branch" },
        { kind: "credit_sale", amount_paisa: 80000, created_at: "2026-11-02T10:00:00Z", branch_id: B2, branch_name: "Branch 2" },
        { kind: "payment", amount_paisa: -120000, created_at: "2026-11-03T10:00:00Z", branch_id: null, branch_name: null },
      ],
      BRANCHES,
    );
  // The 120000 payment settles the Main lot (100000) then 20000 of Branch 2.
  assert.equal(per_branch.find((b) => b.branch_id === MAIN)!.outstanding_paisa, 0);
  assert.equal(per_branch.find((b) => b.branch_id === B2)!.outstanding_paisa, 60000);
  assert.equal(unallocated_paisa, 0);
  assert.equal(total_outstanding_paisa, 60000);
  assert.equal(
    per_branch.reduce((s, b) => s + b.outstanding_paisa, 0) + unallocated_paisa,
    total_outstanding_paisa,
  );
});

test("per-branch credit: a payment before any sale is unallocated, never guessed at a branch", () => {
  // An advance payment taken before the customer ever bought.
  const { per_branch, unallocated_paisa, total_outstanding_paisa } =
    attributeCreditByBranch(
      [
        { kind: "payment", amount_paisa: -50000, created_at: "2026-11-01T10:00:00Z", branch_id: null, branch_name: null },
        { kind: "credit_sale", amount_paisa: 30000, created_at: "2026-11-02T10:00:00Z", branch_id: MAIN, branch_name: "Main Branch" },
      ],
      BRANCHES,
    );
  assert.equal(per_branch.find((b) => b.branch_id === MAIN)!.outstanding_paisa, 30000);
  assert.equal(unallocated_paisa, -50000);
  assert.equal(total_outstanding_paisa, -20000);
  assert.equal(
    per_branch.reduce((s, b) => s + b.outstanding_paisa, 0) + unallocated_paisa,
    total_outstanding_paisa,
  );
});

test("department sales tie to the day total; General is the null bucket", () => {
  const { departments, total_sales_paisa } = summarizeDepartmentSales([
    { department_id: "d-grocery", department_name: "Grocery", base_qty: 10, cost_paisa: 5000, line_total_paisa: 90000 },
    { department_id: "d-grocery", department_name: "Grocery", base_qty: 2, cost_paisa: 8000, line_total_paisa: 20000 },
    { department_id: null, department_name: null, base_qty: 1, cost_paisa: 10000, line_total_paisa: 15000 },
  ]);
  assert.equal(total_sales_paisa, 125000);
  assert.equal(
    departments.reduce((s, d) => s + d.sales_paisa, 0),
    total_sales_paisa,
  );
  const grocery = departments.find((d) => d.department_name === "Grocery")!;
  assert.equal(grocery.sales_paisa, 110000);
  assert.equal(grocery.profit_estimate_paisa, 110000 - (10 * 5000 + 2 * 8000));
  assert.equal(departments.find((d) => d.department_name === "General")!.sales_paisa, 15000);
});

test("expiry alerts per branch are valued at batch cost", () => {
  const rows = expiryAlertsByBranch(
    [
      { branch_id: MAIN, branch_name: "Main Branch", expiry_date: "2026-11-01", qty_on_hand: 2, cost_paisa: 8000 },
      { branch_id: MAIN, branch_name: "Main Branch", expiry_date: "2026-11-20", qty_on_hand: 3, cost_paisa: 9000 },
      { branch_id: B2, branch_name: "Branch 2", expiry_date: "2027-06-01", qty_on_hand: 4, cost_paisa: 7000 },
      { branch_id: B2, branch_name: "Branch 2", expiry_date: null, qty_on_hand: 4, cost_paisa: 7000 },
      { branch_id: B2, branch_name: "Branch 2", expiry_date: "2026-11-05", qty_on_hand: 0, cost_paisa: 7000 },
    ],
    BRANCHES,
    "2026-11-09",
    30,
  );
  const main = rows.find((r) => r.branch_id === MAIN)!;
  assert.equal(main.expired_paisa, 2 * 8000);
  assert.equal(main.expiring_soon_paisa, 3 * 9000);
  const b2 = rows.find((r) => r.branch_id === B2)!;
  assert.equal(b2.expired_paisa, 0);
  assert.equal(b2.expiring_soon_paisa, 0);
});

test("export filters: branch + department narrow the rows, all/null passes everything", () => {
  const rows = [
    { branch_id: MAIN, department_ids: ["d-grocery"] },
    { branch_id: MAIN, department_ids: [null] },
    { branch_id: B2, department_ids: ["d-grocery", "d-garments"] },
    { branch_id: B2, department_ids: [] },
  ];
  assert.equal(filterExportRows(rows, {}).length, 4);
  assert.equal(filterExportRows(rows, { branchId: MAIN }).length, 2);
  assert.equal(filterExportRows(rows, { departmentId: "d-grocery" }).length, 2);
  assert.equal(filterExportRows(rows, { branchId: B2, departmentId: "d-grocery" }).length, 1);
  assert.equal(filterExportRows(rows, { departmentId: "general" }).length, 1);
  assert.equal(filterExportRows(rows, { branchId: MAIN, departmentId: "d-garments" }).length, 0);
});

test("returns (C5): P&L nets sales and COGS by the returned amounts", () => {
  const { per_branch, chain } = summarizeConsolidatedPnL({
    sales: [
      { branch_id: MAIN, branch_name: "Main Branch", status: "completed", payment_method: "cash", total_paisa: 100000, returned_paisa: 30000 },
      { branch_id: MAIN, branch_name: "Main Branch", status: "completed", payment_method: "credit", total_paisa: 50000, returned_paisa: 0 },
    ],
    items: [
      { branch_id: MAIN, base_qty: 10, cost_paisa: 5000, line_total_paisa: 100000, returned_base_qty: 3 },
      { branch_id: MAIN, base_qty: 5, cost_paisa: 6000, line_total_paisa: 50000, returned_base_qty: 0 },
    ],
    branches: BRANCHES,
  });
  const main = per_branch.find((b) => b.branch_id === MAIN)!;
  assert.equal(main.sales_paisa, 120000);
  assert.equal(main.cash_paisa, 70000);
  assert.equal(main.credit_paisa, 50000);
  // COGS: (10-3) x 5000 + 5 x 6000 = 65000.
  assert.equal(main.profit_estimate_paisa, 120000 - 65000);
  assert.equal(chain.sales_paisa, 120000);
  assert.equal(chain.profit_estimate_paisa, 55000);
});
