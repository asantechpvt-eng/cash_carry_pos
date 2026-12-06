import io
import json
import os
import sys
import time
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer

from piper import PiperVoice

# Voices (guide/voice conversion, 19 Oct 2026): the Urdu voice is
# the primary model (argv[1], as before). An ENGLISH voice is
# loaded too when its model file is present on the volume —
# default path /data/en_US-lessac-medium.onnx, overridable with
# PIPER_EN_MODEL. When the English model is absent the server
# still starts and answers /synthesize for English with 501
# voice_not_available, so the app falls back to the browser's
# English voice instead of failing. See README.md for how to seed
# the free en_US-lessac-medium model.
MODEL = sys.argv[1] if len(sys.argv) > 1 else "/data/ur_PK-fasih-medium.onnx"
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 55001
EN_MODEL = os.environ.get("PIPER_EN_MODEL", "/data/en_US-lessac-medium.onnx")

t0 = time.time()
voice_ur = PiperVoice.load(MODEL)
print(f"ur voice loaded in {time.time() - t0:.2f}s", flush=True)

voice_en = None
if os.path.exists(EN_MODEL):
    try:
        t0 = time.time()
        voice_en = PiperVoice.load(EN_MODEL)
        print(f"en voice loaded in {time.time() - t0:.2f}s", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"en voice failed to load ({exc}); English stays 501", flush=True)
else:
    print(f"no English model at {EN_MODEL}; English stays 501", flush=True)

VOICES = {"ur": voice_ur, "en": voice_en}


def synth(v: PiperVoice, text: str) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_file:
        v.synthesize_wav(text, wav_file)
    return buf.getvalue()


def has_arabic_script(text: str) -> bool:
    return any("\u0600" <= ch <= "\u06ff" for ch in text)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):  # keep logs quiet
        pass

    def do_GET(self):
        if self.path == "/health":
            body = json.dumps(
                {
                    "ok": True,
                    "voices": [k for k, v in VOICES.items() if v is not None],
                }
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        if self.path != "/synthesize":
            self.send_response(404)
            self.end_headers()
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length) or b"{}")
            text = str(payload.get("text", "")).strip()
            if not text:
                self.send_response(400)
                self.end_headers()
                return
            lang = str(payload.get("lang", "")).strip().lower()
            if lang not in ("en", "ur"):
                # No language pinned (older callers): Urdu script
                # goes to the Urdu voice, everything else English.
                lang = "ur" if has_arabic_script(text) else "en"
            v = VOICES.get(lang)
            if v is None:
                body = json.dumps(
                    {"error": "voice_not_available", "lang": lang}
                ).encode()
                self.send_response(501)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            start = time.time()
            audio = synth(v, text[:800])
            elapsed = time.time() - start
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(audio)))
            self.send_header("X-Synth-Ms", str(int(elapsed * 1000)))
            self.end_headers()
            self.wfile.write(audio)
        except Exception as exc:  # noqa: BLE001
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"error": str(exc)}).encode())


HTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
