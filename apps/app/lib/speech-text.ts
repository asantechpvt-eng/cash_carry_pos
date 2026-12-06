// Speech text helpers — the PURE half of avatar voice (Phase 2B;
// language-aware since the guide-only conversion, 19 Oct 2026).
// Both the browser player (lib/tts.ts) and the server route
// (/api/ai/tts) clean text through here, so what Piper is asked to
// say is exactly what the browser fallback would say: no emoji, no
// markdown, no runaway length. Script detection picks the engine —
// the self-hosted Piper voices read Urdu SCRIPT (ur_PK-fasih) and,
// when the English model is seeded on the volume, English
// (en_US-lessac); Roman-Urdu text goes to the browser's
// speechSynthesis, whose ur-PK voice handles Latin script the way
// it always has (Phase 1).

/** Hard ceiling for one spoken utterance, characters. An alert line
 *  is ~50; a chat answer is capped so Asan never reads an essay. */
export const SPEECH_MAX_CHARS = 600;

const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu;

/** Strip everything that is for eyes, not ears: emoji, markdown
 *  (bold/italic/code/links/headers/bullets), stray control chars.
 *  Numbers, figures and punctuation survive — Piper and the browser
 *  both pace themselves on commas and full stops. Result is capped
 *  at `maxChars` on a word boundary where one exists. */
export function cleanTextForSpeech(
  text: string,
  maxChars: number = SPEECH_MAX_CHARS,
): string {
  // Control chars go, but \n / \r survive this first pass — the
  // line-leading markdown strips below anchor on them.
  let out = (text ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
  out = out.replace(EMOJI_RE, "");
  out = out
    // [label](url) → label
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // **bold** / __bold__ / *italic* / `code`
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    // line-leading markdown: headers, bullets, quotes, numbering
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*•>]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (out.length > maxChars) {
    const cut = out.slice(0, maxChars);
    const lastSpace = cut.lastIndexOf(" ");
    out = (lastSpace > maxChars * 0.6 ? cut.slice(0, lastSpace) : cut).trim();
  }
  return out;
}

const URDU_SCRIPT_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/** True when the text carries Arabic-script characters (Urdu
 *  script). Digits and punctuation don't count either way. */
export function containsUrduScript(text: string): boolean {
  return URDU_SCRIPT_RE.test(text ?? "");
}

export type SpeechPath = "piper" | "browser";

/** The language an utterance is in, for engine/voice selection.
 *  "ur" = Urdu script (Piper's ur_PK voice); "en" = English (Piper's
 *  en_US voice when seeded, else the browser's en voice); "roman" =
 *  Roman Urdu (browser ur-PK voice, as Phase 1). Callers that KNOW
 *  the language (spoken announcements, built from templates) pass
 *  it explicitly; chat replies go through guessSpeechLang. */
export type SpeechLang = "en" | "ur" | "roman";

const ROMAN_URDU_HINTS =
  /\b(hai|hain|ka|ki|ke|ko|mein|ne|se|aur|kya|nahi|kar|raha|rahi|aap|hum|ye|wo|bhi|toh|par|liye|wala|wali|ho|tha|thi|jayega|karein|batao|dekho|gaya|hua)\b/i;

/** Best-effort language of a chat reply, from its own text: Urdu
 *  script wins outright; otherwise Roman-Urdu hint words mark it
 *  roman; anything else is treated as English. Mirrors the server's
 *  answer-language detection (lib/ai/facts.ts detectLang) closely
 *  enough for voice choice — the WRITTEN answer's language is the
 *  server's job, never guessed here for display. */
export function guessSpeechLang(text: string): SpeechLang {
  if (containsUrduScript(text)) return "ur";
  return ROMAN_URDU_HINTS.test(text ?? "") ? "roman" : "en";
}

/** Which engine should speak this (already-cleaned) text.
 *  - lang "ur" / Urdu-script text → Piper (its natural voice).
 *  - lang "en" → Piper too (the English voice), so announcements
 *    sound the same on every device; when the English model is not
 *    seeded, lib/tts.ts learns that from the server's 502 and falls
 *    back to the browser's en voice without retrying Piper.
 *  - Roman Urdu → the browser path (feeding Piper Latin script
 *    makes it spell letters).
 *  When Piper is known unreachable for this session (per language),
 *  everything for that language takes the browser path. */
export function speechPathFor(
  cleanedText: string,
  piper: { knownDown: boolean; downLangs?: ReadonlySet<SpeechLang> },
  lang?: SpeechLang,
): SpeechPath {
  if (!cleanedText) return "browser";
  if (piper.knownDown) return "browser";
  const effective: SpeechLang = lang ?? guessSpeechLang(cleanedText);
  if (piper.downLangs?.has(effective)) return "browser";
  if (effective === "roman") return "browser";
  return "piper";
}
