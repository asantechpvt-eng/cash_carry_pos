// Packaging parity guard (mix audit Dec 18, slice D).
//
// 1.1.85 shipped a sync worker that could not start: sync-worker
// imports money-queue.mjs -> money-payload.mjs (non-sale money
// sync), but neither the Windows staging list nor the Linux
// package list included them, so every sync on the installed app
// died with ERR_MODULE_NOT_FOUND and no bill/money row ever
// pushed. This guard walks the relative-import closure of every
// staged offline file and requires both package lists to carry
// the whole closure. It also pins the desktop file list against
// main.cjs requires and pg_restore.exe in the bundle (a .dump
// backup that cannot be restored is not a backup).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");

// Windows CI checks out with CRLF line endings; normalize every
// file read to LF so line-sensitive patterns (e.g. the package.sh
// cp continuation "\\\n" below) match on both platforms.
function readText(path) {
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}

function stagedFiles() {
  const stage = readText(join(HERE, "stage-windows.mjs"));
  const list = stage.match(/for \(const f of \[([\s\S]*?)\]\)/)[1];
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function linuxPackageFiles() {
  const sh = readText(join(HERE, "package.sh"));
  const cp = sh.match(/cp (offline\/[\s\S]*?) \\\n\s*offline\/README\.md/)[1];
  return [...cp.matchAll(/offline\/([\w.-]+)/g)].map((m) => m[1]);
}

function relativeImports(file) {
  const src = readText(join(HERE, file));
  return [...src.matchAll(/from\s+"\.\/([\w.-]+)"/g)].map((m) => m[1]);
}

test("windows staging carries the full import closure of staged files", () => {
  const staged = new Set(stagedFiles());
  for (const file of staged) {
    if (!file.endsWith(".mjs")) continue;
    for (const dep of relativeImports(file)) {
      assert.ok(
        staged.has(dep),
        `${file} imports ./${dep} but stage-windows.mjs does not stage it — installed sync/app dies on import`,
      );
    }
  }
  // The exact 1.1.85 regression, named.
  assert.ok(staged.has("money-queue.mjs"));
  assert.ok(staged.has("money-payload.mjs"));
});

test("linux package carries the same offline closure as windows", () => {
  const linux = new Set(linuxPackageFiles());
  for (const file of stagedFiles()) {
    if (file.endsWith(".md")) continue;
    assert.ok(
      linux.has(file),
      `package.sh (Linux) is missing offline/${file} that Windows stages`,
    );
  }
});

test("linux AppImage staging carries the same offline closure as windows", () => {
  // stage-linux.mjs (AppImage/.deb) shipped 1.1.85 without
  // sale-payload/money-queue/money-payload — same dead sync as
  // Windows. Pin it to the Windows list exactly.
  const stage = readText(join(HERE, "stage-linux.mjs"));
  const list = stage.match(/for \(const f of \[([\s\S]*?)\]\)/)[1];
  const linux = new Set([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const file of stagedFiles()) {
    assert.ok(
      linux.has(file),
      `stage-linux.mjs is missing offline/${file} that Windows stages`,
    );
  }
  assert.ok(linux.has("money-queue.mjs"));
  assert.ok(linux.has("money-payload.mjs"));
  assert.ok(linux.has("sale-payload.mjs"));
});

test("desktop package files cover every main.cjs local require", () => {
  const pkg = JSON.parse(
    readText(join(HERE, "desktop", "package.json")),
  );
  const files = new Set(pkg.build.files);
  const main = readText(join(HERE, "desktop", "main.cjs"));
  for (const m of main.matchAll(/require\("\.\/([\w.-]+)"\)/g)) {
    assert.ok(files.has(m[1]), `main.cjs requires ./${m[1]} but build.files omits it`);
  }
});

test("windows bundle keeps pg_restore so a daily backup can be restored", () => {
  const workflow = readText(
    join(ROOT, ".github", "workflows", "offline-exe.yml"),
  );
  assert.match(workflow, /\$keep = @\([^)]*"pg_restore\.exe"/);
  assert.match(workflow, /\$keep = @\([^)]*"pg_dump\.exe"/);
});

test("sync runs on the main computer only, never on a counter", () => {
  const main = readText(join(HERE, "desktop", "main.cjs"));
  const syncNow = main.slice(
    main.indexOf("function syncNow"),
    main.indexOf("const SYNC_SETTINGS_FILE"),
  );
  assert.match(syncNow, /if \(currentRole !== "main"\) return;/);
  assert.match(
    main,
    /ipcMain\.handle\("offline:sync-settings", \(event, next\) => \{\s+if \(!localAppSenderOk\(event\) \|\| currentRole !== "main"\)/,
  );
});
