// Unit tests for the voice-input helpers (lib/speech-input.ts).
// Run: node --test lib/speech-input.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MIC_UNSUPPORTED_NOTE,
  RECOGNITION_LANGS,
  micSupported,
  recognitionErrorNote,
  speechRecognitionCtor,
  splitRecognitionResults,
} from "./speech-input.ts";

test("support detection: standard + webkit constructors, else null", () => {
  assert.equal(speechRecognitionCtor(undefined), null);
  assert.equal(speechRecognitionCtor({}), null);
  assert.equal(micSupported({}), false);
  class Fake {}
  assert.equal(
    speechRecognitionCtor({ SpeechRecognition: Fake as never }),
    Fake as never,
  );
  assert.equal(
    speechRecognitionCtor({ webkitSpeechRecognition: Fake as never }),
    Fake as never,
  );
  assert.equal(micSupported({ webkitSpeechRecognition: Fake as never }), true);
});

test("language order: ur-PK first, en-US the retry", () => {
  assert.deepEqual([...RECOGNITION_LANGS], ["ur-PK", "en-US"]);
});

test("error notes: permission denial is explicit, all end at typing", () => {
  // Panel chrome is English (owner order, 19 Oct 2026) — the notes
  // were Roman Urdu before the guide-only conversion.
  assert.match(recognitionErrorNote("not-allowed"), /permission/i);
  assert.match(recognitionErrorNote("service-not-allowed"), /permission/i);
  assert.match(recognitionErrorNote("audio-capture"), /No microphone/);
  assert.match(recognitionErrorNote("no-speech"), /couldn't hear/i);
  assert.match(recognitionErrorNote("network"), /internet/i);
  assert.match(recognitionErrorNote("language-not-supported"), /Urdu/);
  assert.match(recognitionErrorNote("aborted"), /stopped/);
  assert.match(recognitionErrorNote("something-else"), /type instead/i);
  assert.match(MIC_UNSUPPORTED_NOTE, /Chrome/);
});

test("result splitting separates interim from final", () => {
  const results = [
    { isFinal: false, 0: { transcript: "aaj ki" } },
    { isFinal: true, 0: { transcript: "aaj ki sale" } },
    { isFinal: false, 0: { transcript: "kitni" } },
  ] as never;
  assert.deepEqual(
    splitRecognitionResults({ resultIndex: 0, results }),
    { interim: "aaj ki kitni", final: "aaj ki sale" },
  );
  assert.deepEqual(
    splitRecognitionResults({ resultIndex: 2, results }),
    { interim: "kitni", final: "" },
  );
});
