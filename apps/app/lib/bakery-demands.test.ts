// Unit tests for the bakery demands pure rules
// (lib/bakery-demands.ts, 169 — departments as sections).
// Run: npm test lib/bakery-demands.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canDecideDemand,
  canIssueDemand,
  demandHasShortfall,
  demandLineShortfall,
  isOwnDemand,
  parseBakeryDemandSettingsPatch,
  parseDemandBody,
  parseDemandDecisionBody,
  parseDemandTemplateBody,
  resolveBakeryDemandSettings,
  shortfallLines,
  DEFAULT_BAKERY_DEMAND_SETTINGS,
} from "./bakery-demands.ts";
import { fetchMySection } from "./bakery-demand-store.ts";
import type { SessionClaims } from "./auth.ts";
import type { PoolClient } from "pg";

const DEPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MAIDA = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CHEENI = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const USER_A = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const USER_B = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

function demandBody(over: Record<string, unknown> = {}) {
  return {
    departmentId: DEPT,
    lines: [
      { rawMaterialProductId: MAIDA, qtyRequested: 16, urgency: "running_low" },
      { rawMaterialProductId: CHEENI, qtyRequested: 2 },
    ],
    ...over,
  };
}

test("parseDemandBody accepts a two-line demand with urgency", () => {
  const parsed = parseDemandBody(demandBody());
  assert.ok(!("error" in parsed));
  assert.equal(parsed.demand.departmentId, DEPT);
  assert.equal(parsed.demand.lines.length, 2);
  assert.equal(parsed.demand.lines[0].urgency, "running_low");
  assert.equal(parsed.demand.lines[1].urgency, "normal");
});

test("parseDemandBody refuses a missing department, empty lines, duplicates and zero qty", () => {
  assert.equal(parseDemandBody({ lines: [] }).error, "Choose the department this demand is for");
  assert.equal(
    parseDemandBody(demandBody({ lines: [] })).error,
    "Add at least one raw material to this demand",
  );
  assert.equal(
    parseDemandBody(
      demandBody({
        lines: [
          { rawMaterialProductId: MAIDA, qtyRequested: 1 },
          { rawMaterialProductId: MAIDA, qtyRequested: 2 },
        ],
      }),
    ).error,
    "The same raw material is listed twice — fix the quantity instead",
  );
  assert.equal(
    parseDemandBody(demandBody({ lines: [{ rawMaterialProductId: MAIDA, qtyRequested: 0 }] })).error,
    "Every demand line needs a quantity greater than zero",
  );
});

test("state machine: only pending can be decided, only approved can be issued", () => {
  assert.equal(canDecideDemand("pending"), true);
  assert.equal(canDecideDemand("approved"), false);
  assert.equal(canDecideDemand("issued"), false);
  assert.equal(canDecideDemand("rejected"), false);
  assert.equal(canIssueDemand("approved"), true);
  assert.equal(canIssueDemand("pending"), false);
  assert.equal(canIssueDemand("issued"), false);
});

test("isOwnDemand is true only when the actor is the requester", () => {
  assert.equal(isOwnDemand(USER_A, USER_A), true);
  assert.equal(isOwnDemand(USER_A, USER_B), false);
  assert.equal(isOwnDemand(null, USER_A), false);
  assert.equal(isOwnDemand(USER_A, null), false);
});

test("parseDemandDecisionBody: approve needs lines, reject needs a reason", () => {
  const approved = parseDemandDecisionBody({
    action: "approve",
    approvedLines: [{ rawMaterialProductId: MAIDA, qtyApproved: 10 }],
  });
  assert.ok(!("error" in approved));
  assert.equal(approved.decision.approvedLines[0].qtyApproved, 10);
  assert.equal(
    parseDemandDecisionBody({ action: "approve", approvedLines: [] }).error,
    "Approve at least one line",
  );
  assert.equal(
    parseDemandDecisionBody({ action: "reject" }).error,
    "Give a reason for rejecting this demand — the karigar needs to know what to fix",
  );
  const rejected = parseDemandDecisionBody({ action: "reject", rejectReason: "Too much" });
  assert.ok(!("error" in rejected));
  assert.equal(rejected.decision.rejectReason, "Too much");
  assert.equal(
    parseDemandDecisionBody({ action: "maybe" }).error,
    "Choose Approve or Reject",
  );
});

test("shortfall math: approved minus issued, never negative", () => {
  const line = { rawMaterialProductId: MAIDA, qtyApproved: 16, qtyIssued: 10 };
  assert.equal(demandLineShortfall(line), 6);
  assert.equal(demandLineShortfall({ ...line, qtyIssued: 16 }), 0);
  assert.equal(demandLineShortfall({ ...line, qtyIssued: 20 }), 0);
  assert.equal(demandLineShortfall({ ...line, qtyApproved: null, qtyIssued: null }), 0);
  const lines = [line, { rawMaterialProductId: CHEENI, qtyApproved: 2, qtyIssued: 2 }];
  assert.equal(demandHasShortfall(lines), true);
  assert.equal(shortfallLines(lines).length, 1);
  assert.equal(demandHasShortfall([lines[1]]), false);
});

test("demand settings: defaults are required approval, no limit, re-demand on", () => {
  const resolved = resolveBakeryDemandSettings(null);
  assert.deepEqual(resolved, DEFAULT_BAKERY_DEMAND_SETTINGS);
  const auto = resolveBakeryDemandSettings({
    bakery_demand_approval_mode: "auto_under_limit",
    bakery_demand_auto_approve_limit_paisa: 500000,
    bakery_demand_shortfall_redemand: false,
    bakery_section_stock_visible_to_karigar: false,
  });
  assert.equal(auto.approvalMode, "auto_under_limit");
  assert.equal(auto.autoApproveLimitPaisa, 500000);
  assert.equal(auto.shortfallRedemand, false);
  assert.equal(auto.sectionStockVisibleToKarigar, false);
  // An unknown mode falls back to required; a bad limit is dropped.
  const bad = resolveBakeryDemandSettings({
    bakery_demand_approval_mode: "nobody",
    bakery_demand_auto_approve_limit_paisa: -5,
  });
  assert.equal(bad.approvalMode, "required");
  assert.equal(bad.autoApproveLimitPaisa, null);
});

test("parseBakeryDemandSettingsPatch: rupees in, paisa stored", () => {
  const parsed = parseBakeryDemandSettingsPatch({
    approvalMode: "auto_under_limit",
    autoApproveLimitRupees: 5000,
    shortfallRedemand: false,
  });
  assert.ok(!parsed.error);
  assert.equal(parsed.patch.approvalMode, "auto_under_limit");
  assert.equal(parsed.patch.autoApproveLimitPaisa, 500000);
  assert.equal(parsed.patch.shortfallRedemand, false);
  assert.equal(
    parseBakeryDemandSettingsPatch({ approvalMode: "always" }).error,
    "Approval mode must be Required or Auto-approve under a limit",
  );
  assert.equal(
    parseBakeryDemandSettingsPatch({ autoApproveLimitRupees: 0 }).error,
    "Auto-approve limit must be a positive amount in rupees",
  );
});

test("parseDemandTemplateBody: name + lines, duplicates refused", () => {
  const parsed = parseDemandTemplateBody({
    departmentId: DEPT,
    name: "Daily bread",
    lines: [{ rawMaterialProductId: MAIDA, qty: 16 }],
  });
  assert.ok(!("error" in parsed));
  assert.equal(parsed.template.name, "Daily bread");
  assert.equal(
    parseDemandTemplateBody({ departmentId: DEPT, name: "", lines: [{ rawMaterialProductId: MAIDA, qty: 1 }] }).error,
    "Give the template a name",
  );
  assert.equal(
    parseDemandTemplateBody({ departmentId: DEPT, name: "x", lines: [] }).error,
    "Add at least one raw material to this template",
  );
});

// ---- Fake-client regression test: my-section must join on produced_by ----
// (Nov 10 2026 staging drive: fetchMySection joined users on
// o.started_by, but bakery_production_orders carries the starter as
// produced_by — the endpoint 500'd with "column o.started_by does
// not exist". Same family as the p.unit fix in bakery-section-stock:
// the store SQL has no test coverage, so this test records the SQL
// and proves the real column is used.)
/** A fake PoolClient that answers canned rows and records the SQL. */
function fakeClient(
  handler: (sql: string, params: unknown[]) => { rows: Record<string, unknown>[] },
) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      const out = handler(sql, params);
      return { rows: out.rows, rowCount: out.rows.length };
    },
  } as unknown as PoolClient;
  return { client, seen };
}

test("fetchMySection joins in-progress orders on o.produced_by (not o.started_by)", async () => {
  const { client, seen } = fakeClient((sql) => {
    if (sql.includes("FROM users WHERE id")) {
      return { rows: [{ bakery_department_id: DEPT }] };
    }
    if (sql.includes("FROM departments WHERE id")) {
      return { rows: [{ id: DEPT, name: "Cakes" }] };
    }
    if (sql.includes("FROM bakery_department_stock_movements") && sql.includes("JOIN products")) {
      return {
        rows: [{ product_id: MAIDA, name: "Maida", unit: "kg", balance_qty: "3" }],
      };
    }
    if (sql.includes("FROM bakery_production_orders o")) {
      return {
        rows: [
          {
            id: "order-1",
            recipe_name: "Birthday Cake 1kg",
            status: "in_progress",
            planned_qty: "2",
            started_by_name: "Karigar",
          },
        ],
      };
    }
    return { rows: [] };
  });
  const session = {
    userId: USER_A,
    tenantId: "tenant-1",
    pinVerified: true,
    role: "karigar",
  } as SessionClaims;
  const outcome = await fetchMySection(client, session);
  assert.ok(!("error" in outcome), "my-section resolves for an assigned karigar");
  if ("error" in outcome) return;
  const snapshot = outcome.value;
  assert.equal(snapshot.departmentId, DEPT);
  assert.equal(snapshot.departmentName, "Cakes");
  assert.equal(snapshot.balances.length, 1);
  assert.deepEqual(snapshot.inProgressOrders, [
    {
      id: "order-1",
      recipeName: "Birthday Cake 1kg",
      status: "in_progress",
      plannedQty: 2,
      startedByName: "Karigar",
    },
  ]);
  const ordersSql = seen.find((s) =>
    s.sql.includes("FROM bakery_production_orders o"),
  )?.sql;
  assert.ok(ordersSql, "in-progress orders query ran");
  assert.ok(
    ordersSql.includes("o.produced_by"),
    "orders query joins users on o.produced_by",
  );
  assert.ok(
    !ordersSql.includes("o.started_by"),
    "orders query must not reference the nonexistent o.started_by column",
  );
});
