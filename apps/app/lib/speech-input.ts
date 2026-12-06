// Voice input helpers (Phase 2B) — WhatsApp-style mic typing for
// the assistant chat, on the browser's free Web Speech API. The
// recognition object itself is browser machinery; everything
// decidable lives here in pure form (support detection with an
// injectable window, language order, error → user-note mapping)
// so it is unit-tested and AgentChat stays a thin shell.

/** Minimal shape of the Web Speech recognition object we use —
 *  TS's DOM lib does not standardise it across versions. */
export interface SpeechRecognizer {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult:
    | ((e: {
        resultIndex: number;
        results: ArrayLike<{
          isFinal: boolean;
          0: { transcript: string };
        }>;
      }) => void)
    | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type RecognizerCtor = new () => SpeechRecognizer;

interface WindowWithSpeech {
  SpeechRecognition?: RecognizerCtor;
  webkitSpeechRecognition?: RecognizerCtor;
}

/** The recognition constructor, or null where the browser has no
 *  Web Speech recognition (Firefox, older browsers). Chrome and
 *  Edge carry it (Chrome needs the page on https/localhost). */
export function speechRecognitionCtor(
  win: WindowWithSpeech | undefined =
    typeof window !== "undefined"
      ? (window as unknown as WindowWithSpeech)
      : undefined,
): RecognizerCtor | null {
  if (!win) return null;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function micSupported(win?: WindowWithSpeech): boolean {
  return speechRecognitionCtor(win) !== null;
}

/** Recognition languages in try order: Urdu (Pakistan) first —
 *  the staff speak Urdu/Roman Urdu — English as the retry when a
 *  Chrome build lacks the ur-PK recogniser. */
export const RECOGNITION_LANGS: readonly string[] = ["ur-PK", "en-US"];

/** Shown when the mic button is tapped on a browser without the
 *  Web Speech API — the button is never dead, it explains. */
export const MIC_UNSUPPORTED_NOTE =
  "Voice typing isn't available in this browser — it works in Chrome. You can type your question instead.";

/** Recognition error code → the one-line note under the input.
 *  Every message ends at "typing still works" — voice is a
 *  shortcut, never a dependency. */
export function recognitionErrorNote(error: string): string {
  switch (error) {
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission wasn't given — allow the mic in the browser's site settings. You can type instead.";
    case "audio-capture":
      return "No microphone was found — check the device's mic. You can type instead.";
    case "no-speech":
      return "I couldn't hear anything — tap the mic and speak again.";
    case "network":
      return "Voice typing needs the internet — please type your question instead.";
    case "language-not-supported":
      return "Urdu voice typing isn't available in this browser — you can type instead.";
    case "aborted":
      return "Voice typing stopped.";
    default:
      return "Voice typing didn't work — please type instead.";
  }
}

/** Split one recognition event into (interim, final) transcripts. */
export function splitRecognitionResults(e: {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}): { interim: string; final: string } {
  const interimParts: string[] = [];
  const finalParts: string[] = [];
  for (let i = e.resultIndex; i < e.results.length; i++) {
    const r = e.results[i];
    const t = (r[0]?.transcript ?? "").trim();
    if (!t) continue;
    if (r.isFinal) finalParts.push(t);
    else interimParts.push(t);
  }
  return { interim: interimParts.join(" "), final: finalParts.join(" ") };
}
