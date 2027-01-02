import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  CASH_PAID_EMPTY_CART_MESSAGE,
  CASH_PAID_EMPTY_CART_TITLE,
  cashPaidEntryBlocked,
} from "./retail-cash-paid-guard";

// Cash Paid on an empty bill (owner Jan 2 2027): the Cash
// Paid field must not accept typing while the cart is empty
// — the attempt shows a plain-English popup ("the bill is
// empty, add items first") and nothing lands in the field.
// With items on the bill, Cash Paid types exactly as before.
// The check rides EVERY route into the field: the click /
// focus handler on the input itself (the catch-all for Tab
// and rail-Enter navigation too) and the Classic Slash /
// Minus cycle landings, in both Cards and Classic.

test("empty cart blocks Cash Paid entry, any items allow it", () => {
  assert.equal(cashPaidEntryBlocked(0), true);
  assert.equal(cashPaidEntryBlocked(-1), true);
  assert.equal(cashPaidEntryBlocked(1), false);
  assert.equal(cashPaidEntryBlocked(12), false);
});

test("popup wording is plain English and says add items first", () => {
  assert.equal(CASH_PAID_EMPTY_CART_TITLE, "Cash Paid");
  assert.equal(
    CASH_PAID_EMPTY_CART_MESSAGE,
    "The bill is empty. Add items first, then type Cash Paid.",
  );
});

const counterApp = readFileSync(
  new URL("../app/retail/counter/CounterApp.tsx", import.meta.url),
  "utf8",
);
const classic = readFileSync(
  new URL("../app/retail/counter/ClassicCounterView.tsx", import.meta.url),
  "utf8",
);

test("Cards: the Cash Paid input itself refuses focus and typing on an empty cart", () => {
  // The guard state + popup live in CounterApp, fed by the
  // shared lib decision and wording.
  assert.ok(counterApp.includes("cashPaidEntryBlocked"));
  assert.ok(counterApp.includes("CASH_PAID_EMPTY_CART_MESSAGE"));
  assert.ok(counterApp.includes("setCashPaidEmptyOpen(true)"));
  // The Cards rail field carries the focus + change guards.
  const fieldAt = counterApp.indexOf('aria-label="Cash paid in rupees"');
  assert.ok(fieldAt > 0);
  const fieldWindow = counterApp.slice(fieldAt - 2800, fieldAt);
  assert.ok(fieldWindow.includes("onFocus"));
  assert.ok(fieldWindow.includes("cashPaidEntryBlocked(linesRef.current.length)"));
});

test("CounterApp shows the empty-cart Cash Paid popup with an OK close", () => {
  assert.ok(counterApp.includes('aria-label="Cash Paid — the bill is empty"'));
  assert.ok(counterApp.includes("useEscapeClose(cashPaidEmptyOpen"));
  // Classic reports through the parent callback, like the
  // Product-not-found popup does.
  assert.ok(counterApp.includes("onCashPaidEmptyCart={() => setCashPaidEmptyOpen(true)}"));
});

test("Classic: input guards + Slash/Minus cycle landings check the empty cart", () => {
  assert.ok(classic.includes("onCashPaidEmptyCart?: () => void;"));
  assert.ok(classic.includes("cashPaidEntryBlocked(lines.length)"));
  // Both cycle effects consult the guard before focusing
  // the Cash Paid field.
  const slashAt = classic.indexOf("// Slash cycle (Nov 30)");
  const minusAt = classic.indexOf("// Minus cycle (Nov 30)");
  assert.ok(slashAt > 0 && minusAt > slashAt);
  const slashWindow = classic.slice(slashAt, minusAt);
  assert.ok(slashWindow.includes("cashPaidEntryBlocked(lines.length)"));
  assert.ok(slashWindow.includes("onCashPaidEmptyCart?.()"));
  const plusAt = classic.indexOf("// Plus toggle (Dec 3");
  assert.ok(plusAt > minusAt);
  const minusWindow = classic.slice(minusAt, plusAt);
  assert.ok(minusWindow.includes("cashPaidEntryBlocked(lines.length)"));
  assert.ok(minusWindow.includes("onCashPaidEmptyCart?.()"));
  // The Classic field itself refuses focus and typing too.
  const fieldAt = classic.indexOf('aria-label="Cash paid in rupees"');
  assert.ok(fieldAt > 0);
  const fieldWindow = classic.slice(fieldAt - 3200, fieldAt);
  assert.ok(fieldWindow.includes("onFocus"));
  assert.ok(fieldWindow.includes("cashPaidEntryBlocked(lines.length)"));
});
