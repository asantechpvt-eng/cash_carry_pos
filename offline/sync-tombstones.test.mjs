// Live -> offline delete propagation planner (owner Dec 27,
// 2026: record-level delete dono taraf, Data Reset alag).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  advanceTombstoneCursor,
  decideTombstone,
  encodeTombstoneCursor,
  orderTombstonesForApply,
  parseSyncStamp,
} from "./sync-tombstones.mjs";

const T = (table, deletedAt, id = "00000000-0000-0000-0000-000000000001") => ({
  id,
  table,
  pk: { id: "11111111-1111-1111-1111-111111111111" },
  deletedAt,
});

test("users and credentials are never deleted by a pulled tombstone", () => {
  assert.equal(decideTombstone(T("users", "2026-12-27T05:00:00.000Z"), "2026-12-20T00:00:00.000Z"), "skip-table");
  assert.equal(decideTombstone(T("user_credentials", "2026-12-27T05:00:00.000Z"), "2026-12-20T00:00:00.000Z"), "skip-table");
  assert.equal(decideTombstone(T("tenants", "2026-12-27T05:00:00.000Z"), null), "skip-table");
});

test("already-gone local row resolves as gone, never an error", () => {
  assert.equal(decideTombstone(T("products", "2026-12-27T05:00:00.000Z"), null), "gone");
});

test("older local row is deleted; a tie also deletes (the delete happened after)", () => {
  assert.equal(decideTombstone(T("products", "2026-12-27T05:00:00.000Z"), "2026-12-27T04:59:59.000Z"), "apply");
  assert.equal(decideTombstone(T("products", "2026-12-27T05:00:00.000Z"), "2026-12-27T05:00:00.000Z"), "apply");
});

test("a local edit newer than the live delete keeps the row", () => {
  assert.equal(decideTombstone(T("customers", "2026-12-27T05:00:00.000Z"), "2026-12-27T05:00:01.000Z"), "keep-newer");
});

test("children delete before parents inside one batch", () => {
  const rows = [
    T("products", "2026-12-27T05:00:00.000Z", "p"),
    T("retail_sale_items", "2026-12-27T05:00:02.000Z", "si"),
    T("product_barcodes", "2026-12-27T05:00:01.000Z", "bc"),
    T("retail_sales", "2026-12-27T05:00:03.000Z", "s"),
    T("customers", "2026-12-27T05:00:04.000Z", "c"),
  ];
  const ordered = orderTombstonesForApply(rows).map((r) => r.id);
  assert.ok(ordered.indexOf("si") < ordered.indexOf("s"), "sale items before the sale");
  assert.ok(ordered.indexOf("bc") < ordered.indexOf("p"), "barcodes before the product");
  assert.equal(ordered[ordered.length - 1], "c", "unranked tables go last");
});

test("cursor advances only over the resolved prefix", () => {
  const rows = [
    T("products", "2026-12-27T05:00:00.000Z", "a"),
    T("products", "2026-12-27T05:01:00.000Z", "b"),
    T("products", "2026-12-27T05:02:00.000Z", "c"),
  ];
  // b unresolved: cursor must stop at a even though c resolved.
  const cur = advanceTombstoneCursor(rows, new Set(["a", "c"]), null);
  assert.deepEqual(cur, { at: "2026-12-27T05:00:00.000Z", id: "a" });
  // All resolved: cursor reaches the end.
  const cur2 = advanceTombstoneCursor(rows, new Set(["a", "b", "c"]), cur);
  assert.deepEqual(cur2, { at: "2026-12-27T05:02:00.000Z", id: "c" });
  // First unresolved: previous cursor returned unchanged.
  const prev = { at: "2026-12-27T04:00:00.000Z", id: "z" };
  assert.deepEqual(advanceTombstoneCursor(rows, new Set(), prev), prev);
});

test("stamp parsing accepts Date objects, ISO and Postgres text with a bare zone", () => {
  const iso = "2026-12-27T00:00:00.000Z";
  assert.equal(parseSyncStamp(new Date(iso)), Date.parse(iso));
  assert.equal(parseSyncStamp(iso), Date.parse(iso));
  assert.equal(
    parseSyncStamp("2026-12-27 05:00:00+05"),
    Date.parse("2026-12-27T05:00:00+05:00"),
  );
  assert.equal(
    parseSyncStamp("2026-12-27 05:00:00.5+05:30"),
    Date.parse("2026-12-27T05:00:00.5+05:30"),
  );
  assert.ok(Number.isNaN(parseSyncStamp("not a date")));
  assert.ok(Number.isNaN(parseSyncStamp(null)));
});

test("cursor codec matches the pull route shape", () => {
  const raw = encodeTombstoneCursor("2026-12-27T05:00:00.000Z", "abc");
  assert.deepEqual(
    JSON.parse(Buffer.from(raw, "base64url").toString("utf8")),
    ["2026-12-27T05:00:00.000Z", "abc"],
  );
});
