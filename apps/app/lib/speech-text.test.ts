// Unit tests for the pure speech helpers (lib/speech-text.ts).
// Run: node --test lib/speech-text.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SPEECH_MAX_CHARS,
  cleanTextForSpeech,
  containsUrduScript,
  guessSpeechLang,
  speechPathFor,
} from "./speech-text.ts";

test("cleaning strips emoji and markdown, keeps words and figures", () => {
  assert.equal(
    cleanTextForSpeech("Naya order aya hai! 🌐 **Rs 1,499** ka."),
    "Naya order aya hai! Rs 1,499 ka.",
  );
  assert.equal(
    cleanTextForSpeech("- Pehla point\n- Doosra `point`"),
    "Pehla point Doosra point",
  );
  assert.equal(
    cleanTextForSpeech("[Deals page](/promotions) par jayein"),
    "Deals page par jayein",
  );
  assert.equal(cleanTextForSpeech("## Heading\nText"), "Heading Text");
  assert.equal(cleanTextForSpeech("  \n  "), "");
  assert.equal(cleanTextForSpeech(""), "");
});

test("cleaning caps length on a word boundary", () => {
  const long = "lafz ".repeat(300).trim(); // 1499 chars
  const out = cleanTextForSpeech(long);
  assert.ok(out.length <= SPEECH_MAX_CHARS, `len ${out.length}`);
  assert.ok(!out.endsWith("laf") || out.endsWith("lafz"));
  const capped = cleanTextForSpeech("a".repeat(900), 100);
  assert.equal(capped.length, 100);
});

test("Urdu script detection", () => {
  assert.equal(containsUrduScript("میونیز ختم ہونے والا ہے"), true);
  assert.equal(containsUrduScript("Mayonnaise khatam honay wala hai"), false);
  assert.equal(containsUrduScript("Rs 1,499 — 12:30"), false);
  assert.equal(containsUrduScript(""), false);
  assert.equal(containsUrduScript("Mixed اردو and English"), true);
});

test("speech path: Piper only for Urdu script while it is up", () => {
  assert.equal(
    speechPathFor("میونیز ختم ہونے والا ہے", { knownDown: false }),
    "piper",
  );
  assert.equal(
    speechPathFor("Stock kam ho raha hai", { knownDown: false }),
    "browser",
  );
  assert.equal(
    speechPathFor("میونیز ختم ہونے والا ہے", { knownDown: true }),
    "browser",
  );
  assert.equal(speechPathFor("", { knownDown: false }), "browser");
});

test("language guessing: script wins, Roman hints next, else English", () => {
  assert.equal(guessSpeechLang("آرڈر تیار ہے"), "ur");
  assert.equal(guessSpeechLang("Stock kam ho raha hai"), "roman");
  assert.equal(
    guessSpeechLang("Order 123 paid. Rs 2,106 received."),
    "en",
  );
  assert.equal(guessSpeechLang("Today's sales are Rs 5,000."), "en");
});

test("language-aware paths: English tries Piper, learned-down goes browser", () => {
  const en = "Order 123 paid. Rs 2,106 received.";
  assert.equal(speechPathFor(en, { knownDown: false }, "en"), "piper");
  assert.equal(
    speechPathFor(en, { knownDown: false, downLangs: new Set(["en"]) }, "en"),
    "browser",
  );
  // Urdu is unaffected by the English voice being unavailable.
  assert.equal(
    speechPathFor(
      "آرڈر ادا ہو گیا ہے",
      { knownDown: false, downLangs: new Set(["en"]) },
      "ur",
    ),
    "piper",
  );
  // Roman Urdu always takes the browser (Piper would spell letters).
  assert.equal(
    speechPathFor("Aaj ki sale Rs 5,000 hai", { knownDown: false }, "roman"),
    "browser",
  );
});
