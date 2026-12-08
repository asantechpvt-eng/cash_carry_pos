"use client";

// AgentChat — the ONE conversation surface for the AI assistant,
// shared by the /assistant page and the corner widget (AgentWidget).
//
// GUIDE-ONLY since 19 Oct 2026 (owner reversed the Oct-15
// action-agent order): the panel renders TEXT answers only —
// figures from the canonical sources, read-only lookups, and
// step-by-step guidance for anything the user asks Asan to "do".
// There are no proposal/Confirm/PIN cards any more and nothing in
// this component (or the API behind it) can change, add or delete
// anything. Panel chrome is English; the ANSWERS mirror the
// asker's language server-side (English / Roman Urdu / Urdu
// script). The voice bar under the thread is one of Asan's
// settings homes: voice on/off (announcements + spoken replies),
// the announcement language (English | Urdu), and Test voice —
// the same per-user prefs as the corner menu and the /account
// card (lib/avatar-prefs.ts).
import { useEffect, useRef, useState } from "react";
import { apiPost } from "@/lib/client";
import { isRetailFamilyBusinessType } from "@/lib/business-type";
import { AvatarFigure } from "./AvatarCompanion";
import { useSoundState } from "./alerts";
import { speakText, stopSpeaking } from "@/lib/tts";
import { testVoiceLine } from "@/lib/voice-announcements";
import { useAvatarPrefsControl } from "@/lib/use-avatar-prefs";
import {
  MIC_UNSUPPORTED_NOTE,
  RECOGNITION_LANGS,
  recognitionErrorNote,
  speechRecognitionCtor,
  splitRecognitionResults,
  type SpeechRecognizer,
} from "@/lib/speech-input";

interface AskResponse {
  answer: string;
  source: "model" | "template";
  model_available: boolean;
}

type Msg = {
  kind: "text";
  from: "user" | "agent";
  text: string;
  source?: "model" | "template";
};

/** English guide/help prompts per role — each one is a question
 *  the guide answers with steps (knowledge base) or figures. */
const GUIDE_CHIPS: Record<string, string[]> = {
  owner: [
    "How do I add a menu item?",
    "How do I change a price?",
    "How does day close work?",
    "How do I give a discount?",
  ],
  supervisor: [
    "How do I add a menu item?",
    "How do I change a price?",
    "How does day close work?",
    "How do I give a discount?",
  ],
  cashier: [
    "How do I create an order?",
    "How do I give a discount?",
    "How does day close work?",
  ],
  waiter: ["How do I request a bill?"],
  kitchen: ["How do I mark a ticket ready?"],
  rider: ["How does rider settlement work?"],
};

/** Retail guide/help prompts per role — the same shape as
 *  GUIDE_CHIPS, but every question is a retail one the retail
 *  guidance module answers with steps (lib/ai/retail-guidance.ts).
 *  No restaurant words anywhere. */
const RETAIL_GUIDE_CHIPS: Record<string, string[]> = {
  owner: [
    "How do I make a sale?",
    "How do I add a new product?",
    "How do I close the day?",
    "How do I make a GRN?",
  ],
  supervisor: [
    "How do I make a sale?",
    "How do I add a new product?",
    "How do I close the day?",
    "How do I make a GRN?",
  ],
  cashier: [
    "How do I make a sale?",
    "How do I give a discount?",
    "How does day close work?",
  ],
};

export default function AgentChat({
  role,
  suggestions,
  businessType,
  compact = false,
  onModelState,
}: {
  role: string;
  suggestions: string[];
  /** Tenant business type from /api/ai/brief — picks the retail
   *  chips for a shop, the restaurant chips otherwise. Absent
   *  (old cached brief) means the restaurant chips, as before. */
  businessType?: string | null;
  compact?: boolean;
  onModelState?: (available: boolean) => void;
}) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState("");
  const [asking, setAsking] = useState(false);
  const threadRef = useRef<HTMLDivElement>(null);

  /* ------------------------- voice (2B) ------------------------- */
  const { prefs, update: updatePrefs } = useAvatarPrefsControl();
  const sound = useSoundState();
  const [micState, setMicState] = useState<"idle" | "listening">("idle");
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognizer | null>(null);
  const langTryRef = useRef(0);
  const baseDraftRef = useRef("");
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSpokenRef = useRef(-1);
  const voiceOnRef = useRef(false);
  voiceOnRef.current = prefs.voice && !sound.muted;

  function showVoiceNote(note: string) {
    setVoiceNote(note);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setVoiceNote(null), 8000);
  }

  function stopMic() {
    try {
      recRef.current?.stop();
    } catch {
      /* recogniser already gone */
    }
    recRef.current = null;
    setMicState("idle");
  }

  function startMic() {
    const Ctor = speechRecognitionCtor();
    if (!Ctor) {
      showVoiceNote(MIC_UNSUPPORTED_NOTE);
      return;
    }
    if (asking) return;
    setVoiceNote(null);
    baseDraftRef.current = draft.trim();
    const rec = new Ctor();
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.lang = RECOGNITION_LANGS[langTryRef.current] ?? "ur-PK";
    rec.onresult = (e) => {
      const { interim, final } = splitRecognitionResults(e);
      const base = baseDraftRef.current;
      if (final) {
        stopMic();
        setDraft("");
        void ask(base ? `${base} ${final}` : final);
      } else if (interim) {
        // WhatsApp-style live transcript in the input itself.
        setDraft(base ? `${base} ${interim}` : interim);
      }
    };
    rec.onerror = (e) => {
      if (
        e.error === "language-not-supported" &&
        langTryRef.current < RECOGNITION_LANGS.length - 1
      ) {
        // This Chrome build has no ur-PK recogniser — one silent
        // retry in English before troubling the user.
        langTryRef.current += 1;
        recRef.current = null;
        setMicState("idle");
        startMic();
        return;
      }
      stopMic();
      showVoiceNote(recognitionErrorNote(e.error));
    };
    rec.onend = () => {
      if (recRef.current === rec) recRef.current = null;
      setMicState("idle");
    };
    recRef.current = rec;
    try {
      rec.start();
      setMicState("listening");
    } catch {
      stopMic();
      showVoiceNote(recognitionErrorNote("aborted"));
    }
  }

  // Spoken replies — only when the voice pref is on and the global
  // sound is not muted. Only plain agent answers are spoken, each
  // exactly once (the ref survives re-renders). The reply is
  // spoken in its own language (lib/tts guesses it from the text,
  // mirroring how it was written).
  useEffect(() => {
    if (!voiceOnRef.current) {
      lastSpokenRef.current = messages.length - 1;
      return;
    }
    for (let i = lastSpokenRef.current + 1; i < messages.length; i++) {
      const m = messages[i];
      if (m.kind === "text" && m.from === "agent") {
        lastSpokenRef.current = i;
        speakText(m.text);
      }
    }
  }, [messages, prefs.voice, sound.muted]);

  // Leaving the surface silences everything.
  useEffect(
    () => () => {
      try {
        recRef.current?.stop();
      } catch {
        /* already gone */
      }
      stopSpeaking();
      if (noteTimer.current) clearTimeout(noteTimer.current);
    },
    [],
  );

  useEffect(() => {
    threadRef.current?.scrollTo({
      top: threadRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, asking]);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || asking) return;
    setDraft("");
    setMessages((m) => [...m, { kind: "text", from: "user", text: q }]);
    setAsking(true);
    try {
      const res = await apiPost<AskResponse>("/api/ai/ask", { question: q });
      onModelState?.(res.model_available);
      setMessages((m) => [
        ...m,
        { kind: "text", from: "agent", text: res.answer, source: res.source },
      ]);
    } catch {
      setMessages((m) => [
        ...m,
        {
          kind: "text",
          from: "agent",
          text: "I couldn't get an answer — a network or server problem. Please try again in a moment.",
          source: "template",
        },
      ]);
    } finally {
      setAsking(false);
    }
  }

  const chips = (
    businessType != null && isRetailFamilyBusinessType(businessType)
      ? RETAIL_GUIDE_CHIPS[role] ?? []
      : GUIDE_CHIPS[role] ?? []
  );

  return (
    <div>
      <div
        ref={threadRef}
        className={`space-y-3 overflow-y-auto px-4 py-4 ${
          compact ? "max-h-[52vh]" : "max-h-[46vh]"
        }`}
      >
        {messages.length === 0 && !asking && (
          <p className="text-sm text-faint">
            Ask me anything about your POS — how something works,
            today's figures, or your alerts. I'll guide you step by
            step; I can't change anything for you.
          </p>
        )}
        {messages.map((m, i) =>
          m.from === "user" ? (
            <div key={i} className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-br-md bg-grad-primary px-3.5 py-2.5 text-sm text-white shadow">
                {m.text}
              </div>
            </div>
          ) : (
            <div key={i} className="flex justify-start">
              <div className="max-w-[85%] rounded-2xl rounded-bl-md border border-line bg-inset/60 px-3.5 py-2.5 text-sm text-ink2">
                <p className="whitespace-pre-wrap">{m.text}</p>
                <p className="mt-1.5 text-[11px] text-faint">
                  {m.source === "model"
                    ? "AI answer — from your real figures"
                    : "Straight from your figures"}
                </p>
              </div>
            </div>
          ),
        )}
        {asking && (
          <div className="flex justify-start">
            <div className="rounded-2xl rounded-bl-md border border-line bg-inset/60 px-3.5 py-2.5 text-sm text-muted">
              Thinking…
            </div>
          </div>
        )}
      </div>

      {(suggestions.length > 0 || chips.length > 0) && (
        <div className="px-4 pt-1">
          {chips.length > 0 && (
            <>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-faint">
                Guides &amp; help
              </p>
              <div className="mb-3 flex flex-wrap gap-2">
                {chips.map((c) => (
                  <button
                    key={c}
                    type="button"
                    disabled={asking}
                    onClick={() => ask(c)}
                    className="rounded-full border border-emerald-500/40 bg-emerald-500/[0.07] px-3 py-1.5 text-[13px] font-medium text-emerald-200 transition hover:bg-emerald-500/[0.14] disabled:opacity-50"
                  >
                    {c}
                  </button>
                ))}
              </div>
            </>
          )}
          {suggestions.length > 0 && (
            <>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-faint">
                Frequently asked questions
              </p>
              <div className="flex flex-wrap gap-2">
                {suggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    disabled={asking}
                    onClick={() => ask(s)}
                    className="rounded-full border border-line px-3 py-1.5 text-[13px] text-muted transition brand-hover-border hover:text-ink disabled:opacity-50"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Voice bar — Asan's settings inside the panel: voice
          on/off for announcements + spoken replies, the
          announcement language, and a Test voice button. Writes
          the same per-user prefs as the corner menu / Account. */}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line px-4 py-2.5">
        <button
          type="button"
          role="switch"
          aria-checked={prefs.voice}
          aria-label="Voice announcements and spoken replies"
          onClick={() => updatePrefs({ ...prefs, voice: !prefs.voice })}
          className={`rounded-full px-3 py-1.5 text-[12px] font-semibold transition ${
            prefs.voice
              ? "bg-emerald-500/15 text-emerald-300"
              : "bg-raised text-faint hover:text-ink"
          }`}
        >
          🔊 Voice: {prefs.voice ? "On" : "Off"}
        </button>
        <span
          role="group"
          aria-label="Announcement language"
          className="flex overflow-hidden rounded-full border border-line"
        >
          {(["en", "ur"] as const).map((l) => (
            <button
              key={l}
              type="button"
              aria-pressed={prefs.announceLang === l}
              onClick={() => updatePrefs({ ...prefs, announceLang: l })}
              className={`px-2.5 py-1.5 text-[11px] font-bold transition ${
                prefs.announceLang === l
                  ? "bg-emerald-500 text-white"
                  : "bg-raised text-faint hover:text-ink"
              }`}
            >
              {l === "en" ? "EN" : "اردو"}
            </button>
          ))}
        </span>
        <span className="text-[11px] text-faint">announcements</span>
        <button
          type="button"
          onClick={() => {
            if (sound.muted) {
              showVoiceNote(
                "Sound is muted from the bell in the top bar — unmute it to hear the test voice.",
              );
              return;
            }
            speakText(testVoiceLine(prefs.announceLang), {
              lang: prefs.announceLang,
            });
          }}
          className="rounded-full border border-line px-3 py-1.5 text-[12px] font-medium text-muted transition hover:border-emerald-500/40 hover:text-ink"
        >
          ▶ Test voice
        </button>
      </div>

      {micState === "listening" && (
        <div className="flex items-center gap-2.5 border-t border-line bg-emerald-500/[0.05] px-4 py-2">
          <AvatarFigure
            mood="idle"
            talking
            animate={false}
            className="h-7 w-7 shrink-0"
          />
          <p className="flex items-center gap-2 text-[13px] text-emerald-200">
            <span className="relative flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-70" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-red-400" />
            </span>
            Listening — speak now; your words will be typed for you…
          </p>
        </div>
      )}

      <form
        className={`flex gap-2 px-4 py-3 ${
          micState === "listening" ? "" : "border-t border-line"
        }`}
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type a question or ask for help…"
          maxLength={500}
          className="min-w-0 flex-1 rounded-xl border border-line bg-inset/60 px-3.5 py-2.5 text-sm text-ink outline-none transition placeholder:text-faint focus:border-emerald-500/50"
        />
        <button
          type="button"
          aria-label={
            micState === "listening"
              ? "Stop voice typing"
              : "Speak with the mic (voice typing)"
          }
          aria-pressed={micState === "listening"}
          disabled={asking}
          onClick={() => (micState === "listening" ? stopMic() : startMic())}
          className={`flex w-11 shrink-0 items-center justify-center rounded-xl border text-base transition disabled:opacity-50 ${
            micState === "listening"
              ? "animate-pulse border-red-400/60 bg-red-500/15"
              : "border-line bg-inset/60 brand-hover-border"
          }`}
        >
          🎙️
        </button>
        <button
          type="submit"
          disabled={asking || draft.trim().length === 0}
          className="shrink-0 rounded-xl bg-grad-primary px-4 py-2.5 text-sm font-semibold text-white shadow transition disabled:opacity-50"
        >
          Send
        </button>
      </form>
      {voiceNote && (
        <p role="status" className="px-4 pb-3 text-xs leading-snug text-amber-200">
          🎙️ {voiceNote}
        </p>
      )}
    </div>
  );
}
