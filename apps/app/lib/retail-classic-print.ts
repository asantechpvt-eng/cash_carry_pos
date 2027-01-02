// Retail Classic direct print + F4 (Nov 2026) — the pure half.
//
// Cash = direct print: after a Classic sale completes with Print
// ticked, the receipt goes out SILENTLY on the existing direct-print
// path (QZ Tray — lib/qz-client.ts `sendBillQz`; no AsanPrint client
// exists in this repo, see the fix notes) and only falls back to the
// browser print dialog when the silent send is unavailable. A sale
// never fails or blocks on print. (Current key map: F4 = customer
// cycle, End = Pay, F10/Alt+P = Print, F12 = print on/off — see
// resolveClassicKey below; the old F4 = Print / F6 = Pay map is
// superseded.)
//
// Everything decided here is pure and unit-tested; the impure half
// (the QZ send itself) lives in lib/qz-client.ts and the one DOM
// helper at the bottom of this file. Nothing here computes money:
// every figure is passed through untouched from the shaped receipt
// or the live bill.

// Relative imports, deliberately: this module is unit-tested with
// plain `node --test`, which cannot resolve the "@/..." alias (the
// qz-print / salary-slip dependency-free pattern).
import type { ReceiptData } from "./client.ts";
import type { RetailReceipt } from "./retail-receipt.ts";
import { DEFAULT_THANK_YOU_NOTE } from "./retail-receipt-settings.ts";
import { saleMethodDisplayLabel } from "./retail-split.ts";

export type ClassicPrintRoute = "direct" | "browser" | "none";

/** Where a ticked-Print receipt goes. Unticked = no print attempt
 *  at all. Ticked + a configured printer + a reachable direct path
 *  = silent direct print; ticked but no printer or no direct path =
 *  the browser print dialog (fallback only). */
export function classicPrintRoute(input: {
  printTicked: boolean;
  printerConfigured: boolean;
  directAvailable: boolean;
}): ClassicPrintRoute {
  if (!input.printTicked) return "none";
  if (input.printerConfigured && input.directAvailable) return "direct";
  return "browser";
}

export type ClassicKeyAction =
  | "open-checkout"
  | "print-last"
  | "focus-entry"
  | "clear-bill"
  | "toggle-rate"
  | "toggle-profit"
  | "toggle-cost"
  | "delete-row-prompt"
  | "toggle-print"
  | "focus-customer"
  | "hold-bill"
  | "open-retrieve"
  | "plus-focus"
  | "delete-last-line"
  | "slash-cycle"
  | "minus-cycle"
  | "cycle-payment-mode"
  | "open-product-list"
  | "open-return"
  | "select-prev-line"
  | "select-next-line";

/** (Dec 10, 2026 full-sweep fix) Popup guard for counter shortcuts.
 *  Every counter popup renders as a modal dialog (role="dialog"
 *  aria-modal="true") — Product List, Recent Bills, checkout, Enter
 *  price, Shift Close / My Today, Till Money (Expense / Receiving /
 *  Head Office), the negative-stock Yes/No + sale-time confirm,
 *  Add customer, Bill Search, Delete row, Retrieve / Held bills,
 *  Sales return, void, batch/credit details, session, grid columns.
 *  The Payment short / Payment too much and Discount blocked
 *  popups are modal alertdialogs, so they are matched too — End
 *  must not re-pay behind the short/over popup it just opened.
 *  The idle-lock overlay is the one dialog without aria-modal, so it
 *  is named explicitly. While any of these is open, NO direct
 *  counter shortcut may fire behind it (End must not pay, Alt+G must
 *  not hold, Ctrl+D must not clear, F1/F7/F12/Alt+P must stand
 *  down) — the popup's own keys (arrows, Esc, Enter on its buttons)
 *  are separate listeners and keep working. The only exceptions are
 *  the toggle keys closing their OWN popup when it is the sole open
 *  dialog: F3/Alt+L closes the Product List, Alt+T closes Retrieve /
 *  Held bills, Alt+R closes the Classic Sales return panel. */
export const COUNTER_POPUP_DIALOG_SELECTOR =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], [role="dialog"][aria-label="Till locked"]';

/** Labels of the counter popups open right now, in DOM order. */
export function openCounterPopupLabels(
  doc: Pick<Document, "querySelectorAll"> = document,
): string[] {
  return Array.from(doc.querySelectorAll(COUNTER_POPUP_DIALOG_SELECTOR)).map(
    (el) => el.getAttribute("aria-label") ?? "",
  );
}

const TOGGLE_CLOSE_LABELS: Partial<Record<ClassicKeyAction, string[]>> = {
  "open-product-list": ["Product list"],
  "open-retrieve": ["Held bills", "Retrieve held bill"],
  "open-return": ["Sales return"],
};

/** True when a resolved counter key must stand down because a popup
 *  owns the screen (see COUNTER_POPUP_DIALOG_SELECTOR above). */
export function counterPopupBlocksKeyAction(
  action: ClassicKeyAction,
  openPopupLabels: readonly string[],
): boolean {
  if (openPopupLabels.length === 0) return false;
  const toggleLabels = TOGGLE_CLOSE_LABELS[action];
  if (
    toggleLabels &&
    openPopupLabels.length === 1 &&
    toggleLabels.includes(openPopupLabels[0])
  ) {
    return false;
  }
  return true;
}

/** (Dec 10, 2026 full-sweep fix) F9 Recent Bills guard, shared by
 *  the Classic and Cards listeners (F9 bypasses resolveClassicKey):
 *  Alt/Ctrl/Meta+F9 is never hijacked, and F9 never toggles Recent
 *  Bills behind another popup (checkout / Enter price / Shift Close /
 *  Till Money / negative-stock / Product List / …). Recent Bills
 *  itself, alone on screen, still toggles closed on F9. */
export function recentBillsF9Blocked(input: {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  openPopupLabels: readonly string[];
}): boolean {
  if (input.altKey || input.ctrlKey || input.metaKey) return true;
  if (input.openPopupLabels.length === 0) return false;
  return !(
    input.openPopupLabels.length === 1 &&
    input.openPopupLabels[0] === "Recent bills"
  );
}

/** (Dec 22, 2026, owner) End pressed while typing in the Cash
 *  Paid field completes the sale (pay + print) through the same
 *  pay path as the Pay button — the cashier types the amount
 *  received and presses End without leaving the field. This is
 *  the field-local decision, shared by the Classic rail field
 *  and the Cards rail field: only a plain End pays. A modified
 *  End (Alt/Ctrl/Meta) is never hijacked, and an auto-repeat
 *  End (key held down) never pays twice — the first press pays,
 *  repeats are ignored. Every other field keeps its own End
 *  behaviour; this helper is wired to the Cash Paid field only.
 *  The pay path itself keeps the short/over validation (Payment
 *  short blocks, extra cash over Rs 4,999 blocks) and the
 *  in-flight duplicate guard. */
export function shouldPayOnCashPaidEnd(input: {
  key: string;
  repeat?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}): boolean {
  return (
    input.key === "End" &&
    input.repeat !== true &&
    input.altKey !== true &&
    input.ctrlKey !== true &&
    input.metaKey !== true
  );
}

/** The Classic counter's function-key map, in one testable place.
 *  (Dec 1, design train, owner order) The SAME map now resolves in
 *  the Cards view too (`cardsParity`): every key keeps its Classic
 *  meaning in both views — F4 is the customer cycle in Cards as
 *  well (the old Cards F4 = open checkout is superseded; End pays
 *  in both views, as before). CounterApp runs the Cards
 *  equivalents of the Classic surfaces (customer cycle, Retrieve
 *  popup, delete-row popup, focus cycles, Product List, cost /
 *  profit readouts). The per-key notes below say "Classic only"
 *  where they record the day a key was added to Classic; read
 *  them as "key-map only" — with parity the gate is the same.
 *  F2 focuses the entry field; F6 opens checkout (both views);
 *  Ctrl+D clears the bill. (Nov 30, owner orders) F7 toggles the
 *  Retail/Wholesale rate, F8 toggles the rail's bill-profit
 *  readout, and F12 toggles print on/off (Dec 2 ~17:19, owner
 *  correction: "F12 sy hota h ye" — F12 IS the print key; F3
 *  is NOT print — Dec 2 ~17:35 the owner defined F3 as the
 *  item search/list: it opens the Product List popup, the
 *  same surface as Alt+L; the handler preventDefaults F12 so
 *  the toggle fires instead of DevTools) — all Classic-only, all free keys on the retail counter
 *  (F8 completes the sale only while the checkout modal is open,
 *  and the modal owns the keys then: this returns null for
 *  everything while checkoutOpen, so the two F8s never collide).
 *  (Nov 30, owner orders) F4 is now the customer cycle in Classic
 *  (1st press opens the Candela-style centred customer pop-up
 *  list, 2nd press — list open — opens Add customer; the cycle
 *  itself lives in ClassicCounterView, this only resolves the
 *  key), and
 *  the old F4 print (current bill, else last receipt) moved to
 *  F10 — the nearest free key that browsers deliver to the page
 *  (F5 reload / F11 fullscreen / F1 help are browser-handled).
 *  (Superseded Dec 1: with Cards key parity F4 is the customer
 *  cycle in Cards too — see the parity note at the top.)
 *  (Nov 30, owner order) G holds the bill in Classic — but only
 *  when focus is NOT in a text field (typingInField), so typing
 *  "g" in the barcode / search / comments fields types normally.
 *  (Dec 2, shortcut audit: the cashier's focus rests in the
 *  barcode field, so G / + / / could never fire from the
 *  resting state and End / Home / Page Up only fired outside
 *  text fields — the owner's "kai shortcut key kam ni kr rhi"
 *  report. The typing keys (G, +, /) now also fire from an
 *  EMPTY barcode field — the resting state after an add — the
 *  same precedent "-" always had; with text in the field they
 *  still type. The navigation keys (End, Home, Page Up) now
 *  fire from every counter WORKING field (counterFieldFocused:
 *  entry row, grid/line inputs, rail inputs) — caret-to-end/
 *  start in a one-line working field is useless there — while
 *  popup inputs and the customer search keep caret behaviour.)
 *  While the checkout modal is open the modal owns the keys (F8
 *  completes, ESC cancels) and this returns null for everything.
 *  Alt/Ctrl/Meta + an F-key is never hijacked (Alt+F4 still
 *  closes the window). (Nov 30, owner orders) Alt+T opens
 *  Retrieve — the held-bills popup, the same open path as the
 *  Retrieve function-bar button — and Alt+P is Print Last (the
 *  exact F10 action; F10 stays wired as its twin). (Dec 8
 *  ~21:33, owner: "hold ki shortcut key alt g thi wo ku ni
 *  lgai") Alt+G is Hold; plain G held as its twin until the
 *  owner removed it the same night (~22:09: "plain G sy hold
 *  ni hona chahye") — Alt+G only now, plain G types normally.
 *  Alt+G inserts no text, so it also fires from the search /
 *  qty / price fields. Alt+T/Alt+P
 *  insert no text, so they work from the entry field too; every
 *  other Alt combo still returns null, and Ctrl/Meta+Alt combos
 *  are never hijacked either. Classic only. (Dec 1, Candela
 *  completion T3) Alt+L opens the Product List popup — a NEW
 *  key, nothing existing moves; Classic only, the Cards view
 *  opens the same popup from its toolbar button. (Nov 30, owner
 *  order) The + key (main-keyboard +/= key and numpad + — both
 *  report key "+" or "=") increases the selected bill line's
 *  quantity by 1 — but NEVER while typing in a text field
 *  (barcode / name / customer search / comments type "+" and
 *  "=" normally), except the entry QTY field itself, where +
 *  still means "one more" (qtyFieldFocused). No minus shortcut
 *  exists or is added (the owner asked for increase only).
 *  (Dec 3 ~18:22, owner correction — supersedes the Nov 30
 *  increase rule AND the Dec 3 ~01:24 entry-QTY landing) Plus
 *  NEVER increments any quantity. It is a focus toggle only:
 *  search bar <-> entry QTY (from the entry QTY field it goes
 *  back to the search bar; from anywhere else it lands on the
 *  entry QTY). Quantity is typed manually in the entry QTY
 *  field (or the grid QTY cell). Cards has no entry QTY field,
 *  so Plus there focuses the search bar. Typing safety stands:
 *  "+" / "=" still type in text fields that are not counter
 *  working fields. (Jan 2, 2027, owner — supersedes the Dec 3
 *  entry-field typing clause) In the entry (barcode / name)
 *  field Plus toggles EVEN WITH text in it: the cashier types
 *  a code or a name, presses +, and lands on the quantity —
 *  "+" never types in the entry field.
 *  (Nov 30, owner order) Page Up deletes the LAST line of the
 *  bill — Classic only, never while typing in a field (Page Up
 *  in an input keeps its caret behaviour), and ClassicCounterView
 *  ignores it while any popup/panel owns the screen so a line is
 *  never deleted behind a popup. (Nov 30, owner order) Slash
 *  (/) cycles focus between the rail's Receipt Disc and Cash
 *  Paid fields: Disc -> Cash Paid -> Disc; from anywhere else
 *  it lands on Receipt Disc first. "/" is a typing character,
 *  so in every OTHER text field (barcode / name / customer /
 *  comments) it types normally — the cycle applies only when
 *  focus is in one of those two rail fields or outside text
 *  entry (grid/body/buttons). (Nov 30, owner order) Minus (−)
 *  cycles focus between Barcode and Cash Paid: empty Barcode ->
 *  Cash Paid -> Barcode; from anywhere else it lands on Barcode
 *  first. CRITICAL: real codes contain hyphens (SUGAR-1KG), so
 *  "-" types normally whenever the barcode field has text (and
 *  in every other text field) — the jump fires only from an
 *  EMPTY barcode field, from Cash Paid, or from outside text
 *  entry. (Nov 30, owner order) F1 cycles the payment mode to
 *  the next offered tender (the chips' own list, skipping ones
 *  not usable right now — Udhaar needs a customer), wrapping
 *  around, through the same changeCheckoutMethod a chip click
 *  uses. F1 is the browser help key: the handler preventDefaults
 *  it, and Alt+M is wired to the same cycle as the reliably-
 *  delivered twin. */
export function resolveClassicKey(input: {
  key: string;
  ctrlOrMeta: boolean;
  alt: boolean;
  classic: boolean;
  /** (Dec 1, design train, owner order "card waly mn b same
   *  shortcut keys sath kam ho jo ham ny classsic m set ki"):
   *  Cards-view key parity — when true, the SAME key map resolves
   *  in the Cards view with the SAME meanings (F4 = the customer
   *  cycle, End = Pay, Alt+L = Product List, …). Keys keep their
   *  Classic meaning; nothing is reassigned. The dispatch side
   *  (CounterApp) runs the Cards equivalents of the Classic
   *  surfaces. Without this flag (and without `classic`) the old
   *  Cards/List behaviour stands: F4 opens checkout, the rest of
   *  the map is inert. */
  cardsParity?: boolean;
  checkoutOpen: boolean;
  hasBill: boolean;
  hasLastReceipt: boolean;
  hasRecentSale: boolean;
  /** Focus is in a text input / textarea / select / editable
   *  element — letter keys must type normally then. */
  typingInField?: boolean;
  /** Focus is in a quantity field (the Classic entry QTY or a
   *  line qty box) — "+" toggles focus there instead of typing
   *  (Dec 3 ~18:22: Plus never increments; from the entry QTY
   *  it returns to the search bar, from a line qty box it lands
   *  on the entry QTY / Cards search). */
  qtyFieldFocused?: boolean;
  /** Focus is in a Receipt Disc field (% or Rs) — Slash cycles
   *  from there to Cash Paid (Nov 30). */
  discFieldFocused?: boolean;
  /** Focus is in the Cash Paid field — Slash cycles back to
   *  Receipt Disc (Nov 30). */
  cashPaidFieldFocused?: boolean;
  /** (Dec 6, owner: "10 likhny sy to plus hota h or agr minus
   *  10 likhu to minus hona chahye") Focus is in the rail's
   *  Adjustment field — a SIGNED rupees tweak ("-50" lowers the
   *  bill, "25" raises it; parseReceiptAdjustmentPaisa already
   *  parses the sign). The Adjustment field is a counter
   *  working field, so without this guard the Minus shortcut
   *  hijacked "-" there and -10 could never be typed. With it,
   *  "-" types the minus character in the Adjustment field
   *  only; everywhere else the minus cycle is unchanged. */
  adjustmentFieldFocused?: boolean;
  /** Focus is in the Barcode entry field (Nov 30, minus cycle). */
  barcodeFieldFocused?: boolean;
  /** The Barcode field is empty — only then may "/" jump
   *  instead of typing into the field (Nov 30). ("-" read this
   *  too until Jan 2, 2027, when the owner ordered the entry
   *  field to cycle to Cash Paid even with text in it.) */
  barcodeEmpty?: boolean;
  /** (Dec 2, shortcut audit) Focus is in one of the counter's
   *  WORKING fields — the entry row (barcode / name / qty /
   *  amount / price), a grid or line-card input (qty / price /
   *  discount / unit / salesperson), or a rail input (receipt
   *  disc / cash paid / adjustment / coupon / loyalty). The
   *  cashier's resting focus is the entry field, so the
   *  navigation keys (End / Home / Page Up) must fire from
   *  these fields too — caret-to-end/start in a one-line
   *  working field is useless there. Popup inputs (delete-row
   *  serial, void reason/PIN, the customer form/search) are
   *  NOT counter fields: End/Home/Page Up keep their caret
   *  behaviour in them. */
  counterFieldFocused?: boolean;
  /** (Dec 6, arrow-key selection) Focus is in a <select> (the
   *  grid/cards Unit + Salesperson pickers, the Branch picker):
   *  ArrowUp/ArrowDown keep their native option-change meaning
   *  there and never move the bill selection. */
  selectFieldFocused?: boolean;
}): ClassicKeyAction | null {
  if (input.checkoutOpen) return null;
  // (Dec 1, design train) The key map is active in Classic AND —
  // with cardsParity — in the Cards view with identical meanings.
  // Every gate below reads `parity`, never the raw view flag, so
  // the two views can never drift apart on what a key means.
  const parity = input.classic || input.cardsParity === true;
  if (input.ctrlOrMeta) {
    if (!input.alt && (input.key === "d" || input.key === "D")) {
      return "clear-bill";
    }
    return null;
  }
  if (input.alt) {
    // Alt+G (Dec 8 ~21:33, owner: "hold ki shortcut key alt g
    // thi wo ku ni lgai"): Hold. Plain G held too until the
    // owner corrected it the same night (~22:09: "plain G sy
    // hold ni hona chahye yrrr") — Alt+G is now the ONLY Hold
    // shortcut; plain G types normally everywhere. Alt+G
    // inserts no text, so it works from the search / qty /
    // price working fields too.
    if (parity && input.hasBill && (input.key === "g" || input.key === "G")) {
      return "hold-bill";
    }
    // Alt+T (Nov 30): Retrieve — Classic only. Every other Alt
    // combo (Alt+F4, …) is never hijacked.
    if (parity && (input.key === "t" || input.key === "T")) {
      return "open-retrieve";
    }
    // Alt+P (Nov 30): Print Last — the exact F10 action.
    // (Jan 1 2027, owner) Print Last is ALWAYS the last
    // COMPLETED bill: with items still in the cart it reprints
    // the last completed bill, never the in-progress cart; with
    // no completed bill yet it does nothing. F10 stays wired as
    // its twin. Classic only; Alt+P inserts no text, so it works
    // from the entry field too.
    if (parity && (input.key === "p" || input.key === "P")) {
      if (input.hasLastReceipt || input.hasRecentSale) return "print-last";
      return null;
    }
    // Alt+M (Nov 30): payment-mode cycle — the reliably-
    // delivered twin of F1 (browser help key), same action.
    if (parity && (input.key === "m" || input.key === "M")) {
      return "cycle-payment-mode";
    }
    // Alt+L (Dec 1, Candela completion T3): Product List — the
    // on-demand stock-help popup (Candela F1/F4/F5/F6's job in
    // one list). A NEW key — nothing existing moves (F1 stays
    // payment mode, F4 stays the customer cycle, F6 stays cost).
    // Classic only, like every other Alt combo here; the Cards
    // view opens the same popup from its toolbar button. Alt+L
    // inserts no text, so it works from the entry field too.
    if (parity && (input.key === "l" || input.key === "L")) {
      return "open-product-list";
    }
    // Alt+R (Dec 1, Candela completion T6): Return — opens the
    // Sales Return panel (Classic) / Recent Bills (Cards), the
    // same surfaces the Return buttons open, where a completed
    // bill's lines can be returned on their own or added to the
    // open bill as return lines (Candela L1). A NEW key —
    // nothing existing moves; Candela uses Alt+R for Return too.
    if (parity && (input.key === "r" || input.key === "R")) {
      return "open-return";
    }
    return null;
  }
  switch (input.key) {
    case "F1":
      // Payment-mode cycle (Nov 30): Classic only. F1 is the
      // browser help key — the handler preventDefaults it, and
      // Alt+M above is the reliably-delivered twin.
      return parity ? "cycle-payment-mode" : null;
    case "F2":
      return "focus-entry";
    case "F6":
      // Cost display (Nov 30 ~20:28, owner order): F6 no longer
      // pays — it toggles the per-line cost readout in Classic
      // (owner/supervisor only, gated in CounterApp like F8).
      // Cards: no-op (cost display is Classic-only).
      return parity ? "toggle-cost" : null;
    case "Home":
      // Delete-row prompt (Nov 30 ~20:30, owner order): Home
      // opens a small popup — type a row serial number, that
      // line is deleted. Home moves the caret in text fields,
      // so it never fires while typing (PageUp rule) — EXCEPT
      // (Dec 2, shortcut audit) in the counter's working
      // fields, where caret-to-start is useless and the
      // cashier's focus rests: there Home opens the prompt.
      // (Dec 2 ~17:25, owner: "kbe home click krny sy open hota
      // popup wo or kbe nai" — the old hasBill gate was dropped
      // so Home opened the prompt EVERY time. SUPERSEDED Dec 3
      // ~03:32, owner bug: the popup appeared by itself on the
      // just-paid EMPTY bill ("1–0") — Home now needs a bill
      // with rows again; an empty bill has nothing to delete.
      // Another popup owning the screen is still guarded in
      // the consumers.)
      if (!parity) return null;
      if (!input.hasBill) return null;
      if (input.typingInField && !input.counterFieldFocused) return null;
      return "delete-row-prompt";
    case "End":
      // Pay (Nov 30 ~20:28, owner order): End takes over F6's
      // old job — open checkout / pay. End moves the caret in
      // text fields, so it never hijacks typing — EXCEPT in the
      // barcode field, where the scan flow keeps focus and
      // caret-to-end is useless; there End pays. (Dec 2,
      // shortcut audit: the owner reported End dead — it only
      // fired from the barcode field, so from the name / qty /
      // grid / rail fields it did nothing. End now pays from
      // EVERY counter working field; popup inputs and the
      // customer search keep caret-to-end.)
      // (Dec 22, 2026, owner) The Cash Paid field is named
      // explicitly as well: typing the amount received and
      // pressing End must pay even if the broader working-field
      // classification ever misses that one field. No other
      // field changes — popup inputs and the customer search
      // keep caret-to-end exactly as before.
      if (
        input.typingInField &&
        !input.barcodeFieldFocused &&
        !input.counterFieldFocused &&
        !input.cashPaidFieldFocused
      ) {
        return null;
      }
      return "open-checkout";
    case "F4":
      // Customer cycle (Nov 30): key-map only. (Dec 1: with
      // Cards parity the cycle runs in Cards too; the old Cards
      // F4 = open checkout survives only when neither view flag
      // is set, which the counter never does.)
      return parity ? "focus-customer" : "open-checkout";
    case "F10": {
      // Print Last (Nov 30: the old F4 print moved here when F4
      // became the customer cycle). (Jan 1 2027, owner) ALWAYS
      // the last completed bill — an in-progress cart is never
      // printed by Print Last, and with no completed bill yet
      // the key does nothing. Classic only.
      if (!parity) return null;
      if (input.hasLastReceipt || input.hasRecentSale) return "print-last";
      return null;
    }
    case "+":
    case "=":
      // Plus focus toggle (Dec 3 ~18:22, owner correction —
      // supersedes the Nov 30 quantity+1 rule): the + key (main
      // +/= key, numpad +) NEVER increments any quantity. It
      // only moves focus: entry QTY -> search bar; anywhere
      // else -> entry QTY (Cards: -> search bar, its only entry
      // field). No bill is needed — the toggle works on an
      // empty bill too. Typing safety stands, like the other
      // keys: "+" / "=" type normally in non-working text
      // fields (customer search, popup inputs, walk-in name);
      // from the entry (barcode / name) field — empty OR with
      // text (Jan 2, 2027, owner: code/naam likhne ke baad +
      // quantity par jaye, + type na ho) — a qty field, or any
      // other counter working field (Price / grid / rail) it
      // toggles.
      if (!parity) return null;
      if (input.typingInField) {
        if (input.qtyFieldFocused) return "plus-focus";
        // (Jan 2, 2027, owner) The entry field (barcode / name —
        // one field in both views) toggles EVEN WITH text in it:
        // the cashier types a code or a name, presses +, and
        // lands on the entry QTY — "+" never types there. This
        // supersedes the Dec 3 typing-safety clause for the entry
        // field only; text fields that are not counter working
        // fields (customer search, popup inputs) still type "+",
        // and "-" / "/" keep their empty-field rules untouched.
        if (input.barcodeFieldFocused) return "plus-focus";
        if (input.counterFieldFocused) return "plus-focus";
        return null;
      }
      return "plus-focus";
    case "PageUp":
      // Delete last line (Nov 30): Classic only, needs a bill,
      // never while typing (caret behaviour in inputs stays).
      // ClassicCounterView adds the popup-open guard. (Dec 2,
      // shortcut audit: Page Up in a one-line working field has
      // no useful caret meaning, and the cashier's focus rests
      // in the entry field — it now fires from the counter's
      // working fields too, like End/Home.)
      if (!parity || !input.hasBill) return null;
      if (input.typingInField && !input.counterFieldFocused) return null;
      return "delete-last-line";
    case "/":
      // Slash cycle (Nov 30): Receipt Disc <-> Cash Paid. "/"
      // types normally in every other text field; the cycle
      // applies from the two rail fields or outside text entry.
      // (Dec 2, shortcut audit: from an EMPTY barcode field —
      // the resting state — "/" now jumps to Receipt Disc too;
      // with text in it, "/" types.)
      if (!parity) return null;
      if (
        input.typingInField &&
        !input.discFieldFocused &&
        !input.cashPaidFieldFocused &&
        !(input.barcodeFieldFocused && input.barcodeEmpty)
      ) {
        return null;
      }
      return "slash-cycle";
    case "-":
      // Minus cycle (Nov 30): Barcode <-> Cash Paid. Codes carry
      // hyphens (SUGAR-1KG), so "-" originally typed normally
      // whenever the barcode field had text; the jump fired from
      // an EMPTY barcode field, from Cash Paid, or from outside
      // text entry. (Dec 2 ~19:37, owner bug report: "minus wala
      // shortcut key kam ni kr raha") The Candela entry flow
      // parks focus on QTY after every scan/select, and grid /
      // rail edits park it in line inputs — Minus was dead in
      // all of them. It now fires from every counter WORKING
      // field (the consumer lands on the entry field from
      // anywhere else; from the entry field it goes to Cash
      // Paid). Popup inputs and the customer search are not
      // working fields, so "-" still types there. (Dec 6, owner)
      // The rail Adjustment field is a signed amount — "-" types
      // the minus there too, so -10 lowers the bill
      // (adjustmentFieldFocused guard below). (Jan 2, 2027,
      // owner — supersedes the Nov 30 entry-field hyphen clause,
      // exactly like today's Plus fix) In the entry (barcode /
      // name) field Minus now cycles EVEN WITH text in it: the
      // cashier types a code or a name (221), presses -, and
      // lands on Cash Paid — "-" never types in the entry field.
      if (!parity) return null;
      if (input.typingInField) {
        // (Dec 6, owner) The Adjustment field is signed — "-"
        // types the minus character there (the rail input also
        // stops propagation, the LineQtyInput mechanism), so
        // -10 can be entered to lower the bill.
        if (input.adjustmentFieldFocused) return null;
        if (input.cashPaidFieldFocused) return "minus-cycle";
        // (Jan 2, 2027, owner) The entry field (barcode / name —
        // one field in both views) cycles EVEN WITH text in it:
        // the cashier types a code or a name, presses -, and
        // lands on Cash Paid — "-" never types there. This
        // supersedes the Nov 30 hyphen-typing clause for the
        // entry field only; the Adjustment field and text fields
        // that are not counter working fields (customer search,
        // popup inputs) still type "-", and "/" keeps its
        // empty-field rule untouched.
        if (input.barcodeFieldFocused) return "minus-cycle";
        if (input.counterFieldFocused && !input.barcodeFieldFocused) {
          return "minus-cycle";
        }
        return null;
      }
      return "minus-cycle";
    case "F7":
      // Rate toggle (Nov 30): Classic only — the card/list view
      // keeps its click toggle.
      return parity ? "toggle-rate" : null;
    case "F8":
      // Rail profit readout (Nov 30): Classic only. While the
      // checkout modal is open this never fires (checkoutOpen
      // returns null above) — the modal's F8 completes the sale.
      return parity ? "toggle-profit" : null;
    case "F12":
      // Print on/off (Nov 30, owner order: F12 toggles the Print
      // Receipt checkbox). (Dec 2 ~17:19, owner correction:
      // "F12 sy hota h ye" — print on/off IS F12, the Candela
      // way; F3 is NOT print — see F3 below. The CounterApp
      // handler preventDefaults F12 on the counter, so the
      // toggle fires instead of DevTools.) Classic only:
      // the checkbox lives in the Classic bottom strip.
      return parity ? "toggle-print" : null;
    case "F3":
      // Item search/list (Dec 2 ~17:35, owner definition:
      // "jitna b item h wo ajay ga" — F3 brings up ALL items
      // for selection, the Candela way). Opens the Product
      // List popup — the same surface Alt+L opens (T3): all
      // items, searchable, pick to add; the consumers toggle
      // it and guard against other popups. F3 inserts no text,
      // so it fires from the entry field too. (F3 was briefly
      // the print twin; print is F12 per the owner correction
      // above — this replaces that wiring.)
      return parity ? "open-product-list" : null;
    case "ArrowUp":
    case "ArrowDown": {
      // Bill-line selection (Dec 6, owner report: "but hmary to
      // ni ho rahy" — Candela moves the grid selection with the
      // arrow keys, ours did not). ArrowUp/ArrowDown move the
      // selected bill line (stop at the ends; the consumer owns
      // the index math). They fire from the counter's WORKING
      // fields — search/entry, entry QTY/PRICE, grid/line cells,
      // rail inputs — and from outside text entry, exactly like
      // End/Home/Page Up: caret-to-start/end in a one-line
      // working field is useless, and the cashier's focus rests
      // in the entry field. Popup inputs, the customer search
      // and the walk-in name are NOT working fields, so arrows
      // keep their meaning there; a <select> keeps its native
      // option-change arrows; and an open search/customer
      // dropdown owns the arrows first (its local handler
      // preventDefaults, and the CounterApp handler skips
      // defaultPrevented arrows). Left/Right are never touched —
      // caret behaviour in every field stands.
      if (!parity || !input.hasBill) return null;
      if (input.selectFieldFocused) return null;
      if (input.typingInField && !input.counterFieldFocused) return null;
      return input.key === "ArrowDown"
        ? "select-next-line"
        : "select-prev-line";
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// RetailReceipt -> ReceiptData (the QZ bill payload)
// ---------------------------------------------------------------------------

export interface DirectReceiptLine {
  name: string;
  unitName: string | null;
  qty: number;
  unitPricePaisa: number;
  /** (194, owner Dec 3) The line's TOTAL discount (manual +
   *  scheme/Default-Discount) — the slip's DISC. column.
   *  lineTotalPaisa is fully net of it. Absent = 0 (return
   *  lines, old callers). */
  discountPaisa?: number;
  lineTotalPaisa: number;
  /** (188, Candela D3/I3) The line's own SP Code — folded into
   *  the printed line name as [CODE] by buildReceiptData. */
  salespersonCode?: string | null;
}

interface DirectReceiptFields {
  shopName: string;
  /** (193) True when shopName is the slip's own shop-name
   *  setting — prints small. */
  shopNameSmall?: boolean;
  branchName: string | null;
  /** (Dec 2, slip design) The branch address / phone printed
   *  under the shop name when set (branches.address / .phone). */
  branchAddress?: string | null;
  branchPhone?: string | null;
  /** (Dec 2, slip design) The tenant's customised thank-you note
   *  (null = the retail slip's default closing line). */
  footer?: string | null;
  /** (Dec 2, slip design) Credit sale: the khata balance after
   *  this bill; offline marker; void marker. */
  creditOutstandingPaisa?: number | null;
  offlineQueued?: boolean;
  isVoid?: boolean;
  cashierName: string | null;
  customerName: string | null;
  counterNo: number;
  billRef: string | null;
  createdAt: string;
  lines: DirectReceiptLine[];
  subtotalPaisa: number;
  discountPaisa: number;
  /** (Dec 9) YOU HAVE SAVED (discount + free-unit value). */
  savedPaisa?: number;
  /** (Dec 2) The discount row's name when named scheme savings
   *  make up the WHOLE discount (e.g. "Default discount — Pepsi
   *  500ml") — prints as "Discount (<name>)". Null = the plain
   *  Discount row (mixed discounts never take a scheme's name). */
  discountName?: string | null;
  taxPaisa: number;
  taxRatePercent: number;
  totalPaisa: number;
  status: string;
  statusLabel: string;
  paidAt: string | null;
  payments: ReceiptData["payments"];
  changePaisa: number;
  /** (173, Candela C5) Receipt extras — all optional. */
  salespersonName?: string | null;
  note?: string | null;
  additionalNote?: string | null;
  adjustmentPaisa?: number;
  adjustmentNote?: string | null;
  receiptType?: "primary" | "duplicate";
  copies?: number;
  isReturn?: boolean;
  returnNo?: string | null;
  returnReason?: string | null;
  originalBillRef?: string | null;
  refundPaisa?: number;
  creditReversedPaisa?: number;
  /** (189, Candela completion T6) Mixed bill: the carried
   *  returns' value + the cash handed back when they outweighed
   *  the sale (0 on a plain bill). */
  returnsPaisa?: number;
  cashRefundPaisa?: number;
}

function buildReceiptData(f: DirectReceiptFields): ReceiptData {
  return {
    tenant_name: f.shopName,
    tenant_name_small: f.shopNameSmall ?? false,
    branch_name: f.branchName ?? "",
    branch_address: f.branchAddress ?? null,
    branch_phone: f.branchPhone ?? null,
    header: null,
    footer: f.footer ?? null,
    currency_symbol: "Rs ",
    paper_width_mm: 80,
    receipt_language: "en",
    show_tax_breakdown: false,
    order_number: f.counterNo,
    order_label: f.billRef ?? undefined,
    trading_day: f.createdAt.slice(0, 10),
    type: "takeaway",
    table_name: null,
    status: f.status,
    status_label: f.statusLabel,
    cashier_name: f.cashierName,
    created_at: f.createdAt,
    paid_at: f.paidAt,
    lines: f.lines.map((l) => ({
      // (188, Candela D3/I3) The line's own SP Code prints after
      // the item name — the same [CODE] the on-screen receipt
      // shows (RetailReceipt.tsx).
      name: l.salespersonCode ? `${l.name} [${l.salespersonCode}]` : l.name,
      name_ur: null,
      variant: l.unitName,
      addons: [],
      qty: l.qty,
      unit_price_paisa: l.unitPricePaisa,
      // (194, owner Dec 3) The line's discount rides along — the
      // slip's DISC. column (was hard-coded 0, so the column
      // could never show a figure).
      line_discount_paisa: l.discountPaisa ?? 0,
      line_total_paisa: l.lineTotalPaisa,
      tax_rate_percent: String(f.taxRatePercent),
      tax_paisa: 0,
      kot_round: 0,
    })),
    subtotal_paisa: f.subtotalPaisa,
    discount:
      f.discountPaisa > 0
        ? { name: f.discountName ?? null, reason: null, amount_paisa: f.discountPaisa }
        : null,
    saved_paisa: f.savedPaisa ?? f.discountPaisa,
    service_charges: [],
    tax_breakdown:
      f.taxPaisa > 0
        ? [
            {
              rate_percent: f.taxRatePercent,
              taxable_paisa: Math.max(f.subtotalPaisa - f.discountPaisa, 0),
              tax_paisa: f.taxPaisa,
            },
          ]
        : [],
    tax_total_paisa: f.taxPaisa,
    grand_total_paisa: f.totalPaisa,
    customer: f.customerName
      ? { name: f.customerName, phone: "" }
      : null,
    payments: f.payments,
    change_paisa: f.changePaisa,
    fbr: null,
    // (173, Candela C5) Receipt extras — the QZ receipt prints the
    // salesperson + note (which it never did), the adjustment row,
    // the additional comments, a DUPLICATE marker, and the RETURN
    // slip. `copies` is how many times the direct path prints.
    salesperson_name: f.salespersonName ?? null,
    note: f.note ?? null,
    additional_note: f.additionalNote ?? null,
    adjustment:
      (f.adjustmentPaisa ?? 0) !== 0
        ? {
            amount_paisa: f.adjustmentPaisa ?? 0,
            note: f.adjustmentNote ?? null,
          }
        : null,
    receipt_type: f.receiptType ?? "primary",
    copies: f.copies ?? 1,
    is_return: f.isReturn ?? false,
    return_no: f.returnNo ?? null,
    return_reason: f.returnReason ?? null,
    original_bill_ref: f.originalBillRef ?? null,
    refund_paisa: f.refundPaisa ?? 0,
    credit_reversed_paisa: f.creditReversedPaisa ?? 0,
    returns_paisa: f.returnsPaisa ?? 0,
    cash_refund_paisa: f.cashRefundPaisa ?? 0,
    // (Dec 2, slip design) The retail slip's own fields: the
    // credit khata balance, the offline marker, the void marker.
    credit_outstanding_paisa: f.creditOutstandingPaisa ?? null,
    offline_queued: f.offlineQueued ?? false,
    is_void: f.isVoid ?? false,
  };
}

/** A completed sale's shaped receipt, as the QZ bill payload. The
 *  payment block mirrors the receipt: cash/split carry given +
 *  change, card and wallets carry the total as one payment, credit
 *  carries no payment (the outstanding rides its own field).
 *  (Dec 2, slip design) The payload renders through the RETAIL
 *  slip builder (lib/retail-slip-html.ts), not the restaurant
 *  receiptHtml: the tenant's customised thank-you note rides
 *  `footer` (the default note stays null so the retail slip's
 *  own closing line prints), and the branch address / phone,
 *  credit outstanding, offline and void markers ride along. */
export function retailReceiptToReceiptData(
  receipt: RetailReceipt,
): ReceiptData {
  const p = receipt.payment;
  const isPaid = p.kind !== "credit";
  // (Dec 3, rail split) A split prints one payment row per leg —
  // the stored legs, never a recomputed split. A legacy split
  // (no legs stored) keeps the old single Cash row.
  const payments: ReceiptData["payments"] =
    p.kind === "split" && p.legs.length > 0
      ? p.legs.map((leg) => ({
          method: saleMethodDisplayLabel(leg.method),
          type: leg.method,
          amount_paisa: leg.amountPaisa,
          tendered_paisa: leg.amountPaisa,
          change_paisa: 0,
        }))
      : p.kind === "cash" || p.kind === "split"
        ? [
            {
              method: "Cash",
              type: "cash",
              amount_paisa: receipt.totalPaisa,
              tendered_paisa: p.givenPaisa,
              change_paisa: p.changePaisa,
            },
          ]
        : p.kind === "credit"
          ? []
          : [
              {
                method:
                  p.kind === "card"
                    ? "Card"
                    : p.kind === "jazzcash"
                      ? "JazzCash"
                      : p.kind === "easypaisa"
                        ? "EasyPaisa"
                        : p.kind === "bank_transfer"
                          ? "Bank Transfer"
                          : "Cash on Delivery",
                type: p.kind,
                amount_paisa: receipt.totalPaisa,
                tendered_paisa: receipt.totalPaisa,
                change_paisa: 0,
              },
            ];
  return buildReceiptData({
    shopName: receipt.shopName,
    shopNameSmall: receipt.shopNameSmall,
    branchName: receipt.branchName,
    branchAddress: receipt.branchAddress,
    branchPhone: receipt.branchPhone,
    footer:
      receipt.thankYouNote !== DEFAULT_THANK_YOU_NOTE
        ? receipt.thankYouNote
        : null,
    creditOutstandingPaisa:
      p.kind === "credit"
        ? p.outstandingPaisa
        : p.kind === "split"
          ? p.outstandingPaisa
          : null,
    offlineQueued: receipt.offlineQueued,
    isVoid: receipt.isVoid,
    cashierName: receipt.cashierName,
    customerName: receipt.customerName,
    counterNo: receipt.counterNo,
    billRef: receipt.billRef,
    createdAt: receipt.createdAt,
    // (189) Return lines ride after the sale lines (negative
    // amounts) — the same order the browser receipt shows.
    lines: [...receipt.lines, ...receipt.returnLines].map((l) => ({
      name: l.name,
      unitName: l.unitName,
      qty: l.qty,
      unitPricePaisa: l.unitPricePaisa,
      discountPaisa: l.discountPaisa,
      lineTotalPaisa: l.lineTotalPaisa,
      salespersonCode: l.salespersonCode,
    })),
    subtotalPaisa: receipt.subtotalPaisa,
    discountPaisa: receipt.discountPaisa,
    savedPaisa: receipt.savedPaisa,
    // (194, owner Dec 3 ~21:51: "default discount ka word ni
    // add krna") The slip NEVER names a scheme/Default
    // Discount — the saving shows only in the DISC. column +
    // the ITEM LEVEL DISCOUNT total, like his ACC slip. The
    // Dec 2 named-discount row is gone from the slip.
    discountName: null,
    taxPaisa: receipt.taxPaisa,
    taxRatePercent: receipt.taxRatePercent,
    totalPaisa: receipt.totalPaisa,
    status:
      p.kind === "credit"
        ? "credit"
        : p.kind === "split" && p.legs.some((l) => l.method === "credit")
          ? "partial"
          : "paid",
    statusLabel:
      p.kind === "credit"
        ? "Credit"
        : p.kind === "split"
          ? p.legs.some((l) => l.method === "credit")
            ? "Partial Paid"
            : "Split Paid"
          : "Paid",
    paidAt: isPaid ? receipt.createdAt : null,
    payments,
    changePaisa:
      p.kind === "cash" || p.kind === "split" ? p.changePaisa : 0,
    salespersonName: receipt.salespersonName,
    note: receipt.note,
    additionalNote: receipt.additionalNote,
    adjustmentPaisa: receipt.adjustmentPaisa,
    adjustmentNote: receipt.adjustmentNote,
    receiptType: receipt.receiptType,
    copies: receipt.copies,
    isReturn: receipt.isReturn,
    returnNo: receipt.returnNo,
    returnReason: receipt.returnReason,
    originalBillRef: receipt.originalBillRef,
    refundPaisa: receipt.refundPaisa,
    // (189) On a sale receipt the credit-reversed figure is the
    // mixed bill's khata reversal (0 on a plain sale); on a
    // return slip it is the return's own. Either way the field
    // the slip prints is the right one.
    creditReversedPaisa:
      receipt.creditReversedPaisa + receipt.returnCreditReversedPaisa,
    returnsPaisa: receipt.returnTotalPaisa,
    cashRefundPaisa: receipt.cashRefundPaisa,
  });
}

/** A bill still in progress, as the QZ bill payload: no payments,
 *  no change, no bill reference yet (the sale has no id) — the
 *  caller prints it with `retailReceiptHtml(..., { bill: true })`,
 *  which renders "BILL — NOT A PAID RECEIPT". Figures are the counter's
 *  live preview figures (same source as the offline-receipt preview
 *  in CounterApp's queueOfflineSale). */
export function retailBillToReceiptData(input: {
  shopName: string;
  /** (193) True when shopName is the slip's own shop-name
   *  setting — prints small. */
  shopNameSmall?: boolean;
  branchName: string | null;
  /** (Dec 2, slip design) Printed under the shop name when set. */
  branchAddress?: string | null;
  branchPhone?: string | null;
  cashierName: string | null;
  customerName: string | null;
  lines: DirectReceiptLine[];
  subtotalPaisa: number;
  discountPaisa: number;
  /** (Dec 9) YOU HAVE SAVED (discount + free-unit value). */
  savedPaisa?: number;
  /** (Dec 2) Same rule as the completed receipt: named only when
   *  scheme savings are the whole discount. */
  discountName?: string | null;
  taxPaisa: number;
  taxRatePercent: number;
  totalPaisa: number;
  createdAt: string;
  /** (173, Candela C5) The in-progress bill's receipt adjustment
   *  (already inside totalPaisa) — printed so the bill's rows
   *  still add up. */
  adjustmentPaisa?: number;
  adjustmentNote?: string | null;
  salespersonName?: string | null;
  note?: string | null;
  additionalNote?: string | null;
  /** (189) Mixed bill in progress: the carried returns' value
   *  (already netted inside totalPaisa) — printed so the bill's
   *  rows add up, like the adjustment. The return lines ride in
   *  `lines` as negative lines. */
  returnsPaisa?: number;
  creditReversedPaisa?: number;
  cashRefundPaisa?: number;
}): ReceiptData {
  return buildReceiptData({
    ...input,
    counterNo: 0,
    billRef: null,
    status: "unpaid",
    statusLabel: "Unpaid",
    paidAt: null,
    payments: [],
    changePaisa: 0,
  });
}

// ---------------------------------------------------------------------------
// Browser fallback for a document that is not on screen
// ---------------------------------------------------------------------------

/** Print one standalone HTML document (a `retailReceiptHtml` bill) through
 *  the browser print dialog, in a hidden iframe — used ONLY for the
 *  F4 current-bill fallback, where the armed-slip mechanism cannot
 *  apply: the armed slip is the last COMPLETED receipt, and printing
 *  it would print the wrong document. The iframe is removed after
 *  printing (or after 5s as a backstop). Never throws. */
export function printReceiptHtmlViaBrowser(html: string): void {
  try {
    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.setAttribute("aria-hidden", "true");
    iframe.setAttribute("data-classic-print-fallback", "bill");
    document.body.appendChild(iframe);
    const cleanup = () => {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    };
    const doc = iframe.contentDocument;
    if (!doc) {
      cleanup();
      return;
    }
    doc.open();
    doc.write(html);
    doc.close();
    const win = iframe.contentWindow;
    if (win) {
      win.addEventListener("afterprint", cleanup);
      win.print();
    }
    window.setTimeout(cleanup, 5000);
  } catch {
    // A print fallback must never throw into the till.
  }
}
