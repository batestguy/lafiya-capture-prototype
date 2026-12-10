"""T85 remote draft runner: executes INSIDE a Colab session only.

Runs one pinned frozen draft model on one uploaded 16 kHz clip and writes
/content/t85/draft.json: {draft, model_id, revision, decoding, language}.
Adapted from integrations/speech/kaggle-asr/eval_specialists_colab.py
(structure, fp16 input cast, wav loader); that file is not modified.

Selection via env (colab exec runs the file in a kernel, argv is the CLI's):
  T85_LANGUAGE   en | ha
  T85_CLIP_NAME  e.g. en_00.wav (already uploaded to /content/en_00.wav)

Pins:
  ha: BuzzASR/hausa @ 92e36f9695caf3a2bd36059500042751c90418ea, fp16,
      num_beams=1, no_repeat_ngram_size=3, repetition_penalty=1.2,
      NO language= argument (T76, per the model README).
  en: openai/whisper-large-v3, fp16, language="en", task="transcribe"
      (T68 transcribe.py). T68 recorded NO revision hash for this model;
      revision=None is passed and the resolved commit is recorded in the
      draft JSON when the loaded model exposes it. No substitute model.
Weights stay in the Colab session; nothing is downloaded to the laptop
except the small draft JSON.
"""
import gc
import json
import os
import time
import traceback
import wave
from pathlib import Path

import numpy as np
import torch

OUT = Path("/content/t85")  # created by this script below (mkdir parents)
AUDIO = Path("/content")  # uploads land in the existing /content root; no subdir needed
T0 = time.time()

MODELS = {
    "ha": {
        "model_id": "BuzzASR/hausa",
        "revision": "92e36f9695caf3a2bd36059500042751c90418ea",
        "generate_kwargs": {
            "num_beams": 1,
            "no_repeat_ngram_size": 3,
            "repetition_penalty": 1.2,
        },
    },
    "en": {
        "model_id": "openai/whisper-large-v3",
        "revision": None,  # T68 pinned no hash; resolved hash recorded below
        "generate_kwargs": {"language": "en", "task": "transcribe"},
    },
}


def log(msg):
    print(f"[{time.time()-T0:8.1f}s] {msg}", flush=True)


def load_wav_16k(path):
    with wave.open(str(path), "rb") as w:
        sr, n, ch, sw = w.getframerate(), w.getnframes(), w.getnchannels(), w.getsampwidth()
        raw = w.readframes(n)
    if sr != 16000:
        raise RuntimeError(f"ABORT: {path} is {sr} Hz, not 16000 Hz (server rejects non-16k too)")
    if sw == 2:
        a = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        a = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        a = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    if ch > 1:
        a = a.reshape(-1, ch).mean(axis=1)
    return a


def resolved_revision(model, pinned):
    if pinned:
        return pinned
    commit = getattr(getattr(model, "config", None), "_commit_hash", None)
    if commit:
        return str(commit)
    try:
        from huggingface_hub import HfApi
        info = HfApi().model_info(MODELS[LANG]["model_id"])
        if getattr(info, "sha", None):
            return str(info.sha)
    except Exception as exc:
        log(f"could not resolve revision via hub API: {exc}")
    return "unpinned-main-at-run (T68 recorded no revision)"


def load_model(cls, model_id, revision, device):
    kw = {"revision": revision} if revision else {}
    try:
        m = cls.from_pretrained(model_id, dtype=torch.float16, **kw)
    except TypeError:
        m = cls.from_pretrained(model_id, torch_dtype=torch.float16, **kw)
    return m.to(device)


LANG = os.environ.get("T85_LANGUAGE") or "ha"
CLIP_NAME = os.environ.get("T85_CLIP_NAME") or "ha_00.wav"

model = None
try:
    if LANG not in MODELS:
        raise SystemExit(f"T85_LANGUAGE must be en or ha, got {LANG!r}")
    spec = MODELS[LANG]
    device = "cuda" if torch.cuda.is_available() else "cpu"
    log(f"language={LANG} clip={CLIP_NAME} device={device} torch={torch.__version__}")
    if device != "cuda":
        raise RuntimeError("ABORT: no CUDA GPU in this Colab session; not running on CPU")
    log(f"gpu={torch.cuda.get_device_name(0)}")

    wav_path = AUDIO / CLIP_NAME
    if not wav_path.exists():
        raise FileNotFoundError(f"missing uploaded audio: {wav_path}")
    audio = load_wav_16k(wav_path)
    log(f"audio {len(audio)/16000.0:.2f}s")

    from transformers import AutoProcessor, WhisperForConditionalGeneration

    t = time.time()
    rev_kw = {"revision": spec["revision"]} if spec["revision"] else {}
    processor = AutoProcessor.from_pretrained(spec["model_id"], **rev_kw)
    log(f"processor loaded {time.time()-t:.1f}s")
    fe = processor.feature_extractor
    feats = np.asarray(fe(audio, sampling_rate=16000).input_features)
    feat = feats[0] if feats.ndim == 3 else feats

    t = time.time()
    model = load_model(WhisperForConditionalGeneration, spec["model_id"], spec["revision"], device)
    model.eval()
    log(f"model loaded {time.time()-t:.1f}s")

    with torch.no_grad():
        inp = torch.from_numpy(np.asarray(feat, dtype=np.float32)).unsqueeze(0).to(
            device=device, dtype=torch.float16)
        out = model.generate(input_features=inp, **spec["generate_kwargs"])
        text = processor.tokenizer.batch_decode(out, skip_special_tokens=True)[0].strip()

    draft = {
        "draft": text,
        "model_id": spec["model_id"],
        "revision": resolved_revision(model, spec["revision"]),
        "decoding": {
            **spec["generate_kwargs"],
            "dtype": "float16",
            "input_features_dtype": "float16",
            "task": spec["generate_kwargs"].get("task", "transcribe"),
        },
        "language": LANG,
        "clip": CLIP_NAME,
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "draft.json").write_text(json.dumps(draft, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"DRAFT_DONE chars={len(text)} revision={draft['revision']}")
except Exception:
    log(f"FAILED\n{traceback.format_exc()}")
    raise
finally:
    if model is not None:
        del model
    gc.collect()
    torch.cuda.empty_cache()
