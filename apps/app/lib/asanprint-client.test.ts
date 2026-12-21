import assert from "node:assert/strict";
import test from "node:test";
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
