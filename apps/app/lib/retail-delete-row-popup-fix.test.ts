// Delete row popup by itself (Dec 3 ~03:32, owner bug: "end wali
// shorcut sy bill pay hojta h phr ye popup ku ajata h khud e").
// Root cause (staging-reproduced): the Classic key-signal effects
// fired on MOUNT with the signal value already present — Classic
// unmounts on the Cards view switch, so an old Home press
// re-opened the Delete row popup by itself on return to Classic,
// including on the just-paid EMPTY bill ("1–0", the owner's
// screenshot). The same mount-fire pattern sat in every Classic
// signal consumer (an old Page Up would delete a line by itself).
// Fix pinned here:
//  1. Every Classic signal consumer uses the rateFocusSignal
//     seen-ref pattern (react to a CHANGE, never the mount value).
//  2. The delete-row consumers (Classic + Cards) never open on an
//     empty bill or while a sale is completing.
//  3. The resolver's Home needs a bill with rows (hasBill) — the
//     Dec 2 "opens every time" behaviour is superseded.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const resolver = read("./retail-classic-print.ts");

const SIGNALS = [
  "customerFocusSignal",
  "retrieveSignal",
  "returnSignal",
  "deleteRowSignal",
  "deleteLastSignal",
  "slashSignal",
  "minusSignal",
  "productListSignal",
] as const;

test("delete-row fix: every Classic signal consumer ignores the mount-time value", () => {
  for (const sig of SIGNALS) {
    const ref = `prev${sig[0].toUpperCase()}${sig.slice(1)}Ref`;
    assert.ok(
      classic.includes(`const ${ref} = useRef(${sig});`),
      `${ref} must start at the mount-time ${sig}`,
    );
    assert.ok(
      classic.includes(`if (${sig} === ${ref}.current) return;`),
      `${sig} consumer must only react to a change`,
    );
    assert.ok(
      classic.includes(`${ref}.current = ${sig};`),
      `${sig} consumer must consume the press by advancing its ref`,
    );
    assert.ok(
      !classic.includes(`if (!${sig}) return;`),
      `${sig} consumer must not use the old mount-firing guard`,
    );
  }
});

test("delete-row fix: Classic popup never opens on an empty bill or mid-sale", () => {
  const at = classic.indexOf("if (deleteRowSignal === prevDeleteRowSignalRef.current) return;");
  assert.ok(at > 0, "delete-row consumer present");
  const block = classic.slice(at, at + 900);
  assert.ok(
    block.includes("if (lines.length === 0 || busy) return;"),
    "Classic delete-row consumer must guard empty bill + busy",
  );
  assert.ok(block.includes("setDeleteRowOpen(true)"), "consumer still opens the popup");
});

test("delete-row fix: Cards popup never opens on an empty bill or mid-sale", () => {
  const at = counterApp.indexOf("// Home (Cards): open the delete-row popup");
  assert.ok(at > 0, "Cards delete-row consumer present");
  const block = counterApp.slice(at, at + 700);
  assert.ok(
    block.includes("if (linesRef.current.length === 0 || busy) return;"),
    "Cards delete-row consumer must guard empty bill + busy",
  );
  assert.ok(block.includes("setCardsDeleteRowOpen(true)"), "consumer still opens the popup");
});

test("delete-row fix: resolver Home needs a bill with rows", () => {
  const at = resolver.indexOf('case "Home":');
  assert.ok(at > 0, "Home case present");
  const block = resolver.slice(at, at + 1400);
  assert.ok(
    block.includes("if (!input.hasBill) return null;"),
    "Home must not resolve on an empty bill",
  );
  assert.ok(
    block.includes('return "delete-row-prompt";'),
    "Home still resolves the prompt with a bill",
  );
});
