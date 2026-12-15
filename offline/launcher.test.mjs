// Migration SQL preparation: psql meta-commands must never reach
// the pg driver, and the pos_app password variable is substituted
// as a plain literal (owner Dec 15: D: install "psql failed").
import test from "node:test";
import assert from "node:assert/strict";
import { prepareMigrationSql, isAlreadyExistsError, healDecision, pgBinNeedsRuntimeCopy, initdbArgs } from "./launcher.mjs";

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

test("self-heal only with no real shop data", () => {
  assert.equal(healDecision({ nonDemoTenants: 0, salesRows: 0 }), true);
  assert.equal(healDecision({ nonDemoTenants: 1, salesRows: 0 }), false);
  assert.equal(healDecision({ nonDemoTenants: 0, salesRows: 3 }), false);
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
