# Lafiya v1 demo slice — record → draft → correct → store pair

A small **local** demo (localhost only, standard-library Python only, no new
dependencies) proving one loop for English and Hausa:

1. a recording arrives (browser microphone recording, converted in the page
   to a 16 kHz wav, **or** an uploaded 16 kHz wav file),
2. a frozen machine model makes a **draft** (operator-run CLI, below — no
   model runs on this laptop),
3. a person corrects the draft on the correction page,
4. the corrected pair (audio + draft + correction + model/decoding metadata)
   is stored locally under `pairs/<pair_id>/` on drive D, can be listed and
   retrieved, and can be deleted.

This is a demo with **test clips only**: the two acceptance clips are public
radio-derived test audio from `.agent/T60-audio/16k/` (`en_00.wav`,
`ha_00.wav`). They are not synthetic field data and not volunteer audio. Test
corrections submitted by the automated test are the T60 manifest references,
labelled `demo-test` — never an expert or human-verified correction.

## Handover instructions — for Lafiya's workers (starting package)

We are giving Lafiya a working starting point, with these instructions. When
workers later record English and Hausa sessions, correct the drafts, and
save/upload the corrected pairs, experts will retrain from those pairs for
Lafiya. But right now, the goal is to give them a model they can start with.

**The starting models (provided as-is, frozen — they do not change by
themselves):**

- **English starting draft:** generic `whisper-large-v3`.
- **Hausa starting draft:** BuzzASR.
- A retrained Hausa model (XLSR, ticket T83) was tested and did **not** beat
  the BuzzASR starting draft, so it is **not** part of this starting package.
  Do not expect it, and do not use it.

**How one session flows:**

1. Record the session, or upload its clip (16 kHz wav).
2. The machine makes a draft transcript. **The draft is a draft to correct,
   not the truth.** This is especially true in Hausa: the Hausa draft fails
   the ≤20% quality mark (about 59.7% of words wrong), so check every word.
3. Listen/read back, and correct the draft until it says what was actually
   said. Save the pair (audio + draft + your corrected text). Both the draft
   and your correction are kept, word for word.
4. Later, the saved corrected pairs — after a speaker/expert has checked
   them — become the material experts retrain from. A retrained model is
   swapped in **only** when it beats the starting draft on held-out,
   checked pairs. Until then, you keep correcting the starting draft.

### Handover gaps — please read (what this package does NOT do yet)

- **(a) No upload route yet.** In this build there is **no external
  upload/receiver**: pairs are stored **locally only**, on this machine.
  "Save/upload" in step 4 above is the later, agreed route — it does not
  exist in this demo and must not be improvised.
- **(b) Do not collect real session audio yet.** Real worker/client session
  audio must **not** be uploaded or collected until the consent gate is
  written and agreed: consent, retention period, deletion route, and
  who-may-listen. This build uses synthetic/test clips only.
- **(c) Retraining is later, and expert-run.** Experts retrain from checked
  corrected pairs in a separate later step. Workers do not retrain, and no
  retraining happens automatically from saving pairs.

## Draft labelling — read this first

- **English draft:** generic `openai/whisper-large-v3`, frozen. Measured
  about 9.3% word errors on the aligned English test clips (T68).
- **Hausa draft:** `BuzzASR/hausa`, frozen. Best measured Hausa draft so far
  at about **59.7% word errors — it fails the ≤20% mark** (T76). The Hausa
  draft is a draft to correct, **not transcription truth**. Expect to fix a
  lot, including Hausa hooked-letter spellings.
- Both draft and correction are kept verbatim in `pair.json`, so the edit
  distance between them can be scored later.

## Run it

```bat
REM 1. start the local server (pinned interpreter, localhost only)
.venv\Scripts\python.exe integrations\speech\demo\server.py
REM open http://127.0.0.1:8765
```

Then, on the page: choose a language → upload a 16 kHz wav (or record with
the microphone button) → run the draft CLI (below) → paste the draft JSON →
check/correct the text → Save correction. Pairs list on the page can be
deleted individually.

### Get a draft (operator-run CLI — the known limitation)

Drafts do **not** come from the server or this laptop. An operator runs, from
Windows:

```bat
.venv\Scripts\python.exe integrations\speech\demo\draft_colab.py --clip .agent\T60-audio\16k\en_00.wav --language en
.venv\Scripts\python.exe integrations\speech\demo\draft_colab.py --clip .agent\T60-audio\16k\ha_00.wav --language ha --stop
```

This drives the official Colab CLI in Ubuntu (WSL2, `~/t76/venv`), allocates
or reuses **one** free T4 session, runs the pinned frozen model **inside
Colab only** (model weights are never downloaded to this laptop, Ubuntu
scratch, or the repo), and banks the draft JSON under `drafts/` here (plus
the scratch copy `~/t76/t85/` in Ubuntu). `--stop` on the last call stops the
session cleanly. **Limitation:** until a draft engine is wired to the server,
a human operator must run this CLI per clip and paste/import the JSON. If
Colab ever prompts for a sign-in paste-code, stop, clean up, and do that
browser step as the account owner — do not improvise another draft engine.

Pinned decoding (banked verbatim in every draft JSON):

- Hausa: `BuzzASR/hausa` @ `92e36f9695caf3a2bd36059500042751c90418ea`, fp16,
  `num_beams=1, no_repeat_ngram_size=3, repetition_penalty=1.2`, no language
  argument (T76).
- English: `openai/whisper-large-v3`, fp16, explicit `language="en"`,
  `task="transcribe"` (T68). T68 recorded no revision hash for this model, so
  the CLI records the revision resolved at run time in the session.

### Automated test

```bat
.venv\Scripts\python.exe integrations\speech\demo\test_loop.py
```

Requires the two banked draft JSONs in `drafts/` (from the CLI above). It
starts the server itself, runs upload → draft import → correction save →
retrieve (all ADR-30 fields present, 16 kHz wav on disk, draft ≠ correction
preserved) for `en_00` and `ha_00`, then uploads a third duplicate pair,
deletes it, and verifies it is gone (404 and folder removed). It also checks
a non-16 kHz upload is rejected.

## Store layout and fields

`pairs/` is git-ignored (see `.gitignore`). One folder per pair:

```
pairs/<pair_id>/audio.wav    16 kHz wav as uploaded (non-16 kHz rejected, never resampled)
pairs/<pair_id>/pair.json    the pair record
```

`pair.json` fields: `pair_id`, `language` (`en`/`ha`), `draft`,
`corrected_text`, `model_id`, `revision`, `decoding`, `correction_source`,
`eligible_for_training`, `consent_flag`, `created_at`, `source_clip_name`
(plus a server `status`).

## Training eligibility and the consent gate

Pairs from this demo carry `correction_source: demo-test`,
`eligible_for_training: false`, `consent_flag: synthetic-test`. They are
**not eligible for training**. No real user audio may be collected until
consent + retention period + deletion route + who-may-listen are written and
agreed — the whole record→correct→store loop sits behind that gate. Later
retraining is expert-run, on expert-checked corrected pairs only, and is a
separate future step; nothing here retrains anything.

## Endpoints (localhost)

`GET /` page · `POST /api/pairs` (raw wav body, `X-Language`, `X-Filename`
headers) · `POST /api/pairs/<id>/draft` · `POST /api/pairs/<id>/correction` ·
`GET /api/pairs` · `GET /api/pairs/<id>` · `GET /api/pairs/<id>/audio` ·
`DELETE /api/pairs/<id>`

## Mic recording — honesty note

The browser microphone path (MediaRecorder → in-page conversion to 16 kHz
wav → upload) is built and **computer-checked with a fake microphone
device** (T113): the happy path stores a genuine 16 kHz mono wav through
the page's own code, a refused permission now shows a plain-words message
instead of failing silently, and making a new recording clears any
earlier-selected file so the recording — not the old file — is what gets
uploaded. The automated test still exercises the file-upload path only;
it never touches the microphone.

**The real-phone test is still pending.** Until the owner runs
`MIC-TEST.md` on a real Android phone, "the mic path works on a phone" is
**not established** — the computer check used a synthetic fake-device
tone, not speech, a real permission prompt, or speaker playback.
Phone browsers offer the microphone only on secure pages (https, or
localhost on the phone itself), which is why `MIC-TEST.md` forwards the
laptop's localhost server to the phone by USB; the server still binds
localhost only, and no real audio may be collected until the consent gate
above is written and agreed.
