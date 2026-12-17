// Branch repair tests (owner Dec 16): fresh import + existing
// data — stale seed branch mapping onto live Branch 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickDefaultBranch, repairBranchMapping } from "./branch-repair.mjs";

const SEED = { id: "seed-branch", name: "Offline Demo Branch", code: "MAIN", is_active: false };
const B1 = { id: "live-branch-1", name: "Branch 1", code: "MAIN", is_active: true };
const B2 = { id: "live-branch-2", name: "Branch 2", code: "BRANCH2", is_active: true };

test("default branch is Branch 1, never the archived seed branch", () => {
  assert.equal(pickDefaultBranch([SEED, B2, B1]).id, B1.id);
  assert.equal(pickDefaultBranch([SEED, B2]).id, B2.id);
  assert.equal(pickDefaultBranch([SEED]), null);
  assert.equal(pickDefaultBranch([]), null);
});

function fakeClient(branches) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM branches/.test(sql) && /SELECT/.test(sql)) {
        return { rows: branches, rowCount: branches.length };
      }
      if (/UPDATE branches SET is_active/.test(sql)) return { rowCount: 1 };
      if (/UPDATE users SET branch_id/.test(sql) && /IS NULL/.test(sql)) return { rowCount: 1 };
      if (/UPDATE \w+ SET branch_id/.test(sql)) return { rowCount: 2 };
      return { rows: [], rowCount: 0 };
    },
  };
}

test("repair maps stale-branch rows onto Branch 1 (existing data)", async () => {
  const client = fakeClient([SEED, B1, B2]);
  const result = await repairBranchMapping(client, "tenant-1");
  assert.equal(result.branchId, B1.id);
  assert.ok(result.remapped > 0);
  const updates = client.calls.filter((c) => /SET branch_id = \$1/.test(c.sql));
  assert.ok(updates.length >= 10, "all branch-carrying tables repaired");
  for (const u of updates) assert.equal(u.params[0], B1.id);
  // Only inactive/missing branches are remapped — live rows stay.
  assert.ok(updates.some((u) => /is_active = true/.test(u.sql)));
});

test("repair reactivates Branch 1 when nothing is active (never locked out)", async () => {
  const client = fakeClient([{ ...B1, is_active: false }]);
  const result = await repairBranchMapping(client, "tenant-1");
  assert.equal(result.branchId, B1.id);
  assert.ok(client.calls.some((c) => /UPDATE branches SET is_active = true/.test(c.sql)));
});

test("no branches: no crash, null default", async () => {
  const client = fakeClient([]);
  const result = await repairBranchMapping(client, "tenant-1");
  assert.equal(result.branchId, null);
});

test("data preserve: counts before/after equal, demo branch removed, Branch 1/2 stay", async () => {
  // Existing install after import: shop rows still on seed branch.
  const branches = [ { ...SEED }, { ...B1 }, { ...B2 } ];
  const shop = {
    users: [{ branch_id: SEED.id }, { branch_id: B1.id }, { branch_id: null }],
    retail_sales: [{ branch_id: SEED.id }, { branch_id: B2.id }],
    stock_locations: [{ branch_id: SEED.id }],
  };
  const countsBefore = Object.fromEntries(
    Object.entries(shop).map(([t, rows]) => [t, rows.length]),
  );
  const client = {
    async query(sql, params) {
      if (/SELECT id, name, code, is_active FROM branches/.test(sql)) {
        return { rows: branches, rowCount: branches.length };
      }
      const upd = sql.match(/UPDATE (\w+) SET branch_id = \$1/);
      if (upd && shop[upd[1]]) {
        let n = 0;
        for (const row of shop[upd[1]]) {
          const stale = /IS NULL/.test(sql)
            ? row.branch_id === null
            : row.branch_id !== null && ![B1.id, B2.id].includes(row.branch_id);
          if (stale) { row.branch_id = params[0]; n += 1; }
        }
        return { rowCount: n };
      }
      if (/DELETE FROM branches/.test(sql)) {
        const i = branches.findIndex((b) => b.id === params[0]);
        if (i >= 0) branches.splice(i, 1);
        return { rowCount: i >= 0 ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const result = await repairBranchMapping(client, "tenant-1");
  assert.equal(result.branchId, B1.id);
  assert.equal(result.demoBranchesRemoved, 1);
  assert.deepEqual(branches.map((b) => b.name), ["Branch 1", "Branch 2"]);
  // Nothing deleted: every shop row still there, now on Branch 1/2.
  for (const [table, rows] of Object.entries(shop)) {
    assert.equal(rows.length, countsBefore[table], `${table} count preserved`);
    for (const row of rows) assert.ok([B1.id, B2.id].includes(row.branch_id));
  }
});

test("fast start: all branches active = no table UPDATE scans", async () => {
  const client = fakeClient([B1, B2]);
  const result = await repairBranchMapping(client, "tenant-1");
  assert.equal(result.branchId, B1.id);
  const tableUpdates = client.calls.filter(
    (c) => /UPDATE \w+ SET branch_id = \$1/.test(c.sql) && !/IS NULL/.test(c.sql),
  );
  assert.equal(tableUpdates.length, 0);
});
