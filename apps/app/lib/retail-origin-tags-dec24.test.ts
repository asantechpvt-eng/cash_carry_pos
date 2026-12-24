import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { originTagLabel } from "./retail-origin.ts";
import type { CounterSessionHistoryRow } from "./retail-counter-history.ts";
import {
  buildCounterSessionReportCsv,
  COUNTER_SESSION_REPORT_HEADERS,
} from "./retail-counter-session-report.ts";

// Owner Dec 24, 2026: live aur offline ka data mix na lage —
// har surface par Live/Offline tag saaf nazar aaye. Ye pins usi
// rule ko lock karte hain: bills invoice_series se, sessions
// origin se tag hote hain, aur koi surface tag ke baghair na
// reh jaye.

const src = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

test("origin label — offline sirf offline par, baaki live", () => {
  assert.equal(originTagLabel("offline"), "Offline");
  assert.equal(originTagLabel("live"), "Live");
  assert.equal(originTagLabel(null), "Live");
  assert.equal(originTagLabel(undefined), "Live");
});

test("bill summaries invoice_series carry karte hain (Sales + Recent Bills ka source)", () => {
  const store = src("./retail-sale-store.ts");
  assert.match(store, /s\.invoice_series/);
  assert.match(store, /invoice_series: \(r\.invoice_series as string \| null\) \?\? "live"/);
  const page = src("./retail-sales-page.ts");
  assert.match(page, /invoice_series\?: string \| null/);
});

test("Sales page har bill row par OriginTag lagata hai", () => {
  const sales = src("../app/retail/sales/SalesApp.tsx");
  assert.match(sales, /<OriginTag origin=\{r\.invoice_series\} \/>/);
});

test("Recent Bills popup — list row aur bill detail dono par tag", () => {
  const recent = src("../app/retail/counter/RecentBillsScreen.tsx");
  assert.match(recent, /<OriginTag origin=\{r\.invoice_series\} \/>/);
  assert.match(recent, /<OriginTag origin=\{detail\.invoice_series\} \/>/);
});

test("Session History (Dashboard) shared OriginTag use karta hai", () => {
  const dash = src("../app/retail/dashboard/DashboardApp.tsx");
  assert.match(dash, /<OriginTag origin=\{x\.origin\} \/>/);
});

test("Counter Session Report — screen par tag, CSV mein Origin column", () => {
  const section = src("../app/retail/reports/CounterSessionReportSection.tsx");
  assert.match(section, /<OriginTag origin=\{r\.origin\} \/>/);
  const counterIdx = COUNTER_SESSION_REPORT_HEADERS.indexOf("Counter");
  assert.equal(COUNTER_SESSION_REPORT_HEADERS[counterIdx + 1], "Origin");

  const base = {
    id: "s1",
    branch_id: "b1",
    branch_name: "Branch 1",
    counter_no: 1,
    business_date: "2026-12-24",
    status: "closed",
    opened_by_name: "Counter 1",
    counted_by_name: null,
    opened_at: null,
    closed_at: null,
    opening_float_paisa: 0,
    bills: 1,
    net_sales_paisa: 10000,
    cash_sales_paisa: 10000,
    card_sales_paisa: 0,
    credit_sales_paisa: 0,
    jazzcash_sales_paisa: 0,
    easypaisa_sales_paisa: 0,
    bank_transfer_sales_paisa: 0,
    cash_on_delivery_sales_paisa: 0,
    expected_cash_paisa: 10000,
    counted_cash_paisa: 10000,
    variance_paisa: 0,
    deposit_paisa: 0,
    next_float_paisa: 0,
    expenses_paisa: 0,
    supplier_payments_paisa: 0,
    customer_receipts_paisa: 0,
    receiving_paisa: 0,
    head_office_out_paisa: 0,
    manual_return_refunds_paisa: 0,
    safe_drops_paisa: 0,
    bank_deposits_paisa: 0,
    drawer_expected_paisa: 10000,
  } as unknown as CounterSessionHistoryRow;
  const csv = buildCounterSessionReportCsv(
    [
      { ...base, origin: "live" },
      { ...base, id: "s2", origin: "offline" },
    ],
    () => "Counter 1",
  );
  const lines = csv.trim().split("\r\n");
  assert.match(lines[0], /Counter,Origin,Opened By/);
  assert.match(lines[1], /,Live,/);
  assert.match(lines[2], /,Offline,/);
  // Total row columns aligned (header ke barabar cells).
  const headerCells = lines[0].split(",").length;
  assert.equal(lines[3].split(",").length, headerCells);
});
