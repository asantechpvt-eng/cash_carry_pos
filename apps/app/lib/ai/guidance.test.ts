// Unit tests for the GUIDE-ONLY conversion (19 Oct 2026):
//   (a) a mutation intent — in English OR Roman Urdu — is
//       recognised as the SAME intent (parity) and answered with
//       step-by-step GUIDANCE, never an execution promise: no
//       Confirm card, no "I have changed it", in either language;
//   (b) guidance mirrors the asker's language (en / roman / ur);
//   (c) imperative delete/void asks route to their guide topics,
//       while how-to questions are left to the knowledge path.
// The execution half needs no test here because it no longer
// exists: lib/ai/execute.ts exports no executor and
// lib/ai/proposals.ts is deleted (the panel-strings suite asserts
// the client carries no Confirm machinery either).
// Run: node --test lib/ai/guidance.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand } from "./parse.ts";
import {
  GUIDE_TOPICS,
  detectGuideTopic,
  detectLatinGuideTopic,
  detectUrduGuideTopic,
  guidanceText,
} from "./guidance.ts";
import { containsUrduScript } from "../speech-text.ts";

// One command per mutating action, phrased in English and in Roman
// Urdu the way staff actually type them. Both MUST parse to the
// same action id — that is the intent-parity contract.
const COMMAND_PAIRS: { id: string; en: string; roman: string }[] = [
  {
    id: "menu.set_price",
    en: "Set the price of Zinger Burger to 400",
    roman: "Zinger Burger ki price 400 kar do",
  },
  {
    id: "menu.set_availability",
    en: "Turn Zinger Burger off",
    roman: "Zinger Burger band kar do",
  },
  {
    id: "menu.add_item",
    en: "Add a new item Loaded Fries for 450",
    roman: "naya item add kar do: Loaded Fries, price 450",
  },
  {
    id: "inventory.stock_in",
    en: "Add 24 Coke bottles to stock",
    roman: "Coke stock entry kar do 24 bottles",
  },
  {
    id: "orders.create_simple",
    en: "Create a takeaway order: 2 Zinger Burger and 1 Mint Margarita",
    roman: "2 Zinger Burger aur 1 Mint Margarita ka takeaway order bana do",
  },
  {
    id: "settings.storefront_toggle",
    en: "Turn online ordering off",
    roman: "Online ordering band kar do",
  },
  {
    id: "promotions.set_active",
    en: "Switch the Eid campaign on",
    roman: "Eid campaign on kar do",
  },
];

test("intent parity: EN and Roman Urdu commands parse to the same action", () => {
  for (const { id, en, roman } of COMMAND_PAIRS) {
    assert.equal(parseCommand(en)?.actionId, id, `EN: ${en}`);
    assert.equal(parseCommand(roman)?.actionId, id, `RU: ${roman}`);
  }
});

test("every mutating action has guidance in all three languages", () => {
  for (const { id } of COMMAND_PAIRS) {
    for (const lang of ["en", "roman", "ur"] as const) {
      const text = guidanceText(id, lang);
      assert.ok(text && text.length > 40, `${id}/${lang} guidance missing`);
      assert.match(text!, /1\./, `${id}/${lang} must be numbered steps`);
    }
  }
});

test("guidance never promises execution (no Confirm card, no done-claim)", () => {
  for (const id of Object.keys(GUIDE_TOPICS)) {
    for (const lang of ["en", "roman", "ur"] as const) {
      const text = guidanceText(id, lang)!;
      assert.ok(
        !/confirm card/i.test(text),
        `${id}/${lang} must not promise a Confirm card`,
      );
      assert.ok(
        !/I have (changed|added|recorded|created)/i.test(text),
        `${id}/${lang} must not claim it did anything`,
      );
    }
  }
});

test("guidance states the guide-only boundary in the asker's language", () => {
  assert.match(guidanceText("menu.set_price", "en")!, /can't make changes/i);
  assert.match(
    guidanceText("menu.set_price", "roman")!,
    /khud kuch change nahi kar sakta/i,
  );
  assert.ok(
    containsUrduScript(guidanceText("menu.set_price", "ur")!),
    "Urdu guidance must be Urdu script",
  );
  assert.ok(
    !containsUrduScript(guidanceText("menu.set_price", "roman")!),
    "Roman guidance must stay Latin script",
  );
});

test("guidance names the real screens (the steps are the product's own)", () => {
  assert.match(guidanceText("menu.set_price", "en")!, /Menu → Items/);
  assert.match(
    guidanceText("inventory.stock_in", "en")!,
    /Inventory → Movements/,
  );
  assert.match(
    guidanceText("orders.create_simple", "en")!,
    /POS Till/,
  );
  assert.match(
    guidanceText("settings.storefront_toggle", "en")!,
    /Settings → Storefront/,
  );
  assert.match(guidanceText("promotions.set_active", "en")!, /Promotions/);
});

test("a read-only fact rides along when the server supplies one", () => {
  const text = guidanceText(
    "menu.set_price",
    "en",
    "Chicken Karahi currently costs Rs 950 — you want Rs 1,100.",
  )!;
  assert.ok(text.includes("Rs 950"));
  assert.ok(text.indexOf("Rs 950") < text.indexOf("1. Open"));
});

test("delete/void imperatives route to their guide topics", () => {
  assert.equal(detectGuideTopic("Delete the item Zinger Burger"), "menu.delete_item");
  assert.equal(detectGuideTopic("Zinger item delete kar do"), "menu.delete_item");
  assert.equal(detectGuideTopic("Order 12 void kar do"), "orders.void");
  assert.equal(detectGuideTopic("Delete this order please"), "orders.void");
});

test("how-to questions are NOT captured by the delete/void detector", () => {
  assert.equal(detectGuideTopic("How do I delete an item?"), null);
  assert.equal(detectGuideTopic("Order kesay cancel karte hain?"), null);
  assert.equal(detectGuideTopic("What is today's sale?"), null);
  assert.equal(detectGuideTopic("Delete wala tareeqa batao"), null);
});

/* --------------- Latin how-to routing (audit M-2) ---------------- */

test("Latin how-to: add-item routes in English and both Roman Urdu spellings", () => {
  // The audit's exact failing phrasings, plus the English one that
  // used to earn the knowledge paragraph instead of the steps.
  assert.equal(detectLatinGuideTopic("How do I add a menu item?"), "menu.add_item");
  assert.equal(detectLatinGuideTopic("menu item kasy add krty hain"), "menu.add_item");
  assert.equal(detectLatinGuideTopic("menu item kaisay add karun?"), "menu.add_item");
  assert.equal(detectLatinGuideTopic("naya menu item add karne ka tareeqa batao"), "menu.add_item");
  // The composed answers are the numbered steps, each in its own
  // language — never the English knowledge paragraph.
  const en = guidanceText("menu.add_item", "en")!;
  assert.match(en, /1\. Open Menu → Items and press “Add item”\./);
  const roman = guidanceText("menu.add_item", "roman")!;
  assert.match(roman, /1\. Menu → Items kholein/);
  assert.equal(containsUrduScript(roman), false);
});

test("Latin how-to: price how-tos route to the price guide in English and Roman Urdu", () => {
  // The English price how-to used to fall through EVERY layer to
  // the knowledge paragraph (its Roman twin routed via the price
  // paths) — the detector now owns it: price word + change verb.
  assert.equal(detectLatinGuideTopic("Menu item ki price kaisay change karun?"), "menu.set_price");
  assert.equal(detectLatinGuideTopic("How do I change the price of a menu item?"), "menu.set_price");
  assert.equal(detectLatinGuideTopic("How do I set a new price for an item?"), "menu.set_price");
  // Not price how-tos: a figure question (no change verb) and a
  // how-to CHECK a price (no change verb) stay on their own paths.
  assert.equal(detectLatinGuideTopic("What is the price of a Zinger Burger?"), null);
  assert.equal(detectLatinGuideTopic("How do I check the price of an item?"), null);
});

test("Latin how-to: Urdu script belongs to the Urdu detector, not this one", () => {
  const addUr = "مینو آئٹم کیسے شامل کروں؟";
  assert.equal(detectLatinGuideTopic(addUr), null);
  assert.equal(detectUrduGuideTopic(addUr), "menu.add_item");
  const priceUr = "زنگر برگر کی قیمت کیسے بدلیں؟";
  assert.equal(detectLatinGuideTopic(priceUr), null);
  assert.equal(detectUrduGuideTopic(priceUr), "menu.set_price");
  // Urdu add-item steps are Urdu script, numbered.
  assert.equal(containsUrduScript(guidanceText("menu.add_item", "ur")!), true);
  assert.match(guidanceText("menu.add_item", "ur")!, /1\./);
});

test("Latin how-to: other topics and shapes stay on their own paths", () => {
  // Adding a line to an order is the orders topic, not menu.add_item.
  assert.equal(detectLatinGuideTopic("How do I add an item to an order?"), null);
  // Adding a category is menu organisation, not a new item.
  assert.equal(detectLatinGuideTopic("How do I add a new category?"), null);
  assert.equal(detectLatinGuideTopic("How do I create a menu section?"), null);
  // A bare imperative is the action parser's, not the how-to layer's.
  assert.equal(detectLatinGuideTopic("Add a new item Loaded Fries for 450"), null);
  assert.equal(detectLatinGuideTopic("menu item add kar do"), null);
  // A figure question with "how" in it has no add verb — untouched.
  assert.equal(detectLatinGuideTopic("How many items were sold today?"), null);
  assert.equal(detectLatinGuideTopic("What is today's sale?"), null);
});
