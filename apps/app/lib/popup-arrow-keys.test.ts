// Popup arrow keys (owner Dec 8, 2026 ~21:41, Holding popup
// View/Resume/Discard): "in arrow sy ye button control kr skyn
// or enter krny sy wo select hojay buton like side arrow sy
// resume button pr ja k enter press kru to resume ho jay" +
// "isi trha baki popup mn b hona chahye" — arrows move between
// popup buttons, Enter selects, in every popup.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isPopupArrowKey,
  isPopupCloseButton,
  popupArrowStep,
} from "./popup-arrow-keys.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(here, rel), "utf8");
const ui = read("../app/components/ui.tsx");
const layout = read("../app/layout.tsx");

test("popup arrows: Right/Down forward, Left/Up back, wrapping", () => {
  // Holding popup: View(0) Resume(1) Discard(2) ×(3)
  assert.equal(popupArrowStep(0, 4, "ArrowRight"), 1); // View -> Resume
  assert.equal(popupArrowStep(1, 4, "ArrowRight"), 2);
  assert.equal(popupArrowStep(3, 4, "ArrowRight"), 0); // wrap
  assert.equal(popupArrowStep(0, 4, "ArrowLeft"), 3); // wrap back to ×
  assert.equal(popupArrowStep(2, 4, "ArrowUp"), 1);
  assert.equal(popupArrowStep(2, 4, "ArrowDown"), 3);
});

test("popup arrows: no button focused yet lands on an end", () => {
  assert.equal(popupArrowStep(-1, 4, "ArrowRight"), 0);
  assert.equal(popupArrowStep(-1, 4, "ArrowLeft"), 3);
  assert.equal(popupArrowStep(-1, 0, "ArrowRight"), -1);
  assert.equal(popupArrowStep(1, 4, "Enter"), 1); // non-arrow: no move
  assert.ok(isPopupArrowKey("ArrowLeft"));
  assert.ok(!isPopupArrowKey("Enter"));
});

test("popup arrows: × is reachable but never the opening focus", () => {
  assert.ok(isPopupCloseButton("Close retrieve", "✕"));
  assert.ok(isPopupCloseButton("Close", ""));
  assert.ok(isPopupCloseButton(null, "✕"));
  assert.ok(!isPopupCloseButton(null, "Resume"));
  assert.ok(!isPopupCloseButton("Close day", "Close day"));
});

test("popup arrows: one global handler, mounted once in layout", () => {
  assert.ok(ui.includes("export function PopupArrowKeys()"));
  assert.ok(
    ui.includes('window.addEventListener("keydown", onKey, true)'),
    "capture phase so the counter behind never sees popup arrows",
  );
  assert.ok(layout.includes("<PopupArrowKeys />"));
});

test("popup arrows: typing fields keep their arrows and Enter", () => {
  assert.ok(
    ui.includes("if (activeInDialog && isEditableField(active)) return;"),
    "input/select/textarea arrows stay cursor movement",
  );
  assert.ok(
    ui.includes("if (!dialog) return;"),
    "no popup open: grid/dropdown/select arrows untouched",
  );
});

test("popup arrows: every retail popup is a modal dialog", () => {
  const files = [
    "../app/retail/counter/ReturnModal.tsx",
    "../app/retail/credit/CreditApp.tsx",
    "../app/retail/day-close/DayCloseApp.tsx",
    "../app/retail/ledgers/suppliers/SupplierLedgerApp.tsx",
    "../app/retail/transfers/TransfersApp.tsx",
  ];
  for (const f of files) {
    assert.ok(
      read(f).includes('aria-modal="true"'),
      `${f} popup must carry aria-modal so arrows reach it`,
    );
  }
});

test("alert popups: price/cost OK focus, Enter/Esc band (owner Dec 16)", () => {
  // alertdialog bhi global popup handler mein — OK button ko
  // opening focus mile, Enter native click se band ho.
  assert.ok(
    ui.includes('[role="alertdialog"][aria-modal="true"]'),
    "alertdialog popups must get OK focus + Enter handling",
  );
  const counter = read("../app/retail/counter/CounterApp.tsx");
  assert.ok(
    counter.includes("useEscapeClose(belowCostPopup !== null, closeBelowCostPopup)"),
    "price/cost popup Esc se band ho",
  );
  assert.ok(
    counter.includes("useEscapeClose(cashShortPopup !== null"),
    "cash-short popup Esc se band ho",
  );
});
