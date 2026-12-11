# Lafiya dashboard — six-view read-only page

A single self-contained HTML file over synthetic data. Not the phone app
(the PWA in `app/` is the product). It saves nothing, sends nothing, makes
no external requests, and cannot push to DHIS2. Every number was computed
by the generator script from the committed files on disk at build time, so
the figures are baked in: rebuild after any source file changes.

The interim Streamlit viewer (`dashboard/app.py`, ADR 32) was removed on
the owner's explicit instruction of 11 Dec 2026 (T108; ADR 35). This
single HTML file is the only dashboard.

The front door (`front-door.html` at the project root) links to this
dashboard's HTML file. Commit `front-door.html` together with
`dashboard/lafiya-dashboard.html` and `dashboard/build_html.py`, or the
front door's dashboard link breaks on a clean clone (T111 ship condition;
see `docs/PATH.md`, P0).

## Open

Open `dashboard/lafiya-dashboard.html` from disk in any browser. No server,
no network. It renders the same on phone and computer widths, works by
keyboard alone (Tab to the view buttons, then Left/Right arrows or Home/End),
and prints all six views as-is.

## Rebuild

From the repository root:

    .venv\Scripts\python.exe dashboard\build_html.py

The script reads the raw files itself, recomputes every number, rewrites
`dashboard/lafiya-dashboard.html`, and prints the headline counts it
computed. Output is deterministic: running it twice produces a
byte-identical file.

## Verify

1. Rebuild twice and compare hashes:
   `Get-FileHash dashboard\lafiya-dashboard.html -Algorithm SHA256` after
   each run — both hashes must match.
2. Confirm no external references:
   `Select-String -Path dashboard\lafiya-dashboard.html -Pattern 'http://|https://|src=|href='`
   must return nothing.
3. Recount from the raw files (sessions, methods, concerns, push log lines,
   and the measurement CSVs) and compare with the headline counts the
   script prints and the numbers on the page.

## What it reads

- `data/synthetic/sessions.csv` — 300 synthetic sessions (October 2026)
- `logs/dhis2_push.log` — push counts parsed at build time
- `classifier/rules.py` — run over the session concerns at build time
- `measurement/results/*.csv` — the fitted study outcome (Model 1 pooled
  summary, raw recovery, diagnostics, Model 2 hyper and community
  summaries). The two posterior predictive p-values are in no CSV; the
  page labels them with their source (the fitting script's printed output
  in `DECISIONS.md`, ADR 33).

## Views (exactly six, in spec order)

Sessions over time · Method mix · Concern categories · DHIS2 push status ·
Coverage / completeness · Measurement

Limits stay on the page: synthetic data only; no breakdown by community
(the session file has no community field, so none is invented); figures
are baked in at build time, with sources and this rebuild instruction also
stated in the page footer.
