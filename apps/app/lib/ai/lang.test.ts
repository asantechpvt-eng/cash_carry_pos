// detectLang unit tests — leaf module, run via `node --test` from
// apps/app. facts.ts wires detectLang into answerQuestion, so these
// verdicts ARE the answer-language verdicts.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { detectLang } from "./lang.ts";

describe("detectLang", () => {
  it("classifies a Do-question with ` do ` as its only hint as English", () => {
    // Routing fix, Oct 2026: "Do" was missing from the opening-word
    // guard, so this classified as Roman.
    assert.equal(detectLang("Do items add directly on the Desi till?"), "en");
  });

  it("keeps the canonical English auxiliary phrasings English", () => {
    assert.equal(detectLang("How do I add a menu item?"), "en");
    assert.equal(detectLang("Does the item dialog open when I tap an item on the till?"), "en");
    assert.equal(detectLang("How many till sessions are open right now?"), "en");
    assert.equal(detectLang("What are my open orders?"), "en");
  });

  it("keeps Roman asks that lean on `do` Roman", () => {
    assert.equal(detectLang("sale do"), "roman");
    assert.equal(detectLang("report do"), "roman");
  });

  it("keeps a Roman ask Roman when `do` means 'two' and other hints are present", () => {
    assert.equal(detectLang("Do din ki sale hain?"), "roman");
  });

  it("classifies a Roman question ending in `hain?` as Roman", () => {
    // Routing fix, Oct 2026: the ` hain ` boundary match broke on
    // the trailing "?", so this classified as English.
    assert.equal(detectLang("Desi till par dialog kab khulta hain?"), "roman");
    assert.equal(detectLang("Item tap karne par dialog khulta hain?"), "roman");
    assert.equal(detectLang("Kitne till session khulay hain?"), "roman");
    assert.equal(detectLang("Is waqt kitne till session khulay hain?"), "roman");
  });

  it("classifies ordinary Roman questions as Roman", () => {
    assert.equal(detectLang("Item card tap karein to dialog kab khulta hai?"), "roman");
    assert.equal(detectLang("menu item kaisay add karun?"), "roman");
    assert.equal(detectLang("Aaj ki sale kitni hai?"), "roman");
  });

  it("classifies Urdu-script questions as Urdu", () => {
    assert.equal(detectLang("ڈائیلاگ کب کھلتا ہے؟"), "ur");
  });

  // Retail English-only guard (owner Dec 21, 2026): retail-facts and
  // the explain route reject a model phrasing unless detectLang says
  // English — the model mirrored a Roman question on Demo Cash &
  // Carry ("Aaj ki sale Rs 14,910 hai.") despite the system prompt.
  it("flags a Roman Urdu model answer as non-English, English answer as English", () => {
    assert.equal(detectLang("Aaj ki sale Rs 14,910 hai."), "roman");
    assert.equal(detectLang("Stock theek hai — koi product low level par nahi hai."), "roman");
    assert.equal(detectLang("Today's sales: Rs 14,910 across 6 bills."), "en");
    assert.equal(detectLang("Stock is fine — no product is at its low-stock level."), "en");
  });
});
