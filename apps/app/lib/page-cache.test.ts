// Unit tests for the pages-cache prune rule (offline flow fix,
// Oct 2026). Run: node --test lib/page-cache.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGES_CACHE_NAME, stalePagesCaches } from "./page-cache.ts";

test("keeps the current build's cache, drops other builds'", () => {
  const names = [
    "asantech-static-v1",
    "asantech-pages-fix1",
    "asantech-pages-fix2",
    "someone-elses-cache",
  ];
  assert.deepEqual(stalePagesCaches(names, "asantech-pages-fix2"), [
    "asantech-pages-fix1",
  ]);
});

test("the shared static cache is never a prune candidate", () => {
  const names = ["asantech-static-v1", "asantech-pages-abc123"];
  assert.deepEqual(stalePagesCaches(names, "asantech-pages-abc123"), []);
});

test("legacy fallback name behaves like any other build name", () => {
  // A device still carrying the pre-versioning cache: it is stale
  // once the current name is a build id, and current when it IS
  // the derived name (unversioned registration).
  assert.deepEqual(
    stalePagesCaches([PAGES_CACHE_NAME], "asantech-pages-fix9"),
    [PAGES_CACHE_NAME],
  );
  assert.deepEqual(stalePagesCaches([PAGES_CACHE_NAME], PAGES_CACHE_NAME), []);
});

test("empty cache list prunes nothing", () => {
  assert.deepEqual(stalePagesCaches([], "asantech-pages-fix1"), []);
});
