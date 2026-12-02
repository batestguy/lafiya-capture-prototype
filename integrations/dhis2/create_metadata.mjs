#!/usr/bin/env node
// Lafiya - create the missing family planning metadata in a DHIS2 instance (the local rehearsal by
// default, or a public demo when --allow-remote is passed), then push one aggregated month and read it back.
//
//   node integrations/dhis2/create_metadata.mjs
//
// WHAT THIS IS FOR
//   The Sierra Leone demo database has no data set that carries a monthly count of family planning
//   sessions (see .agent/T14-report.md). This script creates the smallest metadata that mirrors the
//   capture form, imports one month of synthetic aggregates, and prints what the server gives back.
//   Every created object is prefixed "LAFIYA PROTOTYPE — " so nobody mistakes it for the country's
//   real metadata.
//
// WHAT IT IS NOT
//   Not production. Not Lafiya's server. Not a substitute for the public test day, which is a
//   separate owner-authorised job against a different host. It holds counts only — never a
//   per-session row, never a client-level record.
//
// WHERE THE VALUES COME FROM
//   The age groups, the methods, the decisions and the stockout yes/no are read from the capture
//   form itself, app/index.html (lines 42-59, 78-81 and 88-91), and are declared once in FORM below.
//   Nothing here invents a contraception option the form does not offer; the check at the top of
//   main() re-reads index.html and fails if the two have drifted apart.
//
// IDEMPOTENT
//   Every object is looked up by its `code` first and reused if it exists, so a second run creates
//   nothing new and the import simply overwrites the same values. Verified by running it twice.
//
// AUTH
//   The published demo login (admin / district), from env if set. No token is written to disk and
//   none is printed. Runs only against a local host by default; see --allow-remote below.

import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.DHIS2_BASE || "http://localhost:8081").replace(/\/$/, "");
const USER = process.env.DHIS2_USER || "admin";
const PASS = process.env.DHIS2_PASS || "district";
const AUTH = "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64");
const ALLOW_REMOTE = process.argv.includes("--allow-remote");

const NAME_PREFIX = "LAFIYA PROTOTYPE — ";
const SHORT_PREFIX = "Lafiya ";
const CODE_PREFIX = "LAFIYA_";

// ---------------------------------------------------------------- the form, as the form offers it
// `value` is the option's value= in app/index.html; `label` is its visible text.
const FORM = {
  source: "app/index.html",
  ageGroups: [
    { value: "15-19", label: "15 to 19" },
    { value: "20-24", label: "20 to 24" },
    { value: "25-29", label: "25 to 29" },
    { value: "30-34", label: "30 to 34" },
    { value: "35-49", label: "35 to 49" },
  ],
  methods: [
    { value: "oral-pill", label: "Oral contraceptive pill" },
    { value: "injectable", label: "Injectable (DMPA)" },
    { value: "implant", label: "Implant" },
    { value: "iud", label: "IUD" },
    { value: "male-condom", label: "Male condom" },
    { value: "emergency-contraception", label: "Emergency contraception" },
  ],
  // The fifth field. A decision is a count, not a lookup: one data element per outcome, so the sum of
  // the four equals the session count, exactly as the sum of the methods does.
  decisions: [
    { value: "new-user", label: "New user" },
    { value: "continuing", label: "Continuing user" },
    { value: "switched", label: "Switched method" },
    { value: "stopped", label: "Stopped using" },
  ],
  // The form's method <select> is `required`, so there is no such thing as a session with no
  // method. A "total sessions" element would duplicate the sum of the method elements, so none is
  // created. The total is derivable and always equal to the sum of the parts.
  hasUnassignedSessions: false,
};

// DHIS2's own default category option. A category that is used for disaggregation carries it as a
// member so a value can be recorded without a known age; the form requires an age group, so this
// option is expected to stay empty in practice.
const DHIS2_DEFAULT_CATEGORY_OPTION = "xYerKDKCefk";
const DHIS2_DEFAULT_CATEGORY_COMBO = "bjDvmb4bfuf";

// One facility from the demo hierarchy, level 4 ("Facility"): Adonkia CHP, Rural Western Area.
// Any of the 1,166 level-4 units would do; this one is the first in the snapshot and has no
// geometry, so it cannot be mistaken for a mapped real catchment.
const ORG_UNIT = { id: "Rp268JB6Ne4", name: "Adonkia CHP", level: 4, levelName: "Facility" };

// ------------------------------------------------------------------------------- small utilities
const log = (msg) => console.log(`[create_metadata] ${msg}`);
const safe = (t) => { try { return JSON.parse(t); } catch { return t; } };

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Authorization: AUTH,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, ok: res.ok, body: safe(text), text };
}

async function must(method, path, body, what) {
  const r = await api(method, path, body);
  if (!r.ok) throw new Error(`${what}: ${method} ${path} -> ${r.status} ${r.text.slice(0, 500)}`);
  return r;
}

// Last complete month, in DHIS2's yyyyMM form.
function lastCompleteMonth(from = new Date()) {
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth(); // 0-based, so this is already the previous month
  if (m === 0) { m = 12; y -= 1; }
  return `${y}${String(m).padStart(2, "0")}`;
}

const codeFor = (suffix) => CODE_PREFIX + suffix.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").toUpperCase();

// ------------------------------------------------------------------ guard: form and script agree
async function assertFormUnchanged() {
  const html = await readFile(join(HERE, "..", "..", "app", "index.html"), "utf8");
  const block = (start, end) => {
    const a = html.indexOf(start);
    const b = html.indexOf(end, a);
    return a === -1 || b === -1 ? "" : html.slice(a, b);
  };
  const ageBlock = block('id="client_age_group"', "</select>");
  const methodBlock = block('id="method_discussed"', "</select>");
  const decisionBlock = block('id="decision"', "</select>");
  const foundAge = [...ageBlock.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  const foundMethod = [...methodBlock.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  const foundDecision = [...decisionBlock.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  const expectAge = FORM.ageGroups.map((a) => a.value);
  const expectMethod = FORM.methods.map((m) => m.value);
  const expectDecision = FORM.decisions.map((d) => d.value);
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (!same(foundAge, expectAge)) {
    throw new Error(
      `the form's age groups changed: app/index.html has ${JSON.stringify(foundAge)}, ` +
        `this script has ${JSON.stringify(expectAge)} — update FORM in this file, do not guess`,
    );
  }
  if (!same(foundMethod, expectMethod)) {
    throw new Error(
      `the form's methods changed: app/index.html has ${JSON.stringify(foundMethod)}, ` +
        `this script has ${JSON.stringify(expectMethod)} — update FORM in this file, do not guess`,
    );
  }
  if (!same(foundDecision, expectDecision)) {
    throw new Error(
      `the form's decisions changed: app/index.html has ${JSON.stringify(foundDecision)}, ` +
        `this script has ${JSON.stringify(expectDecision)} — update FORM in this file, do not guess`,
    );
  }
  log(`form check OK: ${foundAge.length} age groups, ${foundMethod.length} methods, ` +
    `${foundDecision.length} decisions, read from app/index.html`);
}

// --------------------------------------------------------------------------- stack and server wait
function composeUp() {
  const file = join(HERE, "docker-compose.yml");
  log("server not answering; starting the local stack (docker compose up -d)");
  execFileSync("docker", ["compose", "-f", file, "up", "-d"], { stdio: "inherit" });
}

async function waitForServer(seconds = 420) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    try {
      const r = await api("GET", "/api/system/info.json");
      if (r.ok) return r.body;
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) throw new Error(`server did not answer on ${BASE} within ${seconds}s`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}

// ------------------------------------------------------------------------------ idempotent create
async function ensureDataWriteAccess(collection, shareType, id, label) {
  const read = () =>
    must("GET", `/api/${collection}/${id}.json?fields=id,access[data[write,read]]`, undefined, `read access of ${label}`);
  const r = await read();
  if (r.body.access && r.body.access.data && r.body.access.data.write === true) return;
  // Objects created over the API default to "rw------": metadata read and write, but no data
  // dimension. An import whose category option combo carries that default is refused with E7613
  // ("Category option combo not found or not accessible for writing data"), and a data set
  // likewise with E7601. The fourth character group is the data dimension, hence "rwrw----".
  // Every demo object this server ships with is shared the same way.
  log(`${label} ${id} has no data-entry write access; setting sharing to rwrw----`);
  await must(
    "POST",
    `/api/sharing?type=${shareType}&id=${id}`,
    { publicAccess: "rwrw----", external: false, users: {}, userGroups: {} },
    `set data-entry access on ${label}`,
  );
  const after = await read();
  if (!after.body.access || !after.body.access.data || after.body.access.data.write !== true) {
    throw new Error(
      `${label} ${id} still has no data-entry write access after the sharing update: ` +
        JSON.stringify(after.body.access),
    );
  }
  log(`${label} ${id} now accepts data entry`);
}

async function findByCode(collection, code) {
  const r = await must(
    "GET",
    `/api/${collection}.json?filter=code:eq:${encodeURIComponent(code)}&paging=false` +
      `&fields=id,name,shortName,code`,
    undefined,
    `lookup ${collection} ${code}`,
  );
  const list = (r.body && r.body[collection]) || [];
  return list[0] || null;
}

// Looks the object up by code, reuses it, or creates it and looks it up again for the real UID.
async function ensure({ collection, endpoint, code, payload, what }) {
  const existing = await findByCode(collection, code);
  if (existing) {
    log(`exists   ${what} ${existing.id}  (${code})`);
    return { id: existing.id, name: existing.name, code, created: false };
  }
  const r = await api("POST", `/api/${endpoint}`, payload);
  if (!r.ok && r.status !== 201) {
    throw new Error(`create ${what}: POST /api/${endpoint} -> ${r.status} ${r.text.slice(0, 500)}`);
  }
  const after = await findByCode(collection, code);
  if (!after) {
    throw new Error(
      `create ${what}: POST /api/${endpoint} returned ${r.status} but no ${collection} with code ${code} ` +
        `can be read back — the server accepted the request without storing it`,
    );
  }
  log(`created  ${what} ${after.id}  (${code})`);
  return { id: after.id, name: after.name, code, created: true };
}

// A data set that already exists is reused by `ensure` and therefore does NOT pick up elements added
// to this script later (the decision elements were added after the first run). Read the set and, if
// any element is missing, update the set with the full list rather than failing the read-back check.
async function ensureDataSetElements(dataSetId, elements) {
  const r = await must(
    "GET",
    `/api/dataSets/${dataSetId}.json?fields=id,name,shortName,code,periodType,publicAccess,` +
      `categoryCombo[id],organisationUnits[id],dataSetElements[dataElement[id,code]]`,
    undefined,
    "read the data set before checking its elements",
  );
  const have = new Set((r.body.dataSetElements || []).map((d) => d.dataElement.code));
  const missing = elements.filter((e) => !have.has(e.code));
  if (missing.length === 0) return;
  log(`data set ${dataSetId} is missing ${missing.length} element(s): ` +
    `${missing.map((e) => e.code).join(", ")} — updating the set`);
  await must(
    "PUT",
    `/api/dataSets/${dataSetId}`,
    {
      id: dataSetId,
      name: r.body.name,
      shortName: r.body.shortName,
      code: r.body.code,
      periodType: r.body.periodType,
      categoryCombo: { id: r.body.categoryCombo.id },
      organisationUnits: (r.body.organisationUnits || []).map((o) => ({ id: o.id })),
      publicAccess: r.body.publicAccess || "rwrw----",
      dataSetElements: elements.map((e) => ({ dataElement: { id: e.id } })),
    },
    "add the missing elements to the data set",
  );
  log(`data set ${dataSetId} updated`);
}

// ------------------------------------------------------------------------------- the data elements
async function ensureDataElement({ code, name, shortName, categoryComboId }) {
  return ensure({
    collection: "dataElements",
    endpoint: "dataElements",
    code,
    what: `data element ${name}`,
    payload: {
      name: NAME_PREFIX + name,
      shortName: SHORT_PREFIX + shortName,
      code,
      description:
        "Lafiya prototype. Created by integrations/dhis2/create_metadata.mjs for a prototype rehearsal " +
        "(local, or a public demo). Mirrors one field of the capture form. Not the country's real metadata.",
      domainType: "AGGREGATE",
      valueType: "INTEGER_ZERO_OR_POSITIVE",
      aggregationType: "SUM",
      categoryCombo: { id: categoryComboId },
    },
  });
}

// ------------------------------------------------------------------------------------ read helpers
async function categoryOptionCombosOf(comboId) {
  const r = await must(
    "GET",
    `/api/categoryCombos/${comboId}.json?fields=id,name,categoryOptionCombos[id,name,categoryOptions[id,name]]`,
    undefined,
    `read categoryOptionCombos of ${comboId}`,
  );
  return r.body.categoryOptionCombos || [];
}

// The COC that carries exactly one age option. Falls back to a name match if this DHIS2 does not
// serialise categoryOptions on the combination (it does on 2.39.1, kept as a safety net).
function cocFor(cocs, option) {
  const byOptions = cocs.find(
    (c) => (c.categoryOptions || []).length === 1 && c.categoryOptions[0].id === option.id,
  );
  if (byOptions) return byOptions;
  return cocs.find((c) => (c.name || "").trim() === option.name.trim()) || null;
}

// ============================================================================================ main
async function main() {
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE) && !ALLOW_REMOTE) {
    throw new Error(
      `refusing to write metadata to ${BASE}: this script only touches a local rehearsal server. ` +
        `The public demo instance is a separate, owner-authorised job. Pass --allow-remote only if that ` +
        `authorisation exists.`,
    );
  }

  await assertFormUnchanged();

  let info;
  try {
    const r = await api("GET", "/api/system/info.json");
    if (!r.ok) throw new Error(String(r.status));
    info = r.body;
  } catch {
    composeUp();
    info = await waitForServer();
  }
  log(`server ${BASE} version ${info.version} rev ${info.revision}`);

  const server = { baseUrl: BASE, version: info.version, revision: info.revision, serverDate: info.serverDate };
  const created = { categoryOptions: [], category: null, categoryCombo: null, dataElements: [], dataSet: null };

  // ---- 1. the age-group category: one option per form age group, plus DHIS2's own default option
  const ageOptions = [];
  for (const age of FORM.ageGroups) {
    const o = await ensure({
      collection: "categoryOptions",
      endpoint: "categoryOptions",
      code: codeFor(`AGE_${age.value}`),
      what: `category option Age ${age.value}`,
      payload: {
        name: `${NAME_PREFIX}Age ${age.value}`,
        shortName: `${SHORT_PREFIX}${age.value}`,
        code: codeFor(`AGE_${age.value}`),
        description: `Lafiya prototype age band "${age.label}", as offered by app/index.html.`,
        publicAccess: "rwrw----",
      },
    });
    await ensureDataWriteAccess("categoryOptions", "categoryOption", o.id, `category option Age ${age.value}`);
    // The option object itself, for the COC lookup below.
    ageOptions.push({ ...o, formValue: age.value, formLabel: age.label });
  }
  created.categoryOptions = ageOptions;

  const defaultOption = await must(
    "GET",
    `/api/categoryOptions/${DHIS2_DEFAULT_CATEGORY_OPTION}.json?fields=id,name`,
    undefined,
    "read DHIS2 default category option",
  );
  log(`DHIS2 default category option: ${defaultOption.body.id} (${defaultOption.body.name})`);

  const category = await ensure({
    collection: "categories",
    endpoint: "categories",
    code: codeFor("AGE_GROUP"),
    what: "category Age group",
    payload: {
      name: `${NAME_PREFIX}Age group`,
      shortName: `${SHORT_PREFIX}Age group`,
      code: codeFor("AGE_GROUP"),
      dataDimensionType: "DISAGGREGATION",
      dataDimension: true,
      categoryOptions: [...ageOptions.map((o) => ({ id: o.id })), { id: DHIS2_DEFAULT_CATEGORY_OPTION }],
    },
  });
  created.category = category;

  const combo = await ensure({
    collection: "categoryCombos",
    endpoint: "categoryCombos",
    code: codeFor("AGE_GROUP"),
    what: "category combo Age group",
    payload: {
      name: `${NAME_PREFIX}Age group`,
      shortName: `${SHORT_PREFIX}Age group`,
      code: codeFor("AGE_GROUP"),
      dataDimensionType: "DISAGGREGATION",
      categories: [{ id: category.id }],
    },
  });
  created.categoryCombo = combo;

  // The combination DHIS2 makes for each age band. The set is exactly the five age options, because
  // 2.43.2 keeps only real members of the category and refuses to create a single COC by hand
  // (`POST /api/categoryOptionCombos` -> 409 E1129: COCs must be auto-generated or metadata-imported).
  // This script used to also ask for a COC for DHIS2's own default category option, which 2.39.1
  // granted and 2.43.2 does not; nothing reads that COC — push.mjs keys values by age band — so the
  // five age combinations are the correct target. If one is missing, that is a server problem to
  // report, not something to paper over (verified against play.im.dhis2.org 2.43.2.1 on 1 Dec 2026).
  const cocs = await categoryOptionCombosOf(combo.id);
  log(`category option combos on ${combo.id}: ${cocs.length} — ${cocs.map((c) => c.name).join(" | ")}`);
  const wanted = ageOptions.map((o) => ({ id: o.id, name: `${NAME_PREFIX}Age ${o.formValue}` }));
  for (const opt of wanted) {
    if (cocFor(cocs, opt)) continue;
    throw new Error(
      `no category option combo for ${opt.name} on ${combo.id}: the server generated ` +
        `${cocs.length} (${cocs.map((c) => c.name).join(" | ")}). Single-COC creation is forbidden ` +
        `on 2.43.2 (E1129), so this cannot be repaired from here.`,
    );
  }

  // ---- 2. one data element per method the form offers
  for (const method of FORM.methods) {
    const de = await ensureDataElement({
      code: codeFor(`FP_${method.value}`),
      name: `${method.label} sessions`,
      shortName: method.value.slice(0, 40),
      categoryComboId: combo.id,
    });
    created.dataElements.push({ ...de, formValue: method.value, formLabel: method.label, kind: "method" });
  }

  // ---- 3. one data element for stockout: count of sessions where the method was out of stock
  const stockout = await ensureDataElement({
    code: codeFor("FP_STOCKOUT"),
    name: "Sessions with method out of stock",
    shortName: "stockout",
    categoryComboId: combo.id,
  });
  created.dataElements.push({
    ...stockout,
    formValue: "stockout_indicator",
    formLabel: "Was the method out of stock today? yes",
    kind: "stockout",
  });

  // ---- 3b. one data element per decision outcome (the fifth capture field)
  for (const decision of FORM.decisions) {
    const de = await ensureDataElement({
      code: codeFor(`FP_DECISION_${decision.value}`),
      name: `Sessions with decision ${decision.label.toLowerCase()}`,
      shortName: `decision ${decision.value}`,
      categoryComboId: combo.id,
    });
    created.dataElements.push({
      ...de,
      formValue: decision.value,
      formLabel: `Decision: ${decision.label}`,
      kind: "decision",
    });
  }

  // ---- 4. one monthly data set, one facility, carrying those elements
  // The age band travels on each value's categoryOptionCombo (the element's own combos), so the data
  // set keeps DHIS2's default category combo. That is exactly the payload shape the spec fixes:
  // {dataSet, completeDate, period, orgUnit, dataValues:[{dataElement, categoryOptionCombo, value}]}
  // with no attributeOptionCombo to invent.
  const dataSet = await ensure({
    collection: "dataSets",
    endpoint: "dataSets",
    code: codeFor("FP_MONTHLY"),
    what: "data set Monthly family planning sessions",
    payload: {
      name: `${NAME_PREFIX}Monthly family planning sessions`,
      shortName: `${SHORT_PREFIX}FP monthly`,
      code: codeFor("FP_MONTHLY"),
      description:
        "Lafiya prototype aggregate: one month of family planning sessions for one facility, by age " +
        "band, from the five fields the capture form holds. Synthetic data only.",
      periodType: "Monthly",
      categoryCombo: { id: DHIS2_DEFAULT_CATEGORY_COMBO },
      organisationUnits: [{ id: ORG_UNIT.id }],
      dataSetElements: created.dataElements.map((e) => ({ dataElement: { id: e.id } })),
      // A data set created over the API defaults to "rw------", which grants metadata access but
      // NOT data-entry access: an import into it is refused with E7601 ("User does not have write
      // access for DataSet"), even for the admin user who created it. The fourth character group is
      // the data dimension, hence "rwrw----". The existing demo sets share themselves the same way.
      publicAccess: "rwrw----",
    },
  });
  created.dataSet = dataSet;

  // Elements added to this script after the set was first created are not in it yet.
  await ensureDataSetElements(dataSet.id, created.dataElements);

  // Check the data-entry access rather than trusting the create response, and repair it if this set
  // already existed from an earlier run.
  await ensureDataWriteAccess("dataSets", "dataSet", dataSet.id, "data set");

  // Confirm the server really holds the elements in the set — a 201 on the create is not enough.
  const setRead = await must(
    "GET",
    `/api/dataSets/${dataSet.id}.json?fields=id,name,periodType,code,` +
      `categoryCombo[id,name],organisationUnits[id,name,level],dataSetElements[dataElement[id,name,code]]`,
    undefined,
    "read back the data set",
  );
  const inSet = (setRead.body.dataSetElements || []).map((d) => d.dataElement.code).sort();
  const expected = created.dataElements.map((e) => e.code).sort();
  if (JSON.stringify(inSet) !== JSON.stringify(expected)) {
    throw new Error(
      `the data set holds ${JSON.stringify(inSet)} but ${JSON.stringify(expected)} was sent — ` +
        `it was accepted and stored partially; do not build the aggregation against it yet`,
    );
  }
  log(`data set ${dataSet.id} holds ${inSet.length} elements, ${setRead.body.periodType}, ` +
    `org units ${(setRead.body.organisationUnits || []).map((o) => `${o.name} (${o.id}, L${o.level})`).join(", ")}`);

  // ---- 5. one synthetic month: three methods × two age groups, one stockout count, two decisions
  const period = lastCompleteMonth();
  const cocId = (formValue) => {
    const opt = ageOptions.find((o) => o.formValue === formValue);
    const coc = cocFor(cocs, { id: opt.id, name: `${NAME_PREFIX}Age ${formValue}` });
    if (!coc) throw new Error(`no category option combo for age ${formValue} on combo ${combo.id}`);
    return coc.id;
  };
  const deId = (formValue) => {
    const el = created.dataElements.find((e) => e.formValue === formValue);
    if (!el) throw new Error(`no data element for ${formValue}`);
    return el.id;
  };

  const synthetic = [
    { field: "oral-pill", age: "15-19", value: 4 },
    { field: "oral-pill", age: "20-24", value: 6 },
    { field: "injectable", age: "15-19", value: 3 },
    { field: "injectable", age: "20-24", value: 5 },
    { field: "implant", age: "15-19", value: 1 },
    { field: "implant", age: "20-24", value: 2 },
    { field: "stockout_indicator", age: "20-24", value: 3 },
    { field: "new-user", age: "15-19", value: 5 },
    { field: "new-user", age: "20-24", value: 7 },
    { field: "continuing", age: "15-19", value: 3 },
    { field: "continuing", age: "20-24", value: 6 },
  ];

  const payload = {
    dataSet: dataSet.id,
    completeDate: new Date().toISOString().slice(0, 10),
    period,
    orgUnit: ORG_UNIT.id,
    dataValues: synthetic.map((r) => ({
      dataElement: deId(r.field),
      categoryOptionCombo: cocId(r.age),
      value: String(r.value),
    })),
  };

  log("exact payload as sent:");
  console.log(JSON.stringify(payload, null, 2));

  const imported = await api(
    "POST",
    "/api/dataValueSets?importStrategy=CREATE_AND_UPDATE",
    payload,
  );
  log(`import: HTTP ${imported.status} ${JSON.stringify(imported.body).slice(0, 300)}`);
  if (!imported.ok) {
    throw new Error(`import rejected: ${imported.status} ${imported.text.slice(0, 800)}`);
  }

  // ---- 6. read it back: what the server actually stored, for that period and that unit
  const readBack = await must(
    "GET",
    `/api/dataValueSets.json?dataSet=${dataSet.id}&period=${period}&orgUnit=${ORG_UNIT.id}`,
    undefined,
    "read the data value set back",
  );
  const stored = (readBack.body.dataValues || []).map((v) => ({
    dataElement: v.dataElement,
    categoryOptionCombo: v.categoryOptionCombo,
    value: v.value,
    storedAt: v.created || v.lastUpdated || null,
  }));
  log(`read-back: ${stored.length} value(s) for period ${period}, org unit ${ORG_UNIT.name} (${ORG_UNIT.id})`);
  for (const v of stored) {
    const el = created.dataElements.find((e) => e.id === v.dataElement);
    const age = ageOptions.find((o) => cocFor(cocs, { id: o.id, name: `${NAME_PREFIX}Age ${o.formValue}` })?.id === v.categoryOptionCombo);
    console.log(`  ${(el ? el.formLabel : v.dataElement).padEnd(34)} age ${String(age ? age.formValue : v.categoryOptionCombo).padEnd(9)} = ${v.value}`);
  }

  // The analytics endpoint is what a dashboard reads. It serves pre-computed tables, so on a server
  // whose analytics job has not run since the import it returns 200 with no rows; that answer is
  // recorded exactly as it comes back rather than retried or explained away. Dimension items must be
  // UIDs here: this server rejects a code in `dx` with E7124.
  const dxIds = created.dataElements.map((e) => e.id).join(";");
  const analytics = await api(
    "GET",
    `/api/analytics.json?dimension=dx:${dxIds}&dimension=pe:${period}` +
      `&dimension=ou:${ORG_UNIT.id}&displayProperty=NAME`,
  );
  const rows = analytics.ok && analytics.body && analytics.body.rows ? analytics.body.rows : null;
  log(`analytics: HTTP ${analytics.status}, ${rows ? rows.length : 0} row(s) — ` +
    (rows && rows.length
      ? "the analytics tables already carry the import"
      : "empty, which is expected until the analytics refresh job runs; the stored values above are the proof"));

  // ---- 7. the manifest: what was created, from which form value, on which server
  const manifest = {
    _README:
      "Lafiya prototype metadata created by integrations/dhis2/create_metadata.mjs on the server " +
      "named in the server block below (this run: " + server.baseUrl + "). It records the one import " +
      "that was read back. Every UID here came from a running server. This is a prototype artefact: " +
      "it is NOT the country's metadata, NOT production, and it holds synthetic counts only - never " +
      "a per-session row.",
    generatedAt: new Date().toISOString(),
    server,
    form: {
      source: FORM.source,
      ageGroups: FORM.ageGroups,
      methods: FORM.methods,
      decisions: FORM.decisions,
      unassignedSessionsElement: false,
    },
    organisationUnit: ORG_UNIT,
    objects: {
      category: created.category,
      categoryCombo: created.categoryCombo,
      categoryOptionCombos: cocs.map((c) => ({
        id: c.id,
        name: c.name,
        categoryOptions: (c.categoryOptions || []).map((o) => ({ id: o.id, name: o.name })),
      })),
      categoryOptions: ageOptions.map((o) => ({ id: o.id, name: o.name, code: o.code,
        formValue: o.formValue, formLabel: o.formLabel }))
        .concat([{ id: DHIS2_DEFAULT_CATEGORY_OPTION, name: "default",
          note: "DHIS2's own default category option. Sent as a member of the age category; 2.39.1 kept " +
            "it, 2.43.2 does not (the category holds the five age options only - inferred from the five " +
            "combinations, not read from the category). Unused by the form and by push.mjs either way." }]),
      dataElements: created.dataElements,
      dataSet: { ...dataSet, periodType: "Monthly", orgUnit: ORG_UNIT.id },
    },
    import: {
      endpoint: "POST /api/dataValueSets?importStrategy=CREATE_AND_UPDATE",
      period,
      orgUnit: ORG_UNIT.id,
      payload,
      response: { status: imported.status, body: imported.body },
    },
    readBack: {
      endpoint: `GET /api/dataValueSets.json?dataSet=${dataSet.id}&period=${period}&orgUnit=${ORG_UNIT.id}`,
      status: readBack.status,
      dataValueCount: stored.length,
      dataValues: stored,
    },
    analytics: {
      endpoint: `/api/analytics.json?dimension=dx:${dxIds}&dimension=pe:${period}&dimension=ou:${ORG_UNIT.id}`,
      status: analytics.status,
      rowCount: rows ? rows.length : 0,
      headers: analytics.ok && analytics.body && analytics.body.headers ? analytics.body.headers : null,
      rows,
    },
  };
  await writeFile(join(HERE, "lafiya_metadata.json"), JSON.stringify(manifest, null, 2));
  log("wrote lafiya_metadata.json");

  // ---- 8. the claim this ticket has to stand behind, checked rather than asserted
  const want = synthetic.reduce((n, r) => n + r.value, 0);
  const got = stored.reduce((n, v) => n + Number(v.value || 0), 0);
  const pass = stored.length === synthetic.length && got === want;
  log(
    `RESULT ${pass ? "PASS" : "FAIL"} — sent ${synthetic.length} values totalling ${want}, ` +
      `server holds ${stored.length} totalling ${got} for ${period} at ${ORG_UNIT.name} (${ORG_UNIT.id})`,
  );
  if (!pass) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[create_metadata] FAILED:", err.message);
  process.exit(1);
});
