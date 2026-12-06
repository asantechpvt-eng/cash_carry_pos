// Unit tests for the retail list search filters
// (lib/retail-list-search.ts, Nov 2026): every /retail/* list that
// gained a search box filters by typing, clearing restores the full
// list, and a query that matches nothing returns []. Run:
// node --test lib/retail-list-search.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterBranches,
  filterCategories,
  filterDepartments,
  filterExpenses,
  filterLedgerCustomers,
  filterManualProfits,
  filterPurchaseGrns,
  filterPurchaseReturns,
  filterReportExpenses,
  filterSchemes,
  filterStockAdjustments,
  filterTopSelling,
  matchesQuery,
} from "./retail-list-search.ts";

test("matchesQuery: blank query matches, matching is case-insensitive and trims", () => {
  assert.equal(matchesQuery(["Sugar 1kg"], ""), true);
  assert.equal(matchesQuery(["Sugar 1kg"], "   "), true);
  assert.equal(matchesQuery(["Sugar 1kg"], "sugar"), true);
  assert.equal(matchesQuery(["Sugar 1kg"], "  SUGAR  "), true);
  assert.equal(matchesQuery(["Sugar 1kg"], "1KG"), true);
  assert.equal(matchesQuery(["Sugar 1kg"], "rice"), false);
  assert.equal(matchesQuery(["Sugar", null, undefined], "sugar"), true);
});

test("filterBranches: name, code, address and phone", () => {
  const rows = [
    { name: "Main Branch", code: null, address: "Bahawalpur Road", phone: "03001112233" },
    { name: "Saddar Branch", code: "SADDAR", address: "Saddar Bazaar", phone: null },
  ];
  assert.deepEqual(filterBranches(rows, "").map((r) => r.name), ["Main Branch", "Saddar Branch"]);
  assert.deepEqual(filterBranches(rows, "saddar").map((r) => r.name), ["Saddar Branch"]);
  assert.deepEqual(filterBranches(rows, "0300111").map((r) => r.name), ["Main Branch"]);
  assert.deepEqual(filterBranches(rows, "bahawalpur").map((r) => r.name), ["Main Branch"]);
  assert.deepEqual(filterBranches(rows, "zzz"), []);
  // Clearing restores the full list (the component keeps the full
  // rows and re-filters from them).
  assert.deepEqual(filterBranches(rows, "").map((r) => r.name), [
    "Main Branch",
    "Saddar Branch",
  ]);
});

test("filterCategories: label and raw name", () => {
  const rows = [
    { category: "Grocery", label: "Grocery", product_count: 5, stock_qty: 10, cost_value_paisa: 0, retail_value_paisa: 0, profit_value_paisa: 0 },
    { category: "", label: "Uncategorised", product_count: 1, stock_qty: 2, cost_value_paisa: 0, retail_value_paisa: 0, profit_value_paisa: 0 },
  ];
  assert.deepEqual(filterCategories(rows, "groc").map((r) => r.label), ["Grocery"]);
  assert.deepEqual(filterCategories(rows, "uncategorised").map((r) => r.label), ["Uncategorised"]);
  assert.deepEqual(filterCategories(rows, "zzz"), []);
});

test("filterDepartments: name, code, branch and manager", () => {
  const rows = [
    { name: "Grocery", code: "GROC", branch_name: null, manager_name: "Usman" },
    { name: "Bakery", code: null, branch_name: "Main Branch", manager_name: null },
  ];
  assert.deepEqual(filterDepartments(rows, "groc").map((r) => r.name), ["Grocery"]);
  assert.deepEqual(filterDepartments(rows, "usman").map((r) => r.name), ["Grocery"]);
  assert.deepEqual(filterDepartments(rows, "main branch").map((r) => r.name), ["Bakery"]);
  assert.deepEqual(filterDepartments(rows, "zzz"), []);
});

test("filterExpenses: name (note) and category", () => {
  const rows = [
    { note: "Diesel for generator", category_name: "Fuel" },
    { note: null, category_name: "Rent" },
  ];
  assert.deepEqual(filterExpenses(rows, "diesel").map((r) => r.category_name), ["Fuel"]);
  assert.deepEqual(filterExpenses(rows, "rent").map((r) => r.category_name), ["Rent"]);
  assert.deepEqual(filterExpenses(rows, "zzz"), []);
});

test("filterManualProfits: source, note and recorded-by", () => {
  const rows = [
    { source: "Side sale — counter", note: "Evening cash", created_by_name: "Usman" },
    { source: "Old stock sold", note: null, created_by_name: null },
  ];
  assert.deepEqual(filterManualProfits(rows, "side sale").map((r) => r.source), ["Side sale — counter"]);
  assert.deepEqual(filterManualProfits(rows, "usman").map((r) => r.source), ["Side sale — counter"]);
  assert.deepEqual(filterManualProfits(rows, "zzz"), []);
});

test("filterPurchaseGrns: GRN no, supplier and status", () => {
  const rows = [
    { id: "1", grn_no: "GRN-1", created_at: "", supplier_name: "Ali Traders", status: "received", item_count: 3, total_cost_paisa: 100, received_at: "" },
    { id: "2", grn_no: "GRN-2", created_at: "", supplier_name: "Bilal Sons", status: "draft", item_count: 1, total_cost_paisa: 50, received_at: null },
  ];
  assert.deepEqual(filterPurchaseGrns(rows, "grn-1").map((r) => r.grn_no), ["GRN-1"]);
  assert.deepEqual(filterPurchaseGrns(rows, "bilal").map((r) => r.grn_no), ["GRN-2"]);
  assert.deepEqual(filterPurchaseGrns(rows, "draft").map((r) => r.grn_no), ["GRN-2"]);
  assert.deepEqual(filterPurchaseGrns(rows, "zzz"), []);
});

test("filterTopSelling: product name", () => {
  const rows = [{ product_name: "Sugar 1kg" }, { product_name: "Basmati Rice 5kg" }];
  assert.deepEqual(filterTopSelling(rows, "rice").map((r) => r.product_name), ["Basmati Rice 5kg"]);
  assert.deepEqual(filterTopSelling(rows, ""), rows);
  assert.deepEqual(filterTopSelling(rows, "zzz"), []);
});

test("filterSchemes: name, type label, rule text and status", () => {
  const rows = [
    { id: "1", name: "Weekend Grocery Offer", typeLabel: "Percent off", ruleText: "10% off Grocery", is_active: true },
    { id: "2", name: "Buy 2 Get 1", typeLabel: "Buy X Get Y", ruleText: "Buy 2 get 1 free", is_active: false },
  ];
  assert.deepEqual(filterSchemes(rows, "weekend").map((r) => r.name), ["Weekend Grocery Offer"]);
  assert.deepEqual(filterSchemes(rows, "percent").map((r) => r.name), ["Weekend Grocery Offer"]);
  assert.deepEqual(filterSchemes(rows, "off").map((r) => r.name), ["Weekend Grocery Offer", "Buy 2 Get 1"]);
  assert.deepEqual(filterSchemes(rows, "zzz"), []);
});

test("filterStockAdjustments: product, SKU, reason and note", () => {
  const rows = [
    { product_name: "Sugar 1kg", product_sku: "8964000010011", reason_label: "Damage", note: "Torn bag" },
    { product_name: "Rice 5kg", product_sku: "8964000010028", reason_label: "Expiry", note: null },
  ];
  assert.deepEqual(filterStockAdjustments(rows, "sugar").map((r) => r.product_name), ["Sugar 1kg"]);
  assert.deepEqual(filterStockAdjustments(rows, "8964000010028").map((r) => r.product_name), ["Rice 5kg"]);
  assert.deepEqual(filterStockAdjustments(rows, "expiry").map((r) => r.product_name), ["Rice 5kg"]);
  assert.deepEqual(filterStockAdjustments(rows, "torn").map((r) => r.product_name), ["Sugar 1kg"]);
  assert.deepEqual(filterStockAdjustments(rows, "zzz"), []);
});

test("filterPurchaseReturns: return no, supplier and status", () => {
  const rows = [
    { return_no: "RTV-1", supplier_name: "Ali Traders", status: "draft" },
    { return_no: "RTV-2", supplier_name: "Bilal Sons", status: "sent" },
  ];
  assert.deepEqual(filterPurchaseReturns(rows, "rtv-1").map((r) => r.return_no), ["RTV-1"]);
  assert.deepEqual(filterPurchaseReturns(rows, "bilal").map((r) => r.return_no), ["RTV-2"]);
  assert.deepEqual(filterPurchaseReturns(rows, "sent").map((r) => r.return_no), ["RTV-2"]);
  assert.deepEqual(filterPurchaseReturns(rows, "zzz"), []);
});

test("filterLedgerCustomers: name and phone", () => {
  const rows = [
    { name: "Bilal Super Store", phone: "03004455667" },
    { name: "Raza Kiryana", phone: "03001112233" },
  ];
  assert.deepEqual(filterLedgerCustomers(rows, "bilal").map((r) => r.name), ["Bilal Super Store"]);
  assert.deepEqual(filterLedgerCustomers(rows, "0300111").map((r) => r.name), ["Raza Kiryana"]);
  assert.deepEqual(filterLedgerCustomers(rows, "zzz"), []);
});

test("filterReportExpenses: category, note, account and branch", () => {
  const rows = [
    { category_name: "Fuel", note: "Diesel", account_name: "Cash", branch_name: "Main Branch" },
    { category_name: "Rent", note: null, account_name: "Bank", branch_name: "Saddar Branch" },
  ];
  assert.deepEqual(filterReportExpenses(rows, "diesel").map((r) => r.category_name), ["Fuel"]);
  assert.deepEqual(filterReportExpenses(rows, "saddar").map((r) => r.category_name), ["Rent"]);
  assert.deepEqual(filterReportExpenses(rows, "bank").map((r) => r.category_name), ["Rent"]);
  assert.deepEqual(filterReportExpenses(rows, "zzz"), []);
});
