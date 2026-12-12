// Unit tests for the Audit Stock feature (owner Dec 8, 2026):
// variance math + tones, and the audit body parsers. Redesign
// (owner Dec 12, 2026): blind mode, reason-required applies,
// selected-lines apply, and reversal.
// Run: node --test lib/retail-audit.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  auditVarianceValuePaisa,
  maskAuditLineForBlind,
  parseAdjustmentReason,
  parseApplyAuditBody,
  parseAuditEntriesBody,
  parseCreateAuditBody,
  parseFinalizeAuditBody,
  parseReverseAuditBody,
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

test("parseCreateAuditBody: date defaults to today, remarks optional, blind off by default", () => {
  const parsed = parseCreateAuditBody({}, TODAY);
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.audit_date, TODAY);
  assert.equal(parsed.counted_by, null);
  assert.equal(parsed.remarks, null);
  assert.equal(parsed.branch_id, null);
  assert.equal(parsed.category, null);
  assert.equal(parsed.product_ids, null);
  assert.equal(parsed.blind, false);
});

test("parseCreateAuditBody: blind must be a boolean when given", () => {
  const blind = parseCreateAuditBody({ blind: true }, TODAY);
  assert.ok(!("error" in blind));
  if (!("error" in blind)) assert.equal(blind.blind, true);
  assert.ok("error" in parseCreateAuditBody({ blind: "yes" }, TODAY));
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

test("parseApplyAuditBody: one line, selected lines, or apply-all — never two, reason always required", () => {
  const one = parseApplyAuditBody({ line_id: P1, reason: "Shortage found" });
  assert.ok(!("error" in one));
  if (!("error" in one) && "line_id" in one) {
    assert.equal(one.line_id, P1);
    assert.equal(one.reason, "Shortage found");
  }
  const selected = parseApplyAuditBody({ line_ids: [P1, P2, P1], reason: "Counting error" });
  assert.ok(!("error" in selected));
  if (!("error" in selected) && "line_ids" in selected) assert.deepEqual(selected.line_ids, [P1, P2]);
  const all = parseApplyAuditBody({ all: true, reason: "Surplus found" });
  assert.ok(!("error" in all));
  if (!("error" in all) && "all" in all) assert.equal(all.all, true);
  // Reason is required on every shape.
  assert.ok("error" in parseApplyAuditBody({ line_id: P1 }));
  assert.ok("error" in parseApplyAuditBody({ line_ids: [P1] }));
  assert.ok("error" in parseApplyAuditBody({ all: true }));
  assert.ok("error" in parseApplyAuditBody({ line_id: P1, reason: "   " }));
  assert.ok("error" in parseApplyAuditBody({}));
  assert.ok("error" in parseApplyAuditBody({ line_id: P1, all: true, reason: "Shortage found" }));
  assert.ok("error" in parseApplyAuditBody({ line_id: P1, line_ids: [P2], reason: "Shortage found" }));
  assert.ok("error" in parseApplyAuditBody({ line_ids: [], reason: "Shortage found" }));
  assert.ok("error" in parseApplyAuditBody({ line_ids: ["x"], reason: "Shortage found" }));
  assert.ok("error" in parseApplyAuditBody({ line_id: "x", reason: "Shortage found" }));
});

test("parseAdjustmentReason: trims, refuses empty and over-long", () => {
  assert.equal(parseAdjustmentReason({ reason: "  Theft  " }), "Theft");
  assert.ok(typeof parseAdjustmentReason({}) !== "string");
  assert.ok(typeof parseAdjustmentReason({ reason: "   " }) !== "string");
  assert.ok(typeof parseAdjustmentReason({ reason: "x".repeat(121) }) !== "string");
});

test("parseFinalizeAuditBody: reason required", () => {
  const ok = parseFinalizeAuditBody({ reason: "Counting error" });
  assert.ok(!("error" in ok));
  assert.ok("error" in parseFinalizeAuditBody({}));
  assert.ok("error" in parseFinalizeAuditBody({ reason: "" }));
});

test("parseReverseAuditBody: line + reason required", () => {
  const ok = parseReverseAuditBody({ line_id: P1, reason: "Counting error" });
  assert.ok(!("error" in ok));
  if (!("error" in ok)) assert.equal(ok.line_id, P1);
  assert.ok("error" in parseReverseAuditBody({ line_id: P1 }));
  assert.ok("error" in parseReverseAuditBody({ reason: "Counting error" }));
  assert.ok("error" in parseReverseAuditBody({ line_id: "x", reason: "Counting error" }));
});

test("maskAuditLineForBlind: blind draft hides uncounted lines only", () => {
  const line = { expected_qty: 20, variance_qty: null, value_paisa: null, counted_qty: null };
  assert.equal(maskAuditLineForBlind(line, { blind: true, status: "draft" }).blind_hidden, true);
  assert.equal(maskAuditLineForBlind(line, { blind: false, status: "draft" }).blind_hidden, false);
  assert.equal(maskAuditLineForBlind(line, { blind: true, status: "finalized" }).blind_hidden, false);
  const counted = { ...line, counted_qty: 18, variance_qty: -2, value_paisa: 90000 };
  assert.equal(maskAuditLineForBlind(counted, { blind: true, status: "draft" }).blind_hidden, false);
});
