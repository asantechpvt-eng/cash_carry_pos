import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BULK_INGREDIENTS,
  parseBulkEditRequest,
} from "./ingredient-bulk.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const SECTION = "33333333-3333-4333-8333-333333333333";
const VENDOR = "44444444-4444-4444-8444-444444444444";

test("a full change set parses to column-ready changes", () => {
  const r = parseBulkEditRequest({
    ids: [A, B],
    sectionId: SECTION,
    supplierId: VENDOR,
    category: "  Meat  ",
    deactivate: true,
  });
  assert.deepEqual(r, {
    ok: true,
    ids: [A, B],
    changes: {
      section_id: SECTION,
      supplier_id: VENDOR,
      category: "Meat",
      is_active: false,
    },
  });
});

test("null clears a tag; an absent key leaves it alone", () => {
  const cleared = parseBulkEditRequest({ ids: [A], sectionId: null, supplierId: null });
  assert.deepEqual(cleared, {
    ok: true,
    ids: [A],
    changes: { section_id: null, supplier_id: null },
  });
  const onlyCategory = parseBulkEditRequest({ ids: [A], category: "BBQ" });
  assert.deepEqual(onlyCategory, { ok: true, ids: [A], changes: { category: "BBQ" } });
  const clearCategory = parseBulkEditRequest({ ids: [A], category: "" });
  assert.deepEqual(clearCategory, { ok: true, ids: [A], changes: { category: null } });
});

test("duplicate ids collapse, order preserved", () => {
  const r = parseBulkEditRequest({ ids: [B, A, B], deactivate: true });
  assert.deepEqual(r, { ok: true, ids: [B, A], changes: { is_active: false } });
});

test("no ids, bad ids and oversized selections are refused", () => {
  assert.equal(parseBulkEditRequest({ ids: [], sectionId: SECTION }).ok, false);
  assert.equal(parseBulkEditRequest({ sectionId: SECTION }).ok, false);
  assert.equal(parseBulkEditRequest({ ids: "x", sectionId: SECTION }).ok, false);
  assert.equal(parseBulkEditRequest({ ids: ["not-a-uuid"], sectionId: SECTION }).ok, false);
  const tooMany = Array.from({ length: MAX_BULK_INGREDIENTS + 1 }, () => A);
  assert.equal(parseBulkEditRequest({ ids: tooMany, deactivate: true }).ok, false);
});

test("no effective change is refused", () => {
  assert.equal(parseBulkEditRequest({ ids: [A] }).ok, false);
  assert.equal(parseBulkEditRequest({ ids: [A], deactivate: false }).ok, false);
});

test("malformed change values are refused with the field rules", () => {
  assert.equal(parseBulkEditRequest({ ids: [A], sectionId: "abc" }).ok, false);
  assert.equal(parseBulkEditRequest({ ids: [A], supplierId: 42 }).ok, false);
  assert.equal(parseBulkEditRequest({ ids: [A], deactivate: "yes" }).ok, false);
  // Category rides parseCustomFields: over 60 chars is the create rule.
  assert.equal(parseBulkEditRequest({ ids: [A], category: "x".repeat(61) }).ok, false);
});
