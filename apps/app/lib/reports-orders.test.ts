// Unit tests for the per-order report's pagination params
// (lib/reports-orders.ts). Run: node --test lib/reports-orders.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ORDERS_REPORT_DEFAULT_PAGE_SIZE,
  ORDERS_REPORT_MAX_PAGE_SIZE,
  ordersPageOffset,
  parseOrdersPageParams,
} from "./reports-orders.ts";

const q = (s: string) => new URLSearchParams(s);

test("defaults: page 1, default page size", () => {
  assert.deepEqual(parseOrdersPageParams(q("")), {
    page: 1,
    pageSize: ORDERS_REPORT_DEFAULT_PAGE_SIZE,
  });
});

test("explicit page and size are honoured", () => {
  assert.deepEqual(parseOrdersPageParams(q("page=3&pageSize=50")), {
    page: 3,
    pageSize: 50,
  });
});

test("page size clamps at the maximum", () => {
  assert.equal(
    parseOrdersPageParams(q("pageSize=100000")).pageSize,
    ORDERS_REPORT_MAX_PAGE_SIZE,
  );
});

test("bad values fall back to defaults instead of erroring", () => {
  for (const s of ["page=0", "page=-2", "page=abc", "page=1.5"]) {
    assert.equal(parseOrdersPageParams(q(s)).page, 1, s);
  }
  for (const s of ["pageSize=0", "pageSize=-5", "pageSize=xyz", "pageSize=2.5"]) {
    assert.equal(
      parseOrdersPageParams(q(s)).pageSize,
      ORDERS_REPORT_DEFAULT_PAGE_SIZE,
      s,
    );
  }
});

test("offset is (page − 1) × size", () => {
  assert.equal(ordersPageOffset({ page: 1, pageSize: 100 }), 0);
  assert.equal(ordersPageOffset({ page: 2, pageSize: 100 }), 100);
  assert.equal(ordersPageOffset({ page: 4, pageSize: 25 }), 75);
});
