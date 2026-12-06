# Piper TTS service for AsanTech POS (Avatar Phase 2B).
# Self-hosted, free, offline speech synthesis — the natural-Urdu
# voice for Asan's spoken alerts and chat replies. The app reaches
# it via PIPER_TTS_URL (see docker-compose.yml); absent = browsers
# fall back to their own speechSynthesis voice.
FROM python:3.12-slim
WORKDIR /app
RUN pip install --no-cache-dir piper-tts==1.3.0
COPY server.py /app/server.py
# The voice model (.onnx + .onnx.json) lives on a volume at /data
# so it survives image rebuilds; see README.md for the download.
EXPOSE 55001
CMD ["python", "/app/server.py", "/data/ur_PK-fasih-medium.onnx", "55001"]
