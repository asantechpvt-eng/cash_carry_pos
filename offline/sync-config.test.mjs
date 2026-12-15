import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSyncConfig, normalizeSyncConfig } from "./sync-config.mjs";

test("sync config: deviceToken shape loads (writer/reader agree)", () => {
  const dir = mkdtempSync(join(tmpdir(), "sync-cfg-"));
  writeFileSync(join(dir, "sync-config.json"), JSON.stringify({
    serverUrl: "https://cashcarry.asanaipos.com",
    deviceToken: "tok-12345678901234567890",
  }));
  assert.deepEqual(loadSyncConfig(dir), {
    serverUrl: "https://cashcarry.asanaipos.com",
    deviceToken: "tok-12345678901234567890",
  });
});

test("sync config: old `token` key still loads after update", () => {
  assert.deepEqual(
    normalizeSyncConfig({ serverUrl: "https://x", token: "old-tok" }),
    { serverUrl: "https://x", deviceToken: "old-tok" },
  );
  assert.equal(normalizeSyncConfig({ serverUrl: "https://x" }), null);
  assert.equal(normalizeSyncConfig(null), null);
});

test("sync config: desktop writer writes deviceToken, never token", () => {
  const main = readFileSync(new URL("./desktop/main.cjs", import.meta.url), "utf8");
  assert.match(main, /deviceToken: body\.deviceToken/);
  assert.match(main, /offline-sync\/register/);
  assert.doesNotMatch(main, /sync-setup|Paste sync token/);
  assert.doesNotMatch(main, /\{ serverUrl: "https:\/\/cashcarry\.asanaipos\.com", token:/);
});
