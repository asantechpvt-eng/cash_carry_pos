// FBR / PRA invoice-wise tax reports (owner Dec 9, 2026 Nimbus
// copy 5/5) — pure-logic tests. The honesty rules are pinned here:
// tax comes only from stored bill figures, untaxed bills show
// Rs 0, taxable + tax = total on every row, and the not-connected
// wording never claims a live FBR/PRA link.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TAX_NOT_CONNECTED_PILL,
  TAX_OWNER_OWED,
  TAX_REPORT_NOTES,
  isTaxBillFilter,
  isTaxReportAuthority,
  shapeTaxReportRow,
  summarizeTaxReportRows,
  taxPaymentLabel,
  taxReadinessChecklist,
  taxableValuePaisa,
} from "./retail-tax-report.ts";

const base = {
  sale_id: "s1",
  invoice_no: "INV-1",
  invoice_at: "2026-12-09T10:00:00.000Z",
  buyer_name: null,
  branch_id: "b1",
  branch_name: "Branch 1",
  cashier_name: "Cashier",
  payment_method: "cash",
};

test("tax-exclusive bill: taxable is total minus stored tax", () => {
  const r = shapeTaxReportRow({
    ...base,
    tax_rate_percent: 18,
    tax_inclusive: false,
    tax_paisa: 1800,
    total_paisa: 11800,
  });
  assert.equal(r.taxable_paisa, 10000);
  assert.equal(r.taxable_paisa + r.tax_paisa, r.total_paisa);
});

test("tax-inclusive bill: taxable value excludes the tax inside the total", () => {
  const r = shapeTaxReportRow({
    ...base,
    tax_rate_percent: "18",
    tax_inclusive: true,
    tax_paisa: "1800",
    total_paisa: "11800",
  });
  assert.equal(r.taxable_paisa, 10000);
  assert.equal(r.taxable_paisa + r.tax_paisa, r.total_paisa);
});

test("untaxed bill shows tax Rs 0 — never invented", () => {
  const r = shapeTaxReportRow({
    ...base,
    tax_rate_percent: 0,
    tax_inclusive: false,
    tax_paisa: 0,
    total_paisa: 50000,
  });
  assert.equal(r.tax_paisa, 0);
  assert.equal(r.taxable_paisa, 50000);
  assert.equal(r.buyer_tax_id, null);
});

test("taxable value never goes below zero", () => {
  assert.equal(taxableValuePaisa(100, 250), 0);
});

test("totals reconcile: taxable + tax = total, taxed/untaxed split", () => {
  const rows = [
    shapeTaxReportRow({ ...base, tax_rate_percent: 18, tax_inclusive: false, tax_paisa: 1800, total_paisa: 11800 }),
    shapeTaxReportRow({ ...base, sale_id: "s2", tax_rate_percent: 0, tax_inclusive: false, tax_paisa: 0, total_paisa: 50000 }),
    shapeTaxReportRow({ ...base, sale_id: "s3", tax_rate_percent: 5, tax_inclusive: true, tax_paisa: 500, total_paisa: 10500 }),
  ];
  const t = summarizeTaxReportRows(rows);
  assert.equal(t.bills, 3);
  assert.equal(t.taxed_bills, 2);
  assert.equal(t.untaxed_bills, 1);
  assert.equal(t.taxable_paisa, 10000 + 50000 + 10000);
  assert.equal(t.tax_paisa, 2300);
  assert.equal(t.total_paisa, 72300);
  assert.equal(t.taxable_paisa + t.tax_paisa, t.total_paisa);
});

test("authority + bill filter guards", () => {
  assert.equal(isTaxReportAuthority("FBR"), true);
  assert.equal(isTaxReportAuthority("PRA"), true);
  assert.equal(isTaxReportAuthority("SRB"), false);
  assert.equal(isTaxReportAuthority(null), false);
  assert.equal(isTaxBillFilter("taxed"), true);
  assert.equal(isTaxBillFilter("void"), false);
});

test("payment labels are plain English", () => {
  assert.equal(taxPaymentLabel("cash"), "Cash");
  assert.equal(taxPaymentLabel("credit"), "Credit");
  assert.equal(taxPaymentLabel("split"), "Split");
});

test("honest not-connected wording, owner-owed list complete", () => {
  assert.equal(TAX_NOT_CONNECTED_PILL, "Not connected — credentials needed");
  assert.match(TAX_REPORT_NOTES.FBR, /Not connected to FBR/);
  assert.match(TAX_REPORT_NOTES.FBR, /no FBR invoice number or QR/);
  assert.match(TAX_REPORT_NOTES.PRA, /services/);
  assert.match(TAX_REPORT_NOTES.PRA, /sells goods/);
  const owed = TAX_OWNER_OWED.join(" ");
  for (const needle of ["NTN", "STRN", "Digital Invoicing", "POS ID", "PRA"]) {
    assert.ok(owed.includes(needle), `owner-owed list mentions ${needle}`);
  }
});

test("readiness checklist: credentials item is never done in this build", () => {
  const empty = taxReadinessChecklist({
    ntn: null, strn: null, tax_business_name: null,
    tax_business_address: null, fbr_pos_id: null, pra_registration_no: null,
  });
  assert.ok(empty.every((i) => !i.done));
  const filled = taxReadinessChecklist({
    ntn: "1234567-8", strn: "12-34-5678-901-23",
    tax_business_name: "Shop", tax_business_address: "Main Road",
    fbr_pos_id: "123456", pra_registration_no: "PRA-1",
  });
  assert.ok(filled.filter((i) => i.key !== "credentials").every((i) => i.done));
  assert.equal(filled.find((i) => i.key === "credentials")?.done, false);
});

import { taxReportExportTable } from "./retail-export.ts";
import { isRetailExportKind } from "./retail-csv.ts";
import { findReport, searchReportGroups } from "./retail-reports-hub.ts";

test("export table = screen rows/totals, honest subtitle, kinds registered", () => {
  const rows = [
    shapeTaxReportRow({ ...base, tax_rate_percent: 18, tax_inclusive: false, tax_paisa: 1800, total_paisa: 11800 }),
    shapeTaxReportRow({ ...base, sale_id: "s2", invoice_no: "INV-2", tax_rate_percent: 0, tax_inclusive: false, tax_paisa: 0, total_paisa: 50000 }),
  ];
  const table = taxReportExportTable("FBR", rows, summarizeTaxReportRows(rows), "2026-12-01", "2026-12-09");
  assert.equal(table.title, "FBR Sales Tax Report");
  assert.match(table.subtitle ?? "", /Not connected — credentials needed/);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0][6], "Rs 100.00");
  assert.equal(table.rows[0][8], "Rs 18.00");
  assert.equal(table.rows[1][8], "Rs 0.00");
  assert.equal(table.rows[0][3], "Not captured");
  assert.equal(table.totals?.[6], "Rs 600.00");
  assert.equal(table.totals?.[8], "Rs 18.00");
  assert.equal(table.totals?.[9], "Rs 618.00");
  assert.ok(isRetailExportKind("fbr-tax"));
  assert.ok(isRetailExportKind("pra-tax"));
});

test("reports hub finds FBR/PRA reports by keyword", () => {
  assert.ok(findReport("fbr-sales-tax"));
  assert.ok(findReport("pra-sales-tax"));
  const fbr = searchReportGroups("fbr").flatMap((g) => g.reports.map((r) => r.id));
  assert.ok(fbr.includes("fbr-sales-tax"));
  const pra = searchReportGroups("punjab").flatMap((g) => g.reports.map((r) => r.id));
  assert.ok(pra.includes("pra-sales-tax"));
});
