// Server page presence wiring (owner Dec 31, 2026): the connected
// flag must come from the PRESENCE rule, never the 30-minute
// login-takeover staleness rule — that swap was the false-green
// bug (owner shown "Connected", last seen 7:27, signed in
// nowhere). Source-guarded like the other app lib tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dirname, "server-status.ts"), "utf8");
const shell = readFileSync(
  join(import.meta.dirname, "..", "app", "components", "AppShell.tsx"),
  "utf8",
);

test("server-status: connected flag uses isPresenceFresh only", () => {
  assert.match(src, /isPresenceFresh\(/);
  assert.doesNotMatch(src, /STALE_AFTER_MINUTES/);
});

test("app shell heartbeats /api/me every minute while signed in", () => {
  assert.match(shell, /setInterval\(\(\) => void refreshMeRef\.current\(\), 60_000\)/);
});
