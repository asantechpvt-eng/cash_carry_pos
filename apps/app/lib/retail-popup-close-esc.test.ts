// Popup close (✕) + Esc sweep (owner Dec 6, 2026 ~05:15,
// screenshots of the "Return items — no bill" popup):
// "iska cross nzr ni araha sahi sy or Esc sy bnd ni ho raha
// popup ye" — the popup's close × was a faint 24-28px muted
// glyph and Esc did not close it. Every retail popup now
// carries the shared DialogCloseButton (40px bordered circle,
// ink contrast, both themes — the owner-approved Oct 19 chip)
// and closes on Esc through the shared useEscapeClose stack
// (one Esc press = one layer, capture phase so the counter's
// clear-entry Esc never fires under an open popup).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");

const ui = read("../app/components/ui.tsx");
const returnModal = read("../app/retail/counter/ReturnModal.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const easyDayClose = read("../app/retail/day-close/EasyDayClose.tsx");

// The shared close chip stays prominent: 40px hit area,
// bordered, ink — never a bare faint glyph.
test("popup close: DialogCloseButton is a 40px bordered ink chip", () => {
  assert.ok(
    ui.includes("grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line2 bg-raised text-base leading-none text-ink"),
    "the shared close button must keep its 40px bordered ink chip",
  );
});

// The Esc stack: capture phase, one layer per press.
test("popup close: useEscapeClose closes one layer per Esc press", () => {
  assert.ok(
    ui.includes("export function useEscapeClose(") &&
      ui.includes("escapeCloseStack") &&
      ui.includes('window.addEventListener("keydown", onEscapeCloseKey, true)'),
    "the shared Esc stack must exist (capture phase)",
  );
  assert.ok(
    ui.includes("e.stopPropagation()") &&
      ui.includes("escapeCloseStack[escapeCloseStack.length - 1]"),
    "only the topmost popup closes, and the screen behind never sees the Esc",
  );
});

// The owner's popup: both return forms carry the chip + Esc.
test("popup close: return modals carry the chip and Esc", () => {
  assert.ok(
    returnModal.includes('label="Close return form"') &&
      returnModal.includes('label="Close manual return form"'),
    "both return popups must use DialogCloseButton",
  );
  assert.ok(
    returnModal.includes("useEscapeClose(true,"),
    "both return popups must close on Esc",
  );
  assert.ok(
    !returnModal.includes("rounded-full px-2 py-1 text-base leading-none text-muted"),
    "the old faint 24px × must be gone from the return popups",
  );
});

// No retail popup header keeps the faint 28px muted ×.
test("popup close: no faint 28px muted × remains in popup headers", () => {
  const faint =
    "grid h-7 w-7 shrink-0 place-items-center rounded-[5px] text-base leading-none text-muted";
  for (const [name, src] of [
    ["ClassicCounterView", classic],
    ["CounterApp", counterApp],
    ["ReturnModal", returnModal],
    ["EasyDayClose", easyDayClose],
  ] as const) {
    assert.ok(!src.includes(faint), `${name} must not keep the faint ×`);
  }
});

// Cards popups + day-close popups close on Esc via the stack.
test("popup close: Cards + day-close popups register Esc", () => {
  for (const needle of [
    "useEscapeClose(cardsDeleteRowOpen,",
    "useEscapeClose(cardsRetrieveOpen,",
    "useEscapeClose(cardsVoidTarget !== null,",
    "useEscapeClose(negativeStockConfirm !== null,",
    "useEscapeClose(pendingFloating !== null,",
  ]) {
    assert.ok(counterApp.includes(needle), `CounterApp must register ${needle}`);
  }
  assert.ok(
    easyDayClose.includes("useEscapeClose(true, onClose)"),
    "My Today / Shift Close popups must close on Esc",
  );
  assert.ok(
    classic.includes("useEscapeClose(columnsOpen,"),
    "Grid columns must close on Esc from anywhere",
  );
});
