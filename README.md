# Lafiya

**Try it:** <https://lafiya-capture-prototype.lafiya-pwa.workers.dev> — open it on an Android phone,
then use the browser menu to **Add to Home screen**. It runs with no network once installed.

## What this is

Lafiya is a phone form for community health workers to record sessions. The PWA is the capture tool; the planned Streamlit page is a separate, read-only viewer for synthetic data.

## What it does

- Records five fields: age group, method discussed, concerns (free text), decision, and whether the method was out of stock.
- Saves entries on the phone first, so they stay there if the connection drops.
- When the network returns, it tries to send saved entries that have not gone through. It marks an entry as sent only after the server confirms receipt.
- Keeps **Send now** available for another try after a failed send. If the phone is offline, entries are not marked as sent.
- Keeps unfinished form text as a draft after a reload. Drafts are not sent as session records.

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

## Cost

| Service in use | Free limit | Provider page read |
|---|---|---|
| Cloudflare Workers/Pages (hosting) | $0/month, no card required; static sites up to 100 projects, 20,000 files and 25 MiB per file per account | 27 Nov 2026 |
| GitHub (public repository) | $0; standard automated-test runners are free in public repositories | 27 Nov 2026 |

Nothing else is used. There is no paid service, no trial, and no bank card attached.

## Status

- **Proven on the live address:** the install record is valid and the audit scores 1.00; a service
  worker installs; the page reloads and the form stays usable with the network off; a capture made
  offline is kept on the phone; on reconnect it is sent without a button press and shown as "Sent".
- **Proven on one Android phone (27 Nov 2026):** installed from the browser and used in airplane mode;
  three sessions were captured offline and the server recorded the post when the network returned.
- **Proven on this machine:** 56 offline checks, the accessibility check with zero violations, and the
  release check that catches an unreleased file change.
- **Proven against a public DHIS2 demo (1 Dec 2026):** a script turned 300 synthetic sessions into
  aggregate counts and sent them in 30 batches. All 30 were accepted (the project's bar is 29 of 30), and
  the server returned the same 55 numbers, totalling 713, that the local run produced. The screenshot
  below is the demo's own dashboard after its summary tables were rebuilt:

  ![DHIS2 dashboard showing the pushed totals](reports/dhis2_dashboard_2026-12-01.png)
- **Not proven:** the phone app itself pushing to a health system — its endpoint is still the placeholder;
  a second phone; Safari or Firefox; and that the demo keeps the numbers, since it is rebuilt nightly.
- **Next:** the second capture tool, the spreadsheet, and the small CSPro folder. The dashboard is a
  read-only viewer over synthetic data and is not built yet.
