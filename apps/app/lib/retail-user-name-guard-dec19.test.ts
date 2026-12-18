// Owner Dec 19, 2026: "Live wala aur offline wala hisaab alag
// hi rakho, same name se kabhi user ban hi na sake ye bhi add
// karo." Har creation/rename/import/seed rasta pin hai — ek
// rasta reh gaya to duplicate Counter 1 phir ban jayega aur
// session/drawer phir mix hoga.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { retailUserNameTaken } from "./retail-user-name-store.ts";

const ROOT = join(import.meta.dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("guard: normalized same name taken hai, inactive/deleted bhi, self exclude", async () => {
  const users = [
    { id: "u1", full_name: "Counter 1" },
    { id: "u2", full_name: "Old Staff" },
  ];
  const locks: string[] = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      if (sql.includes("pg_advisory_xact_lock")) {
        locks.push(String(params[0]));
        return { rows: [], rowCount: 1 };
      }
      const exclude = params[1] as string | null;
      return {
        rows: users.filter((u) => u.id !== exclude),
        rowCount: users.length,
      };
    },
  };
  assert.equal(await retailUserNameTaken(client, "t1", "counter1"), true);
  assert.equal(await retailUserNameTaken(client, "t1", "Counter-1"), true);
  assert.equal(await retailUserNameTaken(client, "t1", "Counter 2"), false);
  assert.equal(await retailUserNameTaken(client, "t1", "Counter 1", "u1"), false);
  // Race lock tenant + normalized name par hai.
  assert.ok(locks.includes("retail-user-name:t1:counter 1"));
});

test("har retail creation/rename rasta same-name guard se guzarta hai", () => {
  const usersRoute = read("apps/app/app/api/retail/users/route.ts");
  // Login user + record-only, dono.
  assert.equal(usersRoute.match(/retailUserNameTaken\(client/g)?.length, 2);
  assert.match(usersRoute, /code: "NAME_TAKEN"/);

  const patchRoute = read("apps/app/app/api/retail/users/[userId]/route.ts");
  assert.match(patchRoute, /retailUserNameTaken\(client, session\.tenantId, parsed\.name, userId\)/);
  assert.match(patchRoute, /NAME_TAKEN/);

  // Payroll/Staff doosra rasta — sirf retail family, restaurant nahi chhera.
  const staffRoute = read("apps/app/app/api/staff/route.ts");
  assert.match(staffRoute, /retailFamily && await retailUserNameTaken/);
  assert.match(staffRoute, /NAME_TAKEN/);
});

test("offline: import/seed/heal duplicate active user nahi banate, hisaab move nahi", () => {
  const liveImport = read("offline/live-import.mjs");
  assert.match(liveImport, /dedupeUserNames\(dedupeTillCounterNos/);
  assert.match(liveImport, /retireLocalUserNameConflicts/);
  assert.doesNotMatch(liveImport, /UPDATE retail_(sales|cash_counts)/);

  const heal = read("offline/local-login-repair.mjs");
  assert.match(heal, /duplicate-retired-hisaab-separate/);
  assert.match(heal, /duplicate-name-live-kept-hisaab-separate/);
  // Purana merge-move wala code wapas nahi aayega.
  assert.doesNotMatch(heal, /UPDATE retail_cash_counts/);
  assert.doesNotMatch(heal, /UPDATE retail_sales/);

  const seed = read("offline/seed.mjs");
  assert.match(seed, /counter2NameTaken/);
  assert.match(seed, /normalizeUserName/);

  // Nayi file installed app mein stage hoti hai (Windows + Linux).
  for (const stage of ["offline/stage-windows.mjs", "offline/stage-linux.mjs"]) {
    assert.match(read(stage), /"user-name\.mjs"/, stage);
  }
});

test("deleted Counter/Owner list se gayab, inactive owner delete ho sakta hai (owner Dec 19)", () => {
  const usersRoute = read("apps/app/app/api/retail/users/route.ts");
  // GET soft-deleted rows nahi bhejta — list + matrix dono saaf.
  assert.match(usersRoute, /NOT \(u\.email LIKE 'deleted-%'\)/);
  const deleteRoute = read("apps/app/app/api/retail/users/[userId]/route.ts");
  // Inactive owner last-owner block mein nahi phansta.
  assert.match(deleteRoute, /role_name === "owner" && target\.rows\[0\]\.is_active/);
  // Dobara delete idempotent OK.
  assert.match(deleteRoute, /email\?\.startsWith\("deleted-"\)/);
  // Deleted naam dobara ban sakta hai, active duplicate kabhi nahi.
  const store = read("apps/app/lib/retail-user-name-store.ts");
  assert.match(store, /NOT \(email LIKE 'deleted-%'\)/);
});
