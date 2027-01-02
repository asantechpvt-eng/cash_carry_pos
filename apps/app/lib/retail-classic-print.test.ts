// Unit tests for Retail Classic direct print + F4
// (lib/retail-classic-print.ts). The print legs prove the DECISION —
// which route a receipt takes and what the QZ payload carries —
// and the F4 key map; printing on real hardware is proven on the
// owner's PC after promotion (no printers exist here).
// Run: node --test lib/retail-classic-print.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classicPrintRoute,
  counterPopupBlocksKeyAction,
  openCounterPopupLabels,
  printReceiptHtmlViaBrowser,
  recentBillsF9Blocked,
  resolveClassicKey,
  retailBillToReceiptData,
  retailReceiptToReceiptData,
} from "./retail-classic-print.ts";
import { retailReceiptHtml } from "./retail-slip-html.ts";
import {
  shapeRetailReceipt,
  type RawRetailSale,
} from "./retail-receipt.ts";

function cashSale(): RawRetailSale {
  return {
    id: "11111111-2222-3333-4444-555555555555",
    counter_no: 7,
    payment_method: "cash",
    subtotal_paisa: 179500,
    discount_paisa: 0,
    total_paisa: 179500,
    given_paisa: 229500,
    change_paisa: 50000,
    created_at: "2026-11-14T10:00:00.000Z",
    cashier_name: "Hassan",
    items: [
      {
        product_name: "Sugar 1kg",
        unit_name: "Pack",
        qty: 1,
        unit_price_paisa: 14500,
        line_total_paisa: 14500,
      },
      {
        product_name: "Rice 5kg",
        unit_name: "Pack",
        qty: 1,
        unit_price_paisa: 165000,
        line_total_paisa: 165000,
      },
    ],
  };
}

// --- print route -----------------------------------------------------------

test("print route: unticked = no attempt, even with a printer + direct path", () => {
  assert.equal(
    classicPrintRoute({
      printTicked: false,
      printerConfigured: true,
      directAvailable: true,
    }),
    "none",
  );
});

test("print route: ticked + printer + direct path = silent direct print", () => {
  assert.equal(
    classicPrintRoute({
      printTicked: true,
      printerConfigured: true,
      directAvailable: true,
    }),
    "direct",
  );
});

test("print route: ticked but no printer configured = browser fallback", () => {
  assert.equal(
    classicPrintRoute({
      printTicked: true,
      printerConfigured: false,
      directAvailable: true,
    }),
    "browser",
  );
});

test("print route: ticked + printer but direct path down = browser fallback", () => {
  assert.equal(
    classicPrintRoute({
      printTicked: true,
      printerConfigured: true,
      directAvailable: false,
    }),
    "browser",
  );
});

// --- F4 / F6 key map --------------------------------------------------------

const KEY_BASE = {
  ctrlOrMeta: false,
  alt: false,
  classic: true,
  checkoutOpen: false,
  hasBill: true,
  hasLastReceipt: true,
  hasRecentSale: true,
};

test("F10 with a bill in progress still prints the LAST COMPLETED bill (owner Jan 1 2027: Print Last never prints the unfinished cart — the Dec 30 usool)", () => {
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F10" }), "print-last");
});

test("F10 with no bill reprints the last receipt", () => {
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F10", hasBill: false }),
    "print-last",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "F10",
      hasBill: false,
      hasLastReceipt: false,
    }),
    "print-last",
  );
});

test("F10 with nothing to print does nothing; F10 is Classic-only", () => {
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "F10",
      hasBill: false,
      hasLastReceipt: false,
      hasRecentSale: false,
    }),
    null,
  );
  // A cart in progress is NOT something to print: bill full,
  // nothing completed yet -> Print Last does nothing at all.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "F10",
      hasBill: true,
      hasLastReceipt: false,
      hasRecentSale: false,
    }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F10", classic: false }),
    null,
  );
});

test("F4 is the customer cycle in Classic; the card/list view still opens checkout (Nov 30)", () => {
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F4" }), "focus-customer");
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F4", classic: false }),
    "open-checkout",
  );
});

test("ArrowUp/ArrowDown move the bill selection — working fields only (Dec 6)", () => {
  // Outside text entry (focus on body/buttons): arrows select.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "ArrowDown" }),
    "select-next-line",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "ArrowUp" }),
    "select-prev-line",
  );
  // From a counter WORKING field (search/entry, entry QTY/PRICE,
  // grid cells, rail inputs): arrows select — the cashier's
  // resting focus is the entry field.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "ArrowDown",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "select-next-line",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "ArrowUp",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "select-prev-line",
  );
  // Typing in a NON-working field (popup inputs, customer
  // search, walk-in name): arrows keep their meaning there.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "ArrowDown", typingInField: true }),
    null,
  );
  // A <select> keeps its native option-change arrows.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "ArrowDown",
      typingInField: true,
      counterFieldFocused: true,
      selectFieldFocused: true,
    }),
    null,
  );
  // No bill: nothing to select.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "ArrowDown", hasBill: false }),
    null,
  );
  // Cards parity: the same arrows select in Cards.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "ArrowDown",
      classic: false,
      cardsParity: true,
    }),
    "select-next-line",
  );
  // Checkout open: the modal owns the keys.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "ArrowDown", checkoutOpen: true }),
    null,
  );
  // Left/Right are never hijacked — caret behaviour stands.
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "ArrowLeft" }), null);
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "ArrowRight" }), null);
});

test("plain G never holds — owner Dec 8 ~22:09, Alt+G only", () => {
  // Every focus: no field, typing field, empty barcode field
  // (the resting state where plain G used to hold), Cards parity.
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "g" }), null);
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "G" }), null);
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "g", typingInField: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "g",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    null,
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "g",
      classic: false,
      cardsParity: true,
    }),
    null,
  );
});

test("Alt+G holds the bill — owner Dec 8 ~21:33, the only Hold shortcut", () => {
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "g", alt: true }),
    "hold-bill",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "G", alt: true }),
    "hold-bill",
  );
  // Alt+G inserts no text, so it fires from the working fields
  // (search / qty / price) where plain G must type.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "g",
      alt: true,
      typingInField: true,
      counterFieldFocused: true,
    }),
    "hold-bill",
  );
  // Cards parity: same meaning in Cards.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "g",
      alt: true,
      classic: false,
      cardsParity: true,
    }),
    "hold-bill",
  );
  // No bill, nothing to hold.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "g", alt: true, hasBill: false }),
    null,
  );
  // Neither view flag: inert.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "g", alt: true, classic: false }),
    null,
  );
  // Ctrl/Meta+Alt+G is never hijacked.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "g",
      alt: true,
      ctrlOrMeta: true,
    }),
    null,
  );
  // Checkout open: the modal owns the keys.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "g",
      alt: true,
      checkoutOpen: true,
    }),
    null,
  );
});

test("Alt+T opens Retrieve in Classic — the one Alt combo taken (Nov 30)", () => {
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "t", alt: true }),
    "open-retrieve",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "T", alt: true }),
    "open-retrieve",
  );
  // Classic only.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "t", alt: true, classic: false }),
    null,
  );
  // Ctrl/Meta+Alt+T is never hijacked.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "t",
      alt: true,
      ctrlOrMeta: true,
    }),
    null,
  );
  // Every other Alt combo still passes through untouched
  // (Alt+G joined the map Dec 8 ~21:33 — Hold, tested above).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F4", alt: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "x", alt: true }),
    null,
  );
  // The checkout modal owns the keys while open.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "t",
      alt: true,
      checkoutOpen: true,
    }),
    null,
  );
  // Alt+T works while typing in a field (it inserts no text).
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "t",
      alt: true,
      typingInField: true,
    }),
    "open-retrieve",
  );
  // Ctrl+D still clears; Ctrl+Alt+D does not.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "d", ctrlOrMeta: true }),
    "clear-bill",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "d",
      ctrlOrMeta: true,
      alt: true,
    }),
    null,
  );
});

test("Alt+L opens the Product List in Classic — and nothing else moved (Dec 1, T3)", () => {
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "l", alt: true }),
    "open-product-list",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "L", alt: true }),
    "open-product-list",
  );
  // Classic only (Cards opens it from its toolbar button).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "l", alt: true, classic: false }),
    null,
  );
  // Ctrl/Meta+Alt+L is never hijacked.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "l", alt: true, ctrlOrMeta: true }),
    null,
  );
  // The checkout modal owns the keys while open.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "l", alt: true, checkoutOpen: true }),
    null,
  );
  // Works while typing in a field (it inserts no text) — like
  // Alt+T, the cashier may be mid-search.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "l", alt: true, typingInField: true }),
    "open-product-list",
  );
  // Alt+R (Dec 1, Candela completion T6) opens Return — a NEW
  // key, nothing existing moves.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "r", alt: true }),
    "open-return",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "R", alt: true }),
    "open-return",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "r", alt: true, classic: false }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "r", alt: true, ctrlOrMeta: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "r", alt: true, checkoutOpen: true }),
    null,
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "r" }), null);
  // Plain L (no Alt) never opens it.
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "l" }), null);
  // No bill needed — the lookup opens on an empty bill too.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "l", alt: true, hasBill: false }),
    "open-product-list",
  );
  // The established keys still resolve exactly as before.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F1" }),
    "cycle-payment-mode",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "t", alt: true }),
    "open-retrieve",
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "End" }), "open-checkout");
});

test("Alt+P is Print Last — the exact F10 action, F10 kept as twin (Nov 30)", () => {
  // With a bill in progress -> STILL the last completed bill
  // (owner Jan 1 2027: the unfinished cart never prints).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "p", alt: true }),
    "print-last",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "P", alt: true }),
    "print-last",
  );
  // No bill -> reprint the last receipt (same as F10).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "p", alt: true, hasBill: false }),
    "print-last",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "p",
      alt: true,
      hasBill: false,
      hasLastReceipt: false,
    }),
    "print-last",
  );
  // Nothing to print -> nothing.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "p",
      alt: true,
      hasBill: false,
      hasLastReceipt: false,
      hasRecentSale: false,
    }),
    null,
  );
  // Classic only.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "p", alt: true, classic: false }),
    null,
  );
  // Ctrl/Meta+Alt+P is never hijacked.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "p",
      alt: true,
      ctrlOrMeta: true,
    }),
    null,
  );
  // The checkout modal owns the keys while open.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "p",
      alt: true,
      checkoutOpen: true,
    }),
    null,
  );
  // Alt+P works while typing in a field (it inserts no text).
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "p",
      alt: true,
      typingInField: true,
    }),
    "print-last",
  );
  // F10 still resolves identically (the twin).
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F10" }), "print-last");
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F10", hasBill: false }),
    "print-last",
  );
});

test("+ toggles focus search <-> entry QTY and never increments (Dec 3 ~18:22, supersedes Nov 30 quantity+1; Jan 2 2027: entry field toggles even with text)", () => {
  // Main-keyboard +/= key and numpad + all report "+" or "=".
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "+" }), "plus-focus");
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "=" }), "plus-focus");
  // Key-map only (no parity flag, no Classic) — inert.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "+", classic: false }),
    null,
  );
  // No bill needed: the focus toggle works on an empty bill too
  // (the old quantity+1 needed a line to grow).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "+", hasBill: false }),
    "plus-focus",
  );
  // Typing in a non-working text field (customer search, popup
  // inputs, walk-in name): + and = type normally.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "+", typingInField: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "=", typingInField: true }),
    null,
  );
  // In a quantity field + toggles focus (entry QTY -> search
  // bar; a line qty box -> entry QTY) — never an increment.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "+",
      typingInField: true,
      qtyFieldFocused: true,
    }),
    "plus-focus",
  );
  // From an EMPTY search/barcode field (the resting state after
  // an add) + toggles to the entry QTY.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "+",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    "plus-focus",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "=",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    "plus-focus",
  );
  // (Jan 2, 2027, owner) From the entry (barcode / name) field
  // WITH text in it, + ALSO toggles to the entry QTY — the
  // cashier types a code or a name, presses +, and lands on
  // the quantity; + never types in the entry field. (Before
  // this, typing safety made + type into the text instead.)
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "+",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    "plus-focus",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "=",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    "plus-focus",
  );
  // From any other counter WORKING field (Price / grid / rail)
  // + lands on the entry QTY — the entry field with text is a
  // working field too and toggles the same way.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "+",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "plus-focus",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "+",
      typingInField: true,
      counterFieldFocused: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    "plus-focus",
  );
  // Ctrl/Alt combos are never hijacked.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "+", ctrlOrMeta: true }),
    null,
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "+", alt: true }), null);
  // The checkout modal owns the keys while open.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "+", checkoutOpen: true }),
    null,
  );
  // (Nov 30 ~17:41: minus later became the Barcode<->Cash Paid
  // cycle — pinned in its own test below; it never decreases qty.)
});

test("Page Up deletes the last line — never while typing (Nov 30)", () => {
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "PageUp" }),
    "delete-last-line",
  );
  // Classic only.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "PageUp", classic: false }),
    null,
  );
  // Empty bill: no-op.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "PageUp", hasBill: false }),
    null,
  );
  // Typing in a field: Page Up keeps its caret behaviour.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "PageUp", typingInField: true }),
    null,
  );
  // (Dec 2, shortcut audit) From a counter WORKING field (entry
  // row / grid / rail) Page Up deletes the last line — caret-to-
  // start in a one-line working field is useless there, and the
  // cashier's focus rests in the entry field.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "PageUp",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "delete-last-line",
  );
  // Ctrl/Alt combos are never hijacked.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "PageUp", ctrlOrMeta: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "PageUp", alt: true }),
    null,
  );
  // The checkout modal owns the keys while open.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "PageUp", checkoutOpen: true }),
    null,
  );
});

test("Slash cycles Receipt Disc <-> Cash Paid — types normally elsewhere (Nov 30)", () => {
  // Outside text entry -> cycle (lands on Receipt Disc first).
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "/" }), "slash-cycle");
  // From Receipt Disc or Cash Paid -> cycle.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "/",
      typingInField: true,
      discFieldFocused: true,
    }),
    "slash-cycle",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "/",
      typingInField: true,
      cashPaidFieldFocused: true,
    }),
    "slash-cycle",
  );
  // In any other text field, "/" types normally.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "/", typingInField: true }),
    null,
  );
  // (Dec 2, shortcut audit) From an EMPTY barcode field — the
  // resting state — "/" jumps to Receipt Disc; with text in
  // it, "/" types.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "/",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    "slash-cycle",
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "/",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    null,
  );
  // Classic only; Ctrl/Alt combos never hijacked; modal owns keys.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "/", classic: false }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "/", ctrlOrMeta: true }),
    null,
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "/", alt: true }), null);
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "/", checkoutOpen: true }),
    null,
  );
});

test("Minus cycles Barcode <-> Cash Paid — entry field cycles even with text (Nov 30, Jan 2 2027)", () => {
  // Empty barcode field -> jump to Cash Paid.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    "minus-cycle",
  );
  // (Jan 2, 2027, owner — bilkul Plus fix jaisa) Barcode field
  // WITH text (221 likha ho) -> "-" STILL cycles to Cash Paid;
  // it never types in the entry field. (Before this, the Nov 30
  // hyphen-typing clause made "-" type into the text instead.)
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    "minus-cycle",
  );
  // From Cash Paid -> back to Barcode.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      typingInField: true,
      cashPaidFieldFocused: true,
    }),
    "minus-cycle",
  );
  // Any other text field (customer search, popup inputs — not
  // counter working fields) -> hyphen types normally (Jan 2,
  // 2027: the entry-field change touches nothing here).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "-", typingInField: true }),
    null,
  );
  // (Dec 2 ~19:37, owner bug report) Counter WORKING fields
  // (QTY after a scan/select, price, grid, rail inputs) ->
  // cycle: the consumer lands on the entry field from there.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "minus-cycle",
  );
  // (Dec 6, owner: "10 likhny sy to plus hota h or agr minus
  // 10 likhu to minus hona chahye") The rail Adjustment field
  // is a SIGNED amount — "-" types the minus character there
  // even though it is a counter working field, so -10 can be
  // entered to lower the bill.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      typingInField: true,
      counterFieldFocused: true,
      adjustmentFieldFocused: true,
    }),
    null,
  );
  // Cards parity: the same guard holds there.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      classic: false,
      cardsParity: true,
      typingInField: true,
      counterFieldFocused: true,
      adjustmentFieldFocused: true,
    }),
    null,
  );
  // The guard is Adjustment-only: other working fields still
  // cycle (covered above), and outside text entry the cycle
  // still fires even if a stale adjustment flag lingers.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      adjustmentFieldFocused: true,
    }),
    "minus-cycle",
  );
  // Working field that IS the barcode field WITH text ->
  // cycles too (Jan 2, 2027, owner: the entry field never
  // types "-"; the working-field route lands on Cash Paid
  // exactly like the direct entry-field route above).
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      typingInField: true,
      counterFieldFocused: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    "minus-cycle",
  );
  // Cards parity: working fields cycle there too.
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "-",
      classic: false,
      cardsParity: true,
      typingInField: true,
      counterFieldFocused: true,
    }),
    "minus-cycle",
  );
  // Outside text entry -> cycle (lands on Barcode first).
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "-" }), "minus-cycle");
  // Classic only; Ctrl/Alt combos never hijacked; modal owns keys.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "-", classic: false }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "-", ctrlOrMeta: true }),
    null,
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "-", alt: true }), null);
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "-", checkoutOpen: true }),
    null,
  );
});

test("F1 cycles the payment mode; Alt+M is its twin — Classic only (Nov 30)", () => {
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F1" }),
    "cycle-payment-mode",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "m", alt: true }),
    "cycle-payment-mode",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "M", alt: true }),
    "cycle-payment-mode",
  );
  // Classic only.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F1", classic: false }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "m", alt: true, classic: false }),
    null,
  );
  // Ctrl/Meta combos never hijacked (Ctrl+F1, Ctrl+Alt+M).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F1", ctrlOrMeta: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F1", alt: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "m",
      alt: true,
      ctrlOrMeta: true,
    }),
    null,
  );
  // The checkout modal owns the keys while open.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F1", checkoutOpen: true }),
    null,
  );
  assert.equal(
    resolveClassicKey({
      ...KEY_BASE,
      key: "m",
      alt: true,
      checkoutOpen: true,
    }),
    null,
  );
  // F-keys work from the entry field too (they never type).
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F1", typingInField: true }),
    "cycle-payment-mode",
  );
});

test("F7 toggles the rate, F8 the rail profit, F12 print — Classic only (Nov 30; F3 item list Dec 2)", () => {
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F7" }), "toggle-rate");
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F8" }), "toggle-profit");
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F12" }), "toggle-print");
  // (Dec 2 ~17:19, owner correction: "F12 sy hota h ye" — print
  // on/off IS F12; F3 is NOT print. Dec 2 ~17:35, owner
  // definition: "jitna b item h wo ajay ga" — F3 brings up ALL
  // items: it opens the Product List popup, the same surface
  // Alt+L opens.)
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F3" }), "open-product-list");
  // F3 inserts no text — it fires from the entry field too.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F3", typingInField: true }),
    "open-product-list",
    "F3 opens the item list from the entry field",
  );
  // The card/list view keeps its click toggles — none of the
  // three keys fire there.
  for (const key of ["F7", "F8", "F12", "F3"]) {
    assert.equal(
      resolveClassicKey({ ...KEY_BASE, key, classic: false }),
      null,
    );
  }
});

test("End opens checkout (pay); F6 toggles cost; F2 focuses entry; Ctrl+D clears (Nov 30 ~20:28)", () => {
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "End" }), "open-checkout");
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "End", typingInField: true }),
    null,
    "End never hijacks typing (caret-to-end stays)",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "End", typingInField: true, barcodeFieldFocused: true }),
    "open-checkout",
    "End pays from the barcode field (scan flow keeps focus there)",
  );
  // (Dec 2, shortcut audit: the owner reported End dead — it
  // only fired from the barcode field.) End now pays from every
  // counter WORKING field (entry row, grid/line inputs, rail
  // inputs); popup inputs / customer search keep caret-to-end.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "End", typingInField: true, counterFieldFocused: true }),
    "open-checkout",
    "End pays from the counter's working fields (name/qty/grid/rail)",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "End", typingInField: true, counterFieldFocused: false }),
    null,
    "End keeps caret-to-end in popup inputs and the customer search",
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F6" }), "toggle-cost");
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F6", classic: false }),
    null,
    "F6 cost is Classic-only (Cards: no-op; End pays there)",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "End", classic: false }),
    "open-checkout",
    "End pays in Cards too (shared pay flow)",
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "Home" }), "delete-row-prompt");
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "Home", typingInField: true }),
    null,
    "Home never hijacks typing (caret-to-start stays)",
  );
  // (Dec 2, shortcut audit) From a counter WORKING field Home
  // opens the prompt — the cashier's focus rests in the entry
  // field, where caret-to-start is useless.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "Home", typingInField: true, counterFieldFocused: true }),
    "delete-row-prompt",
    "Home opens the delete-row prompt from the counter's working fields",
  );
  // (Dec 2 ~17:25, owner: Home popup "kbe open hota ... kbe
  // nai") Home used to open the prompt EVERY time (hasBill gate
  // dropped). SUPERSEDED Dec 3 ~03:32, owner bug: the popup
  // appeared by itself on the just-paid EMPTY bill ("1–0") —
  // Home now needs a bill with rows; an empty bill has nothing
  // to delete.
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "Home", hasBill: false }),
    null,
    "Home does nothing with no bill (nothing to delete)",
  );
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F2" }), "focus-entry");
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "d", ctrlOrMeta: true }),
    "clear-bill",
  );
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "D", ctrlOrMeta: true }),
    "clear-bill",
  );
});

test("no key fires while the checkout modal is open; Alt+F4 is never hijacked", () => {
  // F8 included: while the modal is open F8 completes the sale
  // (the modal's own key) — the rail-profit toggle never fires.
  for (const key of ["F2", "F4", "F6", "F7", "F8", "F10", "F12", "F3", "g", "End", "Home"]) {
    assert.equal(
      resolveClassicKey({ ...KEY_BASE, key, checkoutOpen: true }),
      null,
    );
  }
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F4", alt: true }), null);
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F5" }), null);
  assert.equal(
    resolveClassicKey({ ...KEY_BASE, key: "F4", ctrlOrMeta: true }),
    null,
  );
});

// --- adapter: completed receipt -> QZ payload -------------------------------

test("adapter: cash receipt carries lines, totals, payment + change, no recompute", () => {
  const receipt = shapeRetailReceipt(cashSale(), {
    tenantName: "Cashcarry Demo",
    branchName: "Main",
    cashierName: "Hassan",
    receiptSettings: null,
  });
  const data = retailReceiptToReceiptData(receipt);
  assert.equal(data.tenant_name, "Cashcarry Demo");
  assert.equal(data.branch_name, "Main");
  assert.equal(data.cashier_name, "Hassan");
  assert.equal(data.grand_total_paisa, 179500);
  assert.equal(data.subtotal_paisa, 179500);
  assert.equal(data.change_paisa, 50000);
  assert.equal(data.lines.length, 2);
  assert.equal(data.lines[0].name, "Sugar 1kg");
  assert.equal(data.lines[0].variant, "Pack");
  assert.equal(data.lines[0].line_total_paisa, 14500);
  assert.equal(data.lines[1].line_total_paisa, 165000);
  assert.deepEqual(data.payments, [
    {
      method: "Cash",
      type: "cash",
      amount_paisa: 179500,
      tendered_paisa: 229500,
      change_paisa: 50000,
    },
  ]);
  assert.equal(data.status_label, "Paid");
  // The paid receipt renders with its payment + balance lines
  // (Dec 2 slip design: CASH PAID + BALANCE, plain figures).
  const html = retailReceiptHtml(data, { bill: false });
  assert.match(html, /Sugar 1kg/);
  assert.match(html, /CASH PAID/);
  assert.match(html, /BALANCE/);
  assert.match(html, /1,795/);
  assert.doesNotMatch(html, /BILL — NOT A PAID RECEIPT/);
});

test("adapter: credit receipt carries no payment and a Credit label", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      payment_method: "credit",
      given_paisa: null,
      change_paisa: null,
      credit_outstanding_paisa: 179500,
      customer_name: "Ahmed",
    },
    { tenantName: "Cashcarry Demo", receiptSettings: null },
  );
  const data = retailReceiptToReceiptData(receipt);
  assert.deepEqual(data.payments, []);
  assert.equal(data.change_paisa, 0);
  assert.equal(data.status_label, "Credit");
  assert.equal(data.customer?.name, "Ahmed");
});

test("adapter: split receipt carries one payment row per leg (Dec 3)", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      payment_method: "split",
      given_paisa: 179500,
      change_paisa: 0,
      split_legs: [
        { method: "cash", amountPaisa: 100000, paymentBankId: null },
        { method: "card", amountPaisa: 79500, paymentBankId: "b1" },
      ],
    },
    { tenantName: "Cashcarry Demo", receiptSettings: null },
  );
  const data = retailReceiptToReceiptData(receipt);
  assert.deepEqual(data.payments, [
    { method: "Cash", type: "cash", amount_paisa: 100000, tendered_paisa: 100000, change_paisa: 0 },
    { method: "Card", type: "card", amount_paisa: 79500, tendered_paisa: 79500, change_paisa: 0 },
  ]);
  assert.equal(data.status_label, "Split Paid");
  assert.equal(data.change_paisa, 0);
  // The slip reads the breakdown: SPLIT PAYMENT heading + a row
  // per tender with its exact amount.
  const html = retailReceiptHtml(data, { bill: false });
  assert.match(html, /SPLIT PAYMENT/);
  assert.match(html, /CASH PAID/);
  assert.match(html, /Card PAID/);
  assert.match(html, /1,000/);
  assert.match(html, /795/);
});

test("adapter: split with a Credit leg reads Partial Paid + ON CREDIT", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      payment_method: "split",
      given_paisa: 100000,
      change_paisa: 0,
      credit_outstanding_paisa: 79500,
      customer_name: "Ahmed",
      split_legs: [
        { method: "cash", amountPaisa: 100000, paymentBankId: null },
        { method: "credit", amountPaisa: 79500, paymentBankId: null },
      ],
    },
    { tenantName: "Cashcarry Demo", receiptSettings: null },
  );
  const data = retailReceiptToReceiptData(receipt);
  assert.equal(data.status_label, "Partial Paid");
  assert.deepEqual(
    data.payments.map((p) => [p.method, p.type, p.amount_paisa]),
    [
      ["Cash", "cash", 100000],
      ["Credit", "credit", 79500],
    ],
  );
  const html = retailReceiptHtml(data, { bill: false });
  assert.match(html, /ON CREDIT/);
  assert.match(html, /Outstanding Balance/);
  assert.match(html, /795/);
});

test("adapter: legacy split (no legs) keeps the single Cash row", () => {
  const receipt = shapeRetailReceipt(
    { ...cashSale(), payment_method: "split" },
    { tenantName: "Cashcarry Demo", receiptSettings: null },
  );
  const data = retailReceiptToReceiptData(receipt);
  assert.deepEqual(data.payments, [
    {
      method: "Cash",
      type: "cash",
      amount_paisa: 179500,
      tendered_paisa: 229500,
      change_paisa: 50000,
    },
  ]);
  assert.equal(data.status_label, "Split Paid");
});

test("adapter: discount + tax ride through untouched", () => {
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      discount_paisa: 5000,
      total_paisa: 174500,
      tax_paisa: 2000,
      tax_rate_percent: 18,
      tax_inclusive: false,
    },
    { tenantName: "Cashcarry Demo", receiptSettings: null },
  );
  const data = retailReceiptToReceiptData(receipt);
  assert.equal(data.discount?.amount_paisa, 5000);
  assert.equal(data.tax_total_paisa, 2000);
  assert.equal(data.grand_total_paisa, 174500);
  assert.equal(data.tax_breakdown.length, 1);
  assert.equal(data.tax_breakdown[0].tax_paisa, 2000);
});

// --- live-bill builder: F4 current bill ------------------------------------

test("bill builder: unpaid bill has no payments, no reference, renders the BILL banner", () => {
  const data = retailBillToReceiptData({
    shopName: "Cashcarry Demo",
    branchName: "Main",
    cashierName: "Hassan",
    customerName: null,
    lines: [
      {
        name: "Sugar 1kg",
        unitName: "Pack",
        qty: 1,
        unitPricePaisa: 14500,
        lineTotalPaisa: 14500,
      },
      {
        name: "Rice 5kg",
        unitName: "Pack",
        qty: 1,
        unitPricePaisa: 165000,
        lineTotalPaisa: 165000,
      },
    ],
    subtotalPaisa: 179500,
    discountPaisa: 0,
    taxPaisa: 0,
    taxRatePercent: 0,
    totalPaisa: 179500,
    createdAt: "2026-11-14T10:00:00.000Z",
  });
  assert.deepEqual(data.payments, []);
  assert.equal(data.change_paisa, 0);
  assert.equal(data.order_label, undefined);
  assert.equal(data.grand_total_paisa, 179500);
  const html = retailReceiptHtml(data, { bill: true });
  assert.match(html, /BILL — NOT A PAID RECEIPT/);
  assert.match(html, /Sugar 1kg/);
  assert.match(html, /1,795/);
  assert.doesNotMatch(html, /CASH PAID/);
});

// --- iframe fallback helper -------------------------------------------------

test("iframe fallback helper is a no-op without a DOM (never throws)", () => {
  assert.doesNotThrow(() => printReceiptHtmlViaBrowser("<html></html>"));
});

// --- Candela C5: adjustment / type / copies / salesperson / return -----

test("C5: receipt data carries adjustment, salesperson, notes, type and copies", () => {
  const receipt = shapeRetailReceipt(
    cashSale(),
    {},
  );
  const data = retailReceiptToReceiptData({
    ...receipt,
    adjustmentPaisa: -5000,
    adjustmentNote: "Damaged pack",
    additionalNote: "Deliver after 6pm",
    receiptType: "duplicate",
    copies: 3,
    salespersonName: "Ahmed",
    note: "Gift wrap",
  });
  assert.deepEqual(data.adjustment, { amount_paisa: -5000, note: "Damaged pack" });
  assert.equal(data.receipt_type, "duplicate");
  assert.equal(data.copies, 3);
  assert.equal(data.salesperson_name, "Ahmed");
  assert.equal(data.note, "Gift wrap");
  assert.equal(data.additional_note, "Deliver after 6pm");
  const html = retailReceiptHtml(data, { bill: false });
  assert.match(html, /Adjustment/);
  assert.match(html, /DUPLICATE/);
  assert.match(html, /Ahmed/);
  assert.match(html, /Deliver after 6pm/);
});

test("C5: in-progress bill data carries the typed adjustment + salesperson + notes", () => {
  const data = retailBillToReceiptData({
    shopName: "Test Store",
    branchName: null,
    cashierName: "Hassan",
    customerName: null,
    lines: [
      { name: "Sugar 1kg", unitName: "Pack", qty: 1, unitPricePaisa: 14500, lineTotalPaisa: 14500 },
    ],
    subtotalPaisa: 14500,
    discountPaisa: 0,
    taxPaisa: 0,
    taxRatePercent: 0,
    totalPaisa: 14000,
    createdAt: "2026-11-22T00:00:00.000Z",
    adjustmentPaisa: -500,
    adjustmentNote: "Round off",
    salespersonName: "Ahmed",
    note: "Call first",
    additionalNote: "Gate 2",
  });
  assert.deepEqual(data.adjustment, { amount_paisa: -500, note: "Round off" });
  assert.equal(data.salesperson_name, "Ahmed");
  assert.equal(data.note, "Call first");
  assert.equal(data.additional_note, "Gate 2");
  const html = retailReceiptHtml(data, { bill: true });
  assert.match(html, /Adjustment/);
  assert.match(html, /Round off/);
});

// --- Cards key parity (Dec 1, design train) --------------------------------
// Owner order: "card waly mn b same shortcut keys sath kam ho jo
// ham ny classsic m set ki" — with cardsParity the SAME map
// resolves in Cards with the SAME meanings; without it the old
// inert Cards behaviour stands (pinned by the classic:false cases
// above).

const CARDS_BASE = { ...KEY_BASE, classic: false, cardsParity: true };

test("parity: every Classic key resolves identically in Cards", () => {
  const keys: [string, string][] = [
    ["F1", "cycle-payment-mode"],
    ["F4", "focus-customer"],
    ["F6", "toggle-cost"],
    ["F7", "toggle-rate"],
    ["F8", "toggle-profit"],
    ["F10", "print-last"],
    ["F12", "toggle-print"],
    ["End", "open-checkout"],
    ["Home", "delete-row-prompt"],
    ["+", "plus-focus"],
    ["PageUp", "delete-last-line"],
    ["/", "slash-cycle"],
    ["-", "minus-cycle"],
  ];
  for (const [key, action] of keys) {
    assert.equal(
      resolveClassicKey({ ...CARDS_BASE, key }),
      action,
      `Cards ${key} should resolve ${action}`,
    );
    assert.equal(
      resolveClassicKey({ ...KEY_BASE, key }),
      action,
      `Classic ${key} should still resolve ${action}`,
    );
  }
  // (Dec 2 ~17:35, owner definition) F3 = item search/list in
  // BOTH views — it opens the Product List popup, the same
  // surface Alt+L opens. F12 stays the print toggle.
  assert.equal(resolveClassicKey({ ...CARDS_BASE, key: "F3" }), "open-product-list");
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F3" }), "open-product-list");
});

test("parity: Alt combos resolve identically in Cards", () => {
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "t", alt: true }),
    "open-retrieve",
  );
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "p", alt: true }),
    "print-last",
  );
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "m", alt: true }),
    "cycle-payment-mode",
  );
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "l", alt: true }),
    "open-product-list",
  );
});

test("parity: F4 in Cards is the customer cycle, not checkout (End pays)", () => {
  assert.equal(resolveClassicKey({ ...CARDS_BASE, key: "F4" }), "focus-customer");
  assert.equal(resolveClassicKey({ ...CARDS_BASE, key: "End" }), "open-checkout");
});

test("parity: typing guards still hold in Cards", () => {
  // G never hijacks typing.
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "g", typingInField: true }),
    null,
  );
  // (Jan 2, 2027, owner) "-" in the Cards search box WITH text
  // cycles too (Search -> Discount) — it never types there,
  // exactly like Classic's entry field. (Before this, the
  // Nov 30 hyphen clause made "-" type into the text.)
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "-",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    "minus-cycle",
  );
  // (Jan 2, 2027, owner) But "+" in the Cards search box WITH
  // text toggles (focuses the search bar / quantity flow) —
  // it never types there, exactly like Classic's entry field.
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "+",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: false,
    }),
    "plus-focus",
  );
  // End never hijacks typing outside the barcode field.
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "End", typingInField: true }),
    null,
  );
  // (Dec 2, shortcut audit) End pays from the counter's working
  // fields in Cards too; the barcode-field rules (G / / empty
  // only, + always) hold identically.
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "End",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "open-checkout",
  );
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "+",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    "plus-focus",
  );
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "PageUp",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "delete-last-line",
  );
  // Plain G never holds in Cards either (owner Dec 8 ~22:09) —
  // Alt+G is the only Hold shortcut; the empty-search rule for
  // / still holds in Cards.
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "g",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    null,
  );
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "/",
      typingInField: true,
      barcodeFieldFocused: true,
      barcodeEmpty: true,
    }),
    "slash-cycle",
  );
  // Home opens the delete-row prompt from a Cards working field
  // (line-card qty input) exactly like Classic's grid.
  assert.equal(
    resolveClassicKey({
      ...CARDS_BASE,
      key: "Home",
      typingInField: true,
      counterFieldFocused: true,
    }),
    "delete-row-prompt",
  );
  // (Dec 3, owner bug) Home on an EMPTY bill does nothing in
  // Cards either — the "1–0" popup must never appear.
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "Home", hasBill: false }),
    null,
    "Cards Home does nothing with no bill",
  );
  // The checkout modal still owns the keys.
  assert.equal(
    resolveClassicKey({ ...CARDS_BASE, key: "F4", checkoutOpen: true }),
    null,
  );
});

test("parity: without the flag, Cards keys stay inert (old behaviour)", () => {
  const off = { ...KEY_BASE, classic: false };
  assert.equal(resolveClassicKey({ ...off, key: "F4" }), "open-checkout");
  assert.equal(resolveClassicKey({ ...off, key: "F1" }), null);
  assert.equal(resolveClassicKey({ ...off, key: "g" }), null);
  assert.equal(resolveClassicKey({ ...off, key: "l", alt: true }), null);
});

test("adapter (188): the line's SP Code prints after the item name on the QZ slip", () => {
  const sale = cashSale();
  sale.items = [
    {
      product_name: "Sugar 1kg",
      unit_name: "Pack",
      qty: 1,
      unit_price_paisa: 14500,
      line_total_paisa: 14500,
      salesperson_code: "SP1",
      salesperson_name: "Bilal",
    },
    {
      product_name: "Coca-Cola 1.5L",
      unit_name: null,
      qty: 1,
      unit_price_paisa: 16000,
      line_total_paisa: 16000,
    },
  ];
  const receipt = shapeRetailReceipt(sale, {
    tenantName: "Cashcarry Demo",
    receiptSettings: null,
  });
  const data = retailReceiptToReceiptData(receipt);
  assert.equal(data.lines[0].name, "Sugar 1kg [SP1]");
  // A line without its own salesperson prints exactly as before.
  assert.equal(data.lines[1].name, "Coca-Cola 1.5L");
  const html = retailReceiptHtml(data, { bill: false });
  assert.match(html, /Sugar 1kg \[SP1\]/);
  assert.doesNotMatch(html, /Coca-Cola 1\.5L \[/);
});

test("adapter (194): per-line discount rides to the QZ payload; no scheme name on the slip", () => {
  // The owner's TAPAL JAR case through the full chain: raw
  // sale -> shaped receipt -> QZ payload -> slip HTML.
  const receipt = shapeRetailReceipt(
    {
      ...cashSale(),
      subtotal_paisa: 45000,
      discount_paisa: 1000,
      total_paisa: 44000,
      given_paisa: 44000,
      change_paisa: 0,
      schemes_applied: [
        {
          scheme_id: "dd1",
          scheme_name: "Default discount — TAPAL JAR 200G",
          discount_paisa: 1000,
        },
      ],
      items: [
        {
          product_name: "TAPAL JAR 200G",
          unit_name: null,
          qty: 1,
          unit_price_paisa: 45000,
          line_total_paisa: 45000,
          discount_paisa: 0,
          scheme_discount_paisa: 1000,
        },
      ],
    },
    { tenantName: "Cashcarry Demo", receiptSettings: null },
  );
  const data = retailReceiptToReceiptData(receipt);
  assert.equal(data.lines[0].line_discount_paisa, 1000);
  assert.equal(data.lines[0].line_total_paisa, 44000);
  // (Owner Dec 3 ~21:51) The slip never names the scheme.
  assert.equal(data.discount?.name ?? null, null);
  const html = retailReceiptHtml(data, { bill: false });
  assert.match(html, /DISC\./);
  assert.match(html, /ITEM LEVEL DISCOUNT/);
  assert.match(html, /YOU HAVE SAVED Rs\. 10/);
  assert.doesNotMatch(html, /Default discount/);
});

test("adapter (194): in-progress bill lines carry their discount", () => {
  const data = retailBillToReceiptData({
    shopName: "Cashcarry Demo",
    branchName: null,
    cashierName: "Hassan",
    customerName: null,
    lines: [
      {
        name: "TAPAL JAR 200G",
        unitName: null,
        qty: 1,
        unitPricePaisa: 45000,
        discountPaisa: 1000,
        lineTotalPaisa: 44000,
      },
    ],
    subtotalPaisa: 45000,
    discountPaisa: 1000,
    taxPaisa: 0,
    taxRatePercent: 0,
    totalPaisa: 44000,
    createdAt: "2026-12-03T10:00:00.000Z",
  });
  assert.equal(data.lines[0].line_discount_paisa, 1000);
  assert.equal(data.lines[0].line_total_paisa, 44000);
  const html = retailReceiptHtml(data, { bill: true });
  assert.match(html, /DISC\./);
  assert.match(html, /ITEM LEVEL DISCOUNT/);
  assert.match(html, /YOU HAVE SAVED Rs\. 10/);
});

// (Dec 10, 2026 full-sweep fix) Popup guard: no direct shortcut
// fires behind an open popup; only a toggle key closing its own
// sole popup passes.
test("popup guard: direct shortcuts stand down behind any popup", () => {
  const direct = [
    "open-checkout", // End
    "hold-bill", // Alt+G
    "clear-bill", // Ctrl+D
    "cycle-payment-mode", // F1 / Alt+M
    "toggle-rate", // F7
    "toggle-print", // F12
    "print-last", // Alt+P / F10
    "focus-customer", // F4
    "focus-entry", // F2
    "toggle-cost", // F6
    "toggle-profit", // F8
    "delete-row-prompt", // Home
    "delete-last-line", // PageUp
    "plus-focus",
    "slash-cycle",
    "minus-cycle",
    "select-prev-line",
    "select-next-line",
  ] as const;
  for (const label of [
    "Product list",
    "Recent bills",
    "Stock is short — add anyway?",
    "Stock is short",
    "Checkout",
    "Enter price",
    "Shift Close",
    "Head Office",
    "Add customer",
  ]) {
    for (const action of direct) {
      assert.equal(
        counterPopupBlocksKeyAction(action, [label]),
        true,
        `${action} must stand down behind ${label}`,
      );
    }
  }
  // No popup: nothing is blocked.
  for (const action of direct) {
    assert.equal(counterPopupBlocksKeyAction(action, []), false, action);
  }
});

test("popup guard: toggle keys still close their own sole popup", () => {
  assert.equal(counterPopupBlocksKeyAction("open-product-list", ["Product list"]), false);
  assert.equal(counterPopupBlocksKeyAction("open-retrieve", ["Held bills"]), false);
  assert.equal(counterPopupBlocksKeyAction("open-retrieve", ["Retrieve held bill"]), false);
  assert.equal(counterPopupBlocksKeyAction("open-return", ["Sales return"]), false);
  // Stacked popups: the toggle stands down too.
  assert.equal(
    counterPopupBlocksKeyAction("open-product-list", ["Product list", "Enter price"]),
    true,
  );
  // A toggle key behind a DIFFERENT popup stands down.
  assert.equal(counterPopupBlocksKeyAction("open-product-list", ["Recent bills"]), true);
  assert.equal(counterPopupBlocksKeyAction("open-retrieve", ["Product list"]), true);
  assert.equal(counterPopupBlocksKeyAction("open-return", ["Recent bills"]), true);
});

test("F9 guard: modifiers ignored, never behind a popup, Recent alone toggles", () => {
  const plain = { altKey: false, ctrlKey: false, metaKey: false };
  assert.equal(recentBillsF9Blocked({ ...plain, openPopupLabels: [] }), false);
  assert.equal(
    recentBillsF9Blocked({ ...plain, openPopupLabels: ["Recent bills"] }),
    false,
  );
  for (const label of [
    "Checkout",
    "Enter price",
    "Shift Close",
    "My Today",
    "Head Office",
    "Add Expense",
    "Add Receiving",
    "Stock is short — add anyway?",
    "Product list",
    "Add customer",
    "Searching and printing",
  ]) {
    assert.equal(
      recentBillsF9Blocked({ ...plain, openPopupLabels: [label] }),
      true,
      `F9 must not open Recent Bills behind ${label}`,
    );
  }
  // Recent Bills with something stacked over it: no toggle.
  assert.equal(
    recentBillsF9Blocked({ ...plain, openPopupLabels: ["Recent bills", "Void bill"] }),
    true,
  );
  // Alt/Ctrl/Meta+F9 is never hijacked.
  for (const mod of ["altKey", "ctrlKey", "metaKey"] as const) {
    assert.equal(
      recentBillsF9Blocked({ ...plain, [mod]: true, openPopupLabels: [] }),
      true,
      mod,
    );
  }
});

test("openCounterPopupLabels reads modal dialog labels in DOM order", () => {
  const els = [
    { getAttribute: (n: string) => (n === "aria-label" ? "Product list" : null) },
    { getAttribute: () => null },
  ];
  const doc = {
    querySelectorAll: (sel: string) => {
      assert.match(sel, /aria-modal="true"/);
      assert.match(sel, /Till locked/);
      return els;
    },
  };
  assert.deepEqual(
    openCounterPopupLabels(doc as never),
    ["Product list", ""],
  );
});

test("bottom Search F2 button removed, F2 shortcut + top search stay (owner Dec 16)", async () => {
  const { readFileSync } = await import("node:fs");
  const classic = readFileSync(new URL("../app/retail/counter/ClassicCounterView.tsx", import.meta.url), "utf8");
  assert.ok(!classic.includes('title="Focus the Product (SKU) entry (F2)"'));
  assert.equal(resolveClassicKey({ ...KEY_BASE, key: "F2" }), "focus-entry");
});

test("Search jagah Payment button till supplier payment permission (owner Dec 16)", async () => {
  const { readFileSync } = await import("node:fs");
  const classic = readFileSync(new URL("../app/retail/counter/ClassicCounterView.tsx", import.meta.url), "utf8");
  const counter = readFileSync(new URL("../app/retail/counter/CounterApp.tsx", import.meta.url), "utf8");
  const popup = readFileSync(new URL("../app/retail/counter/TillMoneyPopup.tsx", import.meta.url), "utf8");
  assert.ok(classic.includes("onOpenTillPayment"));
  assert.ok(counter.includes('canDo("supplier_payment")'));
  assert.ok(popup.includes("/payments`"));
  assert.ok(popup.includes("Pay Supplier"));
});

test("till expense popup Add Category nahi, counter select-only (owner Dec 16)", async () => {
  const { readFileSync } = await import("node:fs");
  const till = readFileSync(new URL("../app/retail/counter/TillMoneyPopup.tsx", import.meta.url), "utf8");
  const expenses = readFileSync(new URL("../app/retail/expenses/ExpensesApp.tsx", import.meta.url), "utf8");
  assert.ok(till.includes("canCreateCategory={false}"));
  assert.ok(expenses.includes("canCreateCategory={data?.can_create_head === true}"));
});
