// Migration SQL preparation: psql meta-commands must never reach
// the pg driver, and the pos_app password variable is substituted
// as a plain literal (owner Dec 15: D: install "psql failed").
import test from "node:test";
import assert from "node:assert/strict";
import { prepareMigrationSql, isAlreadyExistsError, healDecision, incompletePgdataDecision, pgdataClusterMarkers, pgBinNeedsRuntimeCopy, initdbArgs, readyStateMatches, UPDATE_PROTECTED_TABLES, recordCountDrops, countsShowRealShop, backupListingLooksValid } from "./launcher.mjs";

test("strips psql meta-commands and substitutes password", () => {
  const sql = [
    "\\if :{?pos_app_password}",
    "\\else",
    "  \\set pos_app_password 'PLACEHOLDER'",
    "\\endif",
    "ALTER ROLE pos_app PASSWORD :'pos_app_password';",
    "SELECT 'a\\nb';",
  ].join("\r\n");
  const out = prepareMigrationSql(sql, "abc123");
  assert.ok(!/^\\/m.test(out));
  assert.ok(out.includes("PASSWORD 'abc123';"));
  assert.ok(out.includes("SELECT 'a\\nb';"));
});

test("rejects unsafe password characters", () => {
  assert.throws(() => prepareMigrationSql("SELECT 1", "a'; DROP TABLE users; --"));
});

// Owner PC build14 same start error: pre-14 psql era left partial
// DDL (tenants exists, file not recorded), transactional retry
// looped on "already exists" forever. Self-heal only when no real
// shop data would be sidelined.
test("already-exists errors trigger self-heal check", () => {
  assert.equal(isAlreadyExistsError({ code: "42P07" }), true); // duplicate_table
  assert.equal(isAlreadyExistsError({ code: "42710" }), true); // duplicate_object
  assert.equal(isAlreadyExistsError({ code: "42P06" }), true); // duplicate_schema
  assert.equal(isAlreadyExistsError({ code: "42701" }), true); // duplicate_column
  assert.equal(isAlreadyExistsError({ code: "23505" }), false); // unique_violation: real data
  assert.equal(isAlreadyExistsError(new Error("boom")), false);
});

const EMPTY_DB = {
  tenants: 0, users: 0, branches: 0, products: 0,
  customers: 0, suppliers: 0, salesRows: 0, cashCounts: 0,
};

test("self-heal only when the database never finished first setup", () => {
  assert.equal(healDecision(EMPTY_DB), true);
  assert.equal(healDecision({ ...EMPTY_DB, salesRows: 3 }), false);
});

// Dec 24, 2026 pin (owner order: never again on any update): the
// old test excluded the shop tenant's own slug 'cashcarry' from
// the tenant count, so a real shop with 0 local sales — exactly a
// counter PC, whose sales live on the main computer — passed the
// heal test and its database was renamed aside with a fresh seed
// on top (v1.1.157 counter report). Any shop BUSINESS record
// (products, customers, suppliers, sales, cash counts) must block
// the heal; seed identity alone (tenant/users/branches from an
// unfinished first setup) must not, or the build-14 partial
// database bricks the PC on every start.
test("self-heal never touches a database that holds shop business data", () => {
  // Every single kind of business record blocks the heal on its
  // own — above all a working counter's synced products, even
  // with 0 local sales (its sales live on the main computer).
  for (const key of ["products", "customers", "suppliers", "salesRows", "cashCounts"]) {
    assert.equal(healDecision({ ...EMPTY_DB, [key]: 1 }), false, `heal must not fire when ${key} is present`);
  }
  assert.equal(healDecision({ ...EMPTY_DB, tenants: 1, products: 5 }), false);
});

test("self-heal still repairs a seed-only partial first setup", () => {
  // The build-14 / Actions smoke case: schema applied and the
  // seed shop created, but the applied-files record is gone and
  // no business was ever recorded. Without the heal this PC
  // fails every start forever; the seed-only database is moved
  // aside as a backup (never deleted) and setup completes.
  assert.equal(healDecision({ ...EMPTY_DB, tenants: 1, users: 3, branches: 1 }), true);
});

// Dec 24, 2026 pin: the pgdata rename-aside path only ever fires
// for a failed first initdb. A folder that holds real cluster
// folders is a real (possibly damaged) shop database and must
// never be moved aside as "incomplete".
test("pgdata move-aside only for a folder with no cluster content", () => {
  assert.equal(incompletePgdataDecision(["postgresql.auto.conf", "PG_VERSION.bak"]), true);
  assert.equal(incompletePgdataDecision(["base", "global", "pg_wal"]), false);
  assert.equal(incompletePgdataDecision(["postgresql.conf"]), false);
  assert.deepEqual(pgdataClusterMarkers(["base", "random.txt"]), ["base"]);
});

// Owner other laptop first install in Program Files: the "&" in
// "Cash & Carry Offline POS" breaks initdb's internal shell
// commands, so binaries must run from the app-data runtime copy.
test("Program Files ampersand path needs runtime copy", () => {
  assert.equal(pgBinNeedsRuntimeCopy(
    "C:\\Program Files\\Cash & Carry Offline POS\\resources\\pgsql\\bin"), true);
  assert.equal(pgBinNeedsRuntimeCopy(
    "C:\\Users\\GMS\\AppData\\Local\\Programs\\Cash & Carry Offline POS\\resources\\pgsql\\bin"), true);
  assert.equal(pgBinNeedsRuntimeCopy("D:\\cashcarry\\resources\\pgsql\\bin"), false);
  assert.equal(pgBinNeedsRuntimeCopy(
    "C:\\Users\\GMS\\AppData\\Roaming\\CashCarryOfflinePOS\\runtime\\pgsql\\bin"), false);
});

test("initdb pins UTF8 with C locale on every laptop", () => {
  const args = initdbArgs("C:\\Users\\GMS\\AppData\\Roaming\\CashCarryOfflinePOS\\data\\pgdata");
  assert.ok(args.includes("--locale=C"));
  assert.ok(args.includes("UTF8"));
});

import { healLoopbackTrustHba } from "./launcher.mjs";
test("pg_hba loopback scram heal trust, bahar wali line same (v1.1.25 password auth)", () => {
  const hba = [
    "local all all scram-sha-256",
    "host all all 127.0.0.1/32 scram-sha-256",
    "host all all ::1/128 md5",
    "host all all 0.0.0.0/0 scram-sha-256",
    "# comment",
  ].join("\n");
  const { hba: out, changed } = healLoopbackTrustHba(hba);
  assert.equal(changed, true);
  assert.ok(out.includes("local all all trust"));
  assert.ok(out.includes("127.0.0.1/32 trust"));
  assert.ok(out.includes("::1/128 trust"));
  assert.ok(out.includes("0.0.0.0/0 scram-sha-256"));
  assert.equal(healLoopbackTrustHba(out).changed, false);
});

import { isDatabaseStartingError } from "./launcher.mjs";
test("database recovery 57P03 retry, real errors throw", () => {
  assert.equal(isDatabaseStartingError({ code: "57P03" }), true);
  assert.equal(isDatabaseStartingError(new Error("database system is starting up")), true);
  assert.equal(isDatabaseStartingError({ code: "ECONNREFUSED" }), true);
  assert.equal(isDatabaseStartingError({ code: "28P01" }), false);
  assert.equal(isDatabaseStartingError(new Error("boom")), false);
});

test("cached ready state only for same version, migrations, shop and seed", () => {
  const state = { version: "1.1.124", appliedCount: 257, tenantSlug: "cashcarry" };
  const facts = { version: "1.1.124", appliedCount: 257, tenantSlug: "cashcarry", seedChecked: true };
  assert.equal(readyStateMatches(state, facts), true);
  assert.equal(readyStateMatches(state, { ...facts, version: "1.1.125" }), false);
  assert.equal(readyStateMatches(state, { ...facts, appliedCount: 256 }), false);
  assert.equal(readyStateMatches(state, { ...facts, tenantSlug: "offline-demo" }), false);
  assert.equal(readyStateMatches(state, { ...facts, seedChecked: false }), false);
  assert.equal(readyStateMatches(null, facts), false);
});

// Update safety (owner Dec 24, 2026: update se koi file ya record
// kharab na ho). The first boot after a version change takes a
// verified pg_dump backup BEFORE any database file runs and
// compares protected record counts before/after; these pins lock
// the comparison rules the launcher acts on.
const SHOP_COUNTS = {
  tenants: 1, users: 4, branches: 2, products: 46884, customers: 120,
  suppliers: 55, retail_sales: 900, retail_line_items: 4000,
  retail_sale_returns: 12, retail_cash_counts: 30, retail_cash_movements: 250,
};

test("update safety: equal or grown counts pass, any drop is named", () => {
  assert.deepEqual(recordCountDrops(SHOP_COUNTS, SHOP_COUNTS), []);
  assert.deepEqual(recordCountDrops(SHOP_COUNTS, { ...SHOP_COUNTS, retail_sales: 905, products: 46900 }), []);
  assert.deepEqual(
    recordCountDrops(SHOP_COUNTS, { ...SHOP_COUNTS, products: 46800 }),
    [{ table: "products", before: 46884, after: 46800 }]);
  // A table missing after the update counts as dropped to zero.
  const afterMissing = { ...SHOP_COUNTS };
  delete afterMissing.retail_sales;
  assert.deepEqual(recordCountDrops(SHOP_COUNTS, afterMissing),
    [{ table: "retail_sales", before: 900, after: 0 }]);
  // Every protected table is watched, including the counter case:
  // a counter legitimately has 0 sales but real products/customers.
  for (const table of UPDATE_PROTECTED_TABLES) {
    assert.deepEqual(
      recordCountDrops({ ...SHOP_COUNTS, [table]: 7 }, { ...SHOP_COUNTS, [table]: 6 }),
      [{ table, before: 7, after: 6 }], `drop in ${table} must be caught`);
  }
});

test("update safety: backup only required when a real shop exists", () => {
  assert.equal(countsShowRealShop(SHOP_COUNTS), true);
  assert.equal(countsShowRealShop({ ...SHOP_COUNTS, retail_sales: 0, retail_line_items: 0 }), true);
  const empty = Object.fromEntries(UPDATE_PROTECTED_TABLES.map((t) => [t, 0]));
  assert.equal(countsShowRealShop(empty), false);
  assert.equal(countsShowRealShop(null), false);
  assert.equal(countsShowRealShop(undefined), false);
});

test("update safety: backup integrity needs real table data in the listing", () => {
  const listing = [
    "; Archive created at 2026-12-24",
    "210; 1259 16391 TABLE public products postgres",
    "3541; 0 16391 TABLE DATA public products postgres",
    "3542; 0 16392 TABLE DATA public retail_sales postgres",
  ].join("\n");
  assert.equal(backupListingLooksValid(listing), true);
  // Header-only listing (no table data) is not a restorable backup.
  assert.equal(backupListingLooksValid("210; 1259 16391 TABLE public products postgres\n"), false);
  assert.equal(backupListingLooksValid(""), false);
  assert.equal(backupListingLooksValid(null), false);
});
