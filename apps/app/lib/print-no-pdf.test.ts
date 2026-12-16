// Owner Dec 16: "Print Notification file saved Documents slip
// band seedha printer no PDF file memory full na ho" — slip
// kabhi browser/PDF dialog mein nahi jayegi (Windows Print to
// PDF Documents mein PDF save kar ke memory bharta tha).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isVirtualPrinterName } from "./asanprint-client.ts";
import { slipHtmlToText } from "./retail-direct-print.ts";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

test("virtual PDF printers pehchane jate hain, real nahi", () => {
  for (const n of [
    "Microsoft Print to PDF",
    "Microsoft XPS Document Writer",
    "OneNote for Windows 10",
    "Fax",
    "PDFCreator",
  ]) {
    assert.equal(isVirtualPrinterName(n), true, n);
  }
  for (const n of ["POS-80", "POS-80 Series", "BlackCopper 80mm Series(1)"]) {
    assert.equal(isVirtualPrinterName(n), false, n);
  }
});

test("slip paths mein browser/PDF dialog fallback nahi", () => {
  for (const p of [
    "app/retail/counter/CounterApp.tsx",
    "app/retail/counter/TillMoneyPopup.tsx",
    "app/retail/credit/CreditApp.tsx",
    "app/retail/ledgers/suppliers/SupplierLedgerApp.tsx",
  ]) {
    const src = read(p);
    assert.doesNotMatch(src, /printReceiptHtmlViaBrowser/, p);
    assert.doesNotMatch(src, /browser print dialog opened/, p);
    assert.doesNotMatch(src, /printArmedRef/, p);
  }
  const counter = read("app/retail/counter/CounterApp.tsx");
  assert.match(counter, /slip not printed\. Connect the printer and use Print Last/);
});

test("direct print virtual configured printer ko unset manta hai", () => {
  const src = read("lib/retail-direct-print.ts");
  assert.match(src, /isVirtualPrinterName\(configured\)/);
  assert.match(src, /sendRetailSlipHtmlDirect/);
});

test("slipHtmlToText: figures exact, tags saaf", () => {
  const text = slipHtmlToText(
    "<style>.x{}</style><div>Alkareem</div><table><tr><td>NET</td><td>Rs 17,370</td></tr></table>",
  );
  assert.match(text, /Alkareem/);
  assert.match(text, /NET\s+Rs 17,370/);
  assert.doesNotMatch(text, /</);
});
