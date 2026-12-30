// Tests for lib/retail-export.ts (Phase 5) — the shared export
// helper. The CSV assertions are byte-exact against the pre-Phase-5
// export output, so the refactor to one shared table cannot silently
// change a download; the PDF/XLSX assertions prove the same table
// renders to real files carrying the same figures.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import {
  customerLedgerExportTable,
  customerSalesExportTable,
  customersExportTable,
  cashPositionExportTable,
  expensesExportTable,
  salespersonSalesExportTable,
  dashboardExportTable,
  exportFilename,
  incomeStatementExportTable,
  isRetailExportFormat,
  manualProfitsExportTable,
  monthlyExportTable,
  deadStockExportTable,
  renderCsv,
  renderPdf,
  renderPrintHtml,
  renderXlsx,
  returnItemsExportTable,
  salesExportTable,
  salesReportExportTable,
  stockHealthExportTable,
  supplierPayablesExportTable,
  suppliersExportTable,
  topSellingExportTable,
  transfersExportTable,
  purchaseReturnsExportTable,
} from "./retail-export.ts";
import { buildIncomeStatement } from "./retail-reports-a-suite.ts";

test("one party's ledger export: totals Balance is the final running balance, not 0.00 (Dec 8)", () => {
  const summary = {
    totalBilledPaisa: 1254000,
    salesPendingPaisa: 1254000,
    manualPendingPaisa: 0,
    manualPaidPaisa: 0,
    remainingBalancePaisa: 1254000,
  };
  // Entries arrive newest-first, so the first row carries the final balance.
  const table = customerLedgerExportTable(
    { name: "Bilal Kiryana Store", phone: "03004445556" },
    summary,
    [
      { created_at: "2026-11-18T10:00:00Z", label: "Credit Sale", ref: "—", amount_paisa: 54000, balance_after_paisa: 1254000 },
      { created_at: "2026-10-18T10:00:00Z", label: "Opening Balance", ref: "Opening balance", amount_paisa: 1200000, balance_after_paisa: 1200000 },
    ],
    "All Time",
  );
  assert.equal(table.title, "Customer Ledger (A-03) — Bilal Kiryana Store");
  assert.match(table.subtitle ?? "", /Bilal Kiryana Store/);
  // A-03 columns (Dec 22 plain): positive amounts + Balance Type,
  // never a minus the owner has to decode.
  assert.deepEqual(
    table.columns.map((c) => c.header),
    ["Date", "Type", "Pay Mode", "Ref #", "Description", "Debit (Rs)", "Credit (Rs)", "Balance — To Receive (Rs)", "Balance Type"],
  );
  assert.deepEqual(table.totals, ["", "Total", "", "", "", 1254000, 0, 1254000, "To receive"]);
  // Oldest first: opening row on top, running balance grows down.
  assert.deepEqual(table.rows.map((r) => r[7]), [1200000, 1254000]);
  const csv = renderCsv(table);
  assert.match(csv, /,Total,,,,12540\.00,0\.00,12540\.00,To receive/);
  assert.ok(!csv.includes("-12540"), "no negative balance in CSV");
  // No entries in range: the all-time balance still stands.
  const empty = customerLedgerExportTable(
    { name: "Bilal Kiryana Store", phone: "" },
    summary,
    [],
    "Custom: 1 Dec – 7 Dec 2026",
  );
  assert.deepEqual(empty.totals, ["", "Total", "", "", "", 0, 0, 1254000, "To receive"]);
});

test("sales CSV: a split row's Payment cell carries the tender breakdown (Dec 3)", () => {
  const csv = renderCsv(salesExportTable([
    {
      id: "sale-2", created_at: "2026-12-03T10:00:00.000Z", counter_no: 1,
      cashier_name: "Hannan", customer_name: "Walk-in", status: "completed",
      payment_method: "split",
      split_legs: [
        { method: "cash", amountPaisa: 100000, paymentBankId: null },
        { method: "card", amountPaisa: 50000, paymentBankId: null },
      ],
      rate_type: "retail", item_count: 2,
      subtotal_paisa: 150000, discount_paisa: 0, scheme_discount_paisa: 0,
      loyalty_redeem_paisa: 0, total_paisa: 150000,
    },
  ]));
  assert.match(csv, /Split \(Cash Rs 1,000 · Card Rs 500\)/);
});

test("export formats: csv/pdf/xlsx/print", () => {
  assert.equal(isRetailExportFormat("csv"), true);
  assert.equal(isRetailExportFormat("pdf"), true);
  assert.equal(isRetailExportFormat("xlsx"), true);
  assert.equal(isRetailExportFormat("print"), true);
  assert.equal(isRetailExportFormat("xls"), false);
  assert.match(exportFilename("sales", "pdf"), /^retail-sales-\d{4}-\d{2}-\d{2}\.pdf$/);
});

test("sales CSV carries the per-bill payment detail (split legs)", () => {
  const csv = renderCsv(salesExportTable([
    {
      id: "sale-1", created_at: "2026-11-08T10:00:00.000Z", counter_no: 1,
      cashier_name: "Hannan", customer_name: "Walk-in", status: "completed",
      payment_method: "cash", rate_type: "retail", item_count: 3,
      subtotal_paisa: 130000, discount_paisa: 5000, scheme_discount_paisa: 0,
      loyalty_redeem_paisa: 0, total_paisa: 125000,
    },
    {
      id: "sale-2", created_at: "2026-11-08T11:00:00.000Z", counter_no: 1,
      cashier_name: "Hannan", customer_name: "Walk-in", status: "completed",
      payment_method: "split",
      split_legs: [
        { method: "cash", amountPaisa: 50000, paymentBankId: null },
        { method: "card", amountPaisa: 30000, paymentBankId: null },
      ],
      rate_type: "retail", item_count: 2,
      subtotal_paisa: 80000, discount_paisa: 0, scheme_discount_paisa: 0,
      loyalty_redeem_paisa: 0, total_paisa: 80000,
    },
  ]));
  assert.equal(
    csv,
    "Sale ID,Date/Time,Counter,Cashier,Customer,Status,Payment,Rate,Items,Subtotal (Rs),Discount (Rs),Scheme Discount (Rs),Loyalty Redeem (Rs),Total (Rs)\r\n" +
      "sale-1,2026-11-08T10:00:00.000Z,1,Hannan,Walk-in,completed,cash,retail,3,1300.00,50.00,0.00,0.00,1250.00\r\n" +
      "sale-2,2026-11-08T11:00:00.000Z,1,Hannan,Walk-in,completed,Split (Cash Rs 500 · Card Rs 300),retail,2,800.00,0.00,0.00,0.00,800.00\r\n",
  );
});

test("stock-health CSV keeps the old sections and columns", () => {
  const csv = renderCsv(stockHealthExportTable({
    dead_stock: [{
      sku: "RICE-1", name: "Rice 1kg", stock_qty: 5, stock_value_paisa: 150000,
      last_sale_date: "2026-09-01", days_since_last_sale: 68, units_sold_30d: 0,
    }],
    movers: { fast: [], slow: [] },
    suggested_reorder: [],
  }));
  assert.equal(
    csv,
    "Section,SKU,Product,Stock Qty,Stock Value (Rs),Last Sale,Days Since Last Sale,Units Sold 30d,Suggested Reorder Qty\r\n" +
      "Dead stock,RICE-1,Rice 1kg,5,1500.00,2026-09-01,68,0,\r\n",
  );
});

test("top-selling and monthly tables carry the same figures as the screen rows", () => {
  const top = topSellingExportTable([
    { rank: 1, product_id: "p1", product_name: "Rice 1kg", category: "Grocery", units_sold: 5, bills: 2, avg_price_paisa: 50000, revenue_paisa: 250000, cost_paisa: 150000, profit_paisa: 100000, stock_qty: 3, daily_rate: 0.17, days_cover: 18, reorder_status: "ok" },
  ], 30);
  assert.deepEqual(top.rows, [[1, "Rice 1kg", 5, 2, 50000, 250000, 100000, 3, 0.17, 18, "OK"]]);
  assert.equal(renderCsv(top).split("\r\n")[1], "1,Rice 1kg,5,2,500.00,2500.00,1000.00,3,0.17,18,OK");

  const monthly = monthlyExportTable([
    { month: "2026-01", label: "Jan", revenue_paisa: 150000, cost_paisa: 70000, profit_paisa: 80000, bills: 2 },
    { month: "2026-02", label: "Feb", revenue_paisa: 0, cost_paisa: 0, profit_paisa: 0, bills: 0 },
  ], 2026);
  assert.deepEqual(monthly.totals, ["Total", 150000, 70000, 80000, 2]);
  assert.equal(renderCsv(monthly).split("\r\n")[3], "Total,1500.00,700.00,800.00,2");
});

test("grouped sales-report table carries the day rows plus the totals footer", () => {
  const bucket = (over: Record<string, number>) => ({
    bills: 0, gross_paisa: 0, discount_paisa: 0, total_paisa: 0,
    cash_paisa: 0, card_paisa: 0, credit_paisa: 0, split_paisa: 0,
    jazzcash_paisa: 0, easypaisa_paisa: 0, bank_transfer_paisa: 0, cash_on_delivery_paisa: 0,
    voids_count: 0, voids_paisa: 0, returns_count: 0, returns_paisa: 0, gross_sales_paisa: 0, net_sales_paisa: 0, ...over,
  });
  const table = salesReportExportTable({
    rows: [
      { key: "2026-11-08", date: "2026-11-08", branch_id: null, branch_name: null, counter_no: null, ...bucket({ bills: 2, gross_paisa: 130000, gross_sales_paisa: 125000, net_sales_paisa: 125000, discount_paisa: 5000, total_paisa: 125000, cash_paisa: 125000 }) },
    ],
    totals: bucket({ bills: 2, gross_paisa: 130000, gross_sales_paisa: 125000, net_sales_paisa: 125000, discount_paisa: 5000, total_paisa: 125000, cash_paisa: 125000 }),
  });
  assert.deepEqual(table.rows, [["2026-11-08", 2, 125000, 0, 125000, 5000, 125000, 0, 0, 0, 0, 0, 0, 0]]);
  assert.deepEqual(table.totals, ["Total", 2, 125000, 0, 125000, 5000, 125000, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(renderCsv(table).split("\r\n")[2], "Total,2,1250.00,0.00,1250.00,50.00,1250.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00");
});

test("sales-report profit columns: off = the old table, on = figures + range totals (owner Dec 30, 2026)", () => {
  const bucket = (over: Record<string, number>) => ({
    bills: 0, gross_paisa: 0, discount_paisa: 0, total_paisa: 0,
    cash_paisa: 0, card_paisa: 0, credit_paisa: 0, split_paisa: 0,
    jazzcash_paisa: 0, easypaisa_paisa: 0, bank_transfer_paisa: 0, cash_on_delivery_paisa: 0,
    voids_count: 0, voids_paisa: 0, returns_count: 0, returns_paisa: 0, gross_sales_paisa: 0, net_sales_paisa: 0, ...over,
  });
  const report = {
    rows: [
      { key: "2026-12-29", date: "2026-12-29", branch_id: null, branch_name: null, counter_no: null, ...bucket({ bills: 1, net_sales_paisa: 100000 }) },
      { key: "2026-12-30", date: "2026-12-30", branch_id: null, branch_name: null, counter_no: null, ...bucket({ bills: 1, net_sales_paisa: 50000 }) },
    ],
    totals: bucket({ bills: 2, net_sales_paisa: 150000 }),
  };
  // Off: no profit opts — exactly the 14-column table as before.
  const off = salesReportExportTable(report);
  assert.equal(off.columns.length, 14);
  assert.ok(off.rows.every((r) => r.length === 14));
  assert.equal(off.totals?.length, 14);

  const byDay = new Map([
    ["2026-12-29", { gross_profit_paisa: 30000, margin_percent: 30, loss_paisa: 2000 }],
    ["2026-12-30", { gross_profit_paisa: -5000, margin_percent: -10, loss_paisa: 5000 }],
  ]);
  const totals = { gross_profit_paisa: 25000, margin_percent: 16.7, loss_paisa: 7000 };
  // All three on.
  const on = salesReportExportTable(report, {
    profit: { cols: { profit: true, margin: true, loss: true }, byDay, totals },
  });
  assert.deepEqual(on.columns.slice(14).map((c) => c.key), ["profit_paisa", "margin_percent", "loss_paisa"]);
  assert.deepEqual(on.rows[0].slice(14), [30000, 30, 2000]);
  assert.deepEqual(on.rows[1].slice(14), [-5000, -10, 5000]);
  assert.deepEqual(on.totals?.slice(14), [25000, 16.7, 7000]);
  // Only Margin on — the file carries just that one extra column.
  const marginOnly = salesReportExportTable(report, {
    profit: { cols: { profit: false, margin: true, loss: false }, byDay, totals },
  });
  assert.deepEqual(marginOnly.columns.slice(14).map((c) => c.key), ["margin_percent"]);
  assert.deepEqual(marginOnly.rows[0].slice(14), [30]);
  assert.deepEqual(marginOnly.totals?.slice(14), [16.7]);
});

test("return-items table carries every returned line plus totals", () => {
  const table = returnItemsExportTable([
    {
      return_date: "2026-12-03", return_no: "RET-0007", product_name: "Basmati Rice 5kg",
      unit_name: "Bag", qty: 1, rate_paisa: 185000, amount_paisa: 185000,
      customer_name: "Bilal Kiryana Store", return_type_label: "Bill return", reason: "Damaged bag",
    },
    {
      return_date: "2026-12-03", return_no: "RET-0008", product_name: "Chawal Khula Basmati",
      unit_name: "kg", qty: 2.5, rate_paisa: 38000, amount_paisa: 95000,
      customer_name: "Walking Customer", return_type_label: "Manual return (no bill)", reason: "Wrong item",
    },
  ], "2026-12-03", "2026-12-03");
  assert.equal(table.title, "Return Items Report");
  assert.deepEqual(table.totals, ["", "Total", "", "", 3.5, "", 280000, "", "", ""]);
  const csv = renderCsv(table);
  assert.ok(csv.includes("RET-0007"), "CSV carries the return number");
  assert.ok(csv.includes("1850.00"), "CSV carries the amount returned");
});

test("sales-report subtitle carries the split breakdown when present", () => {
  const bucket = (over: Record<string, number>) => ({
    bills: 0, gross_paisa: 0, discount_paisa: 0, total_paisa: 0,
    cash_paisa: 0, card_paisa: 0, credit_paisa: 0, split_paisa: 0,
    jazzcash_paisa: 0, easypaisa_paisa: 0, bank_transfer_paisa: 0, cash_on_delivery_paisa: 0,
    voids_count: 0, voids_paisa: 0, returns_count: 0, returns_paisa: 0, gross_sales_paisa: 0, net_sales_paisa: 0, ...over,
  });
  const table = salesReportExportTable({
    rows: [],
    totals: bucket({ split_paisa: 80000 }),
    split_breakdown: [
      { label: "Cash", amount_paisa: 50000 },
      { label: "Card", amount_paisa: 30000 },
    ],
  });
  assert.ok(table.subtitle?.includes("Cash Rs 500.00"), "subtitle names the cash portion");
  assert.ok(table.subtitle?.includes("Card Rs 300.00"), "subtitle names the card portion");
  assert.equal(table.totals?.[13], 80000, "Split column total present");
});

test("manual-profits table totals only the listed records", () => {
  const table = manualProfitsExportTable([
    { id: "1", profit_date: "2026-11-01", source: "Side sale", note: null, amount_paisa: 10000, created_by_name: "Owner", created_at: "2026-11-01T00:00:00Z" },
  ], "2026-11-01", "2026-11-30");
  assert.deepEqual(table.totals, ["Total", "", "", 10000, "", "", ""]);
});

test("manual-profits export: Cash Flow column is Cash+ for profit, Cash- for a negative reversal (owner Dec 12, 2026)", () => {
  const table = manualProfitsExportTable([
    { id: "1", profit_date: "2026-11-01", source: "Side sale", note: null, amount_paisa: 10000, created_by_name: "Owner", created_at: "2026-11-01T00:00:00Z" },
    { id: "2", profit_date: "2026-11-02", source: "Correction", note: null, amount_paisa: -2500, created_by_name: "Owner", created_at: "2026-11-02T00:00:00Z" },
  ], "2026-11-01", "2026-11-30");
  assert.equal(table.columns[4].header, "Cash Flow");
  assert.equal(table.rows[0][4], "Cash+");
  assert.equal(table.rows[1][4], "Cash-");
});

test("expenses export: Cash Flow column is Cash- for a cash expense, — for bank/card (owner Dec 12, 2026)", () => {
  const table = expensesExportTable([
    { expense_date: "2026-11-01", category_name: "Marketing", account_name: "Marketing Expense", branch_name: "Branch 1", amount_paisa: 50000, paid_from: "cash", note: null, status: "active", created_by_name: "Owner" },
    { expense_date: "2026-11-01", category_name: "Rent", account_name: "Rent", branch_name: "Branch 1", amount_paisa: 100000, paid_from: "bank", note: null, status: "active", created_by_name: "Owner" },
  ], "2026-11-01", "2026-11-30");
  assert.equal(table.columns[6].header, "Cash Flow");
  assert.equal(table.rows[0][6], "Cash-");
  assert.equal(table.rows[1][6], "—");
  assert.equal(table.totals!.length, table.columns.length);
});

test("cash-position export: in/out column headers carry Cash+/Cash- (owner Dec 12, 2026)", () => {
  const table = cashPositionExportTable([
    { date: "2026-11-01", float_paisa: 10000, cash_sales_paisa: 50000, split_cash_paisa: 0, customer_receipts_paisa: 0, cash_refunds_paisa: 0, supplier_payments_paisa: 0, expenses_paisa: 0, safe_drops_paisa: 0, bank_deposits_paisa: 0, expected_closing_paisa: 60000, counted_cash_paisa: 60000, variance_paisa: 0 },
  ], "2026-11-01", "2026-11-30");
  const headers = table.columns.map((c) => c.header);
  assert.ok(headers.some((h) => h.includes("Cash Sales — Cash+")));
  assert.ok(headers.some((h) => h.includes("Cash Refunds — Cash-")));
  assert.ok(headers.some((h) => h.includes("Bank Deposits — Cash-")));
});

test("PDF renders a real %PDF file carrying the title and a money figure", () => {
  const pdf = renderPdf(monthlyExportTable([
    { month: "2026-01", label: "Jan", revenue_paisa: 150000, cost_paisa: 70000, profit_paisa: 80000, bills: 2 },
  ], 2026));
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.length > 1000);
  const text = pdf.toString("latin1");
  assert.ok(text.includes("Monthly Sales"), "PDF must carry the report title");
  assert.ok(text.includes("1,500"), "PDF must carry the Rs 1,500.00 revenue figure");
});

test("A-01 PDF: subtitle wraps whole, table carries Record Type + variance, Net income highlighted", () => {
  // The owner's live Dec 1–12, 2026 figures (screenshot Dec 12):
  // gross 254,371 − discounts 1,443.50 − returns 1,475 − receipt adj 5
  // = net revenue 251,447.50; − COGS 205,489.60 = gross profit 45,957.90;
  // − expenses 5,060 (Marketing 5,000 + Cash Shortage 50 + Misc 10)
  // + manual profits 10 = net income 40,907.90.
  const stmt = buildIncomeStatement({
    bills: 0,
    gross_paisa: 25_437_100,
    discount_paisa: 144_350,
    scheme_discount_paisa: 0,
    loyalty_redeem_paisa: 0,
    returns_paisa: 147_500,
    tax_paisa: 0,
    adjustments_paisa: -500,
    cogs_paisa: 20_548_960,
    cogs_returned_paisa: 0,
    expenses_by_category: [
      { category: "Marketing", total_paisa: 500_000 },
      { category: "Cash Shortage", total_paisa: 5_000 },
      { category: "Miscellaneous", total_paisa: 1_000 },
    ],
    manual_profits_paisa: 1_000,
    stock_audit_variance_paisa: 0,
    stock_audit_shortage_paisa: 0,
    stock_audit_surplus_paisa: 0,
    cash_shortage_paisa: 5_000,
    cash_extra_paisa: 0,
  });
  assert.equal(stmt.net_income_paisa, 4_090_790, "net income must tie to the owner's figures");
  const table = incomeStatementExportTable(stmt.lines, "2026-12-01", "2026-12-12");
  const netIdx = table.rows.findIndex((r) => r[0] === "Net income");
  assert.ok(netIdx >= 0);
  assert.equal(table.rows[netIdx][2], 4_090_790);
  assert.equal(table.rowFlags?.[netIdx]?.highlight, true, "Net income row is highlighted in the PDF");
  assert.equal(table.rowFlags?.[netIdx]?.bold, true);
  assert.ok(table.rows.some((r) => r[0] === "Stock audit variance"), "variance line present");
  assert.ok(table.rows.some((r) => r[0] === "Less: Cash Shortage"), "shortage line present");
  const pdf = renderPdf(table);
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  const text = pdf.toString("latin1");
  assert.ok(text.includes("Record Type"), "PDF must carry the Record Type column");
  assert.ok(text.includes("Stock audit variance"), "PDF must carry the variance line");
  assert.ok(text.includes("Net income"), "PDF must carry Net income");
  assert.ok(text.includes("40,907.90"), "PDF must carry the Rs 40,907.90 net income figure");
  // The whole subtitle must be emitted (its tail, "net of returns.",
  // used to run off the page edge) …
  assert.ok(text.includes("net of returns"), "PDF must carry the subtitle tail");
  // … and a negative money figure must be drawn in red, not black.
  assert.match(text, /0\.86\d* 0\.14\d* 0\.14\d* rg/, "negative money must use the red text colour");
});

// Owner Dec 12, 2026: the downloaded Sales Report by Day PDF showed
// overlapping headers and amounts cut to "Rs ...". A 13-column table
// must go landscape, keep every money figure whole, and never
// truncate a cell with an ellipsis.
test("PDF wide table goes landscape and keeps full money figures", () => {
  const bucket = (over: Record<string, number>) => ({
    bills: 0, gross_paisa: 0, discount_paisa: 0, total_paisa: 0,
    cash_paisa: 0, card_paisa: 0, credit_paisa: 0, split_paisa: 0,
    jazzcash_paisa: 0, easypaisa_paisa: 0, bank_transfer_paisa: 0, cash_on_delivery_paisa: 0,
    voids_count: 0, voids_paisa: 0, returns_count: 0, returns_paisa: 0, gross_sales_paisa: 0, net_sales_paisa: 0, ...over,
  });
  const table = salesReportExportTable({
    rows: [{
      key: "2026-12-12",
      date: "2026-12-12",
      branch_id: null,
      branch_name: "Branch 1",
      counter_no: 1,
      ...bucket({
        bills: 31, gross_paisa: 1234567890, gross_sales_paisa: 1234567890, net_sales_paisa: 1234401890, discount_paisa: 16000, total_paisa: 1234401890,
        cash_paisa: 532000, card_paisa: 342000, credit_paisa: 0,
        bank_transfer_paisa: 532000, cash_on_delivery_paisa: 28000, split_paisa: 0,
      }),
    }],
    totals: bucket({
      bills: 31, gross_paisa: 1234567890, gross_sales_paisa: 1234567890, net_sales_paisa: 1234401890, discount_paisa: 16000, total_paisa: 1234401890,
      cash_paisa: 532000, card_paisa: 342000, bank_transfer_paisa: 532000,
      cash_on_delivery_paisa: 28000,
    }),
  });
  const pdf = renderPdf(table);
  const text = pdf.toString("latin1");
  assert.ok(text.includes("MediaBox [0 0 841.88"), "14-column report must be landscape A4");
  assert.ok(text.includes("12,345,678.90"), "largest gross figure must be whole, never cut to Rs ...");
  assert.ok(text.includes("5,320"), "cash figure must be whole");
  assert.ok(text.includes("280"), "cash-on-delivery figure must be whole");
  assert.ok(!text.includes("\u2026"), "no cell may be truncated with an ellipsis");
  assert.ok(!text.includes("Rs ..."), "no amount may render as Rs ...");
});

test("PDF narrow table stays portrait", () => {
  const pdf = renderPdf(monthlyExportTable([
    { month: "2026-01", label: "Jan", revenue_paisa: 150000, cost_paisa: 70000, profit_paisa: 80000, bills: 2 },
  ], 2026));
  const text = pdf.toString("latin1");
  assert.ok(text.includes("MediaBox [0 0 595.27"), "5-column report must stay portrait A4");
});

// Owner Dec 12, 2026: the A-01 PDF was "fzoll" — subtitle cut,
// table half-width, minus amounts black, Net income not
// highlighted, and the old "Manual profits" name.
test("A-01 PDF carries Other Income, bold subtotal rows, whole subtitle", () => {
  const table = incomeStatementExportTable([
    { label: "Gross sales", amount_paisa: 25437100, record_type: "Sale" },
    { label: "Less: Discounts", amount_paisa: -144350, record_type: "Sale" },
    { label: "Net revenue", amount_paisa: 25144750, bold: true, record_type: "Total" },
    { label: "Less: Cost of goods sold", amount_paisa: -20548960, record_type: "Sale" },
    { label: "Gross profit", amount_paisa: 4595790, bold: true, record_type: "Total" },
    { label: "Less: Marketing", amount_paisa: -500000, record_type: "Expense" },
    { label: "Total expenses", amount_paisa: -506000, bold: true, record_type: "Total" },
    { label: "Add: Manual profits", amount_paisa: 1000, record_type: "Manual Profit" },
    { label: "Net income", amount_paisa: 4090790, bold: true, record_type: "Total" },
  ], "2026-12-01", "2026-12-12");
  assert.deepEqual(
    table.rows.map((r) => r[0]),
    ["Gross sales", "Less: Discounts", "Net revenue", "Less: Cost of goods sold",
      "Gross profit", "Less: Marketing", "Total expenses", "Add: Other Income", "Net income"],
    "PDF uses the new Other Income name, never Manual profits",
  );
  assert.deepEqual(
    table.rowFlags?.map((f) => f.bold === true),
    [false, false, true, false, true, false, true, false, true],
    "subtotal lines are flagged for the shaded bold band",
  );
  assert.equal(table.rowFlags?.[8]?.highlight, true, "Net income row is highlighted");
  assert.equal(table.rows[3][1], "Sale", "Record Type column carries the line kind");
  const pdf = renderPdf({ ...table, shopName: "Alkareem Cash and Carry" });
  const text = pdf.toString("latin1");
  assert.ok(text.includes("Alkareem Cash and Carry"), "shop name heads the PDF");
  assert.ok(text.includes("Add: Other Income"), "PDF shows Other Income");
  assert.ok(!text.includes("Manual profits"), "old name must not appear anywhere in the PDF");
  assert.ok(text.includes("Revenue is ex-tax"), "subtitle start present");
  assert.ok(text.includes("net of returns."), "subtitle end present — nothing cut off");
  assert.ok(text.includes("-Rs 1,443.50"), "minus amount keeps its minus sign, whole");
  assert.ok(text.includes("Rs 40,907.90"), "net income figure whole");
  assert.ok(!text.includes("\u2026"), "no cell truncated with an ellipsis");
});

test("Excel renders a real .xlsx whose cells hold the same figures as numbers", async () => {
  const xlsx = await renderXlsx(topSellingExportTable([
    { rank: 1, product_id: "p1", product_name: "Rice 1kg", category: "Grocery", units_sold: 5, bills: 2, avg_price_paisa: 50000, revenue_paisa: 250000, cost_paisa: 150000, profit_paisa: 100000, stock_qty: 3, daily_rate: 0.17, days_cover: 18, reorder_status: "ok" },
  ], 30));
  assert.equal(xlsx.subarray(0, 2).toString("latin1"), "PK");
  const wb = XLSX.read(xlsx, { type: "buffer" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][];
  const headerIdx = rows.findIndex((r) => r[0] === "Rank");
  assert.ok(headerIdx >= 0, "header row present");
  assert.deepEqual(rows[headerIdx], ["Rank", "Product", "Units Sold", "Bills", "Avg Price (Rs)", "Revenue (Rs)", "Profit (est.) (Rs)", "Current Stock", "Daily Sale", "Days Cover", "Status"]);
  // Money cells are numeric rupees, not text — the sheet can be summed.
  assert.deepEqual(rows[headerIdx + 1], [1, "Rice 1kg", 5, 2, 500, 2500, 1000, 3, 0.17, 18, "OK"]);
});

test("dashboard table carries the screen's summary, branches and recent sales", () => {
  const table = dashboardExportTable({
    date: "2026-11-24",
    branch_label: "All branches",
    today_bills: 3,
    today_total_paisa: 450000,
    today_gross_paisa: 470000,
    today_discount_paisa: 20000,
    today_cash_paisa: 300000,
    today_card_paisa: 100000,
    today_credit_paisa: 50000,
    today_split_paisa: 0,
    gross_profit_estimate_paisa: 120000,
    month_total_sale_paisa: 9000000,
    month_total_profit_estimate_paisa: 2400000,
    month_total_expense_paisa: 800000,
    customers_to_get_paisa: 1254000,
    suppliers_to_give_paisa: 210000,
    stock_value_paisa: 5200000,
    credit_outstanding_paisa: 1300000,
    by_branch: [
      { branch_id: "b1", branch_name: "Main Branch", bills: 2, total_paisa: 300000, cash_paisa: 200000 },
      { branch_id: "b2", branch_name: "Branch 2", bills: 1, total_paisa: 150000, cash_paisa: 100000 },
    ],
    recent_sales: [
      { id: "sale-abcdef01", created_at: "2026-11-24T10:00:00.000Z", branch_name: "Main Branch", counter_no: 1, cashier_name: "Hannan", payment_method: "cash", total_paisa: 125000 },
    ],
  });
  assert.equal(table.title, "Retail Dashboard");
  assert.deepEqual(
    table.columns.map((c) => c.header),
    ["Section", "Item", "Bills", "Amount (Rs)"],
  );
  // Same figures as the screen: today's total, the profit
  // estimate, the month sale, the Bilal-baseline receivable.
  const byItem = new Map(table.rows.map((r) => [r[1], r]));
  assert.deepEqual(byItem.get("Total sales"), ["Today's summary", "Total sales", 3, 450000]);
  assert.deepEqual(byItem.get("Gross profit (estimate)"), ["Today's summary", "Gross profit (estimate)", "", 120000]);
  assert.deepEqual(byItem.get("Total sale"), ["This month", "Total sale", "", 9000000]);
  assert.deepEqual(byItem.get("Customers to get"), ["Balances", "Customers to get", "", 1254000]);
  assert.deepEqual(byItem.get("Main Branch"), ["Today · Per branch", "Main Branch", 2, 300000]);
  assert.equal(table.rows.filter((r) => r[0] === "Recent sales").length, 1);
  assert.deepEqual(table.totals, ["Today's total", "", 3, 450000]);
  // CSV money stays numeric-friendly (2dp rupees, no symbol).
  const csv = renderCsv(table);
  assert.ok(csv.includes("Total sales,3,4500.00"), "today total in CSV");
  assert.ok(csv.includes("Customers to get,,12540.00"), "receivable in CSV");
});

test("supplier-payables table lists one row per supplier per branch with a branches total", () => {
  const table = supplierPayablesExportTable(
    [
      {
        branch_id: "b1", branch_name: "Main Branch",
        suppliers: [
          { id: "s1", name: "Ali Traders", phone: "03001111111", payable_paisa: 120000 },
          { id: "s2", name: "Bilal Super Store", phone: "03002222222", payable_paisa: 50000 },
        ],
        total_payable_paisa: 170000,
      },
      {
        branch_id: "b2", branch_name: "Branch 2",
        suppliers: [{ id: "s1", name: "Ali Traders", phone: "03001111111", payable_paisa: 55000 }],
        total_payable_paisa: 55000,
      },
    ],
    210000,
    -15000,
  );
  // (Payable everywhere, Nov 2026) Candela naming: the per-branch
  // section is a subsection of the Receivable and Payable Report
  // (A-05) — no invented A-05b code in the user-facing title.
  assert.equal(table.title, "Supplier Payables by Branch");
  assert.deepEqual(table.rows, [
    ["Main Branch", "Ali Traders", "03001111111", 120000],
    ["Main Branch", "Bilal Super Store", "03002222222", 50000],
    ["Branch 2", "Ali Traders", "03001111111", 55000],
  ]);
  assert.deepEqual(table.totals, ["Branches total", "", "", 225000]);
  assert.ok(table.subtitle!.includes("Unattributed"), "subtitle names the legacy remainder");
  const csv = renderCsv(table);
  assert.ok(csv.startsWith("Branch,Supplier,Phone,Payable (Rs)\r\n"));
  assert.ok(csv.includes("Main Branch,Ali Traders,03001111111,1200.00"));
});

test("H customer sales export: CSV rows and totals tie to the screen figures", () => {
  const csv = renderCsv(customerSalesExportTable([
    { customer_name: "Bilal", is_walk_in: false, visits: 1, total_spent_paisa: 200_000, avg_bill_paisa: 200_000, first_visit: "2026-11-21", last_visit: "2026-11-21" },
    { customer_name: "Walking Customer", is_walk_in: true, visits: 2, total_spent_paisa: 45_000, avg_bill_paisa: 22_500, first_visit: "2026-11-20", last_visit: "2026-11-23" },
  ], "2026-11-01", "2026-11-30"));
  const lines = csv.trim().split("\r\n");
  assert.ok(lines.some((l) => l.startsWith("Customer,Visits (Bills),Total Spent (Rs),Avg Bill (Rs),First Visit,Last Visit")), "header row");
  assert.ok(lines.some((l) => l.startsWith("Bilal,1,2000.00,2000.00,2026-11-21,2026-11-21")), "named customer row");
  assert.ok(lines.some((l) => l.startsWith("Walking Customer,2,450.00,225.00,2026-11-20,2026-11-23")), "walk-in row keeps its label");
  assert.ok(lines.some((l) => l.startsWith("Total,3,2450.00,816.67")), "totals row: 3 visits, Rs 2,450 spent, Rs 816.67 avg bill");
});

test("H customer sales export: Excel holds the same figures as numbers", async () => {
  const xlsx = await renderXlsx(customerSalesExportTable([
    { customer_name: "Bilal", is_walk_in: false, visits: 1, total_spent_paisa: 200_000, avg_bill_paisa: 200_000, first_visit: "2026-11-21", last_visit: "2026-11-21" },
  ], "2026-11-01", "2026-11-30"));
  assert.equal(xlsx.subarray(0, 2).toString("latin1"), "PK");
  const wb = XLSX.read(xlsx, { type: "buffer" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][];
  const headerIdx = rows.findIndex((r) => r[0] === "Customer");
  assert.ok(headerIdx >= 0, "header row present");
  assert.deepEqual(rows[headerIdx], ["Customer", "Visits (Bills)", "Total Spent (Rs)", "Avg Bill (Rs)", "First Visit", "Last Visit"]);
  assert.deepEqual(rows[headerIdx + 1], ["Bilal", 1, 2000, 2000, "2026-11-21", "2026-11-21"]);
  assert.deepEqual(rows[headerIdx + 2], ["Total", 1, 2000, 2000, "", ""]);
});

test("C-11 salesperson sales export (188): CSV rows and totals tie to the screen figures", () => {
  const csv = renderCsv(salespersonSalesExportTable([
    { salesperson_name: "Bilal", salesperson_code: "SP1", is_none: false, bills: 2, lines: 3, qty: 6, gross_paisa: 75_000, discount_paisa: 1_000, net_paisa: 74_000 },
    { salesperson_name: "No salesperson", salesperson_code: null, is_none: true, bills: 1, lines: 1, qty: 1, gross_paisa: 10_000, discount_paisa: 0, net_paisa: 10_000 },
  ], "2026-12-01", "2026-12-31"));
  const lines = csv.trim().split("\r\n");
  assert.ok(lines.some((l) => l.startsWith("SP Code,Salesperson,Bills,Lines,Qty Sold,Gross (Rs),Discount (Rs),Net (Rs)")), "header row");
  assert.ok(lines.some((l) => l.startsWith("SP1,Bilal,2,3,6,750.00,10.00,740.00")), "coded salesperson row");
  assert.ok(lines.some((l) => l.startsWith(",No salesperson,1,1,1,100.00,0.00,100.00")), "unattributed row keeps its label");
  assert.ok(lines.some((l) => l.startsWith(",Total,3,4,7,850.00,10.00,840.00")), "totals row");
});

test("directory exports (Dec 7): customers + suppliers tables carry the screen's columns and figures", () => {
  const csv = renderCsv(customersExportTable([
    {
      name: "Bilal", phone: "0321 9998887", phone2: null, email: "b@example.com",
      address: "Station Road", group_name: "Kiryana", customer_type_name: "10 percent",
      customer_type: "regular", credit_limit_paisa: 5000000, outstanding_paisa: 1254000,
      over_limit: false, card_no: null, added_on: "2026-12-01",
    },
  ]));
  const lines = csv.trim().split("\r\n");
  assert.ok(lines[0].startsWith("Customer,Phone,Second Phone,Email,Address,Group,Customer Type,Rate Type,Credit Limit (Rs),Outstanding (Rs),Over Limit,Card No.,Added On"), "customer header row");
  assert.ok(lines[1].startsWith("Bilal,0321 9998887,,b@example.com,Station Road,Kiryana,10 percent,regular,50000.00,12540.00,No,,2026-12-01"), "customer row carries the screen figures");
  const supCsv = renderCsv(suppliersExportTable([
    {
      name: "Ali Traders", contact_name: "Ali", phone: "0300 1112223", email: null,
      address: "Main Bazaar", payable_paisa: 750000, added_on: "2026-11-01",
    },
  ]));
  const supLines = supCsv.trim().split("\r\n");
  assert.ok(supLines[0].startsWith("Supplier,Contact,Phone,Email,Address,Payable (Rs),Added On"), "supplier header row");
  assert.ok(supLines[1].startsWith("Ali Traders,Ali,0300 1112223,,Main Bazaar,7500.00,2026-11-01"), "supplier row carries the screen figures");
});

test("branch transfers export (Dec 8): same item-level rows as the report screen, draft cost blank", () => {
  const table = transfersExportTable([
    {
      transfer_no: "TR-1", created_date: "2026-12-08",
      from_name: "Main Store — Branch 1", to_name: "Main Store — Branch 2",
      status: "received", product_name: "TAPAL JAR 200G", sku: "TAPAL-200",
      category: "Tea", qty: 10, unit_cost_paisa: 45000, value_paisa: 450000,
    },
    {
      transfer_no: "TR-2", created_date: "2026-12-08",
      from_name: "Main Store — Branch 1", to_name: "Main Store — Branch 2",
      status: "draft", product_name: "POINTER", sku: "PTR-1",
      category: null, qty: 5, unit_cost_paisa: null, value_paisa: 0,
    },
  ], "2026-12-01", "2026-12-31");
  // The CSV carries no title row (renderCsv renders headers + rows
  // only); the title + subtitle live on the table (PDF/XLSX show
  // them), so they are asserted here, not on the CSV lines.
  assert.equal(table.title, "Branch Transfers Report");
  assert.equal(table.subtitle, "From 2026-12-01 to 2026-12-31");
  const csv = renderCsv(table);
  const lines = csv.trim().split("\r\n");
  assert.ok(lines.some((l) => l.startsWith("Transfer,Date,From,To,Status,Product,SKU,Category,Qty,Unit Cost (Rs),Value (Rs)")), "header row");
  assert.ok(lines.some((l) => l.startsWith("TR-1,2026-12-08,Main Store — Branch 1,Main Store — Branch 2,received,TAPAL JAR 200G,TAPAL-200,Tea,10,450.00,4500.00")), "received row carries cost + value");
  assert.ok(lines.some((l) => l.startsWith("TR-2,2026-12-08,Main Store — Branch 1,Main Store — Branch 2,draft,POINTER,PTR-1,No category,5,,0.00")), "draft row: no category label, blank unit cost, zero value");
  assert.ok(lines.some((l) => l.startsWith("Total,,,,,,,,15,,4500.00")), "totals row: qty + value");
  const allTime = transfersExportTable([], null, null);
  assert.equal(allTime.subtitle, "All time", "no dates = All time subtitle");
});

test("purchase return export (Dec 13): sent/draft/cancelled claim kept apart, total is sent only", () => {
  const table = purchaseReturnsExportTable([
    {
      return_no: "RTV-2", created_date: "2026-12-13", sent_date: "2026-12-13",
      supplier_name: "AMIN PLASTIC", status: "sent", reason: "return", grn_no: null,
      line_count: 1, total_qty: 1, total_claim_paisa: 49200,
    },
    {
      return_no: "RTV-1", created_date: "2026-12-13", sent_date: null,
      supplier_name: "AMIN PLASTIC", status: "draft", reason: "ES", grn_no: null,
      line_count: 1, total_qty: 1, total_claim_paisa: 49200,
    },
    {
      return_no: "RTV-0", created_date: "2026-12-12", sent_date: null,
      supplier_name: "AMIN PLASTIC", status: "cancelled", reason: null, grn_no: "GRN-9",
      line_count: 2, total_qty: 3, total_claim_paisa: 10000,
    },
  ], "2026-12-01", "2026-12-31");
  assert.equal(table.title, "Purchase Return Report");
  assert.ok(table.subtitle?.includes("Sent claim Rs 492"), "subtitle carries sent claim");
  assert.ok(table.subtitle?.includes("Draft claim Rs 492"), "subtitle carries draft claim apart");
  const csv = renderCsv(table);
  const lines = csv.trim().split("\r\n");
  assert.ok(lines.some((l) => l.startsWith("Return,Date,Sent Date,Supplier,Status,Reason,GRN,Lines,Qty,Claim (Rs)")), "header row");
  assert.ok(lines.some((l) => l.startsWith("RTV-2,2026-12-13,2026-12-13,AMIN PLASTIC,Sent,return,,1,1,492.00")), "sent row");
  assert.ok(lines.some((l) => l.startsWith("RTV-1,2026-12-13,,AMIN PLASTIC,Draft,ES,,1,1,492.00")), "draft row, no sent date");
  assert.ok(lines.some((l) => l.includes("(sent claim only)") && l.endsWith(",492.00")), "totals claim is sent only, never blended");
});

test("section print sheet: only that section, premium margins (Dec 14)", () => {
  const table = deadStockExportTable({
    dead_stock: [
      { sku: "101648", name: "TOYO NASIC GLASS SET 6 PCS", stock_qty: 99, stock_value_paisa: 4870800, last_sale_date: null, days_since_last_sale: null },
    ],
    suggested_reorder: [],
    movers: { fast: [], slow: [] },
  } as never, "No sale in 90 days.");
  const html = renderPrintHtml({ ...table, shopName: "Alkareem Cash and Carry" });
  assert.match(html, /Alkareem Cash and Carry/);
  assert.match(html, /Dead Stock Report/);
  assert.match(html, /TOYO NASIC GLASS SET 6 PCS/);
  assert.doesNotMatch(html, /Suggested reorder|Fast movers|Slow movers|Stock ageing/);
  assert.match(html, /@page \{ size: A4 portrait; margin: 14mm 12mm 16mm;/);
  assert.match(html, /counter\(page\)/);
  assert.match(html, /class="totals"/);
});

test("specific-slice search filters export rows and recomputes totals (Dec 14)", async () => {
  const { filterExportTableBySearch, exceptionsExportTable, missedSalesExportTable } =
    await import("./retail-export.ts");
  const table = {
    title: "Supplier Payments",
    subtitle: "Dec 2026.",
    columns: [
      { key: "supplier", header: "Supplier" },
      { key: "paid", header: "Paid (Rs)", format: "money" as const },
      { key: "margin", header: "Margin %", format: "percent" as const },
    ],
    rows: [
      ["AMIN PLASTIC", 49200, 10],
      ["Ali Traders", 100000, 20],
      ["amin foods", 800, 5],
    ],
    totals: ["Total", 150000, 35],
  };
  const filtered = filterExportTableBySearch(table, "amin");
  assert.equal(filtered.rows.length, 2);
  assert.deepEqual(filtered.totals, ["Total", 50000, ""]);
  assert.match(filtered.subtitle ?? "", /Search: amin · 2 rows/);
  assert.equal(filterExportTableBySearch(table, "  "), table);
  assert.equal(filterExportTableBySearch(table, "nobody").rows.length, 0);

  const exc = exceptionsExportTable(
    [{ business_date: "2026-12-13", cashier_name: "Usman", voids_count: 1, voids_paisa: 500, discounts_count: 2, discounts_paisa: 300, overrides_count: 0, overrides_paisa: 0 }],
    "2026-12-01", "2026-12-14",
  );
  assert.equal(exc.totals?.[3], 500);
  const missed = missedSalesExportTable(
    [{ created_at: "2026-12-13T10:00:00Z", product_name: "TOYO GLASS", qty: "3", note: null, cashier_name: "Usman" }],
    "2026-12-01", "2026-12-14",
  );
  assert.equal(missed.rows[0][1], "TOYO GLASS");
  assert.equal(missed.totals?.[2], 3);
});

test("ledger export plain summary + void row without UUID, figures tie exact (Dec 22)", () => {
  const uuid = "3f9c2b7a-1234-4abc-9def-0123456789ab";
  // Credit sale Rs 12,540, payment Rs 2,540, void adjustment
  // Rs 2,000 removed -> still to receive Rs 8,000 exactly.
  const table = customerLedgerExportTable(
    { name: "Bilal Kiryana Store", phone: "03004445556" },
    {
      totalBilledPaisa: 1054000,
      salesPendingPaisa: 1254000,
      manualPendingPaisa: -200000,
      manualPaidPaisa: 254000,
      remainingBalancePaisa: 800000,
    },
    [
      { created_at: "2026-12-03T10:00:00Z", kind: "adjustment", label: "Adjustment", pay_mode: "—", ref: "AB12CD34", description: `Void of sale ${uuid}: credit reversed`, amount_paisa: -200000, balance_after_paisa: 800000 },
      { created_at: "2026-12-02T10:00:00Z", kind: "payment", label: "Payment", pay_mode: "Cash", ref: "", description: "", amount_paisa: -254000, balance_after_paisa: 1000000 },
      { created_at: "2026-12-01T10:00:00Z", kind: "credit_sale", label: "Credit Sale", pay_mode: "Credit", ref: "AB12CD34", description: "", amount_paisa: 1254000, balance_after_paisa: 1254000 },
    ],
    "All Time",
  );
  // Header summary: plain label, positive amount.
  assert.match(table.subtitle ?? "", /To receive from customer: Rs 8,000 \(all-time\)/);
  assert.match(table.subtitle ?? "", /Debit total minus Credit total = Balance to receive/);
  // Void row: plain Type + Description, no UUID anywhere.
  // Oldest first: credit sale, payment, then the void adjustment.
  assert.equal(table.rows[2][1], "Void Adjustment");
  assert.equal(table.rows[2][4], "Bill voided — amount removed from customer balance");
  const csv = renderCsv(table);
  assert.ok(!csv.includes(uuid), "no UUID in CSV");
  assert.ok(!/credit reversed/i.test(csv), "no internal wording in CSV");
  // Exact tie: Debit 1254000 (credit sale), Credit 254000 payment
  // + 200000 void = 454000; Debit - Credit = 800000 To receive.
  assert.deepEqual(table.totals, ["", "Total", "", "", "", 1254000, 454000, 800000, "To receive"]);
  assert.deepEqual(table.rows[2].slice(5), [0, 200000, 800000, "To receive"]);
  assert.match(csv, /,Total,,,,12540\.00,4540\.00,8000\.00,To receive/);
  assert.ok(!/-8000/.test(csv), "no negative balance in CSV");
  // Print HTML carries the same plain words and figures.
  const print = renderPrintHtml(table);
  assert.match(print, /To receive from customer: Rs 8,000/);
  assert.ok(!print.includes(uuid), "no UUID in print");
});

test("supplier ledger export: positive amounts + Balance Type To pay / Advance (Dec 22)", async () => {
  const { supplierLedgerExportTable } = await import("./retail-export.ts");
  const table = supplierLedgerExportTable(
    { name: "Amin Traders", phone: "" },
    { totalBilledPaisa: 2700000, salesPendingPaisa: 2700000, manualPendingPaisa: 0, manualPaidPaisa: 500000, remainingBalancePaisa: 2200000 },
    [
      { created_at: "2026-12-02T10:00:00Z", kind: "payment", label: "Payment", pay_mode: "Cash", ref: "", description: "", amount_paisa: -500000, balance_after_paisa: 2200000 },
      { created_at: "2026-12-01T10:00:00Z", kind: "purchase", label: "Purchase", pay_mode: "Credit", ref: "GRN-1", description: "", amount_paisa: 2700000, balance_after_paisa: 2700000 },
    ],
    "All Time",
  );
  assert.deepEqual(table.columns.map((c) => c.header).slice(5),
    ["Debit (Rs)", "Credit (Rs)", "Balance — To Pay (Rs)", "Balance Type"]);
  // Oldest first: purchase (Credit) on top, payment (Debit) below.
  assert.deepEqual(table.rows[0].slice(5), [0, 2700000, 2700000, "To pay"]);
  assert.deepEqual(table.rows[1].slice(5), [500000, 0, 2200000, "To pay"]);
  assert.deepEqual(table.totals, ["", "Total", "", "", "", 500000, 2700000, 2200000, "To pay"]);
  const csv = renderCsv(table);
  assert.ok(!/-22000/.test(csv), "no negative balance in supplier CSV");
});
