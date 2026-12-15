// Migration SQL preparation: psql meta-commands must never reach
// the pg driver, and the pos_app password variable is substituted
// as a plain literal (owner Dec 15: D: install "psql failed").
import test from "node:test";
import assert from "node:assert/strict";
import { prepareMigrationSql } from "./launcher.mjs";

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
