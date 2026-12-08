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
