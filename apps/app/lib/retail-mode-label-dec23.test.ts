// Payment mode on every entry (owner Dec 23, 2026): My
// Today Cash In / Out entries did not say how the money
// moved. Every entry now carries a clear written mode —
// Cash / Bank Transfer / Card / Credit — in My Today,
// Shift Close, Day Close and the owner Day Close, all from
// the one shared label helper so the surfaces never drift.
// Run: node --test --import ./test-loader.mjs lib/retail-mode-label-dec23.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { paymentModeLabel } from "./cash-flow-label.ts";

test("mode labels: the owner's four modes, every stored spelling", () => {
  assert.equal(paymentModeLabel("cash"), "Cash");
  assert.equal(paymentModeLabel("bank"), "Bank Transfer");
  assert.equal(paymentModeLabel("bank_transfer"), "Bank Transfer");
  assert.equal(paymentModeLabel("Bank Transfer"), "Bank Transfer");
  assert.equal(paymentModeLabel("card"), "Card");
  assert.equal(paymentModeLabel("credit"), "Credit");
});

test("mode labels: the rest of the till methods", () => {
  assert.equal(paymentModeLabel("cheque"), "Cheque");
  assert.equal(paymentModeLabel("jazzcash"), "JazzCash");
  assert.equal(paymentModeLabel("easypaisa"), "EasyPaisa");
  assert.equal(paymentModeLabel("cod"), "Cash on Delivery");
  assert.equal(paymentModeLabel("cash_on_delivery"), "Cash on Delivery");
  assert.equal(paymentModeLabel("h_office"), "Head Office");
  assert.equal(paymentModeLabel("owner_pocket"), "ACC Account");
  assert.equal(paymentModeLabel(null), null);
  assert.equal(paymentModeLabel(""), null);
  assert.equal(paymentModeLabel("split"), null);
});

test("both day-close APIs send mode_label and both screens print it", () => {
  for (const route of [
    "app/api/retail/day-close/route.ts",
    "app/api/retail/day-close/owner/route.ts",
  ]) {
    assert.match(readFileSync(route, "utf8"), /mode_label: paymentModeLabel/);
  }
  for (const screen of [
    "app/retail/day-close/EasyDayClose.tsx",
    "app/retail/owner-day-close/OwnerDayCloseApp.tsx",
  ]) {
    const src = readFileSync(screen, "utf8");
    assert.match(src, /e\.mode_label \?\? paymentModeLabel\(e\.method\)/);
  }
});
