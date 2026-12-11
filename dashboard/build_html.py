"""Build the six-view Lafiya dashboard as one self-contained HTML file (ADR 32).

    .venv\\Scripts\\python.exe dashboard\\build_html.py

Reads the raw committed files itself and recomputes every number at build
time; writes ``dashboard/lafiya-dashboard.html`` with all data embedded and
no external requests of any kind. Output is deterministic: running the
script twice produces a byte-identical file (no timestamps, sorted output).

This is a read-only document, not the phone app (the PWA in ``app/`` is the
product). It sends nothing and cannot push to DHIS2. The interim Streamlit
dashboard (``dashboard/app.py``) is untouched by this script.

Exactly six views, in spec order: Sessions over time, Method mix, Concern
categories, DHIS2 push status, Coverage / completeness, Measurement.
"""

from __future__ import annotations

import csv
import html
import re
import sys
from collections import Counter
from pathlib import Path

import pandas as pd

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from classifier.rules import CATEGORISED, MANUAL_REVIEW, UNCLASSIFIED, decide  # noqa: E402

DASHBOARD_DIR = Path(__file__).resolve().parent
OUTPUT_PATH = DASHBOARD_DIR / "lafiya-dashboard.html"
SESSIONS_PATH = REPO_ROOT / "data" / "synthetic" / "sessions.csv"
PUSH_LOG_PATH = REPO_ROOT / "logs" / "dhis2_push.log"
MEASUREMENT_DIR = REPO_ROOT / "measurement" / "results"

REQUIRED_COLUMNS = [
    "client_age_group",
    "method_discussed",
    "concerns_text",
    "decision",
    "stockout_indicator",
    "created_at",
]
FIVE_FIELDS = REQUIRED_COLUMNS[:5]

CATEGORY_LABELS = {
    "infertility": "Infertility and childbearing",
    "side_effects": "Side effects",
    "husband": "Husband and permission",
    "religion": "Religion and faith",
    "cost": "Cost and transport",
    "unfamiliarity": "Not knowing the method",
}

# The posterior predictive check p-values exist only in the fitting script's
# printed output (measurement/fit_models.R), recorded in DECISIONS.md ADR 33.
# They are in no results CSV, so they cannot be recomputed here; the page
# labels them with that source next to the numbers.
PPC_SOURCE_NOTE = (
    "Source for the two p-values only: the printed output of "
    "measurement/fit_models.R, as recorded in DECISIONS.md (ADR 33). "
    "They are not in any results CSV and were not recomputed by this script. "
    "Every other number on this page was recomputed from the files listed under Sources."
)
PPC_P_VALUES = {"Model 1": "0.5065", "Model 2": "0.5115"}


def esc(value: object) -> str:
    return html.escape(str(value), quote=True)


def pct(part: int, total: int) -> str:
    return f"{100.0 * part / total:.1f}%" if total else "n/a"


def sorted_counts(counter: Counter[str]) -> list[tuple[str, int]]:
    """Counts descending, name ascending on ties: deterministic."""
    return sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))


def fmt4(x: float) -> str:
    return f"{x:.4f}"


# --------------------------------------------------------------------------
# Loaders (fail loudly: a missing file stops the build, nothing is guessed)
# --------------------------------------------------------------------------

def load_sessions() -> pd.DataFrame:
    if not SESSIONS_PATH.exists():
        raise SystemExit(f"Missing session file: {SESSIONS_PATH}")
    df = pd.read_csv(SESSIONS_PATH)
    missing = [c for c in REQUIRED_COLUMNS if c not in df.columns]
    if missing:
        raise SystemExit(f"Session file is missing column(s): {', '.join(missing)}")
    if df.empty:
        raise SystemExit("Session file has no rows.")
    df = df.copy()
    df["_created"] = pd.to_datetime(df["created_at"], errors="coerce", utc=True)
    return df


def load_pushes() -> list[tuple[str, int]]:
    if not PUSH_LOG_PATH.exists():
        raise SystemExit(f"Missing push log: {PUSH_LOG_PATH}")
    pushes: list[tuple[str, int]] = []
    for line in PUSH_LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines():
        code = re.search(r"http=(\d{3})", line)
        if code:
            run = re.search(r"run=([^\s|]+)", line)
            pushes.append((run.group(1) if run else "unknown run", int(code.group(1))))
    if not pushes:
        raise SystemExit("Push log contains no push lines (no http= entries).")
    return pushes


def read_csv_rows(name: str) -> list[dict[str, str]]:
    path = MEASUREMENT_DIR / name
    if not path.exists():
        raise SystemExit(f"Missing measurement result file: {path}")
    with path.open(newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


# --------------------------------------------------------------------------
# Computations
# --------------------------------------------------------------------------

def compute_all(df: pd.DataFrame, pushes: list[tuple[str, int]]) -> dict:
    data: dict = {}
    data["n_sessions"] = len(df)
    data["bad_dates"] = int(df["_created"].isna().sum())
    dated = df.dropna(subset=["_created"]).copy()
    daily_counter: Counter[str] = Counter(d.date().isoformat() for d in dated["_created"])
    days_sorted = sorted(daily_counter)
    full_days = pd.date_range(days_sorted[0], days_sorted[-1], freq="D").date
    data["daily"] = [(d.isoformat(), daily_counter.get(d.isoformat(), 0)) for d in full_days]
    data["date_min"] = data["daily"][0][0]
    data["date_max"] = data["daily"][-1][0]
    data["decision"] = sorted_counts(Counter(df["decision"].astype(str)))
    data["age_group"] = sorted_counts(Counter(df["client_age_group"].astype(str)))
    data["methods"] = sorted_counts(Counter(df["method_discussed"].astype(str)))

    categorised: Counter[str] = Counter()
    manual = 0
    unclassified: Counter[str] = Counter()
    blank = 0
    non_blank_texts = 0
    for text in df["concerns_text"]:
        if pd.isna(text) or not str(text).strip():
            blank += 1
            continue
        non_blank_texts += 1
        outcome = decide(str(text))
        if outcome.outcome == CATEGORISED and outcome.category:
            categorised[outcome.category] += 1
        elif outcome.outcome == MANUAL_REVIEW:
            manual += 1
        elif outcome.outcome == UNCLASSIFIED:
            unclassified[str(outcome.reason or "no reason given")] += 1
        else:
            unclassified[str(outcome.reason or outcome.outcome)] += 1
    data["concern_blank"] = blank
    data["concern_non_blank"] = non_blank_texts
    data["concern_categorised_total"] = sum(categorised.values())
    data["concern_rows"] = [
        (f"Categorised — {label} ({key})", categorised.get(key, 0))
        for key, label in CATEGORY_LABELS.items()
    ]
    data["concern_rows"].append(("Sent to a person (manual review)", manual))
    data["concern_rows"] += [
        (f"Unclassified — {reason}", n) for reason, n in sorted(unclassified.items())
    ]
    data["concern_rows"].append(
        ("Blank concern text (not sent to the rules)", blank)
    )
    data["concern_total"] = sum(n for _, n in data["concern_rows"])

    total_pushes = len(pushes)
    ok = sum(1 for _, c in pushes if 200 <= c < 300)
    last30 = pushes[-30:]
    last_ok = sum(1 for _, c in last30 if 200 <= c < 300)
    last_runs = sorted({r for r, _ in last30})
    by_code = Counter(c for _, c in pushes)
    by_run: dict[str, list[int]] = {}
    for run, code in pushes:
        by_run.setdefault(run, []).append(code)
    data["push_total"] = total_pushes
    data["push_ok"] = ok
    data["push_last30_ok"] = last_ok
    data["push_last30_n"] = len(last30)
    data["push_last_runs"] = last_runs
    data["push_last_run_label"] = ", ".join(last_runs)
    data["push_by_code"] = [(str(c), by_code[c]) for c in sorted(by_code)]
    data["push_by_run"] = [
        (run, len(codes), sum(1 for c in codes if 200 <= c < 300))
        for run, codes in sorted(by_run.items())
    ]
    data["push_last_date"] = last_runs[-1][:10] if last_runs else ""

    iso = dated["_created"].dt.isocalendar()
    dated["_week"] = [f"{y}-W{w:02d}" for y, w in zip(iso["year"], iso["week"])]
    coverage = []
    for week in sorted(dated["_week"].unique()):
        group = dated[dated["_week"] == week]
        row: dict[str, object] = {"week": week, "rows": len(group)}
        for field in FIVE_FIELDS:
            nb = group[field].notna() & (group[field].astype(str).str.strip() != "")
            row[field] = pct(int(nb.sum()), len(group))
        stockout = group["stockout_indicator"].astype(str).str.lower().isin(
            ["true", "1", "yes"]
        )
        row["stockout_rate"] = pct(int(stockout.sum()), len(group))
        coverage.append(row)
    data["coverage"] = coverage

    # Measurement view, from measurement/results/*.csv only.
    pooled = {r["parameter"]: r for r in read_csv_rows("model1_pooled_summary.csv")}
    pi = pooled["pi"]
    raw = {r["method"]: r for r in read_csv_rows("raw_recovery.csv")}
    direct = raw["direct"]
    crosswise = raw["crosswise"]
    truth = float(crosswise["expectation"])  # planted truth, 0.55
    pi_median = float(pi["median"])
    pi_lo = float(pi["ci_lower"])
    pi_hi = float(pi["ci_upper"])
    data["meas_truth"] = truth
    data["meas_pi_median"] = pi_median
    data["meas_pi_mean"] = float(pi["mean"])
    data["meas_pi_lo"] = pi_lo
    data["meas_pi_hi"] = pi_hi
    data["meas_check1"] = pi_lo <= truth <= pi_hi
    data["meas_direct"] = float(direct["raw_estimate"])
    data["meas_direct_se"] = float(direct["standard_error"])
    data["meas_overstatement_pp"] = (float(direct["raw_estimate"]) - truth) * 100.0
    data["meas_crosswise"] = float(crosswise["raw_estimate"])
    data["meas_crosswise_se"] = float(crosswise["standard_error"])

    diagnostics = read_csv_rows("diagnostics.csv")
    rhats = [float(r["rhat"]) for r in diagnostics]
    data["meas_n_params"] = len(diagnostics)
    data["meas_max_rhat"] = max(rhats)
    data["meas_check2"] = all(r < 1.01 for r in rhats)
    div_by_model: dict[str, int] = {}
    for r in diagnostics:
        div_by_model[r["model"]] = int(float(r["divergences"]))
    data["meas_divergences"] = div_by_model
    ess_by_param = {r["parameter"]: float(r["ess_bulk"]) for r in diagnostics}
    data["meas_min_ess_primary"] = min(
        ess_by_param[p]
        for p in ("alpha", "pi", "tau", "population_mean_pi")
        if p in ess_by_param
    )

    hyper = {r["parameter"]: r for r in read_csv_rows("model2_hyper_summary.csv")}
    data["meas_tau_median"] = float(hyper["tau"]["median"])

    communities = read_csv_rows("model2_community_summary.csv")
    comm_rows = []
    contained = 0
    misses: list[str] = []
    mae_post = 0.0
    mae_raw = 0.0
    for r in communities:
        true_pi = float(r["true_pi"])
        lo = float(r["ci_lower"])
        hi = float(r["ci_upper"])
        inside = lo <= true_pi <= hi
        contained += int(inside)
        if not inside:
            misses.append(r["community_id"])
        mae_post += abs(float(r["posterior_median_pi"]) - true_pi)
        mae_raw += abs(float(r["raw_crosswise_estimate"]) - true_pi)
        comm_rows.append(
            {
                "id": r["community_id"],
                "true": true_pi,
                "raw": float(r["raw_crosswise_estimate"]),
                "post": float(r["posterior_median_pi"]),
                "lo": lo,
                "hi": hi,
                "inside": inside,
            }
        )
    data["meas_communities"] = comm_rows
    data["meas_comm_n"] = len(comm_rows)
    data["meas_contained"] = contained
    data["meas_misses"] = misses
    data["meas_mae_post"] = mae_post / len(comm_rows)
    data["meas_mae_raw"] = mae_raw / len(comm_rows)
    return data


# --------------------------------------------------------------------------
# Rendering helpers (inline SVG charts, each with a text table alternative)
# --------------------------------------------------------------------------

def bar_chart_vertical(
    title: str, points: list[tuple[str, int]], unit: str = "sessions"
) -> str:
    """Vertical columns. Labels: first, middle, last date plus value on peak."""
    w, h, pad_l, pad_b, pad_t = 720, 260, 44, 34, 18
    peak = max(n for _, n in points) or 1
    plot_w = w - pad_l - 12
    plot_h = h - pad_b - pad_t
    step = plot_w / max(len(points), 1)
    bar_w = max(step * 0.72, 2.0)
    parts = [
        f'<svg class="chart" viewBox="0 0 {w} {h}" role="img" '
        f'aria-label="{esc(title)}: {len(points)} bars, peak {peak} {unit}. '
        f'The same numbers are in the table below.">',
        f"<title>{esc(title)}</title>",
        f'<line x1="{pad_l}" y1="{pad_t + plot_h}" x2="{w - 12}" '
        f'y2="{pad_t + plot_h}" stroke="#272727" stroke-width="1"/>',
        f'<text x="{pad_l - 6}" y="{pad_t + 10}" text-anchor="end" '
        f'class="svgtext">{peak}</text>',
        f'<text x="{pad_l - 6}" y="{pad_t + plot_h}" text-anchor="end" '
        f'class="svgtext">0</text>',
    ]
    for i, (label, n) in enumerate(points):
        bh = plot_h * n / peak
        x = pad_l + i * step + (step - bar_w) / 2
        y = pad_t + plot_h - bh
        parts.append(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{bar_w:.1f}" '
            f'height="{bh:.1f}" fill="#9c0348"><title>{esc(label)}: {n} {unit}</title></rect>'
        )
    label_positions = [(0, "start"), (len(points) // 2, "middle"), (len(points) - 1, "end")]
    for i, anchor in label_positions:
        if points:
            x = pad_l + i * step + (step / 2 if anchor == "middle" else 0 if anchor == "start" else step)
            parts.append(
                f'<text x="{x:.1f}" y="{h - 10}" text-anchor="{anchor}" '
                f'class="svgtext">{esc(points[i][0])}</text>'
            )
    parts.append("</svg>")
    return "".join(parts)


def bar_chart_horizontal(
    title: str, points: list[tuple[str, int]], note: str = ""
) -> str:
    """Horizontal bars with the value printed at the end of every bar."""
    label_w = 300
    w = 720
    row_h = 30
    h = row_h * len(points) + 12
    peak = max(n for _, n in points) or 1
    bar_max = w - label_w - 90
    parts = [
        f'<svg class="chart" viewBox="0 0 {w} {h}" role="img" '
        f'aria-label="{esc(title)}. {esc(note)} '
        f'The same numbers are in the table below.">',
        f"<title>{esc(title)}</title>",
    ]
    for i, (label, n) in enumerate(points):
        y = 6 + i * row_h
        bw = bar_max * n / peak
        parts.append(
            f'<text x="{label_w - 8}" y="{y + 19}" text-anchor="end" '
            f'class="svgtext">{esc(label)}</text>'
        )
        parts.append(
            f'<rect x="{label_w}" y="{y + 4}" width="{bw:.1f}" height="18" '
            f'fill="#115659"><title>{esc(label)}: {n}</title></rect>'
        )
        parts.append(
            f'<text x="{label_w + bw + 6:.1f}" y="{y + 19}" class="svgtext">{n}</text>'
        )
    parts.append("</svg>")
    return "".join(parts)


def table(headers: list[str], rows: list[list[str]], caption: str) -> str:
    head = "".join(f'<th scope="col">{esc(h)}</th>' for h in headers)
    body = ""
    for row in rows:
        cells = "".join(f"<td>{esc(c)}</td>" for c in row)
        body += f"<tr>{cells}</tr>"
    return (
        f'<div class="tablewrap"><table><caption>{esc(caption)}</caption>'
        f"<thead><tr>{head}</tr></thead><tbody>{body}</tbody></table></div>"
    )


def counts_table(
    first_header: str, points: list[tuple[str, int]], total: int, caption: str
) -> str:
    rows = [[label, str(n), pct(n, total)] for label, n in points]
    return table([first_header, "Sessions", "Share"], rows, caption)


# --------------------------------------------------------------------------
# Page assembly
# --------------------------------------------------------------------------

CSS = """
:root{--page:#fff7f0;--surface:#ffffff;--ink:#272727;--muted:#595959;
--primary:#9c0348;--primary-dark:#360119;--line:#9a7f86;--teal:#115659}
*{box-sizing:border-box}
body{margin:0;background:var(--page);color:var(--ink);
font-family:system-ui,-apple-system,"Segoe UI",Arial,sans-serif;line-height:1.5}
main{max-width:56rem;margin:0 auto;padding:1rem}
.band{background:linear-gradient(90deg,var(--primary-dark) 0%,var(--primary) 55%,var(--teal) 100%);
border-radius:10px;padding:1.1rem 1.25rem;color:#ffffff;margin-bottom:1rem}
.band h1{margin:0 0 .3rem;font-size:1.5rem;line-height:1.25;color:#ffffff}
.band p{margin:0;color:#ffffff}
[role="tablist"]{display:flex;flex-wrap:wrap;gap:.4rem;margin:0 0 1rem;padding:0}
[role="tab"]{appearance:none;border:2px solid var(--primary-dark);background:var(--surface);
color:var(--primary-dark);border-radius:8px;padding:.55rem .8rem;font-size:1rem;
font-weight:600;cursor:pointer}
[role="tab"][aria-selected="true"]{background:var(--primary);color:#ffffff}
[role="tab"]:focus-visible,[role="tabpanel"]:focus-visible{outline:3px solid var(--teal);outline-offset:2px}
.panel{background:var(--surface);border:1px solid var(--line);border-top:4px solid var(--primary);
border-radius:10px;padding:1rem 1.15rem;margin-bottom:1rem}
.panel h2{margin-top:0;color:var(--primary-dark);font-size:1.3rem}
.panel h3{color:var(--primary-dark);font-size:1.05rem;margin:1.2rem 0 .4rem}
[hidden]{display:none !important}
.chart{width:100%;height:auto;display:block;background:#ffffff}
.svgtext{font-size:13px;fill:#272727}
.tablewrap{overflow-x:auto;margin:.6rem 0 1rem}
table{border-collapse:collapse;min-width:20rem;width:100%}
caption{text-align:left;font-weight:600;padding:.4rem 0;color:var(--primary-dark)}
th,td{border:1px solid var(--line);padding:.35rem .55rem;text-align:left;vertical-align:top}
th{background:#f7e8ee;color:#360119}
.note{color:#444444;font-size:.95rem}
.key{font-size:1.05rem}
footer{border-top:1px solid var(--line);margin-top:1.6rem;padding-top:.8rem;color:#444444;font-size:.9rem}
code{background:#f7e8ee;padding:.05rem .3rem;border-radius:4px;overflow-wrap:anywhere}
@media (max-width:36rem){
 main{padding:.6rem}
 [role="tab"]{flex:1 1 46%;font-size:.95rem}
 .panel{padding:.8rem}
}
@media print{
 [role="tablist"]{display:none}
 .panel{display:block !important;break-inside:avoid;border-color:#272727}
 body{background:#ffffff}
 main{max-width:none}
}
"""

JS = """
(function(){
"use strict";
var tabs=Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
var panels=tabs.map(function(t){return document.getElementById(t.getAttribute("aria-controls"));});
function activate(i,focus){
 tabs.forEach(function(t,j){
  var on=(i===j);
  t.setAttribute("aria-selected",on?"true":"false");
  t.tabIndex=on?0:-1;
  if(panels[j]){panels[j].hidden=!on;}
 });
 if(focus){tabs[i].focus();}
}
tabs.forEach(function(t,i){
 t.addEventListener("click",function(){activate(i,false);});
 t.addEventListener("keydown",function(ev){
  var k=ev.key,n=tabs.length,j=i;
  if(k==="ArrowRight"){j=(i+1)%n;}
  else if(k==="ArrowLeft"){j=(i-1+n)%n;}
  else if(k==="Home"){j=0;}
  else if(k==="End"){j=n-1;}
  else{return;}
  ev.preventDefault();activate(j,true);
 });
});
activate(0,false);
})();
"""


def build_page(data: dict) -> str:
    n = data["n_sessions"]
    views = [
        ("sessions", "Sessions over time"),
        ("methods", "Method mix"),
        ("concerns", "Concern categories"),
        ("push", "DHIS2 push status"),
        ("coverage", "Coverage / completeness"),
        ("measurement", "Measurement"),
    ]
    tab_buttons = "".join(
        f'<button type="button" role="tab" id="tab-{vid}" aria-controls="view-{vid}" '
        f'aria-selected="{"true" if i == 0 else "false"}" tabindex="{"0" if i == 0 else "-1"}">'
        f"{esc(label)}</button>"
        for i, (vid, label) in enumerate(views)
    )

    # View 1: Sessions over time
    v1 = [
        f'<p class="key">{n} synthetic sessions in total, computed from '
        f"<code>data/synthetic/sessions.csv</code> at build time, dated "
        f"{esc(data['date_min'])} to {esc(data['date_max'])}.</p>"
    ]
    if data["bad_dates"]:
        v1.append(
            f"<p>{data['bad_dates']} row(s) had an unreadable date and are "
            "excluded from the daily chart.</p>"
        )
    v1.append("<h3>Daily session counts</h3>")
    v1.append(bar_chart_vertical("Daily synthetic sessions", data["daily"]))
    v1.append(
        table(
            ["Date", "Sessions"],
            [[d, str(c)] for d, c in data["daily"]],
            "Daily session counts as numbers",
        )
    )
    v1.append("<h3>Sessions by decision</h3>")
    v1.append(
        counts_table("Decision", data["decision"], n, "Sessions by decision as numbers")
    )
    v1.append("<h3>Sessions by age group</h3>")
    v1.append(
        counts_table("Age group", data["age_group"], n, "Sessions by age group as numbers")
    )
    v1.append(
        "<p class=\"note\">There is no breakdown by community: the synthetic "
        "session file has no community field, so none is invented here.</p>"
    )

    # View 2: Method mix
    top_method, top_n = data["methods"][0]
    v2 = [
        f"<p class=\"key\">Methods discussed ({len(data['methods'])} methods, "
        f"{n} sessions). Most discussed: {esc(top_method)} with {top_n} sessions.</p>",
        bar_chart_horizontal(
            "Method mix",
            data["methods"],
            f"Most discussed is {top_method} with {top_n} sessions.",
        ),
        counts_table("Method discussed", data["methods"], n, "Method counts and shares as numbers"),
    ]

    # View 3: Concern categories
    ct = data["concern_total"]
    v3 = [
        "<p>The frozen rules (<code>classifier.rules.decide</code>) ran over every "
        f"non-blank <code>concerns_text</code> in the session file at build time: "
        f"{data['concern_non_blank']} non-blank, {data['concern_blank']} blank. "
        "A row the rules did not categorise is shown as unclassified, never given "
        "a guessed category.</p>",
        table(
            ["Outcome", "Rows", "Share"],
            [[label, str(c), pct(c, ct)] for label, c in data["concern_rows"]],
            "Concern-sorting outcomes as numbers",
        ),
        f"<p class=\"note\">These {ct} rows are the classifier applied to synthetic "
        "session text at build time. Classifier limits (from HANDOFF): its "
        "published test set is synthetic and model-written, no speaker has "
        "reviewed those sentences, and the rules were tuned on the development "
        "set, so the published score may be optimistic. "
        f"Categorised in this file: {data['concern_categorised_total']} of "
        f"{data['concern_non_blank']} non-blank concerns.</p>",
    ]

    # View 4: DHIS2 push status
    v4 = [
        f'<p class="key">Push lines in <code>logs/dhis2_push.log</code>: '
        f"<strong>{data['push_total']}</strong></p>",
        f"<p>HTTP 2xx overall: <strong>{data['push_ok']} of {data['push_total']} "
        f"({pct(data['push_ok'], data['push_total'])})</strong></p>",
        f"<p>Last 30 push lines (run: {esc(data['push_last_run_label'])}): "
        f"<strong>{data['push_last30_ok']} of {data['push_last30_n']} HTTP 2xx "
        f"({pct(data['push_last30_ok'], data['push_last30_n'])})</strong></p>",
        table(
            ["HTTP code", "Pushes"],
            [[c, str(k)] for c, k in data["push_by_code"]],
            "Push counts by HTTP code as numbers",
        ),
        "<h3>Pushes by run</h3>",
        table(
            ["Run (start time)", "Push lines", "HTTP 2xx"],
            [[r, str(t), str(o)] for r, t, o in data["push_by_run"]],
            "Push counts by run as numbers",
        ),
        "<p class=\"note\">Counts only. This page has no way to push, and "
        "nothing here is sent.</p>",
    ]

    # View 5: Coverage / completeness
    cov_headers = ["ISO week", "Rows"] + FIVE_FIELDS + ["Stockout rate"]
    cov_rows = [
        [r["week"], str(r["rows"])]
        + [str(r[f]) for f in FIVE_FIELDS]
        + [str(r["stockout_rate"])]
        for r in data["coverage"]
    ]
    v5 = [
        "<p>For each ISO week: the share of rows where each of the five capture "
        "fields is non-blank, plus the stockout rate that week.</p>",
        table(cov_headers, cov_rows, "Weekly completeness and stockout rate as numbers"),
        "<p class=\"note\">Grouped per week only, because the synthetic session "
        "file has no community field to group by.</p>",
    ]

    # View 6: Measurement
    truth = data["meas_truth"]
    check1_word = "yes" if data["meas_check1"] else "no"
    check2_word = "yes" if data["meas_check2"] else "no"
    div = data["meas_divergences"]
    contained_word = (
        f"{data['meas_contained']} of {data['meas_comm_n']} community intervals "
        f"contain the true community rate"
    )
    v6 = [
        "<p>The measurement study (Stage 6b) is complete. Every number below was "
        "recomputed by this script from <code>measurement/results/*.csv</code> "
        "at build time, except the two posterior predictive p-values, whose "
        f"source is stated with them. {esc(PPC_SOURCE_NOTE)}</p>",
        "<h3>Check 1: does the pooled interval contain the planted truth?</h3>",
        f"<p>Model 1 pooled estimate of the adoption share: median "
        f"<strong>{fmt4(data['meas_pi_median'])}</strong>, mean "
        f"{fmt4(data['meas_pi_mean'])}, 95% interval "
        f"[{fmt4(data['meas_pi_lo'])}, {fmt4(data['meas_pi_hi'])}]. "
        f"The planted truth is {truth:.2f}. The interval contains it: "
        f"<strong>{check1_word}</strong>.</p>",
        "<h3>The direct question overstates</h3>",
        f"<p>Asking directly gave a yes-share of {fmt4(data['meas_direct'])} "
        f"(standard error {fmt4(data['meas_direct_se'])}), against the planted "
        f"truth of {truth:.2f}: an overstatement of "
        f"<strong>{data['meas_overstatement_pp']:.1f} points</strong> on this "
        f"draw. The crosswise raw estimate was {fmt4(data['meas_crosswise'])} "
        f"(standard error {fmt4(data['meas_crosswise_se'])}).</p>",
        "<h3>Convergence, in plain words</h3>",
        f"<p>The model fitting settled down cleanly: the largest "
        f"convergence warning score (R-hat) over all {data['meas_n_params']} "
        f"reported parameters is {data['meas_max_rhat']:.4f}, which is below "
        f"the 1.01 limit: <strong>{check2_word}</strong>. Divergences (failed "
        f"sampling steps): Model 1: {div.get('model1', 0)}; Model 2: "
        f"{div.get('model2', 0)}. The least steady main parameter still has "
        f"an effective sample of about {data['meas_min_ess_primary']:.0f} "
        "draws.</p>",
        "<h3>Model 2 weakness, stated plainly</h3>",
        f"<p><strong>{esc(contained_word)}</strong> (misses: communities "
        f"{esc(', '.join(data['meas_misses']))}). Shrinking each community "
        f"toward the middle hurt on this draw: the community model's typical "
        f"error was {data['meas_mae_post']:.4f}, worse than the plain raw "
        f"estimate's {data['meas_mae_raw']:.4f}. Its spread parameter (tau) "
        f"median was {data['meas_tau_median']:.4f}, against a planted "
        "generating spread of 0.5. Partial pooling did not recover the "
        "community rates well here; that is a finding of this draw, not a "
        "failed check.</p>",
        "<h3>Posterior predictive check</h3>",
        f"<p>p-values from the fitting run: Model 1: {PPC_P_VALUES['Model 1']}; "
        f"Model 2: {PPC_P_VALUES['Model 2']}. Both sit near one half, and the "
        "observed total fell inside both predictive intervals. "
        f"<span class=\"note\">{esc(PPC_SOURCE_NOTE)}</span></p>",
        "<h3>Community estimates (Model 2)</h3>",
        "<p>Per-community rates are shown as a table only: the values are "
        "too close together (all near one half) for bars to show honestly.</p>",
        table(
            ["Community", "True rate", "Raw estimate", "Posterior median", "95% interval", "Contains truth?"],
            [
                [
                    r["id"],
                    fmt4(r["true"]),
                    fmt4(r["raw"]),
                    fmt4(r["post"]),
                    f"[{fmt4(r['lo'])}, {fmt4(r['hi'])}]",
                    "Yes" if r["inside"] else "No",
                ]
                for r in data["meas_communities"]
            ],
            "Model 2 community estimates as numbers",
        ),
        "<p class=\"note\">Limits: the study data are synthetic and the truth "
        "is planted by the authors, so this shows how the methods behave "
        "under a known truth, not real clients. The assumed bias mechanism "
        "was calibrated to +20 points, not measured in real people.</p>",
    ]

    bodies = {
        "sessions": v1,
        "methods": v2,
        "concerns": v3,
        "push": v4,
        "coverage": v5,
        "measurement": v6,
    }
    panels = ""
    for i, (vid, label) in enumerate(views):
        hidden = "" if i == 0 else " hidden"
        panels += (
            f'<section class="panel" role="tabpanel" id="view-{vid}" '
            f'aria-labelledby="tab-{vid}" tabindex="0"{hidden}>\n'
            f"<h2>{esc(label)}</h2>\n" + "\n".join(bodies[vid]) + "\n</section>\n"
        )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lafiya — project dashboard (synthetic data, read-only)</title>
<style>{CSS}</style>
</head>
<body>
<main>
<header class="band">
<h1>Lafiya — project dashboard</h1>
<p>Read-only page over synthetic data. Not the phone app (the PWA is the
product). Nothing here is saved or sent, and this page cannot push to DHIS2.
Numbers are baked in at build time: they describe the committed files listed
under Sources, not live data. This is a single self-contained file: it opens
offline from disk, makes no external requests, and prints as-is.</p>
</header>
<div role="tablist" aria-label="Dashboard views">{tab_buttons}</div>
{panels}<footer>
<p><strong>Synthetic data only.</strong> Sources recomputed at build time:
<code>data/synthetic/sessions.csv</code>, <code>logs/dhis2_push.log</code>,
<code>classifier/rules.py</code> (run over the session concerns),
<code>measurement/results/model1_pooled_summary.csv</code>,
<code>measurement/results/raw_recovery.csv</code>,
<code>measurement/results/diagnostics.csv</code>,
<code>measurement/results/model2_hyper_summary.csv</code> and
<code>measurement/results/model2_community_summary.csv</code>.
The two posterior predictive p-values are the one exception, sourced where
they appear. There is no breakdown by community: the session file has no
community field, so none is invented.</p>
<p>To rebuild this page after the source files change, run from the
repository root: <code>.venv\\Scripts\\python.exe dashboard\\build_html.py</code>
then open <code>dashboard/lafiya-dashboard.html</code>. Until it is rebuilt,
figures here are the values baked in at the last build.</p>
<p>Keyboard: Tab to the view buttons, then Left/Right arrows (or Home/End)
to move between views. Every chart is followed by a table with the same
numbers.</p>
</footer>
</main>
<script>{JS}</script>
</body>
</html>
"""


def headline(data: dict) -> str:
    return (
        f"sessions={data['n_sessions']} "
        f"methods={';'.join(f'{k}:{v}' for k, v in data['methods'])} "
        f"concerns_nonblank={data['concern_non_blank']} "
        f"concerns_blank={data['concern_blank']} "
        f"concerns_categorised={data['concern_categorised_total']} "
        f"pushes={data['push_total']} pushes_ok={data['push_ok']} "
        f"last_run={data['push_last_run_label']} "
        f"meas_pi_median={fmt4(data['meas_pi_median'])} "
        f"meas_pi_ci=[{fmt4(data['meas_pi_lo'])}, {fmt4(data['meas_pi_hi'])}] "
        f"meas_direct={fmt4(data['meas_direct'])} "
        f"meas_contained={data['meas_contained']}/{data['meas_comm_n']}"
    )


def main() -> None:
    df = load_sessions()
    pushes = load_pushes()
    data = compute_all(df, pushes)
    page = build_page(data)
    OUTPUT_PATH.write_text(page, encoding="utf-8", newline="\n")
    print(headline(data))
    print(f"wrote {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
