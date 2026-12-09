// Deleted / Edited Bill Audit (owner Dec 9, 2026, Nimbus copy
// 4/5) — pure-logic tests: type labels, totals, plain-words
// summaries and the edited-bill line diff.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BILL_AUDIT_ACTION_TYPES,
  BILL_AUDIT_TYPE_LABELS,
  billChangeSummary,
  differencePaisa,
  editedBillSummary,
  isBillAuditType,
  returnLinesSummary,
  summarizeBillAuditTotals,
  type BillAuditRow,
} from "./retail-bill-audit.ts";
import { billAuditExportTable } from "./retail-export.ts";
import { isRetailExportKind } from "./retail-csv.ts";
import { findReport, searchReportGroups } from "./retail-reports-hub.ts";

function row(partial: Partial<BillAuditRow>): BillAuditRow {
  return {
    id: "x",
    type: "voided",
    sale_id: "s",
    bill_ref: "ABCD1234",
    bill_at: "2026-12-09T05:00:00.000Z",
    changed_at: "2026-12-09T06:00:00.000Z",
    cashier_id: null,
    cashier_name: "Cashier One",
    actor_id: null,
    actor_name: "Owner",
    approver_name: null,
    branch_id: null,
    branch_name: "Branch 1",
    customer_name: null,
    items_count: 2,
    before_paisa: 10000,
    after_paisa: 0,
    difference_paisa: -10000,
    reason: "Wrong bill",
    change_summary: "Whole bill voided — stock put back",
    payment_label: "Cash",
    return_no: null,
    has_snapshot: true,
    ...partial,
  };
}

test("bill audit types + labels cover voided/return/deleted/edited", () => {
  assert.equal(BILL_AUDIT_TYPE_LABELS.voided, "Voided");
  assert.equal(BILL_AUDIT_TYPE_LABELS.return_adjusted, "Return-adjusted");
  assert.equal(BILL_AUDIT_TYPE_LABELS.deleted, "Deleted");
  assert.equal(BILL_AUDIT_TYPE_LABELS.edited, "Edited");
  assert.ok(isBillAuditType("voided"));
  assert.ok(!isBillAuditType("completed"));
  assert.equal(BILL_AUDIT_ACTION_TYPES["retail.sale.void"], "voided");
  assert.equal(BILL_AUDIT_ACTION_TYPES["retail.sale.delete"], "deleted");
  assert.equal(BILL_AUDIT_ACTION_TYPES["retail.sale.edit"], "edited");
});

test("totals: voided + return + deleted stop counting, edited is a difference", () => {
  const totals = summarizeBillAuditTotals([
    row({ type: "voided", before_paisa: 10000, after_paisa: 0, difference_paisa: -10000 }),
    row({ type: "return_adjusted", before_paisa: 10000, after_paisa: 7500, difference_paisa: -2500 }),
    row({ type: "deleted", before_paisa: 5000, after_paisa: 0, difference_paisa: -5000 }),
    row({ type: "edited", before_paisa: 10000, after_paisa: 12000, difference_paisa: 2000 }),
    row({ type: "voided", before_paisa: null, after_paisa: null, difference_paisa: null }),
  ]);
  assert.equal(totals.rows, 5);
  assert.equal(totals.voided_count, 2);
  assert.equal(totals.voided_paisa, 10000);
  assert.equal(totals.return_count, 1);
  assert.equal(totals.return_paisa, 2500);
  assert.equal(totals.deleted_paisa, 5000);
  assert.equal(totals.edited_count, 1);
  assert.equal(totals.edited_difference_paisa, 2000);
  assert.equal(totals.removed_paisa, 17500);
});

test("difference is null when either side is unknown — never guessed", () => {
  assert.equal(differencePaisa(10000, 0), -10000);
  assert.equal(differencePaisa(null, 0), null);
  assert.equal(differencePaisa(10000, null), null);
});

test("plain-words summaries", () => {
  assert.match(
    billChangeSummary({ type: "voided", itemsCount: 3, creditReversedPaisa: 500 }),
    /Whole bill voided.*3 item lines.*customer balance reduced/,
  );
  assert.match(
    billChangeSummary({
      type: "return_adjusted",
      itemsCount: null,
      returnNo: "RET-7",
      linesSummary: "2 × TAPAL JAR 200G",
      refundPaisa: 100,
    }),
    /Return RET-7.*2 × TAPAL JAR 200G.*cash refunded.*stock put back/,
  );
  assert.match(
    billChangeSummary({ type: "deleted", itemsCount: null }),
    /Bill deleted/,
  );
});

test("return lines summary caps at three lines", () => {
  assert.equal(
    returnLinesSummary([
      { product_name: "A", qty: 2 },
      { product_name: "B", qty: 1.5 },
      { product_name: "C", qty: 1 },
      { product_name: "D", qty: 1 },
    ]),
    "2 × A, 1.5 × B, 1 × C +1 more",
  );
  assert.equal(returnLinesSummary([]), null);
});

test("edited bill summary names added/removed/qty/price changes", () => {
  const summary = editedBillSummary(
    [
      { product_name: "Rice 1KG", qty: 2, unit_price_paisa: 50000, line_total_paisa: 100000 },
      { product_name: "Sugar 1KG", qty: 1, unit_price_paisa: 15000, line_total_paisa: 15000 },
      { product_name: "Tea 200G", qty: 1, unit_price_paisa: 20000, line_total_paisa: 20000 },
    ],
    [
      { product_name: "Rice 1KG", qty: 3, unit_price_paisa: 50000, line_total_paisa: 150000 },
      { product_name: "Tea 200G", qty: 1, unit_price_paisa: 22000, line_total_paisa: 22000 },
      { product_name: "Oil 1L", qty: 1, unit_price_paisa: 60000, line_total_paisa: 60000 },
    ],
  );
  assert.match(summary, /Rice 1KG qty 2 → 3/);
  assert.match(summary, /Tea 200G price changed/);
  assert.match(summary, /added 1 × Oil 1L/);
  assert.match(summary, /removed 1 × Sugar 1KG/);
});

test("export table mirrors the screen rows + totals", () => {
  const rows = [
    row({}),
    row({
      id: "y",
      type: "return_adjusted",
      before_paisa: 10000,
      after_paisa: 7500,
      difference_paisa: -2500,
      return_no: "RET-7",
      actor_name: null,
    }),
  ];
  const table = billAuditExportTable(
    rows,
    summarizeBillAuditTotals(rows),
    "2026-12-01",
    "2026-12-09",
  );
  assert.equal(table.title, "Deleted / Edited Bill Audit (B)");
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0][1], "Voided");
  assert.equal(table.rows[1][1], "Return-adjusted");
  assert.equal(table.rows[1][5], "Not recorded");
  assert.match(String(table.rows[0][12]), /−Rs 100\.00/);
  assert.ok(isRetailExportKind("bill-audit"));
});

test("reports hub finds the report by deleted/edited/void keywords", () => {
  assert.ok(findReport("bill-audit"));
  for (const q of ["deleted bill", "edited bill", "void bill audit"]) {
    const hits = searchReportGroups(q).flatMap((g) => g.reports.map((r) => r.id));
    assert.ok(hits.includes("bill-audit"), `search "${q}" must find bill-audit`);
  }
});
