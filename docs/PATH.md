# Lafiya — the path from here

**Status date: 11 December 2026.** This is the single forward path. It covers
only what is new since `docs/ROADMAP.md` (the stage-by-stage plan, still the
record for stages 0b–11); it does not repeat that plan or the measurements in
`HANDOFF.md`. Decisions are in `DECISIONS.md` (ADR 30, 32–36).

## Where we are (11 December 2026)

- **Phone app (the capture product): live and installed** on the owner's
  Android phone; its deployed endpoint is still a placeholder that counts
  posts and stores nothing. Aggregate pushes to the public DHIS2 demo are a
  separate script and finished as-is (30 of 30 accepted on 1 and 2 Dec 2026;
  `logs/dhis2_push.log`).
- **Dashboard: single HTML file built and reviewed** — `dashboard/lafiya-dashboard.html`
  built by `dashboard/build_html.py` (T104–T106, ADR 34); the interim Streamlit
  dashboard was removed on the owner's instruction (T108, ADR 35), so this file
  is the only dashboard and the dashboard of record. No screen-reader audit has run.
- **Front door: built, reviewed and wording-fixed, committed and published
  on the owner's explicit instruction, 11 Dec 2026** —
  `front-door.html` at the project root (T110, reviewed T111, fixed T115).
  It only links to the other pieces; it embeds nothing and has no login.
- **Language page: local only, not deployed** (Stage 4; English and Pidgin
  sorted, Hausa/Yoruba/Igbo sent to a person; no screen-reader audit).
- **Recordings demo: local only** (`integrations/speech/demo/`); the microphone
  path is computer-checked with a fake device and the owner's real-phone test
  is still pending (`MIC-TEST.md`; T113).
- **Finished as-is, do not rebuild:** the DHIS2 push (above), the Google Form
  (a second capture tool for the same five fields, not a SurveyCTO export),
  the CSPro side folder (Lafiya does not use CSPro), and the Excel workbook.

## The end state, in words (ADR 36)

Workers record interviews in 10-minute staged batches in the phone app. The
transcription is shown to them; they listen, correct the words, and upload the
audio with its corrected transcription side by side. The owner alone trains
monthly from those corrected pairs and improves the model; workers fetch the
improved weights; the cycle repeats. **Workers do not train.** For v1 the
drafts are made owner-side (the measured phone-sized Hausa model scored 70.1%
wrong, so nothing phone-sized carries the draft yet); the retrained model
replaces the drafter only when it beats BuzzASR's 59.7% / 28.7% on held-out,
speaker-checked corrected pairs (ADR 30). The placement flips only under
ADR 36's flip condition: a browser model at or below 59.7% on held-out
speaker-checked Hausa at acceptable speed and battery, or owner-side
turnaround failing in practice.

## The phases, in order

Each phase names its entry condition, who acts (owner or agent), and its
done-test. Order note, stated plainly: the consent writing (P3) gates real
worker audio in P5 and P6, not the practice-clip tests in P1 and P2 — those
use test clips only and can run first.

### P0 — Commit today's files (done, 11 Dec 2026)

- **Entry:** this document and the readme updates are read back consistent.
- **Owner acted:** explicitly instructed the commit and publish on
  11 Dec 2026 (T117); the files listed under "Commit / clear list" below
  were committed together, including `front-door.html` **together with**
  `dashboard/lafiya-dashboard.html` and `dashboard/build_html.py`, so the
  front door's dashboard link resolves on a clean clone (T111 ship condition).
- **Agent acts:** committed and pushed on the owner's explicit instruction (T117).
- **Done when:** a clean clone opens `front-door.html` and every link on it
  resolves, including the dashboard link.

### P1 — Real-phone microphone test (owner)

- **Entry:** P0 done; the local demo server running on the project laptop.
- **Owner acts:** runs `integrations/speech/demo/MIC-TEST.md` on the real
  Android phone (30-second record → upload → playback, optional 10-minute
  check) and reports back what was heard, the battery/storage result, and any
  failure. Until this is run, "the microphone works on a phone" is **not**
  established — the computer check used a fake device (T113).
- **Agent acts:** reads the owner's report back and records the result; no
  phone claim is written before then.
- **Done when:** the owner has reported pass or fail, with the 10-minute
  result if run, and the outcome is written into the demo
  `README.md` / `HANDOFF.md`.

### P2 — Batch correction test: 10 vs 20 minutes (owner + agent, half a day)

- **Entry:** practice clips only (no consent needed); P1 reported, or run in
  parallel with P1.
- **Owner acts:** times matched 10-minute and 20-minute corrections on
  practice clips (2–3 workers if available), scoring errors and fatigue.
- **Agent acts:** prepares the matched practice clips and the scoring sheet;
  writes up the times.
- **Done when:** correction time and fatigue at 10 and at 20 minutes are
  measured from the practice clips, and the staged start either stays at
  10 minutes or moves to 20 on that evidence — not on guesswork (T112).

### P3 — Consent writing (owner)

- **Entry:** can start at any time; nothing in P1–P2 waits for it.
- **Owner acts:** writes and agrees the four rules — consent wording,
  retention period, deletion route, and who-may-listen (ADR 36: the owner,
  who trains). This is the owner's writing, not an agent's.
- **Done when:** all four are written down and agreed. **Until then: no real
  worker/client audio anywhere in P5–P6** — practice and synthetic clips only.

### P4 — Upload receiver and store, free tier (agent builds; owner controls)

- **Entry:** P3 written (the receiver's rules come from it); a free,
  no-card route chosen and rechecked on the day.
- **Agent acts:** builds the owner-controlled upload receiver/store on a free
  tier, with the deletion route built in from the start and uploads
  technically restricted so real audio cannot arrive before P3 allows it.
- **Owner acts:** approves the route before anything is built on it; a signup
  that asks for a bank card is a stop.
- **Done when:** a practice clip (audio + corrected words, side by side)
  uploads, is stored owner-side, can be listed and retrieved, and can be
  deleted through the built-in delete route — all at $0/month.

### P5 — Recording screen inside the phone app (agent builds)

- **Entry:** P1 passed on the real phone; P3 met before any real audio is
  recorded (practice clips first).
- **Agent acts:** adds the recording screen to the phone app: record →
  show the draft transcription → listen/edit → keep offline in a queue →
  send when online. Drafts for v1 are made owner-side (ADR 36); nothing
  phone-sized carries the Hausa draft yet.
- **Done when:** on the real phone, a worker can record a practice batch
  offline, hear it back, correct the words, and have it send when the network
  returns — with practice pairs only until P3 is met.

### P6 — First monthly training cycle from real pairs (owner trains)

- **Entry:** P3 + P4 + P5 all done, and corrected pairs have accumulated from
  real (consented) use.
- **Owner acts:** trains — restarting XLSR from the public base on all
  accumulated pairs plus replay (ADR 30). Workers fetch the improved weights;
  workers do not train.
- **Agent acts:** prepares each cycle's data and scoring; makes no training
  claim the held-out pairs do not support.
- **Done when:** the retrained model is scored against BuzzASR's 59.7% /
  28.7% on held-out, speaker-checked corrected pairs, and is swapped in as
  the Hausa drafter **only** if it beats that bar (ADR 30 swap rule). If it
  does not beat it, the frozen BuzzASR draft stays and the cycle repeats.

### P7 — Demo video (owner presents; agent helps prepare)

- **Entry:** each piece shown is working as described in "Where we are" above.
- **Owner acts:** presents the ten-minute route from T109, in order: the
  phone app capturing offline and sending on reconnect; the dashboard opened
  from its file with no network; the language page run locally; the recordings
  loop locally with the two test clips (upload → draft → correct → store).
- **Done when:** the video exists and every claim in it matches a file in the
  repo. No login screen, no embedding: a login on a static file proves
  nothing, and embedding a server page into the dashboard would break its
  verified no-network design (T109).

## Hard limits

- **$0/month, no bank card at any signup.** A card request is a stop, not a
  workaround. Recheck free-plan terms on the day.
- **Practice/synthetic clips only until the consent gate (P3) is met.** No
  real worker/client audio before consent + retention + deletion route +
  who-may-listen are written and agreed.
- **The phone app is the capture product; the dashboard is a read-only
  display. Never merged.** The front door only links to each piece; nothing
  is embedded in anything else.
- **No login theatre on static files.** A login screen with no server behind
  it can be bypassed by opening the file directly; it proves nothing.
- **Nothing is committed, pushed, deployed, or published without the owner's
  explicit word in that turn.** Speech-model weights never download to the
  project laptop; training runs on the hosted free-GPU route.

## Commit / clear list (P0 — exact paths)

New or modified by the 11 December 2026 work (T104–T116). Committed and
published on the owner's explicit instruction, 11 Dec 2026 (T117).

- `DECISIONS.md`
- `HANDOFF.md`
- `README.md`
- `dashboard/README.md`
- `dashboard/build_html.py`
- `dashboard/lafiya-dashboard.html`
- `front-door.html`
- `integrations/speech/demo/index.html`
- `integrations/speech/demo/MIC-TEST.md`
- `integrations/speech/demo/README.md`
- `docs/PATH.md` (new, this ticket)
- `.agent/T104`–`T116` reports/progress — as the owner wishes

Also in the working tree from that work: the deletion of `dashboard/app.py`
(T108, ADR 35) — commit the deletion with the files above, or the retired
Streamlit dashboard comes back on a clean clone.

Not today's work — the owner's call, listed so nothing is lost by accident:
`Lafiya - family planning counselling (synthetic test).csv.zip`, `v29b02.pdf`,
and `integrations/speech/kaggle-asr/train_xlsr_v2_colab.py` (all pre-existing
untracked files).

**Commit the listed files; do not discard untracked work with a clean or wipe.**
