"""Private Compose service. Accept one bounded mono PCM clip at a time."""
from http.server import HTTPServer, BaseHTTPRequestHandler
import json
import numpy as np
from faster_whisper import WhisperModel

model = WhisperModel("model", device="cpu", compute_type="int8", cpu_threads=5, local_files_only=True)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200 if self.path == "/healthz" else 404)
        self.end_headers()

    def do_POST(self):
        size = int(self.headers.get("Content-Length", 0))
        language = self.headers.get("X-Speech-Language", "auto")
        if language not in ("auto", "ms", "en"):
            return self.send_error(400)
        if self.path != "/transcribe" or not 640 <= size <= 9_600_000 or size % 640:
            return self.send_error(400)
        try:
            data = self.rfile.read(size)
            if len(data) != size:
                return self.send_error(400)
            samples = np.frombuffer(data, dtype="<i2").astype(np.float32)
            samples -= samples.mean()
            # A single knock should not set the gain for the whole recording.
            samples /= max(128, np.percentile(np.abs(samples), 99.95)*1.2)
            np.clip(samples, -1, 1, out=samples)
            if language == "auto":
                # Keep short Malay phrases from being decoded as Indonesian.
                _, info = model.transcribe(samples[:480000], beam_size=1)
                scores = dict(info.all_language_probs or [])
                language = "en" if scores.get("en",0) > scores.get("ms",0)+scores.get("id",0) else "ms"
            segments, _ = model.transcribe(
                samples, language=language, task="transcribe", beam_size=5,
                temperature=0, vad_filter=True, condition_on_previous_text=False,
                vad_parameters={"min_silence_duration_ms":650,"speech_pad_ms":350},
                initial_prompt=("Malaysian English and Bahasa Melayu Malaysia. "
                                "Patient, nurse, pain, medication, vital signs, "
                                "pesakit, jururawat, sakit, ubat, air suam."),
                hotwords="patient patients pesakit jururawat medication")
            text = " ".join(s.text.strip() for s in segments).strip()
            payload = json.dumps({"text":text}).encode()
        except Exception:
            return self.send_error(503)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

HTTPServer(("0.0.0.0", 8090), Handler).serve_forever()
