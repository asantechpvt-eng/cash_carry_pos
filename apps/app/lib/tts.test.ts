// Unit tests for the speech player (lib/tts.ts):
//   (d) a TTS failure leaves the alert flow intact — speakText is
//       fire-and-forget and NEVER throws, whatever the engines do:
//       no window (server render), Piper unreachable (fetch
//       rejects), Piper answering an error status, and a browser
//       synthesis that throws. The bell/toast flow that produced
//       the alert never awaits speech, and these cases prove the
//       speech half cannot break it from the inside either.
// Run: node --test lib/tts.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";

type Stub = Record<string, unknown>;
const g = globalThis as unknown as Stub;

async function flush(): Promise<void> {
  // Let the fire-and-forget promise chain settle.
  await new Promise((r) => setTimeout(r, 20));
}

test("(d) speakText with no window is a silent no-op", async () => {
  const { speakText, stopSpeaking } = await import("./tts.ts");
  delete g.window;
  assert.doesNotThrow(() => speakText("Order 123 paid. Rs 500 received.", { lang: "en" }));
  assert.doesNotThrow(() => stopSpeaking());
  await flush();
});

test("(d) Piper unreachable + no browser voice → silence, never a throw", async () => {
  const { speakText } = await import("./tts.ts");
  g.window = { speechSynthesis: undefined };
  g.fetch = async () => {
    throw new Error("network down");
  };
  assert.doesNotThrow(() =>
    speakText("Order 123 paid. Rs 2,106 received.", { lang: "en" }),
  );
  assert.doesNotThrow(() =>
    speakText("آرڈر 123 ادا ہو گیا ہے۔", { lang: "ur" }),
  );
  await flush();
});

test("(d) Piper error status + a throwing browser synth → still no throw", async () => {
  const { speakText } = await import("./tts.ts");
  g.window = {
    speechSynthesis: {
      speak() {
        throw new Error("synth broken");
      },
      getVoices() {
        return [];
      },
      cancel() {},
    },
  };
  g.SpeechSynthesisUtterance = class {
    text: string;
    lang = "";
    rate = 1;
    onstart: unknown = null;
    onend: unknown = null;
    onerror: unknown = null;
    constructor(t: string) {
      this.text = t;
    }
  };
  g.fetch = async () =>
    new Response(JSON.stringify({ code: "TTS_FAILED" }), { status: 502 });
  assert.doesNotThrow(() =>
    speakText("Order 123 paid. Rs 2,106 received.", { lang: "en" }),
  );
  await flush();
});

test("(d) voice-not-available (502) is remembered per language, Urdu unaffected", async () => {
  const { speakText } = await import("./tts.ts");
  let fetches = 0;
  g.window = { speechSynthesis: undefined };
  g.fetch = async () => {
    fetches++;
    return new Response(
      JSON.stringify({ code: "TTS_VOICE_UNAVAILABLE" }),
      { status: 502 },
    );
  };
  speakText("Order paid. Rs 100 received.", { lang: "en" });
  await flush();
  const afterFirst = fetches;
  assert.ok(afterFirst >= 1, "first English line tried Piper");
  speakText("Order paid again. Rs 200 received.", { lang: "en" });
  await flush();
  assert.equal(
    fetches,
    afterFirst,
    "second English line skips Piper (browser voice takes over)",
  );
  speakText("آرڈر ادا ہو گیا ہے۔", { lang: "ur" });
  await flush();
  assert.ok(fetches > afterFirst, "Urdu still tries Piper — per-language memory");
  // Tidy the stubs for any later suite sharing this process.
  delete g.window;
  delete g.fetch;
  delete g.SpeechSynthesisUtterance;
});

test("empty or unspeakable text never reaches an engine", async () => {
  const { speakText } = await import("./tts.ts");
  let fetches = 0;
  g.window = { speechSynthesis: undefined };
  g.fetch = async () => {
    fetches++;
    throw new Error("must not be called");
  };
  speakText("");
  speakText("   ");
  speakText("🎉🎉");
  await flush();
  assert.equal(fetches, 0);
  delete g.window;
  delete g.fetch;
});
