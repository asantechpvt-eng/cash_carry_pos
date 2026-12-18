// Owner Dec 16: main laptop update kare to sab counters par update
// khud jaye. Proof: version compare exact, package store + manifest
// hash exact, LAN server serves only the running version, counter
// downloads over HTTP with progress and verifies SHA-256 — a
// corrupted package is refused and never installed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, writeFileSync, readFileSync, existsSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createHash, randomBytes } = require("node:crypto");
const {
  compareVersions, packageFileName, storeUpdatePackage, servablePackage,
  createLanUpdateServer, checkLanUpdate, downloadLanUpdate, parseLatestYml,
  ensureMainUpdatePackage, buildUpdateHelperCmd, buildHiddenHelperVbs, updateMarkerAction,
} = require("./lan-update.cjs");

function tempDir() {
  return mkdtempSync(join(tmpdir(), "lan-update-test-"));
}

test("version compare is numeric and exact", () => {
  assert.equal(compareVersions("1.1.18", "1.1.17"), 1);
  assert.equal(compareVersions("1.1.17", "1.1.17"), 0);
  assert.equal(compareVersions("1.1.9", "1.1.17"), -1);
  assert.equal(compareVersions("1.2", "1.1.99"), 1);
  assert.equal(compareVersions("", "0.0.1"), -1);
});

test("package store records exact size and sha256, prunes old", async () => {
  const dir = tempDir();
  const src = join(dir, "src.exe");
  const bytes = randomBytes(100_000);
  writeFileSync(src, bytes);
  const manifest = await storeUpdatePackage({ sourceFile: src, version: "1.1.18", dir });
  assert.equal(manifest.file, packageFileName("1.1.18"));
  assert.equal(manifest.size, bytes.length);
  assert.equal(manifest.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.deepEqual(servablePackage(dir, "1.1.18"), manifest);
  assert.equal(servablePackage(dir, "1.1.19"), null);
  // A truncated stored file is never served.
  writeFileSync(join(dir, manifest.file), bytes.subarray(0, 10));
  assert.equal(servablePackage(dir, "1.1.18"), null);
});

test("counter downloads from main over LAN, progress + hash verified", async () => {
  const mainDir = tempDir();
  const counterDir = tempDir();
  const bytes = randomBytes(300_000);
  const src = join(mainDir, "src.exe");
  writeFileSync(src, bytes);
  await storeUpdatePackage({ sourceFile: src, version: "1.1.18", dir: mainDir });
  const server = createLanUpdateServer({ dir: mainDir, version: "1.1.18" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    // Same version: no update. Older counter: exact manifest.
    assert.equal(await checkLanUpdate({ host: "127.0.0.1", port, currentVersion: "1.1.18" }), null);
    assert.equal(await checkLanUpdate({ host: "127.0.0.1", port, currentVersion: "1.1.19" }), null);
    const manifest = await checkLanUpdate({ host: "127.0.0.1", port, currentVersion: "1.1.17" });
    assert.equal(manifest.version, "1.1.18");
    const progress = [];
    const dest = await downloadLanUpdate({
      host: "127.0.0.1", port, manifest, destDir: counterDir,
      onProgress: (p) => progress.push(p),
    });
    assert.deepEqual(readFileSync(dest), bytes);
    assert.equal(progress[progress.length - 1], 100);
    assert.ok(progress.every((p) => p >= 0 && p <= 100));
    // Corrupted manifest hash: download refused, nothing kept.
    await assert.rejects(
      downloadLanUpdate({
        host: "127.0.0.1", port, destDir: counterDir,
        manifest: { ...manifest, sha256: "0".repeat(64) },
      }),
      /did not match/,
    );
    assert.equal(existsSync(join(counterDir, `${manifest.file}.part`)), false);
  } finally {
    server.close();
  }
});

test("main with no stored package answers no package, counter waits", async () => {
  const server = createLanUpdateServer({ dir: tempDir(), version: "1.1.18" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    assert.equal(
      await checkLanUpdate({ host: "127.0.0.1", port: server.address().port, currentVersion: "1.1.17" }),
      null,
    );
  } finally {
    server.close();
  }
});

test("ensure package from updater cache; feed yml parses exact", async () => {
  const dir = tempDir();
  const cache = tempDir();
  const bytes = randomBytes(50_000);
  writeFileSync(join(cache, packageFileName("1.1.18")), bytes);
  const manifest = await ensureMainUpdatePackage({
    version: "1.1.18", dir, updaterCacheDirs: [cache],
  });
  assert.equal(manifest.size, bytes.length);
  assert.deepEqual(readFileSync(join(dir, manifest.file)), bytes);
  const yml = [
    "version: 1.1.18",
    "files:",
    "  - url: CashCarry-Offline-POS-Setup-1.1.18.exe",
    "    sha512: abcDEF123+/==",
    "    size: 135930627",
    "path: CashCarry-Offline-POS-Setup-1.1.18.exe",
    "sha512: abcDEF123+/==",
    "releaseDate: '2026-12-16T00:00:00.000Z'",
  ].join("\n");
  assert.deepEqual(parseLatestYml(yml), {
    version: "1.1.18",
    file: "CashCarry-Offline-POS-Setup-1.1.18.exe",
    sha512: "abcDEF123+/==",
    size: 135930627,
  });
  assert.equal(parseLatestYml("version: 1.1.18\npath: ../evil.exe\nsha512: x\n  size: 5"), null);
});

test("update helper waits app exit, silent force-run, relaunches exe (owner Dec 16 gaib/loop)", () => {
  const cmd = buildUpdateHelperCmd({ pid: 4242, installer: "C:\\Users\\x\\AppData\\Roaming\\CashCarryOfflinePOS\\updates-download\\setup.exe", exePath: "C:\\Users\\x\\AppData\\Local\\Programs\\Cash & Carry Offline POS\\Cash & Carry Offline POS.exe" });
  assert.match(cmd, /set PID=4242/);
  assert.match(cmd, /tasklist \/FI "PID eq %PID%"/);
  assert.match(cmd, /start \/wait "" %INSTALLER% \/S --updated --force-run/);
  assert.match(cmd, /set EXE="C:\\Users\\x\\AppData\\Local\\Programs\\Cash & Carry Offline POS\\Cash & Carry Offline POS\.exe"/);
  // Owner Dec 18: installer temp copy chal raha ho to exe start
  // nahi — setup/uninstaller process + exe size stable ka wait,
  // phir start + process tasdeeq + 3 retry, har phase log.
  assert.match(cmd, /:waitinstall/);
  assert.match(cmd, /IMAGENAME eq %SETUPNAME%/);
  assert.match(cmd, /Uninstall Cash & Carry Offline POS\.exe/);
  assert.match(cmd, /%%~zA/);
  assert.match(cmd, /if %ITRIES% GEQ 180 goto reopen/);
  // Owner Dec 19: installer khatam honay ke baad khali wait nahi —
  // pehla check foran (sleep se pehle), 1s poll, reopen verify 3s.
  assert.match(cmd, /:waitinstall\r\nset \/a ITRIES\+=1/);
  assert.match(cmd, /:waitinstallsleep\r\ntimeout \/t 1 \/nobreak >nul\r\ngoto waitinstall/);
  assert.match(cmd, /timeout \/t 3 \/nobreak >nul/);
  assert.doesNotMatch(cmd, /timeout \/t 6 \/nobreak/);
  assert.match(cmd, /set "EXENAME=Cash & Carry Offline POS\.exe"/);
  assert.match(cmd, /if %ATTEMPT% LSS 3 goto tryopen/);
  assert.match(cmd, /update-helper\.log/);
  assert.doesNotMatch(cmd, /timeout \/t 2 \/nobreak >nul\r\nstart/);
  // Purana tareeqa (2s timeout + /S, no relaunch) nahi.
  assert.doesNotMatch(cmd, /timeout \/t 2 \/nobreak >nul &/);
});

test("version marker: complete clears, recent attempt waits, no loop (owner Dec 16)", () => {
  const now = 1_000_000_000;
  assert.equal(updateMarkerAction({ marker: { version: "1.1.40", at: now - 60_000 }, version: "1.1.40", now }), "complete");
  assert.equal(updateMarkerAction({ marker: { version: "1.1.40", at: now - 60_000 }, version: "1.1.41", now }), "complete");
  assert.equal(updateMarkerAction({ marker: { version: "1.1.40", at: now - 60_000 }, version: "1.1.39", now }), "wait");
  assert.equal(updateMarkerAction({ marker: { version: "1.1.40", at: now - 31 * 60_000 }, version: "1.1.39", now }), "none");
  assert.equal(updateMarkerAction({ marker: null, version: "1.1.39", now }), "none");
});

test("helper exact PID + wait cap, marker 2 fails no loop", () => {
  const cmd = buildUpdateHelperCmd({ pid: 4242, installer: "C:\\setup.exe", exePath: "C:\\app.exe" });
  assert.match(cmd, /FO CSV/);
  assert.match(cmd, /TRIES/);
  // Owner Dec 19: app atki ho to 120s black wait nahi — 25s
  // baad purana process band, install aage, app dobara khule.
  assert.match(cmd, /if %TRIES% GEQ 25 goto forceclose/);
  assert.match(cmd, /taskkill \/PID %PID% \/T \/F/);
  assert.doesNotMatch(cmd, /TRIES% GEQ 120/);
  assert.match(cmd, /:reopen\r\nset \/a ATTEMPT=0/);
  assert.equal(updateMarkerAction({ marker: { version: "1.1.40", at: 10**13 - 60_000, attempts: 2 }, version: "1.1.38", now: 10**13 }), "wait");
  assert.equal(updateMarkerAction({ marker: { version: "1.1.40", at: 0, attempts: 2 }, version: "1.1.38", now: 10**13 }), "none", "24h baad update retry");
  assert.equal(updateMarkerAction({ marker: { version: "1.1.40", at: 0, attempts: 1 }, version: "1.1.40", now: 10**13 }), "complete");
});

test("download hang par timeout, counter phansta nahi (owner Dec 16)", async () => {
  const http = require("node:http");
  const { createHash } = require("node:crypto");
  const dir = tempDir();
  const payload = Buffer.alloc(1024, 7);
  const manifest = {
    app: "cash-carry-offline-pos", version: "9.9.9",
    file: "CashCarry-Offline-POS-Setup-9.9.9.exe",
    size: payload.length,
    sha256: createHash("sha256").update(payload).digest("hex"),
  };
  // Server headers bhej kar chup ho jata hai — purana code yahin
  // hamesha ke liye phans jata tha.
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Length": payload.length });
    res.write(payload.subarray(0, 10));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await assert.rejects(
      downloadLanUpdate({
        host: "127.0.0.1", port: server.address().port, manifest,
        destDir: dir, inactivityTimeoutMs: 300, totalTimeoutMs: 5000,
      }),
      /timed out/,
    );
    assert.equal(existsSync(join(dir, `${manifest.file}.part`)), false);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

// Integrity audit Dec 18: hash alone travels the same channel as
// the package. A signed manifest verifies against the owner
// public key; tampered signature/identity refuses; unsigned is
// rollout-only and refuses once signatures are required. A
// disconnected counter gets no update from the main computer.
test("signed manifest verifies; tamper refuses; unsigned gated by required flag", async () => {
  const { generateKeyPairSync, sign } = require("node:crypto");
  const {
    updateSignaturePayload, verifyUpdateSignature, assertUpdateSignature,
  } = require("./lan-update.cjs");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const manifest = {
    app: "cash-carry-offline-pos", version: "1.1.82",
    file: packageFileName("1.1.82"), size: 12345, sha256: "a".repeat(64),
  };
  manifest.signature = sign(null, updateSignaturePayload(manifest), privateKey)
    .toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.equal(verifyUpdateSignature(manifest, publicKeyPem), true);
  assert.equal(assertUpdateSignature(manifest, { publicKeyPem }), "signed");
  // Same signature, different package identity: refuses.
  assert.equal(verifyUpdateSignature({ ...manifest, sha256: "b".repeat(64) }, publicKeyPem), false);
  assert.throws(
    () => assertUpdateSignature({ ...manifest, version: "1.1.83" }, { publicKeyPem }),
    /signature did not verify/,
  );
  // Attacker key: refuses.
  const attacker = generateKeyPairSync("ed25519");
  const forged = {
    ...manifest,
    signature: sign(null, updateSignaturePayload(manifest), attacker.privateKey)
      .toString("base64url"),
  };
  assert.equal(verifyUpdateSignature(forged, publicKeyPem), false);
  // Unsigned: rollout passes, required refuses.
  const unsigned = { ...manifest, signature: undefined };
  assert.equal(assertUpdateSignature(unsigned, { publicKeyPem }), "unsigned");
  assert.throws(
    () => assertUpdateSignature(unsigned, { required: true, publicKeyPem }),
    /not signed/,
  );
});

test("disconnected counter is refused the LAN update package", async (t) => {
  const dir = tempDir();
  const src = join(dir, "src.exe");
  writeFileSync(src, randomBytes(10_000));
  await storeUpdatePackage({ sourceFile: src, version: "1.1.82", dir });
  const server = createLanUpdateServer({
    dir, version: "1.1.82", isBlockedAddress: () => true,
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const port = server.address().port;
  // No manifest is handed to a disconnected counter.
  assert.equal(
    await checkLanUpdate({ host: "127.0.0.1", port, currentVersion: "1.1.81" }),
    null,
  );
  const versionRes = await fetch(`http://127.0.0.1:${port}/version.json`);
  assert.equal(versionRes.status, 403);
  assert.equal((await versionRes.json()).disconnected, true);
  const res = await fetch(`http://127.0.0.1:${port}/package.exe`);
  assert.equal(res.status, 403);
});

// Owner Dec 17 Linux app: mixed Windows/Linux shop mein galat
// platform ka package kabhi counter par nahi jana chahye.
test("linux package is separate: linux counter never gets the .exe", async () => {
  const { buildUpdateHelperSh, manifestFileName, feedFileName } = require("./lan-update.cjs");
  assert.equal(packageFileName("1.1.83", "linux"), "CashCarry-Offline-POS-1.1.83.AppImage");
  assert.equal(packageFileName("1.1.83"), "CashCarry-Offline-POS-Setup-1.1.83.exe");
  assert.equal(manifestFileName("linux"), "manifest-linux.json");
  assert.equal(feedFileName("linux"), "latest-linux.yml");
  const mainDir = tempDir();
  const winSrc = join(mainDir, "src.exe");
  const linuxSrc = join(mainDir, "src.AppImage");
  writeFileSync(winSrc, randomBytes(50_000));
  writeFileSync(linuxSrc, randomBytes(60_000));
  await storeUpdatePackage({ sourceFile: winSrc, version: "1.1.84", dir: mainDir });
  const linuxManifest = await storeUpdatePackage({
    sourceFile: linuxSrc, version: "1.1.84", dir: mainDir, platform: "linux",
  });
  assert.equal(linuxManifest.platform, "linux");
  assert.equal(servablePackage(mainDir, "1.1.84", "linux").file, "CashCarry-Offline-POS-1.1.84.AppImage");
  assert.equal(servablePackage(mainDir, "1.1.84").file, "CashCarry-Offline-POS-Setup-1.1.84.exe");
  const server = createLanUpdateServer({ dir: mainDir, version: "1.1.84" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const forLinux = await checkLanUpdate({
      host: "127.0.0.1", port, currentVersion: "1.1.83", platform: "linux",
    });
    assert.equal(forLinux.file, "CashCarry-Offline-POS-1.1.84.AppImage");
    const forWin = await checkLanUpdate({
      host: "127.0.0.1", port, currentVersion: "1.1.83", platform: "win32",
    });
    assert.equal(forWin.file, "CashCarry-Offline-POS-Setup-1.1.84.exe");
    const dest = await downloadLanUpdate({
      host: "127.0.0.1", port, manifest: forLinux, destDir: tempDir(),
    });
    assert.equal(readFileSync(dest).length, 60_000);
  } finally {
    server.close();
  }
  const sh = buildUpdateHelperSh({
    pid: 4242,
    installer: "/home/owner/.config/CashCarryOfflinePOS/updates-download/CashCarry-Offline-POS-1.1.84.AppImage",
    appImagePath: "/home/owner/POS.AppImage",
  });
  assert.match(sh, /kill -0 "\$PID"/);
  assert.match(sh, /chmod \+x '\/home\/owner\/POS\.AppImage\.new'/);
  assert.match(sh, /mv '\/home\/owner\/POS\.AppImage\.new' '\/home\/owner\/POS\.AppImage'/);
  assert.match(sh, /nohup '\/home\/owner\/POS\.AppImage'/);
});

test("feed package store moves streamed file, no second copy (owner Dec 19)", async () => {
  const dir = tempDir();
  const bytes = randomBytes(80_000);
  const tmp = join(dir, "CashCarry-Offline-POS-Setup-1.1.102.exe.feed-part");
  writeFileSync(tmp, bytes);
  const manifest = await storeUpdatePackage({
    sourceFile: tmp, version: "1.1.102", dir, moveSource: true,
  });
  assert.equal(existsSync(tmp), false, "streamed tmp moved, not copied");
  assert.equal(manifest.size, bytes.length);
  assert.deepEqual(readFileSync(join(dir, manifest.file)), bytes);
  assert.equal(
    manifest.sha256,
    createHash("sha256").update(bytes).digest("hex"),
  );
});

test("black findstr console kabhi nahi: helper wscript hidden (owner Dec 19)", () => {
  const vbs = buildHiddenHelperVbs("C:\\Users\\x\\AppData\\Roaming\\CashCarryOfflinePOS\\update-helper.cmd");
  assert.match(vbs, /On Error Resume Next/);
  assert.match(vbs, /WScript\.Shell.*Run "cmd \/c " & Chr\(34\) & "C:/);
  assert.match(vbs, /Chr\(34\), 0, False/);
  // Space/& wala username path bhi sahi banta hai.
  const vbs2 = buildHiddenHelperVbs("C:\\Users\\A B & C\\update-helper.cmd");
  assert.match(vbs2, /A B & C/);
  const cmd = buildUpdateHelperCmd({ pid: 1, installer: "C:\\setup.exe", exePath: "C:\\Cash & Carry Offline POS.exe" });
  assert.match(cmd, /if not exist %INSTALLER% goto reopen/);
});
