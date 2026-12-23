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
import { entryModeBadge, paymentModeLabel } from "./cash-flow-label.ts";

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

test("amount badge: the missed entry type — expense paid from Head Office", () => {
  // Owner photo Dec 23 ~21:09: "Expense — Salary Expense
  // (Head Office — waqas) to nnnnn · Head Office — Rs 1,500"
  // carried NO badge next to the amount, while the cash
  // expense above it showed Cash-. The badge next to the
  // amount was cash-only; a non-cash entry must carry its
  // mode as the badge instead.
  assert.deepEqual(entryModeBadge("h_office", "Head Office", -150000), {
    label: "Head Office",
    direction: "out",
  });
  assert.deepEqual(entryModeBadge("bank_transfer", null, -50000), {
    label: "Bank Transfer",
    direction: "out",
  });
  assert.deepEqual(entryModeBadge("card", null, 25000), {
    label: "Card",
    direction: "in",
  });
  // Cash entries keep the Cash+/Cash- badge — no mode badge.
  assert.equal(entryModeBadge("cash", "Cash", -150000), null);
  assert.equal(entryModeBadge("cash", "Cash", 150000), null);
  // Unknown mode / zero amount: no badge.
  assert.equal(entryModeBadge("split", null, -150000), null);
  assert.equal(entryModeBadge("h_office", "Head Office", 0), null);
});

test("both day-close screens render the mode badge on money entries", () => {
  for (const screen of [
    "app/retail/day-close/EasyDayClose.tsx",
    "app/retail/owner-day-close/OwnerDayCloseApp.tsx",
  ]) {
    const src = readFileSync(screen, "utf8");
    assert.match(src, /modeBadge=\{entryModeBadge\(e\.method, e\.mode_label, e\.amount_paisa\)\}/);
    assert.match(src, /<ModeBadge badge=\{modeBadge \?\? null\} \/>/);
  }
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
