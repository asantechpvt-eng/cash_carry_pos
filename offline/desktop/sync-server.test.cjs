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
  RETIRED_SYNC_HOSTS,
  isRetiredSyncServerUrl,
  normalizeSyncServerUrl,
  syncServerHost,
  planSyncServerChange,
  pickRegisteredServerUrl,
  firstSyncPendingLive,
  planRetiredSyncCleanup,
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

test("retired sync address is refused on every path (owner Dec 24 photo)", () => {
  assert.deepEqual(RETIRED_SYNC_HOSTS, ["cashcarry.asanaipos.com"]);
  // Typed into the popup — refused with a plain-English reason.
  for (const typed of [
    "cashcarry.asanaipos.com",
    "https://cashcarry.asanaipos.com",
    "https://cashcarry.asanaipos.com/",
    "cashcarry.asanaipos.com:443",
  ]) {
    const r = normalizeSyncServerUrl(typed);
    assert.equal(r.ok, false, typed);
    assert.match(r.error, /retired/i, typed);
    assert.match(r.error, /pos\.akcc\.pk/, typed);
  }
  // Stored-file detection works on raw values, ports included.
  assert.equal(isRetiredSyncServerUrl("https://cashcarry.asanaipos.com"), true);
  assert.equal(isRetiredSyncServerUrl("cashcarry.asanaipos.com"), true);
  assert.equal(isRetiredSyncServerUrl("https://pos.akcc.pk"), false);
  assert.equal(isRetiredSyncServerUrl(""), false);
  assert.equal(isRetiredSyncServerUrl(null), false);
  assert.equal(isRetiredSyncServerUrl("not a url"), false);
});

test("boot cleanup retires only the files that point at the retired host", () => {
  assert.deepEqual(
    planRetiredSyncCleanup({
      configUrl: "https://cashcarry.asanaipos.com",
      savedUrl: "https://cashcarry.asanaipos.com",
    }),
    { retireConfig: true, retireSaved: true },
  );
  assert.deepEqual(
    planRetiredSyncCleanup({
      configUrl: "https://pos.akcc.pk",
      savedUrl: "https://pos.akcc.pk",
    }),
    { retireConfig: false, retireSaved: false },
  );
  assert.deepEqual(
    planRetiredSyncCleanup({ configUrl: null, savedUrl: null }),
    { retireConfig: false, retireSaved: false },
  );
  // The owner's own address already saved stays exactly as-is.
  assert.deepEqual(
    planRetiredSyncCleanup({
      configUrl: "https://pos.akcc.pk",
      savedUrl: "https://cashcarry.asanaipos.com",
    }),
    { retireConfig: false, retireSaved: true },
  );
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

test("desktop shell: stored retired registration is cleaned up, never shown or used", () => {
  assert.match(main, /retireLegacySyncServer/);
  assert.match(main, /planRetiredSyncCleanup/);
  assert.match(main, /isRetiredSyncServerUrl/);
  // Boot cleanup runs before the sync schedule starts (the boot
  // call is the LAST call site — syncNow's guard sits earlier).
  const boot = main.lastIndexOf("retireLegacySyncServer();");
  const schedule = main.indexOf("scheduleSync();", boot);
  assert.ok(boot > -1 && schedule > boot, "retire before scheduleSync");
  // Moved aside, never deleted.
  assert.match(main, /retired\.bak/);
  assert.doesNotMatch(main, /rmSync\([^)]*sync-config/);
});

test("GAP-A1: firstSyncPendingLive — stale status file cannot hide Upload First Time on a new server", () => {
  // No stamp at all -> pending.
  assert.equal(firstSyncPendingLive({ fullImportCompletedAt: null, statusServerUrl: null, configuredServerUrl: "https://pos.akcc.pk", statusFirstSyncPending: null }), true);
  // Stamp from the OLD server, configured is the NEW server ->
  // pending even though the stale file says firstSyncPending false.
  assert.equal(firstSyncPendingLive({ fullImportCompletedAt: "2026-12-20T00:00:00Z", statusServerUrl: "https://old.example.com", configuredServerUrl: "https://pos.akcc.pk", statusFirstSyncPending: false }), true);
  // Same server -> the stored flag stands.
  assert.equal(firstSyncPendingLive({ fullImportCompletedAt: "2026-12-20T00:00:00Z", statusServerUrl: "https://pos.akcc.pk", configuredServerUrl: "https://pos.akcc.pk", statusFirstSyncPending: false }), false);
  assert.equal(firstSyncPendingLive({ fullImportCompletedAt: "2026-12-20T00:00:00Z", statusServerUrl: "https://pos.akcc.pk", configuredServerUrl: "https://pos.akcc.pk", statusFirstSyncPending: true }), true);
  // Shell wiring: the status handler must use the live compare.
  assert.match(main, /firstSyncPendingLive\(\{/);
});
