import { NextResponse } from "next/server";
import {
  badRequest,
  readJson,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";
import {
  cleanTextForSpeech,
  containsUrduScript,
  SPEECH_MAX_CHARS,
} from "@/lib/speech-text";

// POST /api/ai/tts { text, lang? } — speak one line with the
// self-hosted Piper voices (Urdu ur_PK-fasih; English en_US-lessac
// when its model is seeded on the Piper volume — guide/voice
// conversion, 19 Oct 2026). The route is a thin, authenticated
// relay: signed-in users of a tenant with the `ai` feature only;
// the text is cleaned and capped here as well as on the client, so
// no caller can make the voice read essays or markdown. Piper
// lives OUTSIDE this app in its own container, configured by
// PIPER_TTS_URL (e.g. http://piper:55001) — unset means "no Piper
// on this deployment" and the route answers 503 so the client
// quietly uses its browser-voice fallback. A Piper that is up but
// lacks the requested language's model answers 501, mapped here
// to 502 TTS_VOICE_UNAVAILABLE so the client falls back to the
// browser voice FOR THAT LANGUAGE without marking Piper down.
// Any other Piper failure is a 502, never a 500: the client's
// contract is "audio, or a code that says use the fallback".
export async function POST(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "ai");
  if (featureDenied) return featureDenied;

  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const raw = typeof body.text === "string" ? body.text : "";
  if (!raw.trim()) return badRequest("text is required");
  if (raw.length > 2000) {
    return badRequest("text is too long (max 2000 characters)");
  }
  const text = cleanTextForSpeech(raw, SPEECH_MAX_CHARS);
  if (!text) return badRequest("nothing speakable in text");
  // Language: explicit from the client ("en" | "ur"); absent
  // (older clients) → Urdu when the text is Urdu script, else
  // English — the two voices Piper can serve.
  const lang =
    body.lang === "en" || body.lang === "ur"
      ? body.lang
      : containsUrduScript(text)
        ? "ur"
        : "en";

  const piperUrl = process.env.PIPER_TTS_URL?.trim().replace(/\/$/, "");
  if (!piperUrl) {
    return NextResponse.json(
      { code: "TTS_UNAVAILABLE", error: "Piper TTS is not configured" },
      { status: 503 },
    );
  }

  try {
    const res = await fetch(`${piperUrl}/synthesize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, lang }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 501) {
      return NextResponse.json(
        {
          code: "TTS_VOICE_UNAVAILABLE",
          error: `Piper has no ${lang} voice model on this deployment`,
        },
        { status: 502 },
      );
    }
    if (!res.ok) throw new Error(`piper answered ${res.status}`);
    const audio = await res.arrayBuffer();
    if (audio.byteLength === 0) throw new Error("piper returned no audio");
    return new NextResponse(audio, {
      status: 200,
      headers: {
        "Content-Type": res.headers.get("Content-Type") ?? "audio/wav",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { code: "TTS_FAILED", error: "Piper TTS did not answer" },
      { status: 502 },
    );
  }
}
