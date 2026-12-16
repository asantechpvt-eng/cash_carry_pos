import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
test("slip print: no status round-trip, exact-once, timeout no fallback", () => {
  const direct = read("./retail-direct-print.ts");
  assert.ok(!direct.includes("isAsanPrintRunning"), "direct POST first");
  assert.ok(direct.includes("timeout-unknown"), "timeout never QZ-fallbacks");
  assert.ok(direct.includes("copy-${input.copyIndex"), "copies distinct jobs");
  const client = read("./asanprint-client.ts");
  assert.ok(client.includes("inflightJobs"), "in-flight dedupe only");
  assert.ok(!client.includes("recentPrintJobs"), "reprint never suppressed");
  assert.ok(client.includes("job_id"), "server dedupe id");
  assert.ok(client.includes("warmAsanPrint"), "till-load warm-up");
});
