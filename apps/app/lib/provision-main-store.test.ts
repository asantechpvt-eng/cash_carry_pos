// Unit tests for the provision-time Main Store (migration 162,
// lib/provision-main-store.ts, Bakery + Department Store pack D6
// provision fix).
//
// D6 found tenants onboarded AFTER migration 147 have ZERO
// stock_locations rows (147's backfill is one-time), so GRN receive
// / counter FEFO have nowhere to land. 162 fixes provisioning
// itself: provision_tenant creates a kind='store' "Main Store" on
// the Main Branch for retail-family tenants, inside the same
// transaction. The SQL function is authoritative; this file proves
// the TS seam (the decision + the guarded insert the platform
// routes call as defence-in-depth) against a fake client that
// emulates the real SQL semantics — NOT EXISTS on the branch plus
// the 041 UNIQUE (tenant_id, name) — and pins the migration's
// structure (the insert lives inside the retail-family guard in
// BOTH recreated functions, plus the retail-family backfill).
//
// Run: node --test lib/provision-main-store.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAIN_STORE_LOCATION_NAME,
  ensureMainStoreLocation,
  ensureMainStoreOnMainBranch,
  shouldCreateMainStoreOnProvision,
} from "./provision-main-store.ts";
import type { PoolClient } from "pg";

const TENANT = "11111111-1111-1111-1111-111111111111";
const MAIN_BRANCH = "22222222-2222-2222-2222-222222222222";
const BRANCH_2 = "33333333-3333-3333-3333-333333333333";

type LocationRow = {
  id: string;
  tenant_id: string;
  name: string;
  kind: string;
  branch_id: string;
};
type BranchRow = { id: string; tenant_id: string; created_at: string; name: string };

/**
 * Fake PoolClient with in-memory stock_locations + branches that
 * emulates the real SQL the helpers send: the INSERT ... SELECT
 * ... WHERE NOT EXISTS (same tenant + branch + name) ... ON
 * CONFLICT (tenant_id, name) DO NOTHING, and the earliest-branch
 * lookup (ORDER BY created_at, name LIMIT 1).
 */
function fakeDb(seed?: {
  locations?: LocationRow[];
  branches?: BranchRow[];
}) {
  const locations: LocationRow[] = [...(seed?.locations ?? [])];
  const branches: BranchRow[] = [...(seed?.branches ?? [])];
  let seq = 0;
  const seen: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      if (sql.includes("INSERT INTO stock_locations")) {
        const [tenantId, name, branchId] = params as [string, string, string];
        const onBranch = locations.some(
          (l) =>
            l.tenant_id === tenantId &&
            l.branch_id === branchId &&
            l.name === name,
        );
        if (onBranch) return { rows: [], rowCount: 0 };
        const nameTaken = locations.some(
          (l) => l.tenant_id === tenantId && l.name === name,
        );
        if (nameTaken) return { rows: [], rowCount: 0 };
        const id = `loc-${++seq}`;
        locations.push({
          id,
          tenant_id: tenantId,
          name,
          kind: "store",
          branch_id: branchId,
        });
        return { rows: [{ id }], rowCount: 1 };
      }
      if (sql.includes("FROM branches")) {
        const [tenantId] = params as [string];
        const sorted = branches
          .filter((b) => b.tenant_id === tenantId)
          .sort(
            (a, b) =>
              a.created_at.localeCompare(b.created_at) ||
              a.name.localeCompare(b.name),
          );
        return { rows: sorted.slice(0, 1).map((b) => ({ id: b.id })), rowCount: Math.min(1, sorted.length) };
      }
      throw new Error(`fakeDb: unexpected SQL: ${sql}`);
    },
  } as unknown as PoolClient;
  return { client, seen, locations, branches };
}

function mainBranchRows() {
  return [
    {
      id: MAIN_BRANCH,
      tenant_id: TENANT,
      created_at: "2026-11-09T00:00:00Z",
      name: "Main Branch",
    },
  ];
}

function mainStoreOnMainBranch(): LocationRow[] {
  return [
    {
      id: "loc-existing",
      tenant_id: TENANT,
      name: "Main Store",
      kind: "store",
      branch_id: MAIN_BRANCH,
    },
  ];
}

// ---- Decision: exactly the retail family ---------------------------

test("shouldCreateMainStoreOnProvision: bakery, department_store and retail only", () => {
  assert.equal(shouldCreateMainStoreOnProvision("bakery"), true);
  assert.equal(shouldCreateMainStoreOnProvision("department_store"), true);
  assert.equal(shouldCreateMainStoreOnProvision("retail"), true);
  // Restaurant / desi tenants never use stock_locations: unchanged.
  assert.equal(shouldCreateMainStoreOnProvision("restaurant"), false);
  assert.equal(shouldCreateMainStoreOnProvision("desi_restaurant"), false);
  assert.equal(shouldCreateMainStoreOnProvision(null), false);
  assert.equal(shouldCreateMainStoreOnProvision(undefined), false);
  assert.equal(shouldCreateMainStoreOnProvision(""), false);
  assert.equal(shouldCreateMainStoreOnProvision("bakery "), false);
});

// ---- ensureMainStoreLocation: one Main Store per tenant ------------

for (const businessType of ["bakery", "department_store", "retail"] as const) {
  test(`provisioning a ${businessType} tenant yields exactly one Main Store on its Main Branch`, async () => {
    const db = fakeDb({ branches: mainBranchRows() });
    assert.equal(shouldCreateMainStoreOnProvision(businessType), true);
    const created = await ensureMainStoreLocation(
      db.client,
      TENANT,
      MAIN_BRANCH,
    );
    assert.equal(created, true);
    assert.equal(db.locations.length, 1);
    assert.deepEqual(db.locations[0], {
      id: db.locations[0].id,
      tenant_id: TENANT,
      name: "Main Store",
      kind: "store",
      branch_id: MAIN_BRANCH,
    });
    assert.equal(MAIN_STORE_LOCATION_NAME, "Main Store");
    // The guard is IN the SQL the helper sends.
    const insertSql = db.seen.find((s) =>
      s.sql.includes("INSERT INTO stock_locations"),
    )!.sql;
    assert.match(insertSql, /WHERE NOT EXISTS/);
    assert.match(insertSql, /ON CONFLICT \(tenant_id, name\) DO NOTHING/);
    assert.match(insertSql, /'store'/);
  });
}

test("re-running provisioning does not duplicate the Main Store", async () => {
  const db = fakeDb({ branches: mainBranchRows() });
  assert.equal(await ensureMainStoreLocation(db.client, TENANT, MAIN_BRANCH), true);
  assert.equal(await ensureMainStoreLocation(db.client, TENANT, MAIN_BRANCH), false);
  assert.equal(await ensureMainStoreLocation(db.client, TENANT, MAIN_BRANCH), false);
  assert.equal(db.locations.length, 1);
  assert.equal(db.locations[0].name, "Main Store");
  assert.equal(db.locations[0].branch_id, MAIN_BRANCH);
});

test("a Main Store that already exists (162's function, or the D6 seed workaround) is left alone", async () => {
  const db = fakeDb({
    branches: mainBranchRows(),
    locations: mainStoreOnMainBranch(),
  });
  assert.equal(await ensureMainStoreLocation(db.client, TENANT, MAIN_BRANCH), false);
  assert.equal(db.locations.length, 1);
  assert.equal(db.locations[0].id, "loc-existing");
});

test("a Main Store name taken by another branch's row blocks the insert (041 UNIQUE) — the SQL function owns the suffixed fallback", async () => {
  const db = fakeDb({
    branches: [
      ...mainBranchRows(),
      {
        id: BRANCH_2,
        tenant_id: TENANT,
        created_at: "2026-11-09T01:00:00Z",
        name: "Branch 2",
      },
    ],
    locations: [
      {
        id: "loc-other-branch",
        tenant_id: TENANT,
        name: "Main Store",
        kind: "store",
        branch_id: BRANCH_2,
      },
    ],
  });
  // ON CONFLICT (tenant_id, name) DO NOTHING: no row, no error, no
  // invented second name — the SQL switch/backfill path (162) is
  // the one that falls back to "Main Store — Main Branch".
  assert.equal(await ensureMainStoreLocation(db.client, TENANT, MAIN_BRANCH), false);
  assert.equal(db.locations.length, 1);
  assert.equal(db.locations[0].branch_id, BRANCH_2);
});

// ---- ensureMainStoreOnMainBranch (switch route) ---------------------

test("switch helper resolves the Main Branch (earliest) and creates its Main Store", async () => {
  const db = fakeDb({
    branches: [
      {
        id: BRANCH_2,
        tenant_id: TENANT,
        created_at: "2026-11-09T01:00:00Z",
        name: "Branch 2",
      },
      ...mainBranchRows(),
    ],
  });
  assert.equal(await ensureMainStoreOnMainBranch(db.client, TENANT), true);
  assert.equal(db.locations.length, 1);
  assert.equal(db.locations[0].branch_id, MAIN_BRANCH);
  assert.equal(db.locations[0].name, "Main Store");
  // Re-run (switching twice) does not duplicate.
  assert.equal(await ensureMainStoreOnMainBranch(db.client, TENANT), false);
  assert.equal(db.locations.length, 1);
});

test("switch helper returns false when the tenant has no branch at all", async () => {
  const db = fakeDb();
  assert.equal(await ensureMainStoreOnMainBranch(db.client, TENANT), false);
  assert.equal(db.locations.length, 0);
});

test("restaurant provisioning behaviour unchanged: no Main Store decision, no insert attempted", async () => {
  // The routes gate on shouldCreateMainStoreOnProvision, which is
  // false for restaurant — so ensure* is never called for them and
  // no stock_locations row is ever written. This test pins the gate
  // (the SQL side is pinned by the migration-structure tests below).
  assert.equal(shouldCreateMainStoreOnProvision("restaurant"), false);
  assert.equal(shouldCreateMainStoreOnProvision("desi_restaurant"), false);
});

// ---- Migration 162 structure ---------------------------------------

const MIGRATION_162 = readFileSync(
  new URL(
    "../../../infra/db/init/162_provision_main_store.sql",
    import.meta.url,
  ),
  "utf8",
);

function functionBody(sql: string, fn: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${fn}(`);
  assert.ok(start >= 0, `${fn} must be recreated in 162`);
  const next = sql.indexOf("CREATE OR REPLACE FUNCTION", start + 1);
  const end = next >= 0 ? next : sql.indexOf("INSERT INTO _meta.schema_version", start);
  return sql.slice(start, end);
}

test("migration 162 recreates provision_tenant with the Main Store inside the retail-family guard", () => {
  const body = functionBody(MIGRATION_162, "provision_tenant");
  // Same 9-arg signature as 144.
  assert.match(
    body,
    /p_business_type\s+text DEFAULT 'restaurant'/,
  );
  // The insert exists exactly once in the function, guarded by the
  // retail-family list, and the guard comes BEFORE the insert.
  assert.equal(body.match(/INSERT INTO stock_locations/g)?.length, 1);
  const guardAt = body.indexOf("IN ('retail', 'bakery', 'department_store')");
  const insertAt = body.indexOf("INSERT INTO stock_locations");
  assert.ok(guardAt >= 0 && guardAt < insertAt);
  assert.match(body, /'Main Store', 'store'/);
  assert.match(body, /WHERE NOT EXISTS/);
  assert.match(body, /ON CONFLICT \(tenant_id, name\) DO NOTHING/);
  // Validation list unchanged (all five types still accepted).
  assert.match(
    body,
    /NOT IN \('restaurant', 'retail', 'desi_restaurant', 'bakery', 'department_store'\)/,
  );
});

test("migration 162 recreates platform_set_tenant_business_type with the same guard for switches INTO the retail family", () => {
  const body = functionBody(MIGRATION_162, "platform_set_tenant_business_type");
  const guardAt = body.indexOf("IN ('retail', 'bakery', 'department_store')");
  const insertAt = body.indexOf("INSERT INTO stock_locations");
  assert.ok(guardAt >= 0 && guardAt < insertAt);
  assert.match(body, /'Main Store', 'store'/);
  assert.match(body, /ORDER BY b\.created_at, b\.name/);
  // Name fallback mirrors 147.
  assert.match(body, /Main Store — Main Branch/);
  assert.match(body, /ON CONFLICT \(tenant_id, name\) DO NOTHING/);
});

test("migration 162 backfills retail-family tenants onboarded after 147 (and only them)", () => {
  const backfillAt = MIGRATION_162.indexOf(
    "business_type IN ('retail', 'bakery', 'department_store')",
    MIGRATION_162.indexOf("DO $$"),
  );
  assert.ok(backfillAt >= 0, "backfill must be scoped to the retail family");
  const backfill = MIGRATION_162.slice(backfillAt);
  assert.match(backfill, /INSERT INTO stock_locations/);
  assert.match(backfill, /'Main Store', 'store'/);
  // The backfill's tenant loop is retail-family only — no
  // restaurant/desi business_type in the backfill WHERE.
  assert.doesNotMatch(
    MIGRATION_162.slice(
      MIGRATION_162.lastIndexOf("DO $$"),
      MIGRATION_162.indexOf("INSERT INTO _meta.schema_version"),
    ),
    /business_type IN \('restaurant'/,
  );
  assert.match(
    MIGRATION_162,
    /VALUES \(162, 'Main Store at provisioning/,
  );
});
