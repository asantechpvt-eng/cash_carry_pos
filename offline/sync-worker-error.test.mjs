// Worker error surfacing (owner Dec 28, 2026): a sync run that
// stops on a real error must SAY the error — on the progress
// file the Sync popup reads, in sync-status.json, and in the
// movement history — never die leaving only the generic
// "worker stopped" line. Before this fix an import failure
// threw out of runSync, the worker process exited, and the
// owner stood at "Preparing…" with no reason on screen while
// the real error sat in a log file he never sees.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSync } from "./sync-worker.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const workerSrc = readFileSync(join(here, "sync-worker.mjs"), "utf8");
const mainSrc = readFileSync(join(here, "desktop", "main.cjs"), "utf8");

test("runSync catches a hard failure and returns the real error as the result", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "cc-sync-worker-error-"));
  writeFileSync(
    join(dataDir, "sync-config.json"),
    JSON.stringify({ serverUrl: "https://pos.akcc.pk", deviceToken: "test-token" }),
  );
  // Port 1 never answers: the local DB connect fails at once —
  // the same shape as any hard stop before the first page.
  const result = await runSync({
    adminUrl: "postgres://postgres@127.0.0.1:1/cash_carry_offline",
    dataDir,
    log: () => {},
    mode: "import-all",
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "worker-error");
  assert.ok(result.error && result.error.length > 0, "the real error is the result");
  // The progress file (what the popup reads) carries the real
  // reason, finished — not a frozen "starting" phase.
  const progress = JSON.parse(readFileSync(join(dataDir, "sync-progress.json"), "utf8"));
  assert.equal(progress.phase, "done");
  assert.equal(progress.ok, false);
  assert.match(progress.error, /Sync stopped: /);
  assert.match(progress.error, /nothing was lost/);
  // sync-status.json carries the raw error too.
  const status = JSON.parse(readFileSync(join(dataDir, "sync-status.json"), "utf8"));
  assert.equal(status.ok, false);
  assert.equal(status.reason, "worker-error");
  assert.equal(status.error, result.error);
});

test("the failure path is wired: catch finishes the reporter and writes the status file", () => {
  assert.match(workerSrc, /reason: "worker-error"/);
  assert.match(workerSrc, /\[sync\] run stopped: /);
  assert.match(workerSrc, /Sync stopped: \$\{msg\}/);
});

test("a hard worker death still puts its last error line on screen (desktop shell)", () => {
  // main.cjs keeps the worker's stderr tail and stamps its
  // last line into the progress error, so even a process-level
  // death names its reason instead of only the generic line.
  assert.match(mainSrc, /errTail/);
  assert.match(mainSrc, /lastErrLine \? ` — \$\{lastErrLine\}` : ""/);
  assert.match(mainSrc, /r\.reason === "worker-error"/);
});
