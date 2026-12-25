import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { asanPrintBaseUrl } from "./asanprint-client.ts";

// Owner Dec 21, 2026: main installed, 2 counters connected,
// counter printers dead — "AsanPrint is not running on this PC",
// "Printer POS-80 did not answer". Root cause: a counter loads
// the POS page from the main computer over the LAN and the
// client targeted the PAGE HOST on :8080 (the main computer),
// never the counter PC's own embedded printer service. Each
// counter prints on its own local POS-80, so the printer
// service is always this PC's localhost.
test("printer service is always this PC, even on a LAN counter page", () => {
  for (const host of [
    "192.168.1.10", // main computer LAN IP serving the counter page
    "10.0.0.5",
    "172.16.0.9",
    "main-pc.local",
    "cashcarry.asanaipos.com", // live website
    "localhost",
    "127.0.0.1",
  ]) {
    assert.equal(asanPrintBaseUrl(host), "http://localhost:8080", host);
  }
});

// Owner Dec 25, 2026: live par printer laga hua, AsanPrint
// running, phir bhi har bill "Printer not connected — slip not
// printed". Wajah: standalone AsanPrint (v2.2.7 tak har version)
// sirf {printer, text, cut} jaanta hai — Dec 25 ka raster job
// (text:"" + raster_base64) woh print se PEHLE "text is
// required" par reject kar deta hai. Client usi rejection par
// wohi job text ki surat mein dobara bhejta hai (print se pehle
// ki rejection hai, double print mumkin nahi); timeout par
// kabhi retry nahi (spool state unknown = duplicate risk).
test("raster reject honay par text retry hai, timeout par nahi", () => {
  const src = readFileSync(new URL("./asanprint-client.ts", import.meta.url), "utf8");
  assert.match(src, /text is required\|printer-and-text-required/);
  assert.match(src, /return attempt\(text, null, logoRasterBase64\)/);
  // Retry sirf pehli validation rejection par — first.ok ya
  // raster/text ghayab hon to wohi result wapas.
  assert.match(src, /if \(first\.ok \|\| !rasterBase64 \|\| !text\) return first;/);
});
