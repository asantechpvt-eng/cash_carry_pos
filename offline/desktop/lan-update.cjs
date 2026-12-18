// LAN counter auto-update (owner Dec 16, 2026: updating the main
// computer must update every counter by itself). The main
// computer keeps the installer package for the
// version it is running and serves it on the shop network; a
// counter that finds the main computer running a newer version
// downloads the package from the main computer (no internet needed
// on the counter), verifies its SHA-256, installs silently and
// reopens itself. Shop data lives in %APPDATA%\CashCarryOfflinePOS
// and is never touched by install/update. Pure helpers + a small
// HTTP server/client here so they can be unit-tested without
// Electron; main.cjs owns the windows and the installer launch.

const http = require("node:http");
const https = require("node:https");
const { createHash, createPublicKey, verify } = require("node:crypto");
const { LICENSE_PUBLIC_KEY_PEM } = require("./license.cjs");
const {
  existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync,
  statSync, renameSync, rmSync, readdirSync, createReadStream,
  createWriteStream,
} = require("node:fs");
const { join, basename } = require("node:path");

const LAN_UPDATE_PORT = 3102;
const APP_ID = "cash-carry-offline-pos";

// "1.1.18" > "1.1.17"; missing parts count as 0. Returns 1/0/-1.
function compareVersions(a, b) {
  const pa = String(a || "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

// Mixed Windows/Linux shop (owner Dec 17 Linux app): har platform
// ka package alag naam + alag manifest. Windows counter ko Linux
// AppImage aur Linux counter ko .exe kabhi nahi milega — platform
// manifest mein likha hai aur counter apna platform maangta hai.
function packageFileName(version, platform = "win32") {
  return platform === "linux"
    ? `CashCarry-Offline-POS-${version}.AppImage`
    : `CashCarry-Offline-POS-Setup-${version}.exe`;
}
function manifestFileName(platform = "win32") {
  return platform === "linux" ? "manifest-linux.json" : "manifest.json";
}
function feedFileName(platform = "win32") {
  return platform === "linux" ? "latest-linux.yml" : "latest.yml";
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (d) => hash.update(d));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

// Package signature (integrity audit Dec 18): the SHA-256 in the
// manifest travels over the same unauthenticated LAN channel as
// the package, so it proves the download was not corrupted — not
// that it came from the owner. A signed manifest closes that: the
// release is signed with the owner's Ed25519 private key (the
// same key family as license keys; private key never in the repo
// or app, see offline/keygen/sign-update.mjs) and every counter
// verifies it against the embedded public key before installing.
// A manifest carrying a signature that does not verify is refused
// outright. Unsigned packages still install during rollout
// (UPDATE_SIGNATURE_REQUIRED=false) because the public feed does
// not publish signatures yet; flip it once every feed release is
// signed, and unsigned LAN packages will be refused too.
const UPDATE_SIGNATURE_REQUIRED = false;

function updateSignaturePayload({ version, file, size, sha256 }) {
  return Buffer.from(
    ["AK-UPDATE-1", APP_ID, version, file, String(size), sha256].join("\n"),
    "utf8",
  );
}

function verifyUpdateSignature(manifest, publicKeyPem = LICENSE_PUBLIC_KEY_PEM) {
  if (!manifest || typeof manifest.signature !== "string" || !manifest.signature) {
    return false;
  }
  try {
    const signature = Buffer.from(
      manifest.signature.replace(/-/g, "+").replace(/_/g, "/"), "base64",
    );
    return verify(
      null, updateSignaturePayload(manifest),
      createPublicKey(publicKeyPem), signature,
    );
  } catch {
    return false;
  }
}

// Throws when the manifest must not be installed: a present but
// invalid signature always refuses; a missing signature refuses
// only once signatures are required.
function assertUpdateSignature(manifest, { required = UPDATE_SIGNATURE_REQUIRED, publicKeyPem } = {}) {
  if (manifest?.signature) {
    if (!verifyUpdateSignature(manifest, publicKeyPem)) {
      throw new Error("Update package signature did not verify; not installing.");
    }
    return "signed";
  }
  if (required) {
    throw new Error("Update package is not signed; not installing.");
  }
  return "unsigned";
}

function readManifest(dir, platform = "win32") {
  try {
    const m = JSON.parse(readFileSync(join(dir, manifestFileName(platform)), "utf8"));
    if (m && m.app === APP_ID && typeof m.version === "string" &&
        typeof m.file === "string" && basename(m.file) === m.file &&
        Number(m.size) > 0 && /^[0-9a-f]{64}$/.test(m.sha256 || "")) {
      if (m.signature !== undefined && typeof m.signature !== "string") return null;
      return m;
    }
  } catch { /* no package stored yet */ }
  return null;
}

// The package this computer can serve: manifest + file present with
// the exact recorded size. (Hash is verified when the package is
// stored and again by the counter after download.)
function servablePackage(dir, version, platform = "win32") {
  const m = readManifest(dir, platform);
  if (m && m.platform && m.platform !== platform) return null;
  if (!m || m.version !== version) return null;
  try {
    if (statSync(join(dir, m.file)).size !== m.size) return null;
  } catch { return null; }
  return m;
}

// Copy an installer into the updates folder and record its exact
// size + SHA-256. Written via temp + rename so a counter never
// downloads a half-copied package. Older packages are pruned,
// keeping the newest two.
async function storeUpdatePackage({ sourceFile, version, dir, platform = "win32", signature = null, moveSource = false }) {
  mkdirSync(dir, { recursive: true });
  const file = packageFileName(version, platform);
  const dest = join(dir, file);
  const existing = servablePackage(dir, version, platform);
  if (!existing || existing.file !== file) {
    const tmp = `${dest}.part-${process.pid}`;
    // Feed download pehle hi isi folder mein stream hota hai:
    // rename se doosri 137-189 MB copy nahi hoti (owner Dec 19:
    // lambe process khatam). Updater cache se copy hi rahegi,
    // cache file updater ki hai, move nahi karni.
    if (moveSource) renameSync(sourceFile, tmp);
    else copyFileSync(sourceFile, tmp);
    renameSync(tmp, dest);
  }
  const manifest = {
    app: APP_ID,
    platform,
    arch: "x64",
    version,
    file,
    size: statSync(dest).size,
    sha256: await sha256File(dest),
    ...(signature ? { signature } : {}),
    storedAt: new Date().toISOString(),
  };
  // A package whose signature does not verify is never stored,
  // so it can never be served to a counter.
  if (signature) assertUpdateSignature(manifest);
  const manifestTmp = join(dir, `${manifestFileName(platform)}.part-${process.pid}`);
  writeFileSync(manifestTmp, JSON.stringify(manifest, null, 2));
  renameSync(manifestTmp, join(dir, manifestFileName(platform)));
  try {
    const packages = readdirSync(dir)
      .filter((n) => (platform === "linux"
        ? /^CashCarry-Offline-POS-.+\.AppImage$/.test(n)
        : /^CashCarry-Offline-POS-Setup-.+\.exe$/.test(n)) && n !== file)
      .map((n) => ({ n, v: n.replace(/^CashCarry-Offline-POS-(Setup-)?|\.(exe|AppImage)$/g, "") }))
      .sort((a, b) => compareVersions(b.v, a.v));
    for (const old of packages.slice(1)) rmSync(join(dir, old.n), { force: true });
  } catch { /* prune is best-effort */ }
  return manifest;
}

// Main computer: serve the stored package for the running version.
//   GET /version.json?platform=linux -> manifest (404 when none yet)
//   GET /package?platform=linux      -> the package bytes
//   GET /package.exe                 -> Windows package (old counters)
function createLanUpdateServer({ dir, version, log = () => {}, isBlockedAddress = null }) {
  const server = http.createServer((req, res) => {
    // A counter the owner disconnected gets no update either;
    // reconnecting restores updates with everything else.
    if (isBlockedAddress && isBlockedAddress(req.socket.remoteAddress)) {
      res.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify({ ok: false, error: "Main server disconnected.", disconnected: true }));
    }
    let url;
    try { url = new URL(req.url, "http://127.0.0.1"); } catch { url = { pathname: req.url, searchParams: new URLSearchParams() }; }
    const platform = url.searchParams.get("platform") === "linux" ? "linux" : "win32";
    const manifest = servablePackage(dir, version, platform);
    if (url.pathname === "/version.json") {
      if (!manifest) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ app: APP_ID, version, package: null }));
      }
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify(manifest));
    }
    if ((url.pathname === "/package" || url.pathname === "/package.exe") && manifest) {
      const file = join(dir, manifest.file);
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": manifest.size,
        "Cache-Control": "no-store",
      });
      const stream = createReadStream(file);
      stream.on("error", () => res.destroy());
      return stream.pipe(res);
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end("Not found");
  });
  server.on("error", (e) => log(`LAN update server: ${e.message}`));
  return server;
}

function getJson({ host, port, path, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path, timeout: timeoutMs }, (res) => {
      let raw = "";
      res.on("data", (d) => { raw += d; });
      res.on("end", () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
        catch { reject(new Error("Main computer sent an unreadable update reply.")); }
      });
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("Main computer update check timed out.")); });
    req.on("error", reject);
  });
}

// Counter: ask the main computer what package it serves. Resolves
// the manifest only when it is strictly newer than this counter.
async function checkLanUpdate({ host, port = LAN_UPDATE_PORT, currentVersion, platform = "win32" }) {
  const { status, body } = await getJson({
    host, port, path: `/version.json?platform=${encodeURIComponent(platform)}`,
  });
  if (status !== 200 || !body || body.app !== APP_ID) return null;
  // Purana main (platform field nahi) sirf Windows package deta hai;
  // Linux counter usay kabhi install nahi karega.
  if ((body.platform || "win32") !== platform) return null;
  if (compareVersions(body.version, currentVersion) <= 0) return null;
  // Main is newer but its package is not ready yet (feed/main
  // package mismatch): no error loop, the counter opens normally
  // and retries on the next check.
  if (!body.file) return null;
  if (basename(String(body.file || "")) !== body.file ||
      !/^[0-9a-f]{64}$/.test(body.sha256 || "") || !(Number(body.size) > 0)) {
    throw new Error("Main computer update package details are not valid.");
  }
  assertUpdateSignature(body);
  return body;
}

// Counter: download the package from the main computer with
// progress, then verify exact size + SHA-256 before it is ever
// run. A failed check deletes the partial file and throws — the
// counter keeps selling on its current version.
async function downloadLanUpdate({
  host, port = LAN_UPDATE_PORT, manifest, destDir, onProgress = () => {},
  inactivityTimeoutMs = 60_000, totalTimeoutMs = 10 * 60_000,
}) {
  mkdirSync(destDir, { recursive: true });
  const dest = join(destDir, manifest.file);
  const part = `${dest}.part`;
  rmSync(part, { force: true });
  await new Promise((resolve, reject) => {
    // Timeout recovery (owner Dec 16: counter update screen phans
    // gayi, app khule): download hang ho to screen hamesha ke liye
    // atki rehti thi. 60s tak koi data na aye ya kul 10 minute se
    // zyada lage to download rukta hai, error ata hai aur counter
    // apni purani screen par wapas khul jata hai.
    let settled = false;
    const fail = (e) => { if (!settled) { settled = true; reject(e); } };
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const req = http.get(
      { host, port, path: `/package?platform=${encodeURIComponent(manifest.platform || "win32")}`, timeout: inactivityTimeoutMs },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return fail(new Error(`Main computer update download failed (${res.statusCode}).`));
        }
        let received = 0;
        const out = createWriteStream(part);
        res.on("data", (d) => {
          received += d.length;
          onProgress(Math.max(0, Math.min(100, Math.round((received / manifest.size) * 100))));
        });
        res.pipe(out);
        out.on("finish", () => out.close(done));
        out.on("error", fail);
        res.on("error", fail);
      },
    );
    req.on("timeout", () => {
      req.destroy();
      fail(new Error("Main computer update download timed out; counter opens normally and will retry."));
    });
    req.on("error", fail);
    const totalTimer = setTimeout(() => {
      req.destroy();
      fail(new Error("Main computer update download timed out; counter opens normally and will retry."));
    }, totalTimeoutMs);
    if (totalTimer.unref) totalTimer.unref();
    req.on("close", () => clearTimeout(totalTimer));
  }).catch((e) => { rmSync(part, { force: true }); throw e; });
  const size = statSync(part).size;
  const sha256 = await sha256File(part);
  if (size !== manifest.size || sha256 !== manifest.sha256) {
    rmSync(part, { force: true });
    throw new Error("Downloaded update did not match the main computer package; not installing.");
  }
  // Final gate before the installer can ever run: signature
  // (when present / required) over the exact verified bytes.
  try {
    assertUpdateSignature({ ...manifest, size, sha256 });
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
  rmSync(dest, { force: true });
  renameSync(part, dest);
  onProgress(100);
  return dest;
}

// Parse the public feed latest.yml (main computer fallback when it
// was installed from a direct download and has no cached package
// to serve counters). Only the exact running version is fetched.
function parseLatestYml(text) {
  const version = /^version:\s*(\S+)\s*$/m.exec(text)?.[1] || null;
  const file = /^path:\s*(\S+)\s*$/m.exec(text)?.[1] || null;
  const sha512 = /^sha512:\s*(\S+)\s*$/m.exec(text)?.[1] || null;
  const size = Number(/^\s+size:\s*(\d+)\s*$/m.exec(text)?.[1] || 0);
  if (!version || !file || basename(file) !== file || !sha512 || !(size > 0)) return null;
  return { version, file, sha512, size };
}

function httpsGetBuffer(url, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Update feed replied ${res.statusCode}.`));
      }
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => resolve(Buffer.concat(chunks)));
    });
    req.on("timeout", () => { req.destroy(); reject(new Error("Update feed timed out.")); });
    req.on("error", reject);
  });
}

// Package download stream mein seedha file par (owner Dec 19:
// lambe process khatam): pehle poora 137-189 MB package memory
// buffer mein aata tha, phir disk par likha jata tha, phir copy
// hota tha — selling ke doran main computer par RAM/CPU bojh.
// Ab ek hi pass: stream -> file, sha512 saath saath. Aadhi file
// kabhi servable nahi banti (caller size+hash verify ke baad hi
// store karta hai, fail par tmp delete).
function httpsGetToFile(url, destFile, timeoutMs = 10 * 60_000) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha512");
    let size = 0;
    let settled = false;
    const fail = (e) => {
      if (settled) return;
      settled = true;
      try { rmSync(destFile, { force: true }); } catch { /* best effort */ }
      reject(e);
    };
    const req = https.get(url, { timeout: timeoutMs }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return fail(new Error(`Update feed replied ${res.statusCode}.`));
      }
      const out = createWriteStream(destFile);
      res.on("data", (d) => { hash.update(d); size += d.length; });
      res.on("error", fail);
      out.on("error", fail);
      out.on("finish", () => {
        if (settled) return;
        settled = true;
        resolve({ size, sha512: hash.digest("base64") });
      });
      res.pipe(out);
    });
    req.on("timeout", () => { req.destroy(); fail(new Error("Update feed timed out.")); });
    req.on("error", fail);
  });
}

// Main computer: make sure the running version's package is stored
// locally so counters can take it over the LAN. Sources, in order:
// already stored -> electron-updater's download cache -> the public
// feed (one download on the main computer only). Never throws:
// counters simply wait until a package is available.
async function ensureMainUpdatePackage({
  version, dir, updaterCacheDirs = [], feedUrl = null, log = () => {},
  platform = "win32",
}) {
  const existing = servablePackage(dir, version, platform);
  if (existing) return existing;
  for (const cacheDir of updaterCacheDirs) {
    try {
      const names = readdirSync(cacheDir)
        .filter((n) => n === packageFileName(version, platform));
      for (const name of names) {
        const manifest = await storeUpdatePackage({
          sourceFile: join(cacheDir, name), version, dir, platform,
        });
        log(`Update package v${version} stored from the updater cache for counters.`);
        return manifest;
      }
    } catch { /* cache folder may not exist yet */ }
  }
  if (!feedUrl) return null;
  try {
    const yml = (await httpsGetBuffer(`${feedUrl}${feedFileName(platform)}`)).toString("utf8");
    const feed = parseLatestYml(yml);
    if (!feed || feed.version !== version) return null;
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${feed.file}.feed-part`);
    const got = await httpsGetToFile(`${feedUrl}${feed.file}`, tmp, 10 * 60_000);
    if (got.size !== feed.size) { rmSync(tmp, { force: true }); throw new Error("feed package size mismatch"); }
    if (got.sha512 !== feed.sha512) { rmSync(tmp, { force: true }); throw new Error("feed package hash mismatch"); }
    // Signed feed release: <file>.sig carries the base64url
    // Ed25519 signature over the package identity. Present but
    // invalid = refuse the package whole; absent = unsigned
    // rollout package (see UPDATE_SIGNATURE_REQUIRED).
    let signature = null;
    try {
      signature = (await httpsGetBuffer(`${feedUrl}${feed.file}.sig`))
        .toString("utf8").trim() || null;
    } catch { signature = null; }
    const manifest = await storeUpdatePackage({
      sourceFile: tmp, version, dir, platform, signature, moveSource: true,
    });
    rmSync(tmp, { force: true });
    log(`Update package v${version} downloaded once on the main computer for counters.`);
    return manifest;
  } catch (e) {
    log(`Update package for counters not ready yet: ${e.message}`);
    return null;
  }
}

// Update-complete marker + relaunch helper (owner Dec 16: counter
// update 100% par app gaib, double click par phir update, band loop).
// Cause: silent NSIS (/S) runAfterFinish ko suppress karta hai aur
// installer app band honay se pehle chal parta tha (files locked,
// install fail, purani version khulti, phir wahi update — loop).
// Helper: app PID khatam honay ka wait, phir installer
// /S --updated --force-run, phir exe khud start agar na khula ho.
//
// Owner Dec 18 (update ke baad app foran nahi khulti, shortcut
// blank icon): asal wajah ye thi ke helper installer ko direct
// chala kar sirf 2 second baad exe start kar deta tha. NSIS
// installer khud ko temp folder mein copy karke dobara chalta
// hai, is liye pehla process foran khatam ho jata hai lekin asal
// install (purana uninstaller, files replace, shortcut banana)
// abhi chal raha hota hai. Usi doran exe start karne se exe
// missing/locked milti thi ya aadhi install par purani app
// single-instance lock le leti thi — app khulti hi nahi thi aur
// shortcut usi waqt bana hota tha jab exe replace ho rahi thi,
// is liye Windows blank icon cache kar leta tha.
// Solid tareeqa: installer start /wait se chalao, phir jab tak
// setup/uninstaller process chal raha hai ya exe ka size badal
// raha hai wait karo (cap 180s), phir exe start karke process
// zinda honay ki tasdeeq karo, na khulay to 3 dafa retry.
// Har phase update-helper.log mein likha jata hai taake wajah
// kabhi andaza na ho.
function buildUpdateHelperCmd({ pid, installer, exePath }) {
  const q = (v) => `"${String(v).replace(/"/g, "")}"`;
  const base = (v) => String(v).split(/[\\/]/).pop().replace(/"/g, "");
  return [
    "@echo off",
    "setlocal EnableExtensions",
    `set PID=${Number(pid) || 0}`,
    `set INSTALLER=${q(installer)}`,
    `set EXE=${q(exePath)}`,
    `set "SETUPNAME=${base(installer)}"`,
    `set "EXENAME=${base(exePath)}"`,
    'set "LOG=%~dp0update-helper.log"',
    'echo %DATE% %TIME% update helper start pid=%PID% >> "%LOG%"',
    "set /a TRIES=0",
    ":waitapp",
    'tasklist /FI "PID eq %PID%" /NH /FO CSV 2>nul | findstr /C:"\\"%PID%\\"" >nul',
    "if errorlevel 1 goto appclosed",
    "set /a TRIES+=1",
    "if %TRIES% GEQ 25 goto forceclose",
    "timeout /t 1 /nobreak >nul",
    "goto waitapp",
    ":forceclose",
    // App 25s mein band na ho (tray/heal mein atki) to black
    // screen par 120s wait nahi (owner Dec 19): database pehle
    // hi saaf band ho chuki hoti hai, purana process band karke
    // install aage badhta hai, app khud dobara khulti hai.
    'echo %DATE% %TIME% app still running after 25s, closing it for update >> "%LOG%"',
    "taskkill /PID %PID% /T /F >nul 2>nul",
    "timeout /t 2 /nobreak >nul",
    ":appclosed",
    'echo %DATE% %TIME% app closed, running installer >> "%LOG%"',
    // Installer file gaib ho (antivirus/cleanup) to app band
    // nahi rehni chahye: purani exe dobara khol do, update
    // agli dafa phir koshish hoga.
    "if not exist %INSTALLER% goto reopen",
    'start /wait "" %INSTALLER% /S --updated --force-run',
    'echo %DATE% %TIME% installer launcher returned, waiting install finish >> "%LOG%"',
    // Owner Dec 19 (Update foran khule, lambe process khatam):
    // pehle har check se pehle 2s sleep tha aur size-stable ke
    // liye do cycle lazmi thay — installer khatam honay ke baad
    // bhi kam az kam 4s khali wait. Ab pehla check foran, phir
    // 1s poll; size ek second stable ho to reopen. Cap wahi
    // 180s (180 x 1s), safety check koi kam nahi hua.
    "set /a ITRIES=0",
    "set LASTSIZE=0",
    ":waitinstall",
    "set /a ITRIES+=1",
    "if %ITRIES% GEQ 180 goto reopen",
    'tasklist /FI "IMAGENAME eq %SETUPNAME%" /NH 2>nul | findstr /I /C:"%SETUPNAME%" >nul',
    "if not errorlevel 1 goto waitinstallsleep",
    'tasklist /FI "IMAGENAME eq Uninstall Cash & Carry Offline POS.exe" /NH 2>nul | findstr /I /C:"Uninstall Cash" >nul',
    "if not errorlevel 1 goto waitinstallsleep",
    "if not exist %EXE% goto waitinstallsleep",
    "for %%A in (%EXE%) do set SIZE=%%~zA",
    'if not "%SIZE%"=="%LASTSIZE%" (set LASTSIZE=%SIZE%& goto waitinstallsleep)',
    'echo %DATE% %TIME% install finished, exe size stable %SIZE% >> "%LOG%"',
    "goto reopen",
    ":waitinstallsleep",
    "timeout /t 1 /nobreak >nul",
    "goto waitinstall",
    ":reopen",
    "set /a ATTEMPT=0",
    ":tryopen",
    "set /a ATTEMPT+=1",
    'echo %DATE% %TIME% opening app attempt %ATTEMPT% >> "%LOG%"',
    'if exist %EXE% start "" %EXE%',
    // 3s mein process nazar na aaye to retry foran (pehle 6s
    // khali wait tha; window start ho chuki hoti hai, ye sirf
    // tasdeeq/retry ka waqt hai).
    "timeout /t 3 /nobreak >nul",
    'tasklist /FI "IMAGENAME eq %EXENAME%" /NH 2>nul | findstr /I /C:"%EXENAME%" >nul',
    "if not errorlevel 1 goto opened",
    "if %ATTEMPT% LSS 3 goto tryopen",
    'echo %DATE% %TIME% app process not seen after 3 attempts >> "%LOG%"',
    "goto done",
    ":opened",
    'echo %DATE% %TIME% app process running >> "%LOG%"',
    ":done",
    "endlocal",
    "",
  ].join("\r\n");
}
// Black findstr console kabhi nahi (owner Dec 19: update par
// kaali screen sab system par reh jati thi, der se khulti thi).
// cmd.exe ko detached spawn karne par Windows apni console
// window bana deta hai, windowsHide ke bawajood batch ke andar
// tasklist|findstr wali kaali window poore update tak khuli
// rehti thi. Helper ab wscript (GUI, console hai hi nahi) se
// window style 0 = bilkul hidden chalta hai.
function buildHiddenHelperVbs(helperFile) {
  // Chr(34) quoting: username mein space ya & ho tab bhi path
  // sahi chalta hai — purani "" quoting aise path par toot kar
  // helper chup-chaap mar jata tha aur app dobara khulti hi
  // nahi thi (deep research Dec 19). On Error Resume Next:
  // script error ka dialog kabhi screen par nahi rukega.
  const q = String(helperFile).replace(/"/g, "");
  return [
    "On Error Resume Next",
    'CreateObject("WScript.Shell").Run "cmd /c " & Chr(34) & "' + q + '" & Chr(34), 0, False',
    "",
  ].join("\r\n");
}
// Linux AppImage counter update helper: app band honay ka wait,
// phir nayi AppImage purani jagah par (tmp + mv, aadhi file kabhi
// nahi), executable bit, aur app khud dobara khulay. Data folder
// (~/.config/CashCarryOfflinePOS) bilkul nahi chhedta.
function buildUpdateHelperSh({ pid, installer, appImagePath }) {
  const q = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
  return [
    "#!/bin/sh",
    `PID=${Number(pid) || 0}`,
    "TRIES=0",
    'while kill -0 "$PID" 2>/dev/null && [ "$TRIES" -lt 120 ]; do TRIES=$((TRIES+1)); sleep 1; done',
    // App band na hui ho to file replace nahi — maujooda app hi
    // dobara samne aayegi (second-instance), aadha update nahi.
    `if ! kill -0 "$PID" 2>/dev/null; then cp ${q(installer)} ${q(`${appImagePath}.new`)} && chmod +x ${q(`${appImagePath}.new`)} && mv ${q(`${appImagePath}.new`)} ${q(appImagePath)}; fi`,
    `nohup ${q(appImagePath)} >/dev/null 2>&1 &`,
    "",
  ].join("\n");
}
// Marker decision on boot / before a LAN update attempt:
// complete = running version marker tak pohanch gayi (marker saaf);
// wait = isi version ki koshish abhi haal mein hui, loop mat karo,
// app normal khule; none = koi marker nahi / purana marker.
function updateMarkerAction({ marker, version, now = Date.now(), cooldownMs = 30 * 60_000 }) {
  if (!marker || !marker.version) return "none";
  if (compareVersions(version, marker.version) >= 0) return "complete";
  // Do nakam koshishon ke baad isi version par kabhi loop nahi —
  // app normal khulegi, nayi version aane par hi update hoga.
  if (Number(marker.attempts || 1) >= 2 && now - Number(marker.at || 0) < 24 * 60 * 60_000) return "wait";
  if (now - Number(marker.at || 0) < cooldownMs) return "wait";
  return "none";
}

module.exports = {
  UPDATE_SIGNATURE_REQUIRED,
  updateSignaturePayload,
  verifyUpdateSignature,
  assertUpdateSignature,
  buildUpdateHelperCmd,
  buildHiddenHelperVbs,
  buildUpdateHelperSh,
  manifestFileName,
  feedFileName,
  updateMarkerAction,
  LAN_UPDATE_PORT,
  compareVersions,
  packageFileName,
  readManifest,
  servablePackage,
  storeUpdatePackage,
  createLanUpdateServer,
  checkLanUpdate,
  downloadLanUpdate,
  parseLatestYml,
  ensureMainUpdatePackage,
};
