# Lafiya

**Try it:** <https://lafiya-capture-prototype.lafiya-pwa.workers.dev> — open it on an Android phone,
then use the browser menu to **Add to Home screen**. It runs with no network once installed.

## What this is

Lafiya is a phone form for community health workers to record sessions. The PWA is the capture tool; the planned Streamlit page is a separate, read-only viewer for synthetic data.

## What is not in this repository

This is the publishable subset. The shared definition of the five fields, the synthetic session data, the
Google Form's export, the CSPro folder and the working notes are kept in the author's working copy and are not
published here. Where this README describes a check that needs them, it says so — the status below is written
to say what was shown and where, including where the evidence lives outside this repository.

## What it does

- Records five fields: age group, method discussed, concerns (free text), decision, and whether the method was out of stock.
- Saves entries on the phone first, so they stay there if the connection drops.
- When the network returns, it tries to send saved entries that have not gone through. It marks an entry as sent only after the server confirms receipt.
- Keeps **Send now** available for another try after a failed send. If the phone is offline, entries are not marked as sent.
- Keeps unfinished form text as a draft after a reload. Drafts are not sent as session records.
- Includes a separate local speech-to-text demo under `integrations/speech/demo/` (upload or record -> machine draft -> correction -> saved pair, for English and Hausa). It runs locally only, uses test recordings, and has no upload route yet; see that folder's README for usage and limits.

## What it does not do

- The app itself does not send to a health system yet. The deployed site accepts posts at `/api/sessions`
  with a placeholder that counts them and stores nothing, so the offline demo can finish. The aggregate
  push to DHIS2 is a separate script; see Status below.
- No client-identifying data should be entered. The form has no name or contact fields, but the free-text field could still contain identifying details.
- Use synthetic data only. Do not enter real client records.
- It has been installed on one Android phone and used there with the network off. It has not been tried on
  a second phone, on Safari, or on Firefox.
- The interface is in English only.

## How to run it on your own machine

From the project folder, run:

```sh
npm install
npm run serve
```

Open [http://localhost:8080/](http://localhost:8080/). The local server serves the form and accepts test sends; it does not connect to a health system.

## How to check the claims

Run these from the project folder:

The browser checks need Google Chrome installed at the path shown in the audit command below.

```sh
node tests/pwa-version.mjs
```

Compares the release record with the current app files, so an unrecorded file change is caught.

```sh
node tests/offline.mjs
```

Runs the capture test in Chrome. It turns the browser's network off, checks capture and reload, then restores the network and checks sending. It also checks retries, repeated saves, drafts, and sends that are not confirmed.

```sh
node tests/axe.mjs
```

Runs automated checks for common access problems. It also checks keyboard navigation and that the current control is visibly outlined.

For the installability audit, keep the local server running. In Windows PowerShell, use:

```powershell
$env:CHROME_PATH="C:\Program Files\Google\Chrome\Application\chrome.exe"
node node_modules/lighthouse/cli/index.js http://localhost:8080/ --only-categories=pwa --chrome-flags="--headless=new --no-sandbox" --output=json --output-path=".test/lighthouse-pwa.json" --quiet
```

`npm test` here runs the five suites above. The author's working copy adds two things to the same command: a
comparison of the app's option lists against one shared definition of the five fields (17 values, and the check
is proved to fail in both directions), and 30 tests of that definition. Those need files that are not published
— the definition itself, the synthetic data and the second tool's export — so in this repository `npm test`
covers the app and not the fields. That is a limit of the published subset, not a gap in the checks.

The health-system push runs against a local DHIS2 in Docker, on port 8081 so it does not collide with
the app's test server:

```sh
docker compose -f integrations/dhis2/docker-compose.yml up -d
node integrations/dhis2/create_metadata.mjs
node integrations/dhis2/push.mjs --file integrations/dhis2/sessions_sample.json
```

That recounts the 300 sessions in `sessions_sample.json`, sends them as aggregate counts, reads them back
and fails if the totals differ. Each send appends one line to `logs/dhis2_push.log`. The script refuses any
server other than this machine unless it is explicitly allowed, so the public demo cannot be written to by
accident.

For an authorised push to a public demo, explicitly allow the remote host:

```sh
node integrations/dhis2/create_metadata.mjs --allow-remote
node integrations/dhis2/push.mjs --allow-remote --file integrations/dhis2/sessions_sample.json
```

## Cost

| Service in use | Free limit | Provider page read |
|---|---|---|
| Cloudflare Workers/Pages (hosting) | $0/month, no card required; static sites up to 100 projects, 20,000 files and 25 MiB per file per account | 27 Nov 2026 |
| GitHub (public repository) | $0; standard automated-test runners are free in public repositories | 27 Nov 2026 |
| Google Forms (second capture tool) | $0, no card; 500,000 responses and 1 GB per form; the CSV download is even when a form is over its limit | 26 Nov 2026 |
| DHIS2 public demo (the push target) | $0, no sign-up; the published `admin` / `district` login; its reset has been seen once (2 Dec 2026) and is treated as likely rather than certain | 2 Dec 2026 |
| CSPro 8.1.6 (side folder) | $0, public domain, US Census Bureau | 26 Nov 2026 |

Nothing else is bought. The desktop Excel used to build the workbook was already installed on this machine, so
it is no new cost, but it is not free software either — the workbook also opens in the free LibreOffice. There
is no paid service, no trial, and no bank card attached.

## Status

Proven, each with the date it was shown:

- **On the live address (27 Nov 2026):** the install record is valid and the audit scores 1.00; a service
  worker installs; the page reloads and the form stays usable with the network off; a capture made offline is
  kept on the phone; on reconnect it is sent without a button press and shown as "Sent".
- **On one Android phone (27 Nov 2026):** installed from the browser and used in airplane mode; three sessions
  were captured offline and the server recorded the post when the network returned.
- **On this machine:** 56 offline checks, the accessibility check with zero violations, the release check that
  catches an unreleased file change, and 30 field tests over one shared definition of the five fields.
- **Against a public DHIS2 demo (1 and 2 Dec 2026):** a script turned 300 synthetic sessions into aggregate
  counts and sent them in 30 batches. Both days, **30 of 30 batches were accepted** (the project's bar is 29 of
  30): 1 Dec is `logs/dhis2_push.log` lines 61–90, run `2026-12-01T01:58:27.076Z`; 2 Dec is lines 121–150, run
  `2026-12-02T08:02:52.287Z`. The 2 Dec read-back records 55 values totalling **713**, and the server's own
  summary endpoint returned 11 rows summing 713 as well.
- **The same numbers on the server's own screen (2 Dec 2026):** a saved chart holding the eleven series for
  **October 2026 alone**, one facility, with every bar matching the server's figures name for name:

  ![A DHIS2 chart of the pushed totals, October 2026 only](reports/dhis2_chart_2026-12-02_single_month.png)

  It is a **saved chart, not a dashboard**: an attempt to write it onto a dashboard through the API had its item
  dropped by the server, so it was not placed. An earlier picture, `reports/dhis2_dashboard_2026-12-01.png`, is a
  dashboard **Lafiya created itself** on 1 Dec — the demo ships no view of a data set it did not author, so a
  chart was built and placed on a dashboard by hand that day. The manifest that describes the metadata,
  `integrations/dhis2/lafiya_metadata.json`, also records a small November 2026 smoke import of 11 values
  totalling 45; those were not removed.
- **A second capture tool (2 Dec 2026):** a Google Form holds the same five fields, and its own CSV export passes
  the shared check — **100 of 100 values** over 20 synthetic responses, from three separate downloads (1, 2 and
  3 Dec 2026). Read from the live form on 3 Dec, four questions are required — age group, method discussed,
  decision, stockout — and the free-text concerns box is **not**, so a blank concern still passes and the form
  behaves as the app does. Its download now arrives named after the form.
- **A CSPro folder (1 Dec 2026):** a dictionary that loads in CSPro 8.1.6, 20 records generated to its layout,
  and an export from CSPro's own Data Manager that re-checks field by field, 120 of 120.
- **An Excel workbook (1 Dec 2026):** built with a real Power Query over the synthetic sessions; refresh proven
  live against a 100-row copy; opens in LibreOffice with all three pivots.

Not proven:

- **The phone app pushing to a health system itself.** Its endpoint is still a placeholder that counts posts
  and stores nothing; the aggregate push is a separate Node script.
- **A second phone, Safari or Firefox.** Safari has no background send.
- **The demo's nightly reset.** Seen **once** — the objects made on 1 Dec were gone on 2 Dec — so treat it as
  likely, not certain. Nothing on that server lasts; the log and the saved read-backs are the record.
- **What the form's editing screen shows.** The required marks were read from the form a volunteer sees, on
  **3 Dec 2026** — four required, the concerns box not — and that is the view that decides what can be submitted.
  The owner's own editing view was not read. The download's name is settled: since 3 Dec it arrives named after the
  form, not `Untitled form`.
- **The read-only dashboard for synthetic data.** Not built. It is a viewer and never a controller.

