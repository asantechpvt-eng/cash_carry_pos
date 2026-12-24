import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPrintJob,
  isVirtualPrinter,
  pickRealPrinter,
  printJobLogLine,
  startPrinter,
} from "./printer.mjs";

test("virtual PDF printers are refused — slip seedha real printer (owner Dec 16)", () => {
  for (const n of [
    "Microsoft Print to PDF",
    "Microsoft XPS Document Writer",
    "OneNote for Windows 10",
    "Fax",
    "PDFCreator",
  ]) {
    assert.equal(isVirtualPrinter(n), true, n);
  }
  for (const n of ["POS-80", "POS-80 Series", "HP LaserJet", "BlackCopper 80mm"]) {
    assert.equal(isVirtualPrinter(n), false, n);
  }
  // Configured PDF + Windows default PDF: thermal real printer wins.
  assert.equal(
    pickRealPrinter(
      "Microsoft Print to PDF",
      ["Microsoft Print to PDF", "POS-80 Series", "HP LaserJet"],
      "Microsoft Print to PDF",
    ),
    "POS-80 Series",
  );
  // Exact real configured name wins.
  assert.equal(
    pickRealPrinter("HP LaserJet", ["POS-80", "HP LaserJet"], "POS-80"),
    "HP LaserJet",
  );
  // Only virtual printers: nothing prints, no PDF file saved.
  assert.equal(
    pickRealPrinter("POS-80", ["Microsoft Print to PDF"], "Microsoft Print to PDF"),
    null,
  );
});

test("print job: ESC @ head, text, fixed-dot feed + GS V 0 cut tail", () => {
  const job = buildPrintJob("HELLO", true);
  assert.equal(job[0], 0x1b);
  assert.equal(job[1], 0x40);
  assert.ok(job.includes(Buffer.from("HELLO")));
  // Dec 24: tail feed ESC J fixed dots (255+45=300) hai, ESC d
  // lines nahi — slip ki line spacing feed ko kha nahi sakti,
  // footer hamesha cutter se aage, kata nahi.
  assert.deepEqual([...job.subarray(-10)], [0x1b, 0x4a, 255, 0x1b, 0x4a, 45, 0x1d, 0x56, 66, 0]);
  const noCut = buildPrintJob("HELLO", false);
  assert.ok(!noCut.includes(Buffer.from([0x1d, 0x56, 0x00])));
  assert.deepEqual([...noCut.subarray(-3)], [0x1b, 0x4a, 180]);
});

test("smooth print (owner Dec 20): one job buffer, logo right after ESC @, timing log line", () => {
  // The whole slip is ONE buffer sent in one WritePrinter
  // call — no chunk writes, no sleeps between parts. The
  // logo raster sits immediately after ESC @, text after it,
  // cut at the end; nothing in between can pause the feed.
  const logo = Buffer.from([0x1d, 0x76, 0x30, 0x03, 1, 0, 1, 0, 0xff]);
  const job = buildPrintJob("HELLO\n", true, logo.toString("base64"));
  assert.deepEqual([...job.subarray(0, 2)], [0x1b, 0x40]);
  assert.deepEqual([...job.subarray(2, 2 + logo.length)], [...logo]);
  assert.equal(job.subarray(2 + logo.length, 2 + logo.length + 6).toString(), "HELLO\n");
  assert.deepEqual([...job.subarray(-10)], [0x1b, 0x4a, 255, 0x1b, 0x4a, 45, 0x1d, 0x56, 66, 0]); // Dec 24: fixed-dot feed+cut, footer kata nahi
  assert.equal(job.length, 2 + logo.length + 6 + 10);
  // Timing/size log line format (saboot, andaza nahi).
  assert.equal(
    printJobLogLine({ printer: "POS-80", bytes: 3925, logoBytes: 1925, ms: 42, ok: true }),
    "[printer] slip printer=POS-80 bytes=3925 logo=1925 spoolMs=42 ok=true",
  );
  assert.match(
    printJobLogLine({ printer: "POS-80", bytes: 3925, ms: 9000, ok: false, error: "print-timeout-unknown" }),
    /ok=false error=print-timeout-unknown$/,
  );
});

test("embedded printer protocol against mock CUPS", { skip: process.platform === "win32" ? "mock CUPS shell scripts are POSIX-only; Windows print path is smoke-tested in the exe workflow" : false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "offline-printer-"));
  const lpstat = join(dir, "lpstat");
  const lp = join(dir, "lp");
  writeFileSync(lpstat, `#!/bin/sh
if [ "$1" = "-p" ]; then echo "printer POS-80 is idle."; echo "printer LabelPrinter is idle."; exit 0; fi
if [ "$1" = "-d" ]; then echo "system default destination: POS-80"; exit 0; fi
`);
  writeFileSync(lp, `#!/bin/sh
echo "$@" > ${dir}/lp-args.txt
cat > ${dir}/job.bin
`);
  chmodSync(lpstat, 0o755);
  chmodSync(lp, 0o755);
  const env = { ...process.env, OFFLINE_LPSTAT: lpstat, OFFLINE_LP: lp };
  const server = await startPrinter({ port: 0, env });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const status = await (await fetch(`${base}/status`)).json();
    assert.equal(status.ok, true);
    const printers = await (await fetch(`${base}/printers`)).json();
    assert.deepEqual(printers.printers, ["LabelPrinter", "POS-80"]);
    const printed = await (await fetch(`${base}/print`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ printer: "POS-80", text: "SLIP", cut: true }),
    })).json();
    assert.deepEqual(printed, { ok: true, printer: "POS-80" });
    assert.equal(readFileSync(join(dir, "lp-args.txt"), "utf8").trim(), "-d POS-80 -o raw");
    const job = readFileSync(join(dir, "job.bin"));
    assert.equal(job[0], 0x1b);
    assert.ok(job.includes(Buffer.from("SLIP")));
    // Unknown printer falls back to the CUPS default.
    const fallback = await (await fetch(`${base}/print`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ printer: "NoSuch", text: "X", cut: false }),
    })).json();
    assert.deepEqual(fallback, { ok: true, printer: "POS-80" });
    const preflight = await fetch(`${base}/print`, { method: "OPTIONS" });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-private-network"), "true");
  } finally {
    server.close();
  }
});

test("printer answers shop-network clients only", async () => {
  const { isPrivateClient } = await import("./printer.mjs");
  assert.equal(isPrivateClient("127.0.0.1"), true);
  assert.equal(isPrivateClient("192.168.1.20"), true);
  assert.equal(isPrivateClient("::ffff:10.0.0.5"), true);
  assert.equal(isPrivateClient("172.16.0.9"), true);
  assert.equal(isPrivateClient("8.8.8.8"), false);
  assert.equal(isPrivateClient("172.32.0.9"), false);
});

test("printer discovery cached + job_id exact-once (slip delay fix)", { skip: process.platform === "win32" ? "mock CUPS shell scripts are POSIX-only" : false }, async () => {
  const { printText, invalidatePrinterCache } = await import("./printer.mjs");
  const dir = mkdtempSync(join(tmpdir(), "offline-printer-speed-"));
  const lpstat = join(dir, "lpstat"); const lp = join(dir, "lp");
  writeFileSync(lpstat, `#!/bin/sh\necho x >> ${dir}/calls\nsleep 0.2\nif [ "$1" = "-p" ]; then echo "printer POS-80 is idle."; else echo "system default destination: POS-80"; fi\n`);
  writeFileSync(lp, `#!/bin/sh\necho x >> ${dir}/jobs\ncat >> ${dir}/job.bin\n`);
  chmodSync(lpstat, 0o755); chmodSync(lp, 0o755);
  const env = { ...process.env, OFFLINE_LPSTAT: lpstat, OFFLINE_LP: lp };
  invalidatePrinterCache();
  const t0 = Date.now(); await printText("POS-80", "ONE", true, env, { jobId: "speed-1" });
  const first = Date.now() - t0;
  const t1 = Date.now(); await printText("POS-80", "TWO", true, env, { jobId: "speed-2" });
  const second = Date.now() - t1;
  assert.ok(second < 100, `cached slip ${second}ms (first ${first}ms)`);
  assert.equal(readFileSync(join(dir, "calls"), "utf8").trim().split("\n").length, 2, "discovery once, parallel");
  await Promise.all([printText("POS-80", "DUP", true, env, { jobId: "speed-dup" }), printText("POS-80", "DUP", true, env, { jobId: "speed-dup" })]);
  assert.equal(readFileSync(join(dir, "jobs"), "utf8").trim().split("\n").length, 3, "dup job_id spooled once");
  invalidatePrinterCache();
});

// Slice D: owner-disconnected counter cannot print on the main
// computer's printer; loopback (main itself) always can.
test("printerAddressBlocked: blocked LAN address only", async () => {
  const { printerAddressBlocked } = await import("./printer.mjs");
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "printer-access-"));
  const accessFile = join(dir, "counter-access.json");
  const registryFile = join(dir, "registry.json");
  writeFileSync(accessFile, JSON.stringify({
    blocked: { "dev-1": { at: null, name: "Counter 1", addresses: ["192.168.1.9"] } },
  }));
  writeFileSync(registryFile, JSON.stringify({ counters: {} }));
  assert.equal(printerAddressBlocked("::ffff:192.168.1.9", { accessFile, registryFile }), true);
  assert.equal(printerAddressBlocked("192.168.1.10", { accessFile, registryFile }), false);
  assert.equal(printerAddressBlocked("127.0.0.1", { accessFile, registryFile }), false);
  assert.equal(printerAddressBlocked("192.168.1.9", {}), false);
});

// Slice D: a definite print failure must not poison the client's
// same-job_id retry — first attempt fails (lp error), retry with
// the same job_id after the printer recovers must really print,
// while a successful job stays exact-once.
test("failed job_id retry prints; successful job_id stays exact-once", { skip: process.platform === "win32" ? "mock CUPS shell scripts are POSIX-only" : false }, async () => {
  const { printText, invalidatePrinterCache } = await import("./printer.mjs");
  const dir = mkdtempSync(join(tmpdir(), "offline-printer-retry-"));
  const lpstat = join(dir, "lpstat"); const lp = join(dir, "lp");
  writeFileSync(lpstat, `#!/bin/sh\nif [ "$1" = "-p" ]; then echo "printer POS-80 is idle."; else echo "system default destination: POS-80"; fi\n`);
  // lp fails while the flag file exists, prints after it is removed.
  writeFileSync(lp, `#!/bin/sh\nif [ -f ${dir}/fail ]; then echo "printer offline" >&2; exit 1; fi\necho x >> ${dir}/jobs\ncat >> ${dir}/job.bin\n`);
  writeFileSync(join(dir, "fail"), "1");
  chmodSync(lpstat, 0o755); chmodSync(lp, 0o755);
  const env = { ...process.env, OFFLINE_LPSTAT: lpstat, OFFLINE_LP: lp };
  invalidatePrinterCache();
  const first = await printText("POS-80", "RETRY-ME", true, env, { jobId: "retry-1" });
  assert.equal(first.ok, false);
  const { unlinkSync } = await import("node:fs");
  unlinkSync(join(dir, "fail"));
  const second = await printText("POS-80", "RETRY-ME", true, env, { jobId: "retry-1" });
  assert.equal(second.ok, true, "same job_id retry after failure must print");
  const third = await printText("POS-80", "RETRY-ME", true, env, { jobId: "retry-1" });
  assert.equal(third.ok, true);
  assert.equal(readFileSync(join(dir, "jobs"), "utf8").trim().split("\n").length, 1, "printed exactly once");
  invalidatePrinterCache();
});

// Speed Dec 18: stale-while-revalidate — once a printer list is
// known, an expired cache must NOT block a slip on discovery;
// the stale list answers at once and refresh runs in background.
test("stale printer list answers at once while discovery refreshes", { skip: process.platform === "win32" ? "mock CUPS shell scripts are POSIX-only" : false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "offline-printer-swr-"));
  const lpstat = join(dir, "lpstat");
  writeFileSync(lpstat, `#!/bin/sh\nif [ -f ${dir}/slow ]; then sleep 1; fi\nif [ "$1" = "-p" ]; then echo "printer POS-80 is idle."; else echo "system default destination: POS-80"; fi\n`);
  chmodSync(lpstat, 0o755);
  const env = { ...process.env, OFFLINE_LPSTAT: lpstat };
  process.env.OFFLINE_PRINTER_CACHE_TTL_MS = "50";
  try {
    // Fresh module instance so the short TTL applies.
    const { listPrinters, defaultPrinter, invalidatePrinterCache } =
      await import("./printer.mjs?swr-test=1");
    invalidatePrinterCache();
    assert.deepEqual(await listPrinters(env), ["POS-80"]);
    // Discovery turns slow and the cache expires: both reads
    // must still answer from the stale list immediately.
    writeFileSync(join(dir, "slow"), "1");
    await new Promise((r) => setTimeout(r, 80));
    const t0 = Date.now();
    assert.deepEqual(await listPrinters(env), ["POS-80"]);
    assert.equal(await defaultPrinter(env), "POS-80");
    assert.ok(Date.now() - t0 < 500, `stale reads blocked ${Date.now() - t0}ms`);
    invalidatePrinterCache();
  } finally {
    delete process.env.OFFLINE_PRINTER_CACHE_TTL_MS;
  }
});
