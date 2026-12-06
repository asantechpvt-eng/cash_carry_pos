"use client";

// Avatar speech player (Phase 2B; language-aware since the
// guide-only conversion, 19 Oct 2026) — Piper first, browser
// fallback.
//
// speakText() is the one door for everything Asan says out loud:
// spoken alert announcements (AvatarCompanion) and chat replies
// (AgentChat). The text is cleaned by lib/speech-text.ts; the
// language decides the voice:
//   - Urdu script → the self-hosted Piper ur_PK voice via
//     POST /api/ai/tts.
//   - English → Piper's en_US voice when the model is seeded on
//     the server volume; when it is not, the route answers 502
//     TTS_VOICE_UNAVAILABLE, this module remembers that for the
//     session (per language) and the browser's en voice speaks
//     instead — English announcements never go silent for want of
//     the Piper model.
//   - Roman Urdu → the browser's ur-PK voice (Phase-1 behaviour).
// A 503 from the route means the server has no Piper configured
// at all: remembered for the session so a text-only deployment
// pays one failed request, not one per line.
//
// Playback never blocks or breaks the UI: every failure path ends
// in silence with the text already on screen, and the alert flow
// (bell/toast) never depends on speech at all. Subscribers get a
// {speaking, level} feed — the 3D avatar's lip-sync-lite reads it;
// `level` is real audio amplitude when the WebAudio analyser can
// run, a gentle synthetic pulse when it cannot (autoplay policy).

import {
  cleanTextForSpeech,
  guessSpeechLang,
  speechPathFor,
  type SpeechLang,
} from "./speech-text.ts";

export interface SpeechActivity {
  speaking: boolean;
  /** 0..1 mouth-drive level while speaking. */
  level: number;
}

const IDLE: SpeechActivity = { speaking: false, level: 0 };
let activity: SpeechActivity = IDLE;
const listeners = new Set<(a: SpeechActivity) => void>();

function emit(next: SpeechActivity): void {
  activity = next;
  listeners.forEach((fn) => {
    try {
      fn(next);
    } catch {
      /* a broken listener never breaks speech */
    }
  });
}

export function subscribeSpeechActivity(
  fn: (a: SpeechActivity) => void,
): () => void {
  listeners.add(fn);
  fn(activity);
  return () => {
    listeners.delete(fn);
  };
}

export function getSpeechActivity(): SpeechActivity {
  return activity;
}

/* ------------------------------ state ------------------------------ */

let piperKnownDown = false;
/** Languages the deployed Piper cannot serve this session (e.g.
 *  the English model is not seeded) — learned once from the
 *  route's 502, then those utterances go straight to the browser
 *  voice. Urdu working does not imply English works, and the
 *  reverse is true too. */
const piperDownLangs = new Set<SpeechLang>();
let audioEl: HTMLAudioElement | null = null;
let objectUrl: string | null = null;
let audioCtx: AudioContext | null = null;
let levelTimer: ReturnType<typeof setInterval> | null = null;
let speakSeq = 0;

function stopLevelTimer(): void {
  if (levelTimer) {
    clearInterval(levelTimer);
    levelTimer = null;
  }
}

/** Stop whatever is being said (mute pressed, new line starting,
 *  surface unmounting). Safe to call any time. */
export function stopSpeaking(): void {
  speakSeq++;
  stopLevelTimer();
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* no synth on this device */
  }
  if (audioEl) {
    try {
      audioEl.pause();
    } catch {
      /* already gone */
    }
    audioEl = null;
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
  if (activity.speaking) emit(IDLE);
}

function startSyntheticLevels(): void {
  stopLevelTimer();
  const started = Date.now();
  levelTimer = setInterval(() => {
    const t = (Date.now() - started) / 1000;
    const level = 0.38 + 0.3 * Math.abs(Math.sin(t * 7.3));
    emit({ speaking: true, level });
  }, 90);
}

function startAnalyserLevels(analyser: AnalyserNode): void {
  stopLevelTimer();
  const buf = new Uint8Array(analyser.fftSize);
  levelTimer = setInterval(() => {
    analyser.getByteTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i += 4) {
      const v = (buf[i] - 128) / 128;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / (buf.length / 4));
    emit({ speaking: true, level: Math.min(1, rms * 3.2) });
  }, 90);
}

/* ---------------------------- engines ------------------------------ */

function speakViaBrowser(text: string, lang: SpeechLang): void {
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const u = new SpeechSynthesisUtterance(text);
    // English text gets an English voice (the Phase-1 hardcode of
    // ur-PK for everything made English announcements come out in
    // an Urdu voice); Roman Urdu keeps ur-PK; Urdu script reaching
    // the browser (Piper down) keeps ur-PK as its best match.
    u.lang = lang === "en" ? "en-US" : "ur-PK";
    try {
      const voices = synth.getVoices();
      const want = lang === "en" ? /^en/i : /^ur/i;
      const voice = voices.find((v) => want.test(v.lang));
      if (voice) u.voice = voice;
    } catch {
      /* voice list unavailable — the lang tag still applies */
    }
    u.rate = 1.02;
    const seq = speakSeq;
    u.onstart = () => {
      if (seq === speakSeq) startSyntheticLevels();
    };
    u.onend = u.onerror = () => {
      if (seq !== speakSeq) return;
      stopLevelTimer();
      emit(IDLE);
    };
    emit({ speaking: true, level: 0.3 });
    synth.speak(u);
  } catch {
    emit(IDLE);
  }
}

async function speakViaPiper(
  text: string,
  lang: SpeechLang,
  seq: number,
): Promise<boolean> {
  let blob: Blob;
  try {
    const res = await fetch("/api/ai/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, lang: lang === "ur" ? "ur" : "en" }),
    });
    if (res.status === 503) {
      // Server has no Piper configured — remember for the session.
      piperKnownDown = true;
      return false;
    }
    if (!res.ok) {
      // 502 TTS_VOICE_UNAVAILABLE: Piper is up but this language's
      // model is not seeded — remember per language so the browser
      // voice takes over without a failed fetch per announcement.
      // (A plain TTS_FAILED 502 is transient: fall back for this
      // utterance only.)
      if (res.status === 502) {
        try {
          const data = (await res.json()) as { code?: unknown };
          if (data?.code === "TTS_VOICE_UNAVAILABLE") {
            piperDownLangs.add(lang);
          }
        } catch {
          /* body unreadable — treat as transient */
        }
      }
      return false;
    }
    blob = await res.blob();
  } catch {
    return false;
  }
  if (seq !== speakSeq) return true; // superseded while fetching
  try {
    objectUrl = URL.createObjectURL(blob);
    const el = new Audio(objectUrl);
    audioEl = el;
    let analyser: AnalyserNode | null = null;
    try {
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (Ctx) {
        audioCtx ??= new Ctx();
        if (audioCtx.state === "suspended") void audioCtx.resume();
        if (audioCtx.state === "running") {
          const src = audioCtx.createMediaElementSource(el);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          src.connect(analyser);
          analyser.connect(audioCtx.destination);
        }
      }
    } catch {
      analyser = null; // plain element playback still works
    }
    const finish = () => {
      if (seq !== speakSeq) return;
      stopLevelTimer();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
      if (audioEl === el) audioEl = null;
      emit(IDLE);
    };
    el.onended = finish;
    el.onerror = finish;
    emit({ speaking: true, level: 0.3 });
    if (analyser) startAnalyserLevels(analyser);
    else startSyntheticLevels();
    await el.play();
    return true;
  } catch {
    // Autoplay policy or decode failure — stay silent, text is up.
    if (seq === speakSeq) {
      stopLevelTimer();
      emit(IDLE);
    }
    return true; // Piper DID answer; don't double-speak via browser
  }
}

/** Say one line out loud. Fire-and-forget by design — callers gate
 *  on the user's voice pref + global mute before calling.
 *  `opts.lang` pins the language when the caller knows it (spoken
 *  announcements are built from templates in the device's chosen
 *  language); without it the language is guessed from the text, so
 *  a chat reply is spoken in the language it was written in. */
export function speakText(raw: string, opts?: { lang?: SpeechLang }): void {
  if (typeof window === "undefined") return;
  const text = cleanTextForSpeech(raw);
  if (!text) return;
  stopSpeaking();
  const seq = speakSeq;
  const lang: SpeechLang = opts?.lang ?? guessSpeechLang(text);
  const path = speechPathFor(text, { knownDown: piperKnownDown, downLangs: piperDownLangs }, lang);
  if (path === "browser") {
    speakViaBrowser(text, lang);
    return;
  }
  void speakViaPiper(text, lang, seq).then((ok) => {
    if (!ok && seq === speakSeq) speakViaBrowser(text, lang);
  });
}
