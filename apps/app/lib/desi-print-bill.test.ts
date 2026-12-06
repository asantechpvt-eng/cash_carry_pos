// Unit tests for the Desi till's Print bill gating
// (lib/desi-print-bill.ts): the empty / draft / saved / paid ×
// normal / khata / self matrix. The saved branch must stay the
// button's historic behaviour (persisted + unpaid → print the
// saved bill, whatever the mode or the panel's line count); the
// draft branch is the new one (lines required; Self Order armed
// explains instead of saving; Owner Khata saves like normal).
// Run: node --test lib/desi-print-bill.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import { printBillAction, type PrintBillMode } from "./desi-print-bill.ts";

const MODES: PrintBillMode[] = ["normal", "khata", "self"];

test("empty panel (no saved order, no lines) hides the button in every mode", () => {
  for (const mode of MODES) {
    assert.equal(
      printBillAction({ lineCount: 0, savedStatus: null, mode }),
      "hidden",
      `mode=${mode}`,
    );
  }
});

test("draft with lines: normal and khata save-then-print, self is blocked with an explanation", () => {
  assert.equal(
    printBillAction({ lineCount: 3, savedStatus: null, mode: "normal" }),
    "save-then-print",
  );
  assert.equal(
    printBillAction({ lineCount: 1, savedStatus: null, mode: "khata" }),
    "save-then-print",
  );
  assert.equal(
    printBillAction({ lineCount: 2, savedStatus: null, mode: "self" }),
    "self-blocked",
  );
});

test("saved unpaid order prints its saved bill in every mode — even self-armed or with an emptied panel", () => {
  for (const mode of MODES) {
    for (const savedStatus of ["open", "held"]) {
      assert.equal(
        printBillAction({ lineCount: 4, savedStatus, mode }),
        "print-saved",
        `mode=${mode} status=${savedStatus}`,
      );
      // The historic gate never looked at the cart: a resumed order
      // whose lines were all removed still prints the SAVED bill.
      assert.equal(
        printBillAction({ lineCount: 0, savedStatus, mode }),
        "print-saved",
        `mode=${mode} status=${savedStatus} lines=0`,
      );
    }
  }
});

test("a paid order on the panel never shows the button", () => {
  for (const mode of MODES) {
    assert.equal(
      printBillAction({ lineCount: 4, savedStatus: "paid", mode }),
      "hidden",
      `mode=${mode}`,
    );
    assert.equal(
      printBillAction({ lineCount: 0, savedStatus: "paid", mode }),
      "hidden",
      `mode=${mode} lines=0`,
    );
  }
});
