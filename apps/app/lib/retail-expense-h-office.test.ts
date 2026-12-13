// Expense paid from Head Office (owner Dec 11, 2026 ~11:07):
// the server requires the Head Office account when that source is
// chosen — a missing account is a plain 400 before any query.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { createRetailExpense } from "./retail-expenses-store.ts";

test("Head Office expense without an account is refused before any query", async () => {
  const client = {
    query: async () => {
      throw new Error("must not touch the database");
    },
  } as unknown as PoolClient;
  const session = { tenantId: "t-1", userId: "u-1" } as never;
  const res = await createRetailExpense(client, session, {
    name: "Diesel",
    amountPaisa: 150000,
    expenseDate: "2026-12-11",
    paidFrom: "h_office",
    hOfficeAccountId: null,
  });
  assert.ok("failure" in res && res.failure === true);
  if ("failure" in res) {
    assert.equal(res.status, 400);
    assert.match(String((res.payload as { error?: string }).error ?? ""), /Select the Head Office account/);
  }
});

test("Head Office expense with an empty account id is refused too", async () => {
  const client = {
    query: async () => {
      throw new Error("must not touch the database");
    },
  } as unknown as PoolClient;
  const session = { tenantId: "t-1", userId: "u-1" } as never;
  const res = await createRetailExpense(client, session, {
    name: "Diesel",
    amountPaisa: 150000,
    expenseDate: "2026-12-11",
    paidFrom: "h_office",
    hOfficeAccountId: "",
  });
  assert.ok("failure" in res && res.failure === true);
  if ("failure" in res) assert.equal(res.status, 400);
});
