// End in the Cash Paid field (Dec 22, 2026, owner): typing the
// cash received and pressing End completes the sale (pay +
// print) without leaving the field, in Classic and Cards, for
// owner and counter alike. The press runs the same pay path as
// the Pay button, so the same validation applies: cash short
// blocks with Payment short, extra cash over Rs 4,999 blocks,
// and a double End / in-flight press never completes twice.
// Every other field keeps its own End behaviour.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  COUNTER_POPUP_DIALOG_SELECTOR,
  resolveClassicKey,
  shouldPayOnCashPaidEnd,
} from "./retail-classic-print.ts";
import {
  isCashOverPaid,
  isCashShortPaid,
  paymentOverPaisa,
  paymentShortPaisa,
} from "./retail-cash-short.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const counterApp = read("../app/retail/counter/CounterApp.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");

const KEY_BASE = {
  ctrlOrMeta: false,
  alt: false,
  classic: true,
  checkoutOpen: false,
  hasBill: true,
  hasLastReceipt: false,
  hasRecentSale: false,
};

test("cash paid End: only a plain, non-repeat End pays", () => {
  assert.equal(shouldPayOnCashPaidEnd({ key: "End" }), true);
  // Held-down End auto-repeats: the first press pays, repeats
  // must never pay again.
  assert.equal(shouldPayOnCashPaidEnd({ key: "End", repeat: true }), false);
  // Modified End is never hijacked.
  assert.equal(shouldPayOnCashPaidEnd({ key: "End", altKey: true }), false);
  assert.equal(shouldPayOnCashPaidEnd({ key: "End", ctrlKey: true }), false);
  assert.equal(shouldPayOnCashPaidEnd({ key: "End", metaKey: true }), false);
  // No other key pays from the field.
  for (const key of ["Enter", "Home", "PageUp", "F12", "a", "1"]) {
    assert.equal(shouldPayOnCashPaidEnd({ key }), false, key);
  }
});

test("resolver: End pays from Cash Paid even if the working-field class misses it", () => {
  // The exact failure shape: focus is in an input, the broader
  // counter-field classification does not cover it, but it IS
  // the Cash Paid field — End must still pay.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "End",
      typingInField: true,
      counterFieldFocused: false,
      cashPaidFieldFocused: true,
    }),
    "open-checkout",
  );
  // Cards parity: the same press pays in the Cards view.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "End",
      classic: false,
      cardsParity: true,
      typingInField: true,
      counterFieldFocused: false,
      cashPaidFieldFocused: true,
    }),
    "open-checkout",
  );
  // Other fields keep caret-to-end: a plain typing field that
  // is neither a counter working field nor Cash Paid is never
  // hijacked by End.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "End",
      typingInField: true,
      counterFieldFocused: false,
      cashPaidFieldFocused: false,
    }),
    null,
  );
});

test("validation figures: short blocks, over Rs 4,999 blocks, boundary exact", () => {
  // Bill Rs 2,005. Cash Rs 2,004 is short by Rs 1 — blocked.
  assert.equal(paymentShortPaisa(200500, 200400), 100);
  assert.equal(
    isCashShortPaid({
      method: "cash",
      paymentStatus: "paid",
      totalPaisa: 200500,
      receivedPaisa: 200400,
    }),
    true,
  );
  // Exact cash passes.
  assert.equal(
    isCashShortPaid({
      method: "cash",
      paymentStatus: "paid",
      totalPaisa: 200500,
      receivedPaisa: 200500,
    }),
    false,
  );
  // Cash Rs 7,004: extra Rs 4,999 — allowed, change returns.
  assert.equal(paymentOverPaisa(200500, 700400), 499900);
  assert.equal(
    isCashOverPaid({
      method: "cash",
      paymentStatus: "paid",
      totalPaisa: 200500,
      receivedPaisa: 700400,
    }),
    false,
  );
  // Cash Rs 7,005: extra Rs 5,000 — blocked.
  assert.equal(paymentOverPaisa(200500, 700500), 500000);
  assert.equal(
    isCashOverPaid({
      method: "cash",
      paymentStatus: "paid",
      totalPaisa: 200500,
      receivedPaisa: 700500,
    }),
    true,
  );
});

test("classic cash paid field: End runs the Pay-button path once, popup-safe", () => {
  const field = classic.slice(
    classic.indexOf('aria-label="Cash paid in rupees"') - 1600,
    classic.indexOf('aria-label="Cash paid in rupees"'),
  );
  assert.ok(
    field.includes("shouldPayOnCashPaidEnd(e)"),
    "the Classic Cash Paid field decides End on the field itself",
  );
  assert.ok(
    field.includes("e.stopPropagation()"),
    "propagation stops so the global handler cannot pay a second time",
  );
  assert.ok(
    field.includes("openCounterPopupLabels().length === 0"),
    "End never pays behind an open popup",
  );
  assert.ok(
    field.includes("onCashPay()"),
    "End completes through onCashPay, the Pay button's own path",
  );
  assert.ok(
    field.includes("railEnterNext(() => null)(e)"),
    "Enter keeps its stay-put behaviour in Cash Paid",
  );
});

test("cards rail: Cash Paid + Balance field exists and End runs payNow", () => {
  const fieldAt = counterApp.indexOf('aria-label="Cash paid in rupees"');
  assert.ok(fieldAt > 0, "Cards carries a Cash Paid field");
  const field = counterApp.slice(fieldAt - 2200, fieldAt);
  assert.ok(
    field.includes("value={receivedRupees}"),
    "Cards Cash Paid is the same typed amount as Classic",
  );
  assert.ok(
    field.includes("shouldPayOnCashPaidEnd(e)"),
    "the Cards Cash Paid field decides End on the field itself",
  );
  assert.ok(
    field.includes("payNow()"),
    "End completes through payNow, the Pay button's own path",
  );
  assert.ok(
    field.includes("openCounterPopupLabels().length === 0"),
    "End never pays behind an open popup in Cards",
  );
  assert.ok(
    counterApp.includes("Change ${formatPaisa(receivedPaisa - netPayable)}"),
    "Cards Balance shows the change from the typed amount",
  );
  assert.ok(
    counterApp.includes("Due ${formatPaisa(netPayable - receivedPaisa)}"),
    "Cards Balance shows the due amount when cash is short",
  );
});

test("pay path: double End and in-flight presses cannot complete twice", () => {
  const payNow = counterApp.slice(
    counterApp.indexOf("const payNow = () => {"),
    counterApp.indexOf("const payNow = () => {") + 700,
  );
  assert.ok(
    payNow.includes("saleInFlightRef.current"),
    "payNow refuses synchronously while a sale is in flight",
  );
  // The cash branch still completes with the typed tender, so
  // short/over validation and print ride the one shared path.
  const cashBranch = counterApp.slice(
    counterApp.indexOf('if (checkoutMethod === "cash") {'),
    counterApp.indexOf("showCashShortPopup(netPayable, tendered)") + 60,
  );
  assert.ok(
    cashBranch.includes("receivedPaisa: tendered"),
    "cash completion carries the typed Cash Paid amount",
  );
  assert.ok(
    cashBranch.includes("showCashShortPopup(netPayable, tendered)"),
    "short cash blocks with the Payment short popup",
  );
});

test("popup guard: Payment short / too much alertdialogs block a second End", () => {
  assert.ok(
    COUNTER_POPUP_DIALOG_SELECTOR.includes(
      '[role="alertdialog"][aria-modal="true"]',
    ),
    "modal alertdialogs count as open counter popups",
  );
  assert.ok(
    counterApp.includes('"Type Cash Paid first"') && counterApp.includes('"Payment short"'),
    "the short/over popup is the labelled alertdialog the guard sees",
  );
});

test("empty Cash Paid: End never completes a cash sale (owner Dec 22)", async () => {
  const { isCashPaidMissing } = await import("./retail-cash-short.ts");
  // Cash bill, nothing typed: blocked, plain English popup.
  assert.equal(isCashPaidMissing({ method: "cash", paymentStatus: "paid", totalPaisa: 200500, receivedPaisa: null }), true);
  assert.equal(isCashPaidMissing({ method: "cash", paymentStatus: "partial", totalPaisa: 200500, receivedPaisa: null }), true);
  // Typed exact / over within limit: allowed.
  assert.equal(isCashPaidMissing({ method: "cash", paymentStatus: "paid", totalPaisa: 200500, receivedPaisa: 200500 }), false);
  // Exact-charge tenders and full credit need no Cash Paid.
  for (const method of ["bank", "card", "jazzcash", "easypaisa", "cod"]) {
    assert.equal(isCashPaidMissing({ method, paymentStatus: "paid", totalPaisa: 200500, receivedPaisa: null }), false, method);
  }
  assert.equal(isCashPaidMissing({ method: "udhaar", paymentStatus: "unpaid", totalPaisa: 200500, receivedPaisa: null }), false);
  // The pay path must not turn empty into exact payment again.
  assert.ok(!counterApp.includes("receivedPaisa ?? netPayable"), "empty Cash Paid is never exact payment");
  assert.ok(counterApp.includes("showCashPaidMissingPopup(netPayable)"), "empty Cash Paid shows the popup");
  assert.ok(counterApp.includes("Type Cash Paid first"), "popup is plain English");
});
