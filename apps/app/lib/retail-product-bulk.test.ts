// Bulk product actions (owner Dec 9, 2026 ~08:33 PKT — Stock
// tick boxes + select-all + bulk delete). Pure request-shape
// helpers: ids validated + de-duplicated + capped, actions
// whitelisted, chunking exact for the screen's progress runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BULK_MAX_IDS,
  chunkIds,
  isBulkAction,
  parseBulkIds,
} from "./retail-product-bulk.ts";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

test("parseBulkIds accepts uuids and de-duplicates, order kept", () => {
  assert.deepEqual(parseBulkIds([A, B, A, C, B]), { ids: [A, B, C] });
});

test("parseBulkIds refuses empty / non-array / bad ids", () => {
  assert.ok("error" in parseBulkIds([]));
  assert.ok("error" in parseBulkIds("nope"));
  assert.ok("error" in parseBulkIds([A, "not-a-uuid"]));
  assert.ok("error" in parseBulkIds([A, 42]));
  assert.ok("error" in parseBulkIds(null));
});

test("parseBulkIds caps one request at BULK_MAX_IDS", () => {
  const many = Array.from({ length: BULK_MAX_IDS + 1 }, (_, i) =>
    `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  );
  assert.ok("error" in parseBulkIds(many));
  assert.deepEqual(parseBulkIds(many.slice(0, BULK_MAX_IDS)), {
    ids: many.slice(0, BULK_MAX_IDS),
  });
});

test("isBulkAction whitelists exactly the five actions", () => {
  for (const a of ["preview-delete", "delete", "set-category", "deactivate", "activate"]) {
    assert.equal(isBulkAction(a), true, a);
  }
  for (const a of ["drop", "DELETE", "", null, 7]) {
    assert.equal(isBulkAction(a), false, String(a));
  }
});

test("chunkIds splits exactly, last chunk short", () => {
  const ids = Array.from({ length: 250 }, (_, i) => `id-${i}`);
  const chunks = chunkIds(ids, 100);
  assert.deepEqual(chunks.map((c) => c.length), [100, 100, 50]);
  assert.deepEqual(chunks.flat(), ids);
  assert.deepEqual(chunkIds([], 100), []);
  assert.deepEqual(chunkIds([A]), [[A]]);
});
