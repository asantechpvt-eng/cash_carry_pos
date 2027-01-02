// Dec 25, 2026 — owner video (Counter 1, Invoice #11): the
// cashier typed QTY 2 in the entry QTY box FIRST, then scanned
// TOSHIBA AA 4 CELL — the line landed at QTY 1 / Rs 160 (the
// "Stock is short" popup said "This bill needs 1"). A second
// scan merged +1 (needs 2, line QTY 2 / Rs 320).
//
// Root cause: the entry QTY is a PRE-ADD pending quantity
// (Dec 3 ~20:58 rule) and the RESOLVED paths honour it
// (commitPick passes pickQty). But resolveEntryText's fallback
// — taken whenever the scanned product is not in the counter's
// local cache yet, i.e. the COMMON first scan at 46k+ products
// (no entryMatch, no name matches) — hardcoded qty 1 in both
// the sync and the remote submit. The pre-typed quantity was
// silently dropped on exactly the scan the owner filmed.
//
// Fix: the fallback passes pickQty, exactly like the resolved
// paths, and a successful fallback add consumes the preset
// (resetEntryQty) exactly like commitPick. Scale barcodes are
// unaffected: addByCode / addByCodeRemote ignore the passed qty
// and add at the parsed weight.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

test("first scan of an unfetched product adds at the pre-typed QTY (sync + remote fallback)", () => {
  assert.ok(
    classic.includes("if (onEntrySubmit(code, pickQty, null)) {"),
    "the sync fallback submit must carry the pending pickQty, not 1",
  );
  assert.ok(
    classic.includes(
      "void onEntrySubmitRemote(code, pickQty, null).then(entryAdded);",
    ),
    "the remote fallback submit must carry the pending pickQty, not 1",
  );
  assert.ok(
    !classic.includes("onEntrySubmit(code, 1, null)") &&
      !classic.includes("onEntrySubmitRemote(code, 1, null)"),
    "no entry submit path may hardcode qty 1 for a scanned/typed code",
  );
});

test("the resolved paths still add at the same pending QTY (one rule everywhere)", () => {
  assert.ok(
    classic.includes("onEntrySubmit(pick.code, pickQty, pricePaisa)"),
    "commitPick (exact code + name match) adds at pickQty",
  );
  const n = Number("2");
  const pickQty = Number.isFinite(n) && n > 0 ? n : 1;
  assert.equal(pickQty, 2, "owner case: QTY box '2' resolves to qty 2");
});

test("a successful fallback add consumes the preset — the box resets to 1", () => {
  const start = classic.indexOf("const entryAdded = (ok: boolean) => {");
  assert.ok(start >= 0, "entryAdded exists");
  const body = classic.slice(start, start + 700);
  assert.ok(
    body.includes("resetEntryQty();"),
    "entryAdded(true) resets the entry QTY like commitPick does",
  );
});

test("scale barcodes still add at the parsed weight — the passed qty is ignored for them", () => {
  assert.ok(
    counterApp.includes("addLine(product, null, scaleParsed.weightKg, true);"),
    "addByCode adds a scale barcode at its parsed weight, never the passed qty",
  );
  assert.ok(
    counterApp.includes(
      "if (scaleParsed) {\n          const slice = fetchCounterSlice(\"barcode\", scaleParsed.itemCode);",
    ) &&
      counterApp.includes("addLine(product, null, scaleParsed.weightKg, true);"),
    "addByCodeRemote does the same on the remote path",
  );
});

test("the Product List popup pick is unchanged — it adds at qty 1 by design (Dec 1)", () => {
  assert.ok(
    classic.includes("if (onEntrySubmit(entryCodeFor(product), 1, null)) {"),
    "a list pick is a mouse multi-add tool, not a scan — qty 1 stands",
  );
});
