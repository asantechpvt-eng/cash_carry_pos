// Cards shortcut parity (Dec 3, owner order ~01:16: "jo shorcuts
// ham ny classic pr set kiye hn wo sary cards waly view m b kam
// krny chahye"). The Dec 1 design train wired the shared resolver
// + Cards consumers; the Dec 3 staging audit (real key presses,
// every key, Cards focus states) found the remaining gaps pinned
// here:
//  1. The Cards search box kept its text after a card pick, so
//     the empty-field keys (G / + / / / −) typed instead of
//     firing from the resting state — a pick now clears the
//     search (Classic's clear-on-add) and focus returns to it.
//  2. The Cards minus consumer landed on Discount from line
//     inputs; Classic lands on the entry field — minus now
//     lands on Search from anywhere else.
//  3. The Cards F9 listener lacked Classic's popup guards.
//  4. F12 flipped an invisible state in Cards (no Print
//     checkbox; afterSale never printed) — Cards now carries
//     the same Print checkbox and the print paths honour it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const counterApp = read("../app/retail/counter/CounterApp.tsx");

test("cards parity: a pick clears the search box (resting state for G/+//−)", () => {
  const pick = counterApp.slice(
    counterApp.indexOf("const pickProduct"),
    counterApp.indexOf("const pickProduct") + 1200,
  );
  assert.ok(
    pick.includes('setSearch("")') &&
      pick.includes("startCardsWholesalePick(product, null)"),
    "pickProduct must clear the Cards search after the add (Retail) and select into the Wholesale pending strip (Dec 8 ~19:45 — its start handler clears the search too)",
  );
});

test("cards parity: a grid card click returns focus to the search box (non-floating only)", () => {
  const cardClick = counterApp.slice(
    counterApp.indexOf("onClick={() => {\n                      pickProduct(product);"),
    counterApp.indexOf("onClick={() => {\n                      pickProduct(product);") + 900,
  );
  assert.ok(
    cardClick.includes("searchRef.current?.focus()"),
    "the card click must refocus the search box after the pick",
  );
  assert.ok(
    cardClick.includes("product.floating_price !== true"),
    "a floating-price pick must not steal focus from the Enter-price popup",
  );
});

test("cards parity: closing the Cards Product List returns focus to the search box", () => {
  assert.ok(
    counterApp.includes(
      "onClose={() => {\n            setCardsProductListOpen(false);",
    ) && counterApp.includes("searchRef.current?.focus();\n          }}"),
    "the Cards Product List onClose must refocus the search box",
  );
});

test("cards parity: minus lands on Search from anywhere else (Classic Entry landing)", () => {
  const minus = counterApp.slice(
    counterApp.indexOf("if (!minusSignal || isClassic) return;"),
    counterApp.indexOf("if (!minusSignal || isClassic) return;") + 1100,
  );
  assert.ok(
    minus.includes("document.activeElement === searchRef.current"),
    "minus jumps Search -> Discount only from the search box itself",
  );
  assert.ok(
    !minus.includes("document.activeElement === cardsDiscountRef.current"),
    "the old Discount-first landing must be gone from the minus consumer",
  );
});

test("cards parity: the Cards F9 listener carries Classic's popup guards", () => {
  const f9 = counterApp.slice(
    counterApp.indexOf('if (e.key !== "F9") return;'),
    counterApp.indexOf('if (e.key !== "F9") return;') + 1200,
  );
  for (const guard of [
    "cardsProductListOpen",
    "cardsDeleteRowOpen",
    "cardsRetrieveOpen",
    "cardsVoidTarget !== null",
  ]) {
    assert.ok(f9.includes(guard), `Cards F9 must guard on ${guard}`);
  }
});

test("cards parity: F12 has a visible Print control in Cards and the print paths honour it", () => {
  assert.ok(
    counterApp.includes("checked={printReceipt}") &&
      counterApp.includes("onChange={(e) => setPrintReceipt(e.target.checked)}"),
    "the Cards rail must carry the Print checkbox bound to printReceipt",
  );
  assert.ok(
    !counterApp.includes('view === "classic" && printReceipt'),
    "no print path may stay Classic-only — afterSale + both return paths honour the tick in both views",
  );
});

// (Dec 10, 2026 full-sweep fixes) Source pins for the wiring the
// pure helpers cannot prove: F9 dialog+modifier guard in BOTH
// listeners, the global handler's popup stand-down, F4's second
// press opening Add customer with a customer attached (both
// views), Cards End+Card direct, and the stale F3 print tooltip.
const classicView = read("../app/retail/counter/ClassicCounterView.tsx");

test("full-sweep: both F9 listeners carry the dialog + modifier guard", () => {
  for (const [name, src] of [
    ["Classic", classicView],
    ["Cards", counterApp],
  ] as const) {
    const f9 = src.slice(
      src.indexOf('if (e.key !== "F9") return;'),
      src.indexOf('if (e.key !== "F9") return;') + 1400,
    );
    assert.ok(f9.includes("recentBillsF9Blocked({"), `${name} F9 guard`);
    assert.ok(f9.includes("altKey: e.altKey"), `${name} F9 Alt`);
    assert.ok(f9.includes("ctrlKey: e.ctrlKey"), `${name} F9 Ctrl`);
    assert.ok(f9.includes("metaKey: e.metaKey"), `${name} F9 Meta`);
    assert.ok(
      f9.includes("openPopupLabels: openCounterPopupLabels()"),
      `${name} F9 dialog labels`,
    );
  }
});

test("full-sweep: global key handler stands down behind a popup", () => {
  assert.ok(
    counterApp.includes(
      "counterPopupBlocksKeyAction(action, openCounterPopupLabels())",
    ),
    "direct shortcuts must not fire behind an open popup",
  );
});

test("full-sweep: F4 second press opens Add customer when attached (both views)", () => {
  assert.ok(
    classicView.includes(
      "document.activeElement === customerChangeRef.current",
    ) &&
      classicView.slice(
        classicView.indexOf("document.activeElement === customerChangeRef.current"),
        classicView.indexOf("document.activeElement === customerChangeRef.current") + 120,
      ).includes("openCustomerForm()"),
    "Classic: F4 on the focused Change button opens Add customer",
  );
  assert.ok(
    counterApp.includes(
      "document.activeElement === cardsCustomerClearRef.current",
    ) &&
      counterApp.slice(
        counterApp.indexOf("document.activeElement === cardsCustomerClearRef.current"),
        counterApp.indexOf("document.activeElement === cardsCustomerClearRef.current") + 120,
      ).includes("setCardsCustomerFormOpen(true)"),
    "Cards: F4 on the focused Clear button opens Add customer",
  );
});

test("full-sweep: payNow completes Bank+Card direct in both views", () => {
  assert.ok(
    counterApp.includes("tenderCompletesDirectlyOnEndInView(") &&
      counterApp.includes("classicModeRef.current,"),
    "payNow must use the per-view direct-tender rule",
  );
});

test("full-sweep: print tooltip names F12 only (F3 is Product List)", () => {
  assert.ok(
    classicView.includes(
      'title="Print the receipt when the sale completes (F12 toggles)"',
    ),
  );
  assert.ok(!classicView.includes("(F12 / F3 toggles)"));
});

test("checkout popup never opens on counter, all paths (owner Dec 17)", () => {
  assert.ok(!counterApp.includes("<CheckoutModal"), "CheckoutModal must not render on counter");
  assert.ok(!counterApp.includes("setCheckoutOpen(true)"), "no path may open checkout popup");
  assert.ok(!counterApp.includes("Open checkout (End)"), "no Open checkout label");
  assert.ok(counterApp.includes('aria-label="Supervisor password"'), "over-limit credit = supervisor password popup only");
  assert.ok(counterApp.includes("pendingCreditApprovalRef"), "password retry completes same sale");
});
