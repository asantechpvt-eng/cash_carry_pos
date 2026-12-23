// Sync server address (owner Dec 24, 2026): the offline app must
// not be welded to cashcarry.asanaipos.com — the owner picks the
// sync subdomain (pos.akcc.pk) in the Sync popup and attaches the
// main computer himself once that subdomain is set up. These pins
// lock the normalize/validate rules and the safe change rule: a
// new address only takes over after a successful owner sign-in,
// the old config stays active until then, and no code path in the
// desktop shell may hardcode the old sync address again.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  SYNC_SERVER_FILE,
  normalizeSyncServerUrl,
  syncServerHost,
  planSyncServerChange,
  pickRegisteredServerUrl,
} = require("./sync-server.cjs");

const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
const preload = readFileSync(join(__dirname, "preload.cjs"), "utf8");

test("owner-typed addresses normalize to one canonical origin", () => {
  for (const typed of [
    "pos.akcc.pk",
    "https://pos.akcc.pk",
    "https://pos.akcc.pk/",
    "  POS.AKCC.PK  ",
    "pos.akcc.pk:443",
  ]) {
    assert.deepEqual(normalizeSyncServerUrl(typed), {
      ok: true,
      serverUrl: "https://pos.akcc.pk",
    }, typed);
  }
  assert.deepEqual(normalizeSyncServerUrl("sync.shop.example.com:8443"), {
    ok: true,
    serverUrl: "https://sync.shop.example.com:8443",
  });
  assert.equal(SYNC_SERVER_FILE, "sync-server.json");
});

test("unsafe or wrong addresses are refused with a reason", () => {
  for (const bad of [
    "",
    "   ",
    "pos",
    "not a host",
    "http://pos.akcc.pk",
    "https://pos.akcc.pk/some/page",
    "https://pos.akcc.pk/?x=1",
    "https://user:pass@pos.akcc.pk",
    "ftp://pos.akcc.pk",
    "https://pos_akcc.pk",
  ]) {
    const r = normalizeSyncServerUrl(bad);
    assert.equal(r.ok, false, bad);
    assert.equal(typeof r.error, "string", bad);
    assert.ok(r.error.length > 10, bad);
  }
  // Plain http stays allowed only for a local test server.
  assert.deepEqual(normalizeSyncServerUrl("http://localhost:3999"), {
    ok: true,
    serverUrl: "http://localhost:3999",
  });
});

test("changing the address never drops the live config early", () => {
  assert.deepEqual(
    planSyncServerChange({ currentUrl: null, nextUrl: "https://pos.akcc.pk" }),
    { action: "register", serverUrl: "https://pos.akcc.pk" },
  );
  assert.deepEqual(
    planSyncServerChange({
      currentUrl: "https://pos.akcc.pk",
      nextUrl: "https://pos.akcc.pk",
    }),
    { action: "none", serverUrl: "https://pos.akcc.pk" },
  );
  const change = planSyncServerChange({
    currentUrl: "https://old.example.com",
    nextUrl: "https://pos.akcc.pk",
  });
  assert.equal(change.action, "reregister");
  assert.equal(change.keepConfigUntilRegistered, true);
});

test("the stored address is the owner's host, never a surprise host", () => {
  assert.equal(
    pickRegisteredServerUrl({
      chosenUrl: "https://pos.akcc.pk",
      reportedUrl: "https://pos.akcc.pk",
    }),
    "https://pos.akcc.pk",
  );
  assert.equal(
    pickRegisteredServerUrl({
      chosenUrl: "https://pos.akcc.pk",
      reportedUrl: "https://someone-else.example.com",
    }),
    "https://pos.akcc.pk",
  );
  assert.equal(
    pickRegisteredServerUrl({ chosenUrl: "https://pos.akcc.pk", reportedUrl: null }),
    "https://pos.akcc.pk",
  );
  assert.equal(syncServerHost("https://pos.akcc.pk"), "pos.akcc.pk");
  assert.equal(syncServerHost("not a url"), null);
});

test("desktop shell: no hardcoded sync address remains", () => {
  assert.doesNotMatch(main, /cashcarry\.asanaipos\.com\/api\/offline-sync/);
  assert.match(main, /sync-server\.cjs/);
  assert.match(main, /normalizeSyncServerUrl/);
  assert.match(main, /pickRegisteredServerUrl/);
  assert.match(main, /SYNC_SERVER_FILE/);
  // The register IPC carries the owner's chosen address.
  assert.match(main, /offline:sync-register", async \(event, username, password, serverInput\)/);
  assert.match(preload, /syncRegister: \(username, password, serverUrl\)/);
});
