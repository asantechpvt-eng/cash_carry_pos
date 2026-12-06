// Unit tests for the how-to guard (Phase 2A residual fix): a
// method-shaped question must route to the knowledge path even
// when it contains a figure word, while a genuinely figure-shaped
// question keeps its figure path untouched. Run: node --test
// lib/ai/howto-guard.test.ts (from apps/app). Pure classifier —
// no database, no model; facts.ts wires exactly this predicate
// into matchIntent, so these verdicts ARE the routing verdicts.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isHowToSeeking,
  asksForFigure,
  howToGuardApplies,
} from "./howto-guard.ts";

// How-to questions that CONTAIN a figure word (in brackets) —
// before the guard, matchIntent's substring sets handed every one
// of these a figure intent. The guard must fire for all of them.
const HOWTO_WITH_FIGURE_WORD: [string, string][] = [
  ["Sale barhane ke liye deals kesay banate hain?", "sale"],
  ["Stock kesay add karte hain?", "stock"],
  ["Order kesay cancel karte hain?", "order"],
  ["Discount kesay lagate hain bill par?", "discount"],
  ["Session band karne ka tareeqa kya hai?", "session"],
  ["How can I increase sales?", "sales"],
  ["Subscription setup kesay hota hai?", "subscription"],
  ["Aaj ki sale report print karne ka tareeqa batao", "aaj/sale"],
  ["سیل کیسے بڑھائی جائے؟", "سیل (sale)"],
  ["اسٹاک کیسے چیک کریں؟", "اسٹاک (stock)"],
];

for (const [q, figureWord] of HOWTO_WITH_FIGURE_WORD) {
  test(`how-to with figure word '${figureWord}' -> knowledge path`, () => {
    assert.equal(isHowToSeeking(q), true, `expected how-to shape: ${q}`);
    assert.equal(asksForFigure(q), false, `expected no value ask: ${q}`);
    assert.equal(howToGuardApplies(q), true, `guard must fire: ${q}`);
  });
}

// Genuine figure questions — the guard must stay silent for every
// one, so the figure intent (and its exact canonical figure) is
// reached exactly as before the patch.
const GENUINE_FIGURE: string[] = [
  "Aaj ki sale kitni hai?", // kitni — value ask
  "Kal ke orders kitne thy?", // kitne — value ask
  "Is month ki sale batao", // no method marker at all
  "How many orders came in today?", // how many — value ask, not a method marker
  "How much was today's sale?", // how much — value ask
  "آج کی سیل کتنی ہے؟", // کتنی — value ask (Urdu)
  "Stock mein kya khatam honay wala hai?", // the owner's original question — no markers
  "Aaj top items konsay hain?", // konsay must not trip the kesay marker
  "Sale kesi rahi aaj?", // kesi is qualitative, NOT a method marker
  "Sale kitni barh sakti hai?", // kitni wins over the growth verb — figures-first precedence
  "Meri aaj ki sale kitni hui?", // kitni — value ask
];

for (const q of GENUINE_FIGURE) {
  test(`genuine figure question keeps its figure path: ${q}`, () => {
    assert.equal(howToGuardApplies(q), false, `guard must NOT fire: ${q}`);
  });
}

test("pure how-to without any figure word is still how-to shaped", () => {
  assert.equal(isHowToSeeking("Receipt print kesay karte hain?"), true);
  assert.equal(isHowToSeeking("Item add karne ke steps kya hain?"), true);
  assert.equal(isHowToSeeking("نیا آئٹم کیسے شامل کریں؟"), true);
});

test("small talk and plain statements are not how-to shaped", () => {
  assert.equal(isHowToSeeking("Shukriya, bahut acha kaam hai"), false);
  assert.equal(isHowToSeeking("Aaj mausam acha hai"), false);
  assert.equal(howToGuardApplies("Aaj mausam acha hai"), false);
});

test("value markers are recognised on their own", () => {
  assert.equal(asksForFigure("Orders kitne hue?"), true);
  assert.equal(asksForFigure("How many sessions are open?"), true);
  assert.equal(asksForFigure("سیل کتنی ہوئی؟"), true);
  assert.equal(asksForFigure("Sale barhane ka tareeqa?"), false);
});
