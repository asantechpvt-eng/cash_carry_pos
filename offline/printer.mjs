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
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const IS_WINDOWS = process.platform === "win32";

export const PRINTER_VERSION = "1.0.0-offline";

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 10_000 }, (err, stdout) => {
      resolve({ ok: !err, stdout: String(stdout ?? "") });
    });
  });
}

function powershell(script) {
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
}

/** Virtual "printers" that save a FILE instead of printing
 *  (owner Dec 16: "Print Notification file saved Documents —
 *  slip band, seedha printer, no PDF file, memory full na ho").
 *  A slip must NEVER go to one of these: Windows Print to PDF
 *  silently saves a PDF into Documents on every bill and fills
 *  the disk. They are hidden from the printer list and refused
 *  as a print target / default fallback. */
const VIRTUAL_PRINTER_RE =
  /print to pdf|microsoft xps|xps document|onenote|send to onenote|\bfax\b|pdfcreator|cutepdf|dopdf|adobe pdf|foxit.*pdf|pdf24|bullzip|primopdf|nitro pdf/i;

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
  const thermal = real.find((n) => /pos|80|thermal|receipt|slip/i.test(n));
  if (thermal) return thermal;
  if (defaultName && real.includes(defaultName)) return defaultName;
  return real[0] || null;
}

export async function listPrinters(env = process.env) {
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

export async function defaultPrinter(env = process.env) {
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

/** ESC/POS job: init, text, feeds, optional full cut. */
export function buildPrintJob(text, cut = true) {
  const head = Buffer.from([0x1b, 0x40]); // ESC @
  const body = Buffer.from(String(text), "utf8");
  const tail = cut
    ? Buffer.from([0x0a, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x00]) // feeds + GS V 0
    : Buffer.from([0x0a, 0x0a]);
  return Buffer.concat([head, body, tail]);
}

export async function printText(printer, text, cut = true, env = process.env) {
  const known = await listPrinters(env);
  // Seedha real printer — configured name, thermal printer, or
  // real default. A PDF/virtual target (configured OR Windows
  // default) is refused so no PDF file is ever saved.
  const used = pickRealPrinter(printer, known, await defaultPrinter(env));
  if (!used) return { ok: false, error: "no-real-printer-found" };
  const job = buildPrintJob(text, cut);
  if (IS_WINDOWS && !env.OFFLINE_LP) return printRawWindows(used, job);
  return new Promise((resolve) => {
    const child = spawn(env.OFFLINE_LP || "lp", ["-d", used, "-o", "raw"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let errText = "";
    child.stderr.on("data", (d) => (errText += d));
    child.on("error", (e) => resolve({ ok: false, error: String(e.message || e) }));
    child.on("close", (code) =>
      resolve(
        code === 0
          ? { ok: true, printer: used }
          : { ok: false, error: errText.trim() || `lp-exit-${code}` },
      ),
    );
    child.stdin.end(job);
  });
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
  public static void Send(string printer, byte[] data) {
    IntPtr handle;
    if (!OpenPrinter(printer, out handle, IntPtr.Zero))
      throw new Exception("OpenPrinter failed: " + Marshal.GetLastWin32Error());
    try {
      var info = new DOCINFO { pDocName = "Cash & Carry Slip", pDataType = "RAW" };
      if (StartDocPrinter(handle, 1, info) == 0)
        throw new Exception("StartDocPrinter failed: " + Marshal.GetLastWin32Error());
      try {
        if (!StartPagePrinter(handle))
          throw new Exception("StartPagePrinter failed: " + Marshal.GetLastWin32Error());
        IntPtr buf = Marshal.AllocCoTaskMem(data.Length);
        try {
          Marshal.Copy(data, 0, buf, data.Length);
          int written;
          if (!WritePrinter(handle, buf, data.Length, out written) || written != data.Length)
            throw new Exception("WritePrinter failed: " + Marshal.GetLastWin32Error());
        } finally { Marshal.FreeCoTaskMem(buf); }
        EndPagePrinter(handle);
      } finally { EndDocPrinter(handle); }
    } finally { ClosePrinter(handle); }
  }
}
"@
$bytes = [System.IO.File]::ReadAllBytes($env:OFFLINE_PRINT_FILE)
[RawPrinter]::Send($env:OFFLINE_PRINT_PRINTER, $bytes)
`;

function printRawWindows(printer, job) {
  return new Promise((resolve) => {
    const file = join(tmpdir(), `offline-pos-slip-${process.pid}-${Date.now()}.bin`);
    try {
      writeFileSync(file, job);
    } catch (e) {
      return resolve({ ok: false, error: String(e.message || e) });
    }
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", RAW_PRINT_PS],
      {
        timeout: 30_000,
        env: {
          ...process.env,
          OFFLINE_PRINT_FILE: file,
          OFFLINE_PRINT_PRINTER: printer,
        },
      },
      (err, stdout, stderr) => {
        try { unlinkSync(file); } catch { /* already gone */ }
        resolve(
          err
            ? { ok: false, error: String(stderr || err.message).trim().slice(-500) }
            : { ok: true, printer },
        );
      },
    );
  });
}

export function isPrivateClient(address) {
  const a = String(address || "").replace(/^::ffff:/, "");
  return (
    a === "::1" || a.startsWith("127.") || a.startsWith("10.") ||
    a.startsWith("192.168.") || /^172\.(1[6-9]|2\d|3[01])\./.test(a)
  );
}

export function startPrinter({ port = 8080, env = process.env } = {}) {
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
        if (!body.printer || !body.text) {
          return json(400, { ok: false, error: "printer-and-text-required" });
        }
        const result = await printText(body.printer, body.text, body.cut !== false, env);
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
    server.listen(port, "0.0.0.0", () => resolve(server));
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.OFFLINE_PRINTER_PORT || 8080);
  const server = await startPrinter({ port });
  console.log(`Offline POS printer listening on http://0.0.0.0:${port} (shop network only)`);
  const stop = () => server.close(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
