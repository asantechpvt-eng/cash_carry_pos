// Popup sync buttons are MANUAL runs (owner Dec 25, 2026):
// pressing Upload All to Live / Sync Now / Import All / Full
// Everything in the Sync popup sent quiet=true (no completion
// dialog wanted), and the IPC handler turned that into
// manual=false — so the press was gated like a background auto
// run and silently died whenever Auto Sync was OFF (or the
// interval gate had not elapsed): no worker spawned, no
// progress line, no error, nothing pushed, movement report 0.
// These pins lock the handler, the dialog gate and the auto
// gates so the mix-up can never come back.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const mainSrc = readFileSync(join(__dirname, "main.cjs"), "utf8").replace(/\r\n/g, "\n");
const preloadSrc = readFileSync(join(__dirname, "preload.cjs"), "utf8").replace(/\r\n/g, "\n");

test("popup sync-now press is always a manual run; quiet only suppresses the dialog", () => {
  assert.ok(
    mainSrc.includes("syncNow(true, m, { quiet: quiet === true })"),
    "offline:sync-now handler must start a MANUAL run with quiet as a dialog-only option",
  );
  assert.ok(
    !mainSrc.includes("syncNow(quiet !== true"),
    "quiet must never again decide manual vs auto",
  );
});

test("completion dialog is shown for manual runs only when not quiet", () => {
  assert.ok(
    mainSrc.includes("if (manual && !opts.quiet) {"),
    "dialog gate must honour opts.quiet separately from the manual flag",
  );
});

test("auto gates stay behind the manual flag (auto runs only)", () => {
  const gateIdx = mainSrc.indexOf("if (!manual) {\n    const fresh = syncSettings();");
  assert.ok(gateIdx > -1, "auto gate block must exist under if (!manual)");
  assert.ok(
    mainSrc.includes("if (!fresh.autoSync) return;"),
    "Auto Sync OFF must still stop AUTO runs — just never a button press",
  );
});

test("background callers still pass manual=false explicitly", () => {
  assert.ok(mainSrc.includes('syncNow(false, "auto")'), "interval timer stays an auto run");
  assert.ok(mainSrc.includes('syncNow(false, "auto", { soon: true })'), "near-realtime path stays an auto run");
});

test("preload bridge forwards quiet + mode unchanged", () => {
  assert.ok(
    preloadSrc.includes('syncNow: (quiet, mode) => ipcRenderer.invoke("offline:sync-now", quiet === true, mode)'),
    "bridge shape stays (quiet, mode) — the fix lives in the handler's meaning of quiet",
  );
});
