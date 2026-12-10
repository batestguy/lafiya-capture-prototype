"""T85 acceptance harness: upload -> draft import -> correction -> retrieve -> delete.

Run with the pinned interpreter:
  .venv\\Scripts\\python.exe integrations\\speech\\demo\\test_loop.py

Uses one permitted English clip and one Hausa clip from .agent/T60-audio/16k/
(public radio-derived test audio — never described as synthetic field data or
volunteer audio), the operator-banked draft JSONs in drafts/<clip>.draft.json
(produced by draft_colab.py; this harness does not call Colab), submits the
T60 manifest reference text as a TEST correction (correction_source=demo-test,
never an expert/human-verified correction), verifies every ADR-30 field and
the 16 kHz wav on disk, then uploads a third duplicate pair, deletes it, and
verifies it is gone. Starts server.py itself on a free localhost port.
Standard library only.
"""
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
MANIFEST = REPO / ".agent" / "T60-audio" / "manifest.json"
AUDIO_DIR = REPO / ".agent" / "T60-audio" / "16k"
REQUIRED_FIELDS = [
    "pair_id", "language", "draft", "corrected_text", "model_id", "revision",
    "decoding", "correction_source", "eligible_for_training", "consent_flag",
    "created_at", "source_clip_name",
]
CASES = [("en", "en_00"), ("ha", "ha_00")]


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def call(base, method, path, body=None, headers=None):
    req = urllib.request.Request(base + path, method=method)
    data = None
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    if body is not None:
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        if not isinstance(body, bytes):
            req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, data=data, timeout=30) as r:
            return r.status, json.loads(r.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw or "{}")
        except Exception:
            return e.code, {"raw": raw}


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg, flush=True)
    if not cond:
        raise AssertionError(msg)


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")  # Hausa hooked letters crash cp1252 consoles
    manifest = {c["clip"]: c for c in json.loads(MANIFEST.read_text(encoding="utf-8"))["clips"]}
    # drafts must already be banked by the operator-run draft_colab.py
    drafts = {}
    for _lang, clip in CASES:
        p = HERE / "drafts" / f"{clip}.draft.json"
        check(p.exists(), f"banked draft JSON exists: {p}")
        drafts[clip] = json.loads(p.read_text(encoding="utf-8"))
        check(bool(drafts[clip].get("draft")), f"{clip}: draft text non-empty ({len(drafts[clip]['draft'])} chars)")
        check(drafts[clip].get("language") in ("en", "ha"), f"{clip}: draft language={drafts[clip].get('language')}")

    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = dict(os.environ, DEMO_PORT=str(port), DEMO_PAIRS_DIR=str(HERE / "pairs"))
    proc = subprocess.Popen([sys.executable, str(HERE / "server.py")], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        for _ in range(50):
            try:
                code, _ = call(base, "GET", "/api/pairs")
                if code == 200:
                    break
            except Exception:
                pass
            time.sleep(0.2)
        else:
            raise RuntimeError("server did not come up")

        kept = {}
        for lang, clip in CASES:
            wav_bytes = (AUDIO_DIR / f"{clip}.wav").read_bytes()
            code, rec = call(base, "POST", "/api/pairs", body=wav_bytes,
                             headers={"X-Language": lang, "X-Filename": f"{clip}.wav",
                                      "Content-Type": "audio/wav"})
            check(code == 201, f"{clip}: upload -> {code}")
            pid = rec["pair_id"]
            kept[clip] = pid

            code, rec = call(base, "POST", f"/api/pairs/{pid}/draft", body=drafts[clip])
            check(code == 200 and rec["draft"] == drafts[clip]["draft"], f"{clip}: draft imported verbatim -> {code}")

            correction = manifest[clip]["reference"]
            code, rec = call(base, "POST", f"/api/pairs/{pid}/correction",
                             body={"corrected_text": correction, "correction_source": "demo-test"})
            check(code == 200, f"{clip}: correction saved -> {code}")

            code, rec = call(base, "GET", f"/api/pairs/{pid}")
            check(code == 200, f"{clip}: pair retrieved -> {code}")
            for f in REQUIRED_FIELDS:
                check(f in rec and rec[f] not in (None,), f"{clip}: field present: {f}={rec[f]!r}"[:160])
            check(rec["language"] == lang, f"{clip}: language={rec['language']}")
            check(rec["draft"] == drafts[clip]["draft"], f"{clip}: draft preserved verbatim")
            check(rec["corrected_text"] == correction, f"{clip}: correction preserved verbatim")
            check(rec["draft"] != rec["corrected_text"], f"{clip}: draft != correction")
            check(rec["model_id"] == drafts[clip]["model_id"], f"{clip}: model_id={rec['model_id']}")
            check(str(rec["revision"]) == str(drafts[clip]["revision"]), f"{clip}: revision={rec['revision']}")
            check(rec["correction_source"] == "demo-test", f"{clip}: correction_source=demo-test")
            check(rec["eligible_for_training"] is False, f"{clip}: eligible_for_training=false")
            check(rec["consent_flag"] == "synthetic-test", f"{clip}: consent_flag=synthetic-test")
            check(rec["source_clip_name"] == f"{clip}.wav", f"{clip}: source_clip_name={rec['source_clip_name']}")

            wav_path = HERE / "pairs" / pid / "audio.wav"
            check(wav_path.exists(), f"{clip}: wav on disk {wav_path}")
            with wave.open(str(wav_path), "rb") as w:
                check(w.getframerate() == 16000, f"{clip}: stored wav is 16000 Hz")
            check(wav_path.read_bytes() == wav_bytes, f"{clip}: stored wav bytes identical to upload")

        # third duplicate pair: upload, import, delete, verify gone
        wav_bytes = (AUDIO_DIR / "en_00.wav").read_bytes()
        code, rec = call(base, "POST", "/api/pairs", body=wav_bytes,
                         headers={"X-Language": "en", "X-Filename": "en_00.wav",
                                  "Content-Type": "audio/wav"})
        check(code == 201, f"duplicate: upload -> {code}")
        dup_id = rec["pair_id"]
        code, _ = call(base, "POST", f"/api/pairs/{dup_id}/draft", body=drafts["en_00"])
        check(code == 200, f"duplicate: draft imported -> {code}")
        code, body = call(base, "DELETE", f"/api/pairs/{dup_id}")
        check(code == 200 and body.get("deleted") == dup_id, f"duplicate: deleted -> {code}")
        code, _ = call(base, "GET", f"/api/pairs/{dup_id}")
        check(code == 404, f"duplicate: GET after delete -> {code} (404 expected)")
        check(not (HERE / "pairs" / dup_id).exists(), "duplicate: pair folder gone from disk")
        code, lst = call(base, "GET", "/api/pairs")
        ids = [p["pair_id"] for p in lst.get("pairs", [])]
        check(dup_id not in ids and kept["en_00"] in ids and kept["ha_00"] in ids,
              "list: both kept pairs listed, duplicate absent")

        # non-16kHz rejection spot-check (header rewrite of a real clip)
        bad = bytearray(wav_bytes)
        bad[24:28] = (8000).to_bytes(4, "little")
        code, body = call(base, "POST", "/api/pairs", body=bytes(bad),
                          headers={"X-Language": "en", "X-Filename": "bad.wav",
                                   "Content-Type": "audio/wav"})
        check(code == 400, f"non-16kHz upload rejected -> {code}: {body.get('error')}")

        print("KEEP en_00 pair_id=" + kept["en_00"])
        print("KEEP ha_00 pair_id=" + kept["ha_00"])
        print("TEST_LOOP_PASS")
    finally:
        proc.terminate()
        try:
            out, _ = proc.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            out, _ = proc.communicate(timeout=10)
        print("--- server log (tail) ---")
        print("\n".join((out or "").splitlines()[-15:]))


if __name__ == "__main__":
    main()
