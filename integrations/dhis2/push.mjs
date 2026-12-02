#!/usr/bin/env node
// Lafiya — turn a file of captured sessions into DHIS2 aggregate `dataValueSets`, POST one payload per
// batch to the LOCAL rehearsal server, read the values back, and append exactly one line per POST to
// logs/dhis2_push.log.
//
//   node integrations/dhis2/push.mjs --file integrations/dhis2/sessions_sample.json
//   node integrations/dhis2/push.mjs --generate --seed 20261127          # rebuild the sample file
//
// WHAT THIS IS FOR
//   The capture app holds one row per session. DHIS2 aggregate storage holds one NUMBER per
//   (organisation unit, period, data element, age band). This script is the bridge: it counts the
//   sessions into that grid and proves, by reading the values back, that the server holds the same
//   totals as the file.
//
// WHAT IT IS NOT
//   Not production, not Lafiya's server, and it holds counts only — never a per-session row. It refuses
//   any host that is not localhost/127.0.0.1 unless --allow-remote is passed; the public test day is a
//   separate, owner-authorised job.
//
// WHY EVERY BATCH CARRIES THE RUNNING TOTAL
//   A DHIS2 aggregate cell is keyed by (orgUnit, period, dataElement, age band). A second push of the
//   same cell REPLACES it; there is no "add". So batch 2 cannot send "the 10 new sessions" — that would
//   erase batch 1. Each batch therefore sends the month-to-date total for that period, recomputed from
//   the file. That is also what makes a re-run an update instead of a duplicate: same file in, same
//   totals out, `updated` in the response.
//
// WHERE THE UIDs COME FROM
//   lafiya_metadata.json — written by create_metadata.mjs — maps each form value to a stable `code`.
//   The UIDs themselves are re-resolved from the running server by that code on every run, because a
//   fresh `docker compose up` starts from the published demo database and every UID changes.

import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const LOG_PATH = join(ROOT, "logs", "dhis2_push.log");

// ------------------------------------------------------------------------------------ arguments
function flag(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return false;
  const next = process.argv[i + 1];
  return next === undefined || next.startsWith("--") ? true : next;
}
function option(name, fallback) {
  const v = flag(name);
  return v === false ? fallback : v;
}

const ALLOW_REMOTE = flag("allow-remote") === true;
const BASE = String(process.env.DHIS2_BASE || option("base", "http://localhost:8081")).replace(/\/$/, "");
const USER = process.env.DHIS2_USER || "admin";
const PASS = process.env.DHIS2_PASS || "district"; // the published DHIS2 demo login; no secret file
const AUTH = "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64");

const DATA_SET_CODE = "LAFIYA_FP_MONTHLY";
const AGE_COMBO_CODE = "LAFIYA_AGE_GROUP";
const STOCKOUT_CODE = "LAFIYA_FP_STOCKOUT";
const METADATA_FILE = join(HERE, "lafiya_metadata.json");
const DEFAULT_FILE = join(HERE, "sessions_sample.json");
const DEFAULT_SEED = 20261127;
const DEFAULT_BATCHES = 30;
const DEFAULT_PER_BATCH = 10; // the app sends up to ten sessions per request

const log = (msg) => console.log(`[push] ${msg}`);
const safe = (t) => { try { return JSON.parse(t); } catch { return t; } };

// ---------------------------------------------------------------------------------------- http
async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: AUTH,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body,
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, body: safe(text), text };
}

async function must(method, path, what) {
  const r = await api(method, path);
  if (!r.ok) throw new Error(`${what}: ${method} ${path} -> ${r.status} ${r.text.slice(0, 500)}`);
  return r;
}

function guardHost() {
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) && !ALLOW_REMOTE) {
    throw new Error(
      `refusing to push to ${BASE}: this script only touches a local rehearsal server. ` +
        `The public demo instance is a separate, owner-authorised job. Pass --allow-remote only if ` +
        `that authorisation exists.`,
    );
  }
}

// ------------------------------------------------------------------------- periods and dates
function lastCompleteMonth(from = new Date()) {
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth(); // 0-based, so this is already the previous month
  if (m === 0) { m = 12; y -= 1; }
  return `${y}${String(m).padStart(2, "0")}`;
}

function periodEndIso(period) {
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(4, 6));
  const last = new Date(Date.UTC(y, m, 0)); // day 0 of the next month = last day of this one
  return last.toISOString().slice(0, 10);
}

// ------------------------------------------------------------------- metadata, resolved by code
async function resolveMetadata() {
  let manifest;
  try {
    manifest = JSON.parse(await readFile(METADATA_FILE, "utf8"));
  } catch {
    throw new Error(
      `cannot read ${METADATA_FILE} — run node integrations/dhis2/create_metadata.mjs first`,
    );
  }

  const setRes = await must(
    "GET",
    `/api/dataSets.json?filter=code:eq:${DATA_SET_CODE}&paging=false` +
      `&fields=id,name,code,periodType,categoryCombo[id],organisationUnits[id,name],` +
      `dataSetElements[dataElement[id,code,name,categoryCombo[id]]]`,
    "read the data set",
  );
  const ds = (setRes.body.dataSets || [])[0];
  if (!ds) {
    throw new Error(
      `no data set with code ${DATA_SET_CODE} on ${BASE} — run ` +
        `node integrations/dhis2/create_metadata.mjs first`,
    );
  }

  // code -> UID for everything the data set holds. If the manifest names a code the server's set does
  // not hold, the metadata is older than this script and the run stops rather than skipping sessions.
  const uidByCode = new Map();
  for (const dse of ds.dataSetElements || []) {
    uidByCode.set(dse.dataElement.code, dse.dataElement.id);
  }

  const defs = manifest.objects.dataElements || [];
  const methodByValue = new Map();
  const decisionByValue = new Map();
  for (const el of defs) {
    if (!uidByCode.has(el.code)) {
      throw new Error(
        `the data set on ${BASE} does not hold ${el.code} (${el.name}) — re-run ` +
          `node integrations/dhis2/create_metadata.mjs to add it`,
      );
    }
    if (el.kind === "method") methodByValue.set(el.formValue, el.code);
    if (el.kind === "decision") decisionByValue.set(el.formValue, el.code);
  }
  if (!uidByCode.has(STOCKOUT_CODE)) {
    throw new Error(`the data set on ${BASE} does not hold ${STOCKOUT_CODE} — re-run create_metadata.mjs`);
  }

  // Age band -> category option combo. The age breakdown does NOT sit on the data set: the data set
  // keeps DHIS2's default combo, and each data element carries the Lafiya age combo instead (see
  // create_metadata.mjs). So the combo is resolved by its stable code, and every element in the set is
  // checked to use it — an element on a different combo would need a different categoryOptionCombo per
  // value, and guessing that is how a wrong total gets stored.
  const combos = await must(
    "GET",
    `/api/categoryCombos.json?filter=code:eq:${AGE_COMBO_CODE}&paging=false&fields=id,name,` +
      `categoryOptionCombos[id,name,categoryOptions[id,code,name]]`,
    "read the age-group category option combos",
  );
  const combo = (combos.body.categoryCombos || [])[0];
  if (!combo) {
    throw new Error(
      `no category combo with code ${AGE_COMBO_CODE} on ${BASE} — run ` +
        `node integrations/dhis2/create_metadata.mjs first`,
    );
  }
  const offCombo = [...uidByCode.keys()].filter((code) => {
    const dse = (ds.dataSetElements || []).find((d) => d.dataElement.code === code);
    return dse && dse.dataElement.categoryCombo && dse.dataElement.categoryCombo.id !== combo.id;
  });
  if (offCombo.length > 0) {
    throw new Error(
      `these elements do not use the age-group combo ${combo.id}: ${offCombo.join(", ")} — ` +
        `a value would be stored against the wrong disaggregation`,
    );
  }

  const codeByAgeValue = new Map(
    (manifest.objects.categoryOptions || []).filter((o) => o.formValue).map((o) => [o.formValue, o.code]),
  );
  const cocByAge = new Map();
  const ageByCoc = new Map();
  for (const coc of combo.categoryOptionCombos || []) {
    const options = coc.categoryOptions || [];
    if (options.length !== 1) continue;
    const ageValue = [...codeByAgeValue].find(([, code]) => code === options[0].code)?.[0];
    if (!ageValue) continue;
    cocByAge.set(ageValue, coc.id);
    ageByCoc.set(coc.id, ageValue);
  }
  if (cocByAge.size === 0) {
    throw new Error(
      `no age-band category option combo found on ${combo.id} — the age category is missing`,
    );
  }

  const orgUnit = (ds.organisationUnits || [])[0];
  if (!orgUnit) throw new Error(`the data set ${ds.id} has no organisation unit`);

  const formValueByCode = new Map(defs.map((el) => [el.code, el.formValue]));

  return {
    dataSet: { id: ds.id, name: ds.name, periodType: ds.periodType },
    orgUnit: { id: orgUnit.id, name: orgUnit.name },
    uidByCode,
    codeByUid: new Map([...uidByCode].map(([code, uid]) => [uid, code])),
    formValueByCode,
    methodByValue,
    decisionByValue,
    cocByAge,
    ageByCoc,
  };
}

// ------------------------------------------------------------------------------- the input file
async function loadSessions(path) {
  let file;
  try {
    file = JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    throw new Error(`cannot read ${path}: ${err.message}`);
  }
  if (!Array.isArray(file.batches) || file.batches.length === 0) {
    throw new Error(`${path} has no "batches" array`);
  }
  return file;
}

function stockoutYes(value, where) {
  if (value === true || value === "yes") return true;
  if (value === false || value === "no") return false;
  throw new Error(`${where}: stockout_indicator must be true/false or "yes"/"no", got ${JSON.stringify(value)}`);
}

function validateSession(session, meta, where) {
  const age = session.client_age_group;
  const method = session.method_discussed;
  const decision = session.decision;
  if (!meta.cocByAge.has(age)) {
    throw new Error(
      `${where}: age group ${JSON.stringify(age)} has no category option combo — ` +
        `known: ${[...meta.cocByAge.keys()].join(", ")}`,
    );
  }
  if (!meta.methodByValue.has(method)) {
    throw new Error(
      `${where}: method ${JSON.stringify(method)} has no data element — ` +
        `known: ${[...meta.methodByValue.keys()].join(", ")}`,
    );
  }
  if (!meta.decisionByValue.has(decision)) {
    throw new Error(
      `${where}: decision ${JSON.stringify(decision)} has no data element — ` +
        `known: ${[...meta.decisionByValue.keys()].join(", ")}`,
    );
  }
  return {
    age,
    method,
    decision,
    stockout: stockoutYes(session.stockout_indicator, where),
  };
}

// ------------------------------------------------------------------------------------ the count
// One session contributes exactly three counts: its method, its decision, and — only when the method
// was out of stock — the stockout count. The free-text `concerns_text` field has no aggregate
// destination at all: DHIS2 data elements hold numbers, so free text stays on the phone.
function countInto(grid, row) {
  const bump = (key) => grid.set(key, (grid.get(key) || 0) + 1);
  bump(`${row.age}|method|${row.method}`);
  bump(`${row.age}|decision|${row.decision}`);
  if (row.stockout) bump(`${row.age}|stockout|yes`);
}

function cellToPayload(key, meta) {
  const [age, kind, value] = key.split("|");
  const code = kind === "method" ? meta.methodByValue.get(value)
    : kind === "decision" ? meta.decisionByValue.get(value)
      : STOCKOUT_CODE;
  return {
    dataElement: meta.uidByCode.get(code),
    categoryOptionCombo: meta.cocByAge.get(age),
    value: null, // filled by the caller
    _code: code,
    _age: age,
  };
}

// ------------------------------------------------------------------------------------------ log
async function appendLog(line) {
  await mkdir(dirname(LOG_PATH), { recursive: true });
  await appendFile(LOG_PATH, line + "\n", "utf8");
}

// --------------------------------------------------------------------------------------- pushing
async function push(filePath) {
  guardHost();
  const meta = await resolveMetadata();
  const file = await loadSessions(filePath);
  log(`server ${BASE} — data set ${meta.dataSet.id} (${meta.dataSet.periodType}), ` +
    `org unit ${meta.orgUnit.name} (${meta.orgUnit.id})`);
  log(`${file.batches.length} batch(es) from ${filePath}`);

  const runStarted = new Date().toISOString();
  const gridByPeriod = new Map(); // period -> Map(cell key -> cumulative count)
  const totals = { sessions: 0, byStockout: 0 };
  const posted = [];

  for (const [index, batch] of file.batches.entries()) {
    const label = batch.label || `batch-${String(index + 1).padStart(2, "0")}`;
    const period = String(batch.period || "");
    if (!/^\d{4}(0[1-9]|1[0-2])$/.test(period)) {
      throw new Error(`${label}: period ${JSON.stringify(batch.period)} is not a DHIS2 month (yyyyMM)`);
    }
    if (!Array.isArray(batch.sessions)) throw new Error(`${label}: "sessions" is not an array`);

    if (!gridByPeriod.has(period)) gridByPeriod.set(period, new Map());
    const grid = gridByPeriod.get(period);
    for (const [i, session] of batch.sessions.entries()) {
      const row = validateSession(session, meta, `${label} session ${i + 1}`);
      countInto(grid, row);
      totals.sessions += 1;
      if (row.stockout) totals.byStockout += 1;
    }

    const dataValues = [...grid.entries()].map(([key, value]) => {
      const v = cellToPayload(key, meta);
      v.value = String(value);
      return v;
    });
    const payload = {
      dataSet: meta.dataSet.id,
      completeDate: new Date().toISOString().slice(0, 10),
      period,
      orgUnit: meta.orgUnit.id,
      dataValues: dataValues.map(({ dataElement, categoryOptionCombo, value }) => ({
        dataElement, categoryOptionCombo, value,
      })),
    };
    const body = JSON.stringify(payload);
    const sha = createHash("sha256").update(body).digest("hex");

    const res = await api("POST", "/api/dataValueSets?importStrategy=CREATE_AND_UPDATE", body);
    const summary = (res.body && res.body.response) || {};
    const counts = summary.importCount || {};
    const imported = Number(counts.imported || 0);
    const updated = Number(counts.updated || 0);
    const ignored = Number(counts.ignored || 0);
    const accepted = imported + updated;
    const conflicts = (summary.conflicts || []).length;
    const errCode = (res.body && (res.body.errorCode || res.body.code)) || "";

    const line = [
      new Date().toISOString(),
      `run=${runStarted}`,
      `batch=${label}`,
      `sha256=${sha}`,
      `http=${res.status}`,
      `imported=${imported}`,
      `updated=${updated}`,
      `ignored=${ignored}`,
      `accepted=${accepted}`,
      `conflicts=${conflicts}`,
      `period=${period}`,
      `orgUnit=${meta.orgUnit.id}`,
      `dataSet=${meta.dataSet.id}`,
      `values=${dataValues.length}`,
      `cumulativeSessions=${totals.sessions}`,
      ...(errCode ? [`error=${errCode}`] : []),
    ].join(" | ");
    await appendLog(line);

    const tag = `[${String(index + 1).padStart(2, "0")}/${file.batches.length}]`;
    if (!res.ok || ignored > 0) {
      console.log(
        `${tag} ${label} period=${period} sessions=${batch.sessions.length} ` +
          `http=${res.status} imported=${imported} updated=${updated} ignored=${ignored} ` +
          `cells=${dataValues.length}${errCode ? ` error=${errCode}` : ""}`,
      );
      throw new Error(
        `import rejected or partly ignored: HTTP ${res.status} ${res.text.slice(0, 600)}`,
      );
    }
    console.log(
      `${tag} ${label} period=${period} sessions=${batch.sessions.length} ` +
        `(month to date ${totals.sessions}) http=${res.status} ` +
        `imported=${imported} updated=${updated} cells=${dataValues.length}`,
    );
    posted.push({ label, period, sessions: batch.sessions.length, cells: dataValues.length, imported, updated });
  }

  // ------------------------------------------------------------------------------- read it back
  const periods = [...gridByPeriod.keys()];
  const stored = new Map(); // "period|code|age" -> number
  let readStatus = 0;
  let readCount = 0;
  for (const period of periods) {
    const r = await must(
      "GET",
      `/api/dataValueSets.json?dataSet=${meta.dataSet.id}&period=${period}&orgUnit=${meta.orgUnit.id}`,
      `read back ${period}`,
    );
    readStatus = r.status;
    for (const v of r.body.dataValues || []) {
      if (v.value === "" || v.value === undefined || v.value === null) continue;
      const code = meta.codeByUid.get(v.dataElement) || `unknown:${v.dataElement}`;
      const age = meta.ageByCoc.get(v.categoryOptionCombo) || `unknown:${v.categoryOptionCombo}`;
      const kind = code === STOCKOUT_CODE ? "stockout"
        : code.startsWith("LAFIYA_FP_DECISION_") ? "decision" : "method";
      const field = kind === "stockout" ? "yes" : (meta.formValueByCode.get(code) || code);
      stored.set(`${period}|${age}|${kind}|${field}`, Number(v.value));
      readCount += 1;
    }
  }

  // Expected = exactly what was sent: the cumulative grid, no zeros.
  const expected = new Map();
  for (const [period, grid] of gridByPeriod) {
    for (const [key, value] of grid) {
      const [age, kind, field] = key.split("|");
      expected.set(`${period}|${age}|${kind}|${field}`, value);
    }
  }

  const keys = new Set([...expected.keys(), ...stored.keys()]);
  const mismatches = [];
  for (const key of keys) {
    const want = expected.get(key);
    const got = stored.get(key);
    if (want !== got) mismatches.push({ key, want, got });
  }

  const sumWhere = (map, kind) =>
    [...map.entries()].filter(([k]) => k.includes(`|${kind}|`)).reduce((n, [, v]) => n + v, 0);

  log(`read-back: HTTP ${readStatus}, ${readCount} value(s) for ${periods.join(", ")} at ` +
    `${meta.orgUnit.name} (${meta.orgUnit.id})`);
  log(`cells compared: ${keys.size} — ${keys.size - mismatches.length} match, ${mismatches.length} differ`);
  log(`sessions in file: ${totals.sessions}`);
  log(`  method counts on server:   ${sumWhere(stored, "method")}`);
  log(`  decision counts on server: ${sumWhere(stored, "decision")}`);
  log(`  stockout (yes) on server:  ${sumWhere(stored, "stockout")}  (file: ${totals.byStockout})`);
  for (const m of mismatches.slice(0, 20)) {
    log(`  MISMATCH ${m.key}: file ${m.want === undefined ? "(absent)" : m.want}, ` +
      `server ${m.got === undefined ? "(absent)" : m.got}`);
  }

  const pass =
    mismatches.length === 0 &&
    sumWhere(stored, "method") === totals.sessions &&
    sumWhere(stored, "decision") === totals.sessions &&
    sumWhere(stored, "stockout") === totals.byStockout;

  log(
    `RESULT ${pass ? "PASS" : "FAIL"} — ${totals.sessions} sessions in ${file.batches.length} batch(es) ` +
      `became ${readCount} stored values; ${posted.length} POST(s) logged to ` +
      `logs/dhis2_push.log`,
  );
  if (!pass) process.exitCode = 1;
  return pass;
}

// ------------------------------------------------------------------------------------ generating
// A small deterministic generator so the sample file can be rebuilt from the seed alone. Not random
// enough to matter, and deliberately not a model of real capture: it exists to cover every cell.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CONCERNS = [
  "",
  "",
  "asked about side effects",
  "worried about cost",
  "wants to switch next month",
  "partner not supportive",
  "asked how long the implant lasts",
];

async function generate({ out, seed, batches, perBatch, period }) {
  const manifest = JSON.parse(await readFile(METADATA_FILE, "utf8"));
  const ages = manifest.form.ageGroups.map((a) => a.value);
  const methods = manifest.form.methods.map((m) => m.value);
  const decisions = manifest.form.decisions.map((d) => d.value);
  const rand = mulberry32(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];

  const rows = [];
  // 1. every age × method exactly once, so no method cell can be empty by chance
  for (const age of ages) {
    for (const method of methods) {
      rows.push({ client_age_group: age, method_discussed: method, decision: pick(decisions),
        stockout_indicator: rand() < 0.2, concerns_text: pick(CONCERNS) });
    }
  }
  // 2. every age × decision exactly once
  for (const age of ages) {
    for (const decision of decisions) {
      rows.push({ client_age_group: age, method_discussed: pick(methods), decision,
        stockout_indicator: rand() < 0.2, concerns_text: pick(CONCERNS) });
    }
  }
  // 3. at least one stockout per age band
  for (const age of ages) {
    rows.push({ client_age_group: age, method_discussed: pick(methods), decision: pick(decisions),
      stockout_indicator: true, concerns_text: pick(CONCERNS) });
  }
  // 4. the rest, drawn uniformly
  const target = batches * perBatch;
  if (target < rows.length) {
    throw new Error(
      `--batches × --sessions-per-batch = ${target} is below the ${rows.length} sessions needed to ` +
        `cover every age × method and age × decision cell`,
    );
  }
  while (rows.length < target) {
    rows.push({ client_age_group: pick(ages), method_discussed: pick(methods), decision: pick(decisions),
      stockout_indicator: rand() < 0.3, concerns_text: pick(CONCERNS) });
  }

  const outBatches = [];
  for (let b = 0; b < batches; b += 1) {
    outBatches.push({
      label: `rehearsal-batch-${String(b + 1).padStart(2, "0")}`,
      period,
      sessions: rows.slice(b * perBatch, (b + 1) * perBatch),
    });
  }

  const file = {
    _README:
      "SYNTHETIC. Not real clients, not real sessions, no personal data. Every row was generated by " +
      "integrations/dhis2/push.mjs --generate from the seed below and covers the five fields the " +
      "capture form holds (concerns_text is carried but cannot be aggregated: DHIS2 holds numbers). " +
      "Regenerate with the same seed to get the same sessions; the bytes differ because the file " +
      "records when it was generated.",
    synthetic: true,
    generator: {
      command: `node integrations/dhis2/push.mjs --generate --seed ${seed} ` +
        `--batches ${batches} --sessions-per-batch ${perBatch} --period ${period}`,
      seed,
      batches,
      sessionsPerBatch: perBatch,
      period,
      generatedAt: new Date().toISOString(),
    },
    orgUnit: { id: "Rp268JB6Ne4", name: "Adonkia CHP" },
    totalSessions: rows.length,
    batches: outBatches,
  };
  await writeFile(out, JSON.stringify(file, null, 2) + "\n", "utf8");

  const stockouts = rows.filter((r) => r.stockout_indicator === true).length;
  log(`wrote ${out}: ${rows.length} synthetic sessions in ${batches} batch(es) of ${perBatch}, ` +
    `period ${period}, seed ${seed}, ${stockouts} with the method out of stock`);
  log(`every age × method (${ages.length * methods.length}) and age × decision ` +
    `(${ages.length * decisions.length}) cell is covered at least once`);
}

// ============================================================================================ main
async function main() {
  if (flag("generate") !== false) {
    const out = String(option("out", DEFAULT_FILE));
    await generate({
      out,
      seed: Number(option("seed", DEFAULT_SEED)),
      batches: Number(option("batches", DEFAULT_BATCHES)),
      perBatch: Number(option("sessions-per-batch", DEFAULT_PER_BATCH)),
      period: String(option("period", lastCompleteMonth())),
    });
    return;
  }
  const file = String(option("file", DEFAULT_FILE));
  await push(file);
}

main().catch((err) => {
  console.error("[push] FAILED:", err.message);
  // exitCode rather than process.exit(): exiting with a response body still open trips a libuv
  // assertion on Node 24 and prints a confusing second error after the real one.
  process.exitCode = 1;
});
