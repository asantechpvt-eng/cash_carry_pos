// Embedded printer service for the Offline POS (owner Dec 14, 2026:
// the printer lives INSIDE the offline POS — one app only, no
// separate printer app to install or run).
//
// Same localhost protocol the POS already speaks
// (apps/app/lib/asanprint-client.ts):
//   GET  /status   -> { ok: true, version, platform }
//   GET  /printers -> { ok: true, printers: [...] }   (CUPS lpstat -p)
//   POST /print    -> { printer, text, cut } -> { ok: true, printer }
// Job bytes: ESC @ init + text + line feeds + GS V 0 cut, sent raw
// with `lp -d <printer> -o raw`. An unknown printer name falls back
// to the CUPS default printer. CORS * + Allow-Private-Network so the
// POS page can always reach it. Binds the LAN so a counter PC
// prints on the main computer's printer (Dec 15 retest); only
// loopback / private-network clients are answered.
//
// Started and stopped by offline/launcher.mjs together with the
// database and the POS app. Plain Node, no extra install.

import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { writeFileSync, unlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const IS_WINDOWS = process.platform === "win32";

export const PRINTER_VERSION = "1.2.0-offline";

function run(cmd, args) {
  return new Promise((resolve) => {
    // LC_ALL=C: localized CUPS output ("Drucker ...") par lpstat
    // parse fail na ho, printer list hamesha mile.
    execFile(cmd, args, {
      timeout: 10_000, windowsHide: true,
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    }, (err, stdout) => {
      resolve({ ok: !err, stdout: String(stdout ?? "") });
    });
  });
}

function powershell(script) {
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script]);
}

/** Virtual "printers" that save a FILE instead of printing
 *  (owner Dec 16: "Print Notification file saved Documents —
 *  slip band, seedha printer, no PDF file, memory full na ho").
 *  A slip must NEVER go to one of these: Windows Print to PDF
 *  silently saves a PDF into Documents on every bill and fills
 *  the disk. They are hidden from the printer list and refused
 *  as a print target / default fallback. */
const VIRTUAL_PRINTER_RE =
  /print to pdf|microsoft xps|xps document|onenote|send to onenote|\bfax\b|pdfcreator|cutepdf|dopdf|adobe pdf|foxit.*pdf|pdf24|bullzip|primopdf|nitro pdf|cups-pdf|^pdf$/i;

export function isVirtualPrinter(name) {
  return VIRTUAL_PRINTER_RE.test(String(name || ""));
}

/** Pick the real printer for a slip: exact configured name when
 *  it is a real printer, else a thermal-looking real printer
 *  (POS/80/thermal/receipt in the name), else the real default,
 *  else the first real printer. Virtual/PDF never wins. */
export function pickRealPrinter(requested, known, defaultName) {
  const real = (known || []).filter((n) => n && !isVirtualPrinter(n));
  if (requested && real.includes(requested)) return requested;
  // Windows names are case-insensitive in practice: "POS-80"
  // set in Settings must match a "pos-80" queue exactly.
  const ci = requested
    ? real.find((n) => n.toLowerCase() === String(requested).trim().toLowerCase())
    : null;
  if (ci) return ci;
  const thermal = real.find((n) => /pos|80|thermal|receipt|slip/i.test(n));
  if (thermal) return thermal;
  if (defaultName && real.includes(defaultName)) return defaultName;
  return real[0] || null;
}

async function listPrintersRaw(env = process.env) {
  if (IS_WINDOWS && !env.OFFLINE_LPSTAT) {
    const { ok, stdout } = await powershell(
      "Get-Printer | ForEach-Object { $_.Name }",
    );
    if (!ok) return [];
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((n) => n && !isVirtualPrinter(n))
      .sort();
  }
  const { ok, stdout } = await run(env.OFFLINE_LPSTAT || "lpstat", ["-p"]);
  if (!ok) return [];
  const names = [];
  for (const line of stdout.split("\n")) {
    const m = line.match(/^printer\s+(\S+)\s/);
    if (m && !isVirtualPrinter(m[1])) names.push(m[1]);
  }
  return names.sort();
}

async function defaultPrinterRaw(env = process.env) {
  if (IS_WINDOWS && !env.OFFLINE_LPSTAT) {
    const { ok, stdout } = await powershell(
      "(Get-CimInstance Win32_Printer | Where-Object { $_.Default } | Select-Object -First 1).Name",
    );
    const name = ok ? stdout.trim() : "";
    return name || null;
  }
  const { ok, stdout } = await run(env.OFFLINE_LPSTAT || "lpstat", ["-d"]);
  if (!ok) return null;
  const m = stdout.match(/:\s*(\S+)\s*$/m);
  return m ? m[1] : null;
}


// Printer discovery cache (owner Dec 16: slip late kabhi kabhi):
// EVERY slip used to spawn PowerShell twice (Get-Printer +
// Get-CimInstance default) before spooling — seconds, variable.
// Resolve once, cache 5 min, refresh both in parallel, warm at
// startup; a print failure invalidates so a changed printer is
// re-found on the next slip.
const PRINTER_CACHE_TTL_MS =
  Number(process.env.OFFLINE_PRINTER_CACHE_TTL_MS) || 5 * 60_000;
let printerCache = { at: 0, key: "", known: null, def: null, inflight: null };
// Generation guard: a background refresh that started before a
// failure invalidation must not resurrect the pre-failure list
// when it lands — the next slip has to re-resolve for real.
let printerCacheGen = 0;
function printerCacheKey(env) { return env.OFFLINE_LPSTAT || process.platform; }
async function refreshPrinters(env) {
  const key = printerCacheKey(env);
  if (printerCache.inflight && printerCache.key === key) return printerCache.inflight;
  const gen = printerCacheGen;
  const job = (async () => {
    const [known, def] = await Promise.all([listPrintersRaw(env), defaultPrinterRaw(env)]);
    if (gen !== printerCacheGen) return printerCache;
    printerCache = { at: Date.now(), key, known, def, inflight: null };
    return printerCache;
  })();
  printerCache = { ...printerCache, key, inflight: job };
  return job;
}
// (speed Dec 18) Stale-while-revalidate: once a real printer
// list is known, a slip NEVER waits for discovery again — the
// stale list prints now and discovery refreshes in the
// background for the next slip. Blocking refresh happens only
// when nothing was ever resolved, the known list is empty (a
// printer may have just been plugged in), the cache was
// invalidated after a print failure, or force is asked.
function staleKnownPrinters(env) {
  if (!printerCache.known || printerCache.known.length === 0) return null;
  if (printerCache.key !== printerCacheKey(env)) return null;
  return printerCache;
}
export async function listPrinters(env = process.env, force = false) {
  const fresh = printerCache.known && printerCache.key === printerCacheKey(env) && Date.now() - printerCache.at < PRINTER_CACHE_TTL_MS;
  if (!force && fresh) return printerCache.known;
  const stale = !force && staleKnownPrinters(env);
  if (stale) {
    void refreshPrinters(env).catch(() => {});
    return stale.known;
  }
  return (await refreshPrinters(env)).known ?? [];
}
export async function defaultPrinter(env = process.env) {
  const fresh = printerCache.known && printerCache.key === printerCacheKey(env) && Date.now() - printerCache.at < PRINTER_CACHE_TTL_MS;
  if (fresh) return printerCache.def;
  const stale = staleKnownPrinters(env);
  if (stale) {
    void refreshPrinters(env).catch(() => {});
    return stale.def;
  }
  return (await refreshPrinters(env)).def;
}
export function invalidatePrinterCache() { printerCacheGen++; printerCache = { at: 0, key: "", known: null, def: null, inflight: null }; }
export function warmPrinter(env = process.env) {
  void refreshPrinters(env).catch(() => {});
  if (IS_WINDOWS && !env.OFFLINE_LP && !env.OFFLINE_PRINT_NO_WORKER) ensureRawWorker();
}

/** ESC/POS job: init, text, feeds, optional full cut.
 *  Full-slip raster (owner Dec 25, 2026): when `rasterBase64`
 *  is present the job is ONLY the bitmap — the slip drawn as
 *  pixels in the app, exactly like the preview. Native text
 *  and the separate logo are ignored: a bitmap cannot
 *  double-strike, overlap or inherit printer font state. */
export function buildPrintJob(text, cut = true, logoRasterBase64 = null, rasterBase64 = null) {
  const head = Buffer.from([0x1b, 0x40]); // ESC @
  const raster = rasterBase64 ? Buffer.from(String(rasterBase64), "base64") : null;
  const logo = !raster && logoRasterBase64 ? Buffer.from(String(logoRasterBase64), "base64") : Buffer.alloc(0);
  const body = raster ?? Buffer.concat([logo, Buffer.from(String(text), "utf8")]);
  // Owner Dec 22 photo: footer agli slip ke TOP par tha —
  // 4 feeds cutter tak footer clear nahi karte thay. 8 feeds
  // footer ko cutter se aage le jate hain, phir cut.
  // Owner Dec 23 photo: slip neeche se cut, footer kata hua.
  // Owner Dec 24 photo: footer phir kata + agli slip ke upar —
  // ESC d LINES mein feed karta hai, aur slip ki apni line
  // spacing (ESC 3) ya reverse feed us feed ko kha jaati thi.
  // Ab tail feed FIXED DOTS (ESC J) mein hai: 300 dots
  // (~37mm, purane ESC d 10 ke barabar) phir GS V 66 0 cut —
  // spacing kuch bhi ho, footer hamesha cutter se aage.
  // No-cut par 180 dots taake footer tear bar se bahar aaye.
  const tail = cut
    ? Buffer.from([0x1b, 0x4a, 255, 0x1b, 0x4a, 45, 0x1d, 0x56, 66, 0])
    : Buffer.from([0x1b, 0x4a, 180]);
  return Buffer.concat([head, body, tail]);
}

// Serial spool queue + job-id dedupe: slips spool one by one in
// order; a retry of the same job_id never prints twice.
let printQueue = Promise.resolve();
const recentJobs = new Map();
export function printText(printer, text, cut = true, env = process.env, opts = {}) {
  // opts.rasterBase64: full-slip bitmap job (text ignored).
  const jobId = opts.jobId ? String(opts.jobId) : null;
  if (jobId && recentJobs.has(jobId)) return recentJobs.get(jobId);
  const job = printQueue.then(() => printTextOnce(printer, text, cut, env, opts));
  printQueue = job.catch(() => undefined);
  if (jobId) {
    recentJobs.set(jobId, job);
    setTimeout(() => recentJobs.delete(jobId), 10 * 60_000).unref?.();
    // A definite failure (no printer, lp error) must not poison
    // the client's same-job_id retry for 10 minutes: the retry
    // is exactly how a slip recovers once the printer is back.
    // Only success and print-timeout-unknown (the slip may have
    // printed) stay deduped, so a retry never prints twice.
    job.then((r) => {
      if (!r?.ok && r?.error !== "print-timeout-unknown" &&
          recentJobs.get(jobId) === job) {
        recentJobs.delete(jobId);
      }
    }, () => {
      if (recentJobs.get(jobId) === job) recentJobs.delete(jobId);
    });
  }
  return job;
}

/** One log line per slip (owner Dec 20, 2026: slip atak atak
 *  kar nikalti hai — agli dafa andaza nahi, saboot): job size
 *  and how long the spooler took to accept it. A small job
 *  spooling fast but paper still stopping points at the
 *  printer head/power; a slow spool points at the PC/port. */
export function printJobLogLine({ printer, bytes, logoBytes = 0, ms, ok, error }) {
  return `[printer] slip printer=${printer} bytes=${bytes} logo=${logoBytes} spoolMs=${ms} ok=${ok}${error ? ` error=${error}` : ""}`;
}

async function printTextOnce(printer, text, cut, env, opts) {
  const known = await listPrinters(env);
  // Fast path: configured real printer already known — no
  // default-printer lookup at all before spooling.
  const used = known.includes(printer) && !isVirtualPrinter(printer)
    ? printer
    : pickRealPrinter(printer, known, await defaultPrinter(env));
  if (!used) { invalidatePrinterCache(); return { ok: false, error: "no-real-printer-found" }; }
  const job = buildPrintJob(text, cut, opts.logoRasterBase64, opts.rasterBase64);
  const spoolStartedAt = Date.now();
  const result = IS_WINDOWS && !env.OFFLINE_LP
    ? await printRawWindows(used, job, env)
    : await new Promise((resolve) => {
        const child = spawn(env.OFFLINE_LP || "lp", ["-d", used, "-o", "raw"], { windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, LC_ALL: "C", LANG: "C" },
        });
        let errText = "";
        child.stderr.on("data", (d) => (errText += d));
        child.on("error", (e) => resolve({ ok: false, error: String(e.message || e) }));
        child.on("close", (code) => resolve(code === 0 ? { ok: true, printer: used } : { ok: false, error: errText.trim() || `lp-exit-${code}` }));
        child.stdin.end(job);
      });
  if (!result.ok) invalidatePrinterCache();
  try {
    console.log(printJobLogLine({
      printer: used,
      bytes: job.length,
      logoBytes: opts.logoRasterBase64
        ? Buffer.from(String(opts.logoRasterBase64), "base64").length
        : 0,
      ms: Date.now() - spoolStartedAt,
      ok: result.ok,
      error: result.ok ? null : result.error,
    }));
  } catch { /* logging never blocks a slip */ }
  return result;
}

// Windows raw print through the print spooler (winspool WritePrinter,
// datatype RAW) so ESC/POS bytes reach the POS-80 untouched. The job
// bytes go through a temp file; printer name through an env var, so
// nothing is interpolated into the script.
const RAW_PRINT_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO { public string pDocName; public string pOutputFile; public string pDataType; }
  [DllImport("winspool.Drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.Drv", SetLastError = true)] public static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.Drv", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern int StartDocPrinter(IntPtr handle, int level, DOCINFO info);
  [DllImport("winspool.Drv", SetLastError = true)] public static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.Drv", SetLastError = true)] public static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.Drv", SetLastError = true)] public static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.Drv", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr handle, IntPtr bytes, int count, out int written);
  public static void Send(string printer, byte[] data) { Send(printer, null, data); }
  public static void Send(string printer, string port, byte[] data) {
    // Direct port write when the queue sits on a COM/LPT port
    // (smooth feed round 3): old POS software writes straight
    // to the port; the spooler + vendor driver path can deliver
    // a RAW job in status-polled chunks and the paper stops
    // between them. USB queues keep the spooler RAW path.
    if (!string.IsNullOrEmpty(port) &&
        System.Text.RegularExpressions.Regex.IsMatch(port, "^(COM|LPT)[0-9]+$")) {
      using (var fs = new System.IO.FileStream("\\\\.\\" + port,
          System.IO.FileMode.Open, System.IO.FileAccess.Write)) {
        fs.Write(data, 0, data.Length);
        fs.Flush();
      }
      return;
    }
    IntPtr handle;
    if (!OpenPrinter(printer, out handle, IntPtr.Zero))
      throw new Exception("OpenPrinter failed: " + Marshal.GetLastWin32Error());
    try {
      var info = new DOCINFO { pDocName = "Cash & Carry Slip", pDataType = "RAW" };
      if (StartDocPrinter(handle, 1, info) == 0)
        throw new Exception("StartDocPrinter failed: " + Marshal.GetLastWin32Error());
      try {
        // RAW datatype: no StartPage/EndPage (smooth print
        // Dec 20) — page calls make some POS-80 drivers pause
        // and poll status mid-job; old software sends one doc.
        IntPtr buf = Marshal.AllocCoTaskMem(data.Length);
        try {
          Marshal.Copy(data, 0, buf, data.Length);
          int written;
          if (!WritePrinter(handle, buf, data.Length, out written) || written != data.Length)
            throw new Exception("WritePrinter failed: " + Marshal.GetLastWin32Error());
        } finally { Marshal.FreeCoTaskMem(buf); }
      } finally { EndDocPrinter(handle); }
    } finally { ClosePrinter(handle); }
  }
}
"@
$bytes = [System.IO.File]::ReadAllBytes($env:OFFLINE_PRINT_FILE)
[RawPrinter]::Send($env:OFFLINE_PRINT_PRINTER, $bytes)
`;

// Persistent PowerShell raw-print worker: Add-Type compiles the
// winspool helper ONCE at startup, not on every slip (that
// compile + two discovery spawns was the variable slip delay).
const RAW_WORKER_PS = RAW_PRINT_PS.split("$bytes =")[0] + `
$portCache = @{}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if (-not $line.Trim()) { continue }
  $req = $line | ConvertFrom-Json
  try {
    $bytes = [System.IO.File]::ReadAllBytes($req.file)
    if (-not $portCache.ContainsKey($req.printer)) {
      try { $portCache[$req.printer] = (Get-Printer -Name $req.printer -ErrorAction Stop).PortName }
      catch { $portCache[$req.printer] = $null }
    }
    [RawPrinter]::Send($req.printer, $portCache[$req.printer], $bytes)
    [Console]::Out.WriteLine("OK " + $req.id)
  } catch {
    [Console]::Out.WriteLine("ERR " + $req.id + " " + $_.Exception.Message)
  }
  [Console]::Out.Flush()
}
`;
let rawWorker = null;
// (speed Dec 18) A dead worker used to stay dead until the next
// slip, which then paid the cold PowerShell + Add-Type compile.
// Respawn/warm immediately on death, bounded to 3 background
// respawns a minute so a crash-looping worker cannot spin the
// CPU; a real print always spawns on demand regardless.
let workerRespawnTimes = [];
let workerRespawnTimer = null;
function scheduleRawWorkerRespawn() {
  if (!IS_WINDOWS || workerRespawnTimer) return;
  const now = Date.now();
  workerRespawnTimes = workerRespawnTimes.filter((t) => now - t < 60_000);
  if (workerRespawnTimes.length >= 3) return;
  workerRespawnTimes.push(now);
  workerRespawnTimer = setTimeout(() => {
    workerRespawnTimer = null;
    if (!rawWorker) ensureRawWorker();
  }, 250);
  workerRespawnTimer.unref?.();
}
function ensureRawWorker() {
  if (rawWorker) return rawWorker;
  if (workerRespawnTimer) {
    clearTimeout(workerRespawnTimer);
    workerRespawnTimer = null;
  }
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", RAW_WORKER_PS], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const w = { child, buf: "", pending: new Map(), seq: 0 };
  child.stdout.on("data", (d) => {
    w.buf += d;
    let i;
    while ((i = w.buf.indexOf("\n")) >= 0) {
      const line = w.buf.slice(0, i).trim(); w.buf = w.buf.slice(i + 1);
      const m = line.match(/^(OK|ERR) (\d+) ?(.*)$/);
      if (!m) continue;
      const p = w.pending.get(Number(m[2]));
      if (p) { w.pending.delete(Number(m[2])); clearTimeout(p.timer); p.resolve(m[1] === "OK" ? { ok: true } : { ok: false, error: m[3] || "print-failed" }); }
    }
  });
  const dead = () => {
    if (w.dead) return;
    w.dead = true;
    if (rawWorker === w) rawWorker = null;
    for (const p of w.pending.values()) { clearTimeout(p.timer); p.resolve({ ok: false, error: "printer-worker-stopped" }); }
    w.pending.clear();
    if (!w.suppressRespawn) scheduleRawWorkerRespawn();
  };
  child.on("error", dead); child.on("close", dead);
  rawWorker = w;
  return w;
}
export function stopPrinterWorker(respawn = false) {
  if (!rawWorker) {
    if (respawn) scheduleRawWorkerRespawn();
    return;
  }
  const w = rawWorker;
  w.suppressRespawn = !respawn;
  try { w.child.stdin.end(); w.child.kill(); } catch { /* gone */ }
  rawWorker = null;
}

function printRawWindows(printer, job, env = process.env) {
  const file = join(tmpdir(), `offline-pos-slip-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  try { writeFileSync(file, job); } catch (e) { return Promise.resolve({ ok: false, error: String(e.message || e) }); }
  const done = (r) => { try { unlinkSync(file); } catch { /* gone */ } return r.ok ? { ok: true, printer } : r; };
  if (env.OFFLINE_PRINT_NO_WORKER) {
    return new Promise((resolve) => {
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", RAW_PRINT_PS],
        { timeout: 30_000, windowsHide: true, env: { ...process.env, OFFLINE_PRINT_FILE: file, OFFLINE_PRINT_PRINTER: printer } },
        (err, stdout, stderr) => resolve(done(err ? { ok: false, error: String(stderr || err.message).trim().slice(-500) } : { ok: true })));
    });
  }
  const w = ensureRawWorker();
  const id = ++w.seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      // Spool state unknown — never auto-retry (duplicate slip);
      // kill the stuck worker so the next slip starts clean.
      w.pending.delete(id); stopPrinterWorker(true);
      resolve(done({ ok: false, error: "print-timeout-unknown" }));
    }, 10_000);
    w.pending.set(id, { resolve: (r) => resolve(done(r)), timer });
    w.child.stdin.write(JSON.stringify({ id, printer, file }) + "\n");
  });
}

export function isPrivateClient(address) {
  const a = String(address || "").replace(/^::ffff:/, "");
  return (
    a === "::1" || a.startsWith("127.") || a.startsWith("10.") ||
    a.startsWith("192.168.") || /^172\.(1[6-9]|2\d|3[01])\./.test(a)
  );
}

// Owner-disconnected counter (slice D): the main computer's
// printer refuses it too — only /status (heartbeat) answers.
// Reads the same counter-access.json the gate uses, per request,
// so Connect/Disconnect applies immediately.
export function printerAddressBlocked(address, { accessFile, registryFile } = {}) {
  const normalize = (a) => {
    if (typeof a !== "string") return null;
    let v = a.trim().toLowerCase();
    if (v.startsWith("::ffff:")) v = v.slice(7);
    if (v === "::1") v = "127.0.0.1";
    return v || null;
  };
  const me = normalize(address);
  if (!me || me === "127.0.0.1" || !accessFile) return false;
  try {
    const store = JSON.parse(readFileSync(accessFile, "utf8"));
    let registry = { counters: {} };
    try { registry = JSON.parse(readFileSync(registryFile, "utf8")); } catch { /* none */ }
    for (const [key, entry] of Object.entries(store?.blocked || {})) {
      const addresses = [
        ...(Array.isArray(entry?.addresses) ? entry.addresses : []),
        registry?.counters?.[key]?.address,
      ];
      if (addresses.some((a) => normalize(a) === me)) return true;
    }
  } catch { /* no access file yet: nobody is disconnected */ }
  return false;
}

export function startPrinter({ port = 8080, env = process.env, accessFile = null, registryFile = null } = {}) {
  const server = createServer(async (req, res) => {
    if (!isPrivateClient(req.socket?.remoteAddress)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "local-network-only" }));
    }
    const origin = req.headers.origin || "";
    let allowOrigin = "*";
    try {
      const oh = new URL(origin).hostname.toLowerCase();
      const localOrigin =
        oh === "localhost" || oh.endsWith(".local") || isPrivateClient(oh);
      // A public web page must not drive the shop printer: only
      // the POS page itself (localhost / shop LAN) gets CORS.
      if (origin && !localOrigin) allowOrigin = "null";
    } catch { /* no Origin header: non-browser client */ }
    const cors = {
      "Access-Control-Allow-Origin": allowOrigin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Private-Network": "true",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, cors);
      return res.end();
    }
    const json = (code, obj) => {
      res.writeHead(code, { ...cors, "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname !== "/status" &&
        printerAddressBlocked(req.socket?.remoteAddress, { accessFile, registryFile })) {
      return json(403, { ok: false, error: "Main server disconnected.", disconnected: true });
    }
    try {
      if (req.method === "GET" && url.pathname === "/status") {
        return json(200, { ok: true, version: PRINTER_VERSION, platform: process.platform });
      }
      if (req.method === "GET" && url.pathname === "/printers") {
        return json(200, { ok: true, printers: await listPrinters(env) });
      }
      if (req.method === "POST" && url.pathname === "/print") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw || "{}");
        if (!body.printer || (!body.text && !body.raster_base64)) {
          return json(400, { ok: false, error: "printer-and-text-required" });
        }
        const result = await printText(body.printer, body.text ?? "", body.cut !== false, env, { jobId: body.job_id, logoRasterBase64: body.logo_raster_base64, rasterBase64: body.raster_base64 });
        return json(result.ok ? 200 : 500, result);
      }
      if (req.method === "GET" && url.pathname === "/") {
        const printers = await listPrinters(env);
        res.writeHead(200, { ...cors, "Content-Type": "text/html; charset=utf-8" });
        return res.end(
          `<!doctype html><title>Offline POS Printer</title>` +
            `<h1>Offline POS Printer</h1><p>Running. Version ${PRINTER_VERSION}.</p>` +
            `<p>Printers: ${printers.length ? printers.join(", ") : "none found"}</p>`,
        );
      }
      return json(404, { ok: false, error: "not-found" });
    } catch (e) {
      return json(500, { ok: false, error: String(e?.message || e) });
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => { setTimeout(() => warmPrinter(env), 60_000).unref?.(); resolve(server); });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.OFFLINE_PRINTER_PORT || 8080);
  // A stray error must never silently kill printing: log it and
  // keep serving; the app watchdog restarts us if we stop
  // answering (owner Dec 22: printer band ho jata hai aksar).
  process.on("uncaughtException", (e) => console.log(`[printer] error kept alive: ${e?.message || e}`));
  process.on("unhandledRejection", (e) => console.log(`[printer] rejection kept alive: ${e?.message || e}`));
  const home = process.env.OFFLINE_HOME_DIR || null;
  let server;
  try {
    server = await startPrinter({
      port,
      accessFile: home ? join(home, "counter-access.json") : null,
      registryFile: home ? join(home, "Counters", "registry.json") : null,
    });
  } catch (e) {
    // Port held by a healthy service from the previous run:
    // exit cleanly, the app watchdog keeps probing /status.
    console.log(`[printer] port ${port} already in use (${e?.code || e?.message}); another service is serving.`);
    process.exit(0);
  }
  console.log(`Offline POS printer listening on http://0.0.0.0:${port} (shop network only)`);
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
