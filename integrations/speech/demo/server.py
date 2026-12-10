"""T85 v1 demo slice: stdlib-only local server for record -> draft -> correct -> store.

Binds to localhost only. No framework, no build step, no dependencies beyond
the Python standard library. Pairs are stored under pairs/<pair_id>/ next to
this file (drive D in this project), each with a 16 kHz wav and a pair.json
carrying the ADR-30 artifact fields. Drafts and corrections are both kept
verbatim. Pairs created by this demo are flagged correction_source=demo-test,
eligible_for_training=false, consent_flag=synthetic-test: they are NOT
eligible for training until a speaker has checked the correction and the
consent gate is written and agreed.

Endpoints:
  GET    /                              correction page (index.html)
  POST   /api/pairs                     upload a clip (raw wav body,
                                        headers X-Language: en|ha,
                                        X-Filename: <name>.wav)
  POST   /api/pairs/<id>/draft          import a draft JSON
                                        {draft, model_id, revision, decoding, language}
  POST   /api/pairs/<id>/correction     save {corrected_text}
  GET    /api/pairs                     list pairs
  GET    /api/pairs/<id>                full pair record (pair.json)
  GET    /api/pairs/<id>/audio          the stored wav
  DELETE /api/pairs/<id>                delete the pair folder

Non-16 kHz uploads are rejected (400), never silently resampled.
"""
import io
import json
import os
import re
import shutil
import uuid
import wave
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAIRS_DIR = Path(os.environ.get("DEMO_PAIRS_DIR", HERE / "pairs"))
PAGE = HERE / "index.html"
HOST = os.environ.get("DEMO_HOST", "127.0.0.1")
PORT = int(os.environ.get("DEMO_PORT", "8765"))
REQUIRED_FIELDS = [
    "pair_id", "language", "draft", "corrected_text", "model_id", "revision",
    "decoding", "correction_source", "eligible_for_training", "consent_flag",
    "created_at", "source_clip_name",
]
PAIR_RE = re.compile(r"^/api/pairs/([0-9a-f]{16,32})(/(draft|correction|audio))?$")


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def check_wav_16k(data):
    """Return (ok, detail). Parses the wav header; never resamples."""
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            sr = w.getframerate()
            n = w.getnframes()
            ch = w.getnchannels()
    except Exception as exc:  # wave.Error, EOFError
        return False, f"not a readable wav: {exc}"
    if sr != 16000:
        return False, f"wav is {sr} Hz, not 16000 Hz; rejected, not resampled"
    if n == 0:
        return False, "wav has no frames"
    return True, f"ok: 16000 Hz, {ch} channel(s), {n} frames"


def pair_dir(pair_id):
    return PAIRS_DIR / pair_id


def load_pair(pair_id):
    p = pair_dir(pair_id) / "pair.json"
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def save_pair(record):
    d = pair_dir(record["pair_id"])
    d.mkdir(parents=True, exist_ok=True)
    (d / "pair.json").write_text(
        json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")


def new_record(language, source_clip_name):
    return {
        "pair_id": uuid.uuid4().hex,
        "language": language,
        "draft": "",
        "corrected_text": "",
        "model_id": "",
        "revision": "",
        "decoding": {},
        "correction_source": "demo-test",
        "eligible_for_training": False,
        "consent_flag": "synthetic-test",
        "created_at": now_iso(),
        "source_clip_name": source_clip_name,
        "status": "uploaded",
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "LafiyaDemo/1.0"

    def log_message(self, fmt, *args):
        print(f"[{self.command}] {self.path} :: {fmt % args}", flush=True)

    def _send(self, code, body, ctype="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def _json_body(self):
        raw = self._body()
        try:
            return json.loads(raw.decode("utf-8")) if raw else {}, None
        except Exception as exc:
            return None, f"invalid JSON body: {exc}"

    # -- routes ------------------------------------------------------------
    def do_GET(self):
        if self.path in ("/", "/index.html"):
            if not PAGE.exists():
                return self._send(500, {"error": "index.html missing"})
            return self._send(200, PAGE.read_bytes(), "text/html; charset=utf-8")
        if self.path == "/api/pairs":
            out = []
            if PAIRS_DIR.exists():
                for d in sorted(PAIRS_DIR.iterdir()):
                    rec = load_pair(d.name) if d.is_dir() else None
                    if rec:
                        out.append(rec)
            return self._send(200, {"pairs": out})
        m = PAIR_RE.match(self.path.split("?")[0])
        if m:
            rec = load_pair(m.group(1))
            if rec is None:
                return self._send(404, {"error": "pair not found"})
            if m.group(3) == "audio":
                wav = pair_dir(m.group(1)) / "audio.wav"
                if not wav.exists():
                    return self._send(404, {"error": "audio missing"})
                return self._send(200, wav.read_bytes(), "audio/wav")
            return self._send(200, rec)
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/api/pairs":
            return self._upload()
        m = PAIR_RE.match(path)
        if m and m.group(3) in ("draft", "correction"):
            rec = load_pair(m.group(1))
            if rec is None:
                return self._send(404, {"error": "pair not found"})
            data, err = self._json_body()
            if err:
                return self._send(400, {"error": err})
            if m.group(3) == "draft":
                return self._import_draft(rec, data)
            return self._save_correction(rec, data)
        return self._send(404, {"error": "not found"})

    def do_DELETE(self):
        m = PAIR_RE.match(self.path.split("?")[0])
        if m and m.group(3) is None:
            d = pair_dir(m.group(1))
            if not d.exists():
                return self._send(404, {"error": "pair not found"})
            shutil.rmtree(d)
            return self._send(200, {"deleted": m.group(1)})
        return self._send(404, {"error": "not found"})

    # -- handlers ----------------------------------------------------------
    def _upload(self):
        language = (self.headers.get("X-Language") or "").strip().lower()
        if language not in ("en", "ha"):
            return self._send(400, {"error": "X-Language must be en or ha"})
        filename = Path(self.headers.get("X-Filename") or "clip.wav").name
        data = self._body()
        if not data:
            return self._send(400, {"error": "empty upload body"})
        ok, detail = check_wav_16k(data)
        if not ok:
            return self._send(400, {"error": detail})
        rec = new_record(language, filename)
        d = pair_dir(rec["pair_id"])
        d.mkdir(parents=True, exist_ok=True)
        (d / "audio.wav").write_bytes(data)
        save_pair(rec)
        rec["wav_check"] = detail
        return self._send(201, rec)

    def _import_draft(self, rec, data):
        draft = data.get("draft")
        if not isinstance(draft, str) or not draft.strip():
            return self._send(400, {"error": "draft text (non-empty string) required"})
        lang = data.get("language") or rec["language"]
        if lang != rec["language"]:
            return self._send(400, {"error": f"draft language {lang!r} != pair language {rec['language']!r}"})
        rec["draft"] = draft
        rec["model_id"] = str(data.get("model_id") or "")
        rec["revision"] = str(data.get("revision") or "")
        rec["decoding"] = data.get("decoding") or {}
        rec["status"] = "draft_imported"
        save_pair(rec)
        return self._send(200, rec)

    def _save_correction(self, rec, data):
        text = data.get("corrected_text")
        if not isinstance(text, str) or not text.strip():
            return self._send(400, {"error": "corrected_text (non-empty string) required"})
        if not rec.get("draft"):
            return self._send(400, {"error": "import a draft before saving a correction"})
        rec["corrected_text"] = text
        # Demo pairs are never silently promoted: a test correction stays a
        # test correction and stays ineligible for training.
        rec["correction_source"] = str(data.get("correction_source") or "demo-test")
        rec["eligible_for_training"] = False
        rec["consent_flag"] = "synthetic-test"
        rec["status"] = "corrected"
        rec["corrected_at"] = now_iso()
        save_pair(rec)
        return self._send(200, rec)


def main():
    PAIRS_DIR.mkdir(parents=True, exist_ok=True)
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"demo server on http://{HOST}:{PORT}  pairs_dir={PAIRS_DIR}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
