# DHIS2 rehearsal (local) — `integrations/dhis2`

**What this is.** A throwaway DHIS2 running in Docker on this machine with DHIS2's published
**Sierra Leone demo database**, so the aggregate push (`POST /api/dataValueSets`) can be rehearsed
and its payload fixed **before** the one public test day against `play.im.dhis2.org`.

**It is a rehearsal only — never production, and it holds no client-level data.** Everything pushed
into it is synthetic. Nothing here is Lafiya's server, and nothing here is a fallback promise until
the numbers below are read as measured on *this* machine.

## Requirements

- Docker with the Compose plugin (measured here: engine 29.6.2, Compose v5.3.1).
- ~8 GB of free disk for two images plus the database's writable layer; ~2 GB of free RAM
  (measured here: 1.06 GiB in use, with the JVM capped at 2 GB).
- **Port 8081 on the host.** Host port 8080 is used by the app's own test server on this machine,
  so this stack does not touch it.

## Start

```bash
docker compose -f integrations/dhis2/docker-compose.yml up -d
```

First run pulls the images. Then wait for the API to answer:

```bash
curl -s http://localhost:8081/api/system/info
```

Open <http://localhost:8081> and log in with the published demo account:

```
admin / district
```

(The demo login is published by DHIS2 for the demo databases. No personal token, no real
credential, and no secret file lives in this folder. For the *public* instance the credentials go
into a Cloudflare Worker secret at deploy time — never here, never in the PWA.)

## Stop

```bash
docker compose -f integrations/dhis2/docker-compose.yml down        # stop, keep the demo data
docker compose -f integrations/dhis2/docker-compose.yml down -v     # stop and delete the volume
```

## Metadata snapshot

```bash
node integrations/dhis2/fetch_metadata.mjs
```

Writes `integrations/dhis2/metadata_snapshot.json` and the raw responses it was derived from under
`integrations/dhis2/raw/`. Every UID in the snapshot came from the running server. Take a fresh
snapshot at the start of each test day — the public demo instance is rebuilt nightly.

## The Lafiya prototype data set

```bash
node integrations/dhis2/create_metadata.mjs
```

The demo database has no monthly family planning count to push into (see the section below), so this
script creates the smallest metadata that mirrors the capture form, imports one month of synthetic
aggregates, and prints what the server stores. **Local rehearsal only:** it refuses any host that is
not `localhost`/`127.0.0.1` unless you pass `--allow-remote`, because the public test day is a
separate, owner-authorised job.

- If the server is not answering, it runs `docker compose up -d` itself and waits, so a stopped stack
  is one command away from a stored import (measured: **172 s** from `down` to a verified import).
- It is idempotent: every object is looked up by its `code` and reused, so a second run creates
  nothing and re-writes the same values.
- It checks `app/index.html` first and refuses to run if the form's age groups or methods have changed,
  so the metadata cannot drift away from the form.
- It writes `lafiya_metadata.json` — every UID, the payload, the response and the read-back. **Read the
  UIDs from that file, not from this README or from a report:** a fresh `up` starts from the published
  demo database again and every UID changes.
- **Two snapshots are kept, and the tracked one moves with the last run.** `lafiya_metadata.json` holds the
  most recent run — now the **2 Dec public run** (`play.im.dhis2.org`, data set `RbvU3HUmHc6`). The 1 Dec
  public snapshot (data set `Jure4gMp6e7`) is superseded and lives in git history at commit `571aae5`; the
  same-day local rehearsal is beside the tracked file as `lafiya_metadata_local_2026-12-02.json`
  (`localhost:8081`, data set `ZyTGA6RqD8h`). Read `baseUrl` in whichever file you open before trusting a UID.

What it creates, all prefixed `LAFIYA PROTOTYPE — ` so nothing can be mistaken for the country's real
metadata: an age-group category (the form's five bands plus DHIS2's own default option), one data
element per method the form offers, one stockout element, and one monthly data set on one facility
(`Adonkia CHP`, `Rp268JB6Ne4`, level 4 "Facility"). It holds session counts only — never a per-session
row.

**One thing that will bite a scripted import:** objects created over the API get public access
`rw------`, which is metadata-only. An import then fails with `E7601` (no write access for the data
set) or `E7613` (category option combo not accessible for writing data) even though the admin user
created those objects. The script shares what it creates as `rwrw----`, which is how the demo database's
own objects are shared.

## The aggregate push

```bash
node integrations/dhis2/push.mjs --file integrations/dhis2/sessions_sample.json
node integrations/dhis2/push.mjs --generate --seed 20261127     # rebuild the sample file
```

Reads a file of synthetic captured sessions, aggregates them by age group × method and by age group ×
decision, adds the stockout count, POSTs one `dataValueSets` payload per batch with
`importStrategy=CREATE_AND_UPDATE`, reads the month back from the server, and appends one line per POST
to `logs/dhis2_push.log`. It exits non-zero unless the totals it counted from the file equal the totals
the server holds.

- **Every batch sends the month-to-date total, not that batch's own count.** DHIS2 aggregate cells are
  replaced, not added: pushing "10 new sessions" for batch 2 would erase batch 1. The log records
  `cumulativeSessions` so the rule is visible per line.
- **The 30 batches are 30 pushes into one month**, not 30 months, because the data set is Monthly. The
  spec's "community × method × week" cannot be held by a Monthly set; the difference is recorded in
  `.agent/T16-report.md`.
- **`concerns_text` is not pushed.** Free text has no aggregate destination in DHIS2; it stays in the
  sample file and is counted nowhere.
- **The log is committed.** `logs/dhis2_push.log` is the lasting record of the public test day because
  the demo server may be wiped nightly, so `.gitignore` carries an exception for it. One line holds the
  timestamp, run id, batch label, payload SHA-256, HTTP status, imported/updated/ignored counts, period,
  org unit, data set and value count.
- **The sample file is synthetic and regenerable.** 300 sessions, seed `20261127`, covering all five age
  groups, all six methods and all four decisions; the same seed produces the same file. It is generated
  by the same script, so the two cannot drift apart.
- **Local only.** The script refuses any host that is not `localhost`/`127.0.0.1` unless
  `--allow-remote` is passed. The public instance is a separate, owner-authorised job.

Measured 2026-11-27 on this machine: the period was cleared first (55 values deleted) so the first run
would prove a real create — its first batch logged `imported=19 updated=0`, and later batches moved to
`updated` as the running total replaced earlier cells. A second run of the same file logged
`imported=0 updated=…` for every batch and created nothing. A separate recount straight from the sessions
file — 300 sessions, 55 cells totalling 713 — matched the server: 55 cells, total 713, 0 differing,
0 missing, 0 extra, recorded in `.agent/T16-report.md`. The raw API response was not saved.

## Measured on this machine

See `.agent/T14-report.md` for the commands and raw output. Numbers recorded on 2026-11-27:

| What | Value |
|---|---|
| Compose up → first successful `/api/system/info` | **118 s** (first run, images already pulled) |
| Memory, `docker stats --no-stream` | core **963 MiB**, db **100 MiB** → ~1.06 GiB of 7.71 GiB |
| Disk used by volumes | no volumes by design; writable layers **1.18 GB** (db) + **225 kB** (core) |
| Image sizes | `dhis2/core:2.39.1` **1.39 GB**, `dhis2/postgresql-sl:2.39.1` **4.52 GB** (704 MB compressed) |
| Server version | **2.39.1.2**, revision `fae6115`, build 2023-04-14 |
| Demo login | `admin` / `district` — verified: `/api/users` 200, wrong password 401 |

Total first-run footprint on this machine: about **7.1 GB** of disk (images plus the database's
writable layer) and about **1.1 GiB** of RAM while idle.

## What the demo data does and does not contain

The Sierra Leone demo database has 26 data sets. **None of them carries a monthly count of family
planning clients** — there is no "new acceptors", "oral pills dispensed" or similar total. Family
planning exists only as facility-readiness yes/no items in the SixMonthly "Clinical Monitoring
Checklist", as commodity stock items in "Life-Saving Commodities", and as one orphan data element,
"MCH Family Planning" (`DBFcMGod0Wy`), which belongs to **no data set** and therefore cannot be
pushed through `dataValueSets`.

What is pushable is **"Reproductive Health" (`QX4ZTUbOt3a`)**, monthly, 30 data elements — but they
are maternal health (ANC visits, tetanus doses, deliveries, maternal deaths), not contraception.
`metadata_snapshot.json` records this data set because it is the only monthly reproductive-health
set, and a dry-run import against it returned `200 SUCCESS`. See the T14 report before building the
Stage 2 mapping: the payload *mechanics* can be rehearsed here, the *content* cannot.

## Image tags (pinned, checked 2026-11-27)

- `dhis2/core:2.39.1` — official stable core release.
- `dhis2/postgresql-sl:2.39.1` — official Sierra Leone demo database image (PostgreSQL preloaded).

There is **no** `dhis2/dhis2-demo-db` image on Docker Hub (404 on 2026-11-27); the demo database is
published as `dhis2/postgresql-sl`, whose only tag is `2.39.1`, so the core is pinned to the same
version.
