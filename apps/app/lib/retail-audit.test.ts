// Unit tests for the Audit Stock feature (owner Dec 8, 2026):
// variance math + tones, and the audit body parsers.
// Run: node --test lib/retail-audit.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  auditVarianceValuePaisa,
  parseApplyAuditBody,
  parseAuditEntriesBody,
  parseCreateAuditBody,
  varianceTone,
} from "./retail-audit.ts";

const TODAY = "2026-12-08";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

test("auditVarianceValuePaisa: |variance| x cost, rounded to paisa", () => {
  assert.equal(auditVarianceValuePaisa(-4, 45000), 180000);
  assert.equal(auditVarianceValuePaisa(2, 72500), 145000);
  assert.equal(auditVarianceValuePaisa(0, 10000), 0);
  // Fractional qty: 0.5 x Rs 333.33 = Rs 166.665 -> 16667 paisa.
  assert.equal(auditVarianceValuePaisa(0.5, 33333), 16667);
});

test("varianceTone: loss red, gain green, zero neutral", () => {
  assert.equal(varianceTone(-4), "loss");
  assert.equal(varianceTone(0.5), "gain");
  assert.equal(varianceTone(0), "none");
  assert.equal(varianceTone(null), "none");
});

test("parseCreateAuditBody: date defaults to today, remarks optional", () => {
  const parsed = parseCreateAuditBody({}, TODAY);
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.audit_date, TODAY);
  assert.equal(parsed.counted_by, null);
  assert.equal(parsed.remarks, null);
  assert.equal(parsed.branch_id, null);
  assert.equal(parsed.category, null);
  assert.equal(parsed.product_ids, null);
});

test("parseCreateAuditBody: past date allowed, future refused", () => {
  assert.ok(!("error" in parseCreateAuditBody({ audit_date: "2026-12-01" }, TODAY)));
  const future = parseCreateAuditBody({ audit_date: "2026-12-09" }, TODAY);
  assert.ok("error" in future);
  if ("error" in future) assert.match(future.error, /future/);
  const bad = parseCreateAuditBody({ audit_date: "not-a-date" }, TODAY);
  assert.ok("error" in bad);
});

test("parseCreateAuditBody: counted_by and remarks pass through, empty remarks stay optional", () => {
  const parsed = parseCreateAuditBody(
    { audit_date: "2026-12-08", counted_by: "  Maroof  ", remarks: "  " },
    TODAY,
  );
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.counted_by, "Maroof");
  assert.equal(parsed.remarks, null);
});

test("parseCreateAuditBody: category and product_ids validated", () => {
  const byCategory = parseCreateAuditBody({ category: "Spices" }, TODAY);
  assert.ok(!("error" in byCategory));
  if (!("error" in byCategory)) assert.equal(byCategory.category, "Spices");
  const byIds = parseCreateAuditBody({ product_ids: [P1, P2] }, TODAY);
  assert.ok(!("error" in byIds));
  if (!("error" in byIds)) assert.deepEqual(byIds.product_ids, [P1, P2]);
  assert.ok("error" in parseCreateAuditBody({ product_ids: ["not-a-uuid"] }, TODAY));
  assert.ok("error" in parseCreateAuditBody({ product_ids: [] }, TODAY));
  assert.ok("error" in parseCreateAuditBody({ branch_id: "nope" }, TODAY));
});

test("parseAuditEntriesBody: valid lines, negative and non-finite refused", () => {
  const parsed = parseAuditEntriesBody({
    lines: [
      { line_id: P1, counted_qty: 16 },
      { line_id: P2, counted_qty: 0 },
    ],
  });
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) {
    assert.equal(parsed.lines.length, 2);
    assert.equal(parsed.lines[0].counted_qty, 16);
  }
  assert.ok("error" in parseAuditEntriesBody({ lines: [] }));
  assert.ok("error" in parseAuditEntriesBody({ lines: [{ line_id: P1, counted_qty: -1 }] }));
  assert.ok("error" in parseAuditEntriesBody({ lines: [{ line_id: "x", counted_qty: 1 }] }));
  assert.ok("error" in parseAuditEntriesBody({ lines: [{ line_id: P1 }] }));
  assert.ok("error" in parseAuditEntriesBody({}));
});

test("parseApplyAuditBody: one line or apply-all, never both", () => {
  const one = parseApplyAuditBody({ line_id: P1 });
  assert.ok(!("error" in one));
  if (!("error" in one) && "line_id" in one) assert.equal(one.line_id, P1);
  const all = parseApplyAuditBody({ all: true });
  assert.ok(!("error" in all));
  if (!("error" in all) && "all" in all) assert.equal(all.all, true);
  assert.ok("error" in parseApplyAuditBody({}));
  assert.ok("error" in parseApplyAuditBody({ line_id: P1, all: true }));
  assert.ok("error" in parseApplyAuditBody({ line_id: "x" }));
});
