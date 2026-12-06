// Unit tests for editing a production order from the Karkhana page
// (lib/bakery-production.ts parseProductionPatchBody +
// lib/bakery-store.ts updateProductionOrder, Karkhana simplify, Nov
// 2026). The store test drives the real function against a fake
// PoolClient that answers by matching the SQL text. Run:
// npm test lib/bakery-production-update.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseProductionPatchBody } from "./bakery-production.ts";
import { updateProductionOrder } from "./bakery-store.ts";

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const RECIPE_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

test("patch body: quantity, recipe and karigar parse; empty or bad input is refused", () => {
  assert.deepEqual(parseProductionPatchBody({ plannedQty: 25 }), {
    patch: { plannedQty: 25 },
  });
  assert.deepEqual(
    parseProductionPatchBody({ recipeId: RECIPE_ID, producedBy: USER_ID }),
    { patch: { recipeId: RECIPE_ID, producedBy: USER_ID } },
  );
  assert.deepEqual(parseProductionPatchBody({ producedBy: null }), {
    patch: { producedBy: null },
  });
  assert.match(
    (parseProductionPatchBody({}) as { error: string }).error,
    /Nothing to update/,
  );
  assert.match(
    (parseProductionPatchBody({ plannedQty: 0 }) as { error: string }).error,
    /greater than zero/,
  );
  assert.match(
    (parseProductionPatchBody({ recipeId: "not-a-uuid" }) as { error: string }).error,
    /valid id/,
  );
});

type QueryCall = { text: string; params: unknown[] };

function headRow(over: Record<string, unknown> = {}) {
  return {
    id: ORDER_ID,
    order_no: "PRD-2",
    recipe_id: RECIPE_ID,
    planned_qty: "10",
    status: "draft",
    planned_date: "2026-11-10",
    produced_by: USER_ID,
    started_at: null,
    completed_at: null,
    actual_yield_qty: null,
    wastage_qty: "0",
    wastage_reason: null,
    created_at: new Date("2026-11-10T02:00:00Z"),
    recipe_name: "Milk Bread",
    yield_qty: "10",
    yield_unit: "piece",
    finished_product_id: "44444444-4444-4444-8444-444444444444",
    finished_product_name: "Milk Bread",
    produced_by_name: "Bakery Demo Karigar",
    ...over,
  };
}

/** Fake client: answers each query by matching its SQL text. */
function fakeClient(orderStatus: string) {
  const calls: QueryCall[] = [];
  return {
    calls,
    query: async (text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      if (text.includes("FOR UPDATE")) {
        return { rows: [headRow({ status: orderStatus })], rowCount: 1 };
      }
      if (text.includes("FROM bakery_recipes WHERE id")) {
        return { rows: [{ id: RECIPE_ID, is_active: true }], rowCount: 1 };
      }
      if (text.includes("FROM users WHERE id")) {
        return { rows: [{ id: USER_ID }], rowCount: 1 };
      }
      if (text.includes("FROM bakery_production_orders o")) {
        return { rows: [headRow({ status: orderStatus })], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

const session = {
  tenantId: "tenant-1",
  userId: USER_ID,
  role: "owner",
} as never;

test("a draft order can change quantity, recipe and karigar", async () => {
  const client = fakeClient("draft");
  const out = await updateProductionOrder(client as never, session, ORDER_ID, {
    plannedQty: 25,
    recipeId: RECIPE_ID,
    producedBy: USER_ID,
  });
  assert.ok("value" in out, JSON.stringify(out));
  assert.equal(out.value.orderNo, "PRD-2");
  const update = client.calls.find((c) => c.text.startsWith("UPDATE bakery_production_orders"));
  assert.ok(update);
  assert.deepEqual(update.params, [25, RECIPE_ID, USER_ID, ORDER_ID]);
});

test("an in-progress order can change quantity but not its recipe", async () => {
  const client = fakeClient("in_progress");
  const qty = await updateProductionOrder(client as never, session, ORDER_ID, {
    plannedQty: 12,
  });
  assert.ok("value" in qty);
  const client2 = fakeClient("in_progress");
  const recipe = await updateProductionOrder(client2 as never, session, ORDER_ID, {
    recipeId: RECIPE_ID,
  });
  assert.match((recipe as { error: string }).error, /only be changed before the order starts/);
  assert.equal((recipe as { status: number }).status, 400);
});

test("a completed order can never be changed", async () => {
  const client = fakeClient("completed");
  const out = await updateProductionOrder(client as never, session, ORDER_ID, {
    plannedQty: 5,
  });
  assert.match((out as { error: string }).error, /already completed and can never be changed/);
  assert.equal((out as { status: number }).status, 400);
  assert.equal(client.calls.filter((c) => c.text.startsWith("UPDATE")).length, 0);
});

test("an unknown karigar is refused", async () => {
  const client = fakeClient("draft");
  client.query = (async (text: string, params: unknown[] = []) => {
    client.calls.push({ text, params });
    if (text.includes("FOR UPDATE")) {
      return { rows: [headRow()], rowCount: 1 };
    }
    if (text.includes("FROM users WHERE id")) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  }) as never;
  const out = await updateProductionOrder(client as never, session, ORDER_ID, {
    producedBy: "99999999-9999-4999-8999-999999999999",
  });
  assert.match((out as { error: string }).error, /Karigar not found/);
});
