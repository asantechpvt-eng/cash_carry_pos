# Piper TTS service (Avatar Phase 2B; bilingual since 19 Oct 2026)

Self-hosted, free, offline text-to-speech for the Asan avatar's
spoken alerts and chat replies. Zero recurring cost; the voice
models are static files.

## Voices

- **ur_PK-fasih-medium** — the only male Urdu voice in the
  official Piper catalog (rhasspy/piper-voices). Male, medium
  quality, 22050 Hz sample rate, MIT-licensed voice model.
  File: `ur_PK-fasih-medium.onnx` (63.5 MB) + `.onnx.json`.
  Download into the service's `/data` volume from
  `https://huggingface.co/rhasspy/piper-voices/resolve/main/ur/ur_PK/fasih/medium/`
  (both files, same names).
- **en_US-lessac-medium** (OPTIONAL, added 19 Oct 2026 for the
  English spoken announcements) — free English voice from the
  same catalog. Files: `en_US-lessac-medium.onnx` (~60 MB) +
  `.onnx.json`, from
  `https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/`
  — drop both into the same `/data` volume (path overridable via
  `PIPER_EN_MODEL`) and restart the container; `/health` then
  lists `"en"` in its `voices`. **Until the model is seeded,
  English synthesis answers 501 and the app automatically uses
  the browser's English voice instead** — nothing breaks, and no
  announcement is ever faked through the Urdu voice.
- Feasibility measured 18 Oct 2026 on the production VPS
  (4 vCPU): warm synthesis of a typical alert sentence takes
  **0.13–0.28 s** for ~3 s of audio (real-time factor ~0.05–0.10);
  the container idles around 235 MiB RAM with a 1 GiB cap.
- Each voice reads **its own language**. Roman Urdu / Latin text
  sent to the Urdu voice is spelled out letter by letter by
  design of the espeak phonemizer, so the app routes by language
  (lib/speech-text.ts `speechPathFor`): Urdu script → Urdu voice,
  English → English voice (or the browser's en voice), Roman Urdu
  → the browser's ur-PK voice.

## API

- `GET /health` → `{"ok": true, "voices": ["ur"]}` (`"en"` joins
  the list once the English model is seeded).
- `POST /synthesize` `{"text": "…", "lang": "en"|"ur"}` (≤ 800
  chars) → `audio/wav` + `X-Synth-Ms` header. A missing `lang`
  falls back to script detection. When the requested voice is
  not loaded: `501 {"error": "voice_not_available"}`. Other
  errors are 4xx/5xx JSON.

## Running

Standalone (dev/proof):

```bash
docker build -t asantech-piper infra/piper
docker run -d --name piper --memory 1g \
  -p 127.0.0.1:55001:55001 \
  -v piper-data:/data asantech-piper
```

Then set `PIPER_TTS_URL=http://<host>:55001` in the app's
environment (compose passthrough is already wired in
docker-compose.yml). When this joins the compose stack, run it
as a `piper` service on `posnet` and set
`PIPER_TTS_URL=http://piper:55001`.

## App contract

`POST /api/ai/tts` (signed-in, `ai` feature) proxies here.
Unset `PIPER_TTS_URL` → the route answers 503 and clients fall
back to browser speech; a Piper failure → 502, same fallback.
Speech is an enhancement only — nothing in the POS depends on it.
