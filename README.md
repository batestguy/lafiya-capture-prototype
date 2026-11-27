# Lafiya

## What this is

Lafiya is a phone form for community health workers to record sessions. The PWA is the capture tool; the planned Streamlit page is a separate, read-only viewer for synthetic data.

## What it does

- Records five fields: age group, method discussed, concerns (free text), decision, and whether the method was out of stock.
- Saves entries on the phone first, so they stay there if the connection drops.
- When the network returns, it tries to send saved entries that have not gone through. It marks an entry as sent only after the server confirms receipt.
- Keeps **Sync now** available for another try after a failed send. If the phone is offline, entries are not marked as sent.
- Keeps unfinished form text as a draft after a reload. Drafts are not sent as session records.

## What it does not do

- It does not connect to a health system yet.
- No client-identifying data should be entered. The form has no name or contact fields, but the free-text field could still contain identifying details.
- Use synthetic data only. Do not enter real client records.
- It has not been tested on a real phone.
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

## Cost

| Service in use | Free limit | Provider-page read date |
|---|---|---|
| None for this local build | Not applicable | Not applicable |

The app is not hosted yet, so no hosting limit applies.

## Status

- **Proven on this machine:** the recorded run passed 56 offline checks and the release check. The accessibility check reported zero violations. A local Lighthouse PWA audit scored 1.00.
- **Not proven:** the app has not been tested on a real phone or public URL. It has no live health-system connection.
- **Next:** publish a public URL and test capture and sync on a real Android phone.
