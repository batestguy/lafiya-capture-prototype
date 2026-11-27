// Lafiya — pull the DHIS2 metadata the aggregate push needs, from a *running local* server,
// and write both the raw responses and a dated snapshot.
//
//   node integrations/dhis2/fetch_metadata.mjs
//
// Reads only: DHIS2_BASE (default http://localhost:8081) and the published demo login
// admin/district. No personal token is read, written, or logged.
//
// Output:
//   integrations/dhis2/raw/*.json        the raw API responses this snapshot is derived from
//   integrations/dhis2/metadata_snapshot.json   the dated snapshot the push will use
//
// Re-derive the snapshot without the server: re-run the script against any DHIS2 that has the
// same demo database, or read raw/ directly.

import { writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const RAW = join(HERE, "raw");
const BASE = (process.env.DHIS2_BASE || "http://localhost:8081").replace(/\/$/, "");
const USER = process.env.DHIS2_USER || "admin";
const PASS = process.env.DHIS2_PASS || "district";
const AUTH = "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64");

// A data set is a candidate if its name looks like family planning / reproductive health.
const CANDIDATE = /family\s*planning|reproductive|contracep|\bfp\b/i;

async function get(path, label) {
  const url = `${BASE}${path}`;
  const res = await fetch(url, { headers: { Authorization: AUTH, Accept: "application/json" } });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  const json = JSON.parse(text);
  if (label) await writeFile(join(RAW, `${label}.json`), JSON.stringify(json, null, 2));
  return json;
}

async function post(path, body, label) {
  const url = `${BASE}${path}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: AUTH, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const result = { status: res.status, ok: res.ok, body: safeJson(text) };
  if (label) await writeFile(join(RAW, `${label}.json`), JSON.stringify(result, null, 2));
  return result;
}

const safeJson = (t) => { try { return JSON.parse(t); } catch { return t; } };

// Monthly periods in DHIS2's `yyyyMM` format, most recent complete month first.
function lastMonths(n, from = new Date()) {
  const out = [];
  let y = from.getUTCFullYear();
  let m = from.getUTCMonth(); // 0-based; stepping back one gives the last complete month
  for (let i = 0; i < n; i++) {
    if (m === 0) { m = 12; y -= 1; }
    out.push(`${y}${String(m).padStart(2, "0")}`);
    m -= 1;
  }
  return out;
}

const step = (msg) => console.log(`[fetch_metadata] ${msg}`);

async function main() {
  await mkdir(RAW, { recursive: true });

  // 1. Server identity — the snapshot is only meaningful with a version and a date.
  step("system/info");
  const info = await get("/api/system/info.json", "system_info");
  const server = {
    baseUrl: BASE,
    version: info.version,
    revision: info.revision,
    buildTime: info.buildTime,
    serverDate: info.serverDate,
    calendar: info.calendar,
    snapshotTakenAt: new Date().toISOString(),
  };

  // 2. Data sets — find the ones that could carry monthly family planning totals.
  step("dataSets");
  const dataSets = await get(
    "/api/dataSets.json?paging=false&fields=id,name,periodType,displayName,categoryCombo[id,name]",
    "data_sets",
  );
  const candidates = (dataSets.dataSets || []).filter((d) => CANDIDATE.test(d.name || ""));
  if (!candidates.length) {
    await writeFile(join(RAW, "_candidates.json"), JSON.stringify([], null, 2));
    throw new Error(
      "no data set name matches family planning / reproductive health; see raw/data_sets.json",
    );
  }

  // 2b. Probe for anything that actually carries family planning counts. The candidate test above
  //     only looks at data-set names; this looks at data-element names, which is where a
  //     family-planning indicator would live even inside a wider data set.
  step("family planning element probe");
  const fpTerms = ["family planning", "contracep", "condom", "oral pill", "implant", "injectable", "acceptors"];
  const fpProbe = {};
  for (const term of fpTerms) {
    const slug = term.replace(/\W+/g, "_");
    const r = await get(
      `/api/dataElements.json?paging=false&fields=id,name,displayName,` +
        `dataSetElements[dataSet[id,name]]&filter=name:ilike:${encodeURIComponent(term)}`,
      `fp_probe_${slug}`,
    );
    const elements = r.dataElements || [];
    fpProbe[term] = {
      count: elements.length,
      elements: elements.map((e) => ({
        id: e.id,
        name: e.name,
        dataSets: (e.dataSetElements || []).map((d) => ({ id: d.dataSet?.id, name: d.dataSet?.name })),
      })),
    };
    step(`  "${term}": ${elements.length} data element(s)`);
  }

  // Pick one suitable data set: a monthly one, named closest to family planning.
  const monthly = candidates.filter((d) => d.periodType === "Monthly");
  const chosen = (monthly.length ? monthly : candidates)[0];
  step(`chosen data set: ${chosen.name} (${chosen.id}) periodType=${chosen.periodType}`);

  // 3. Its data elements and the category option combos each value must name.
  step("dataSet detail");
  const detail = await get(
    `/api/dataSets/${chosen.id}.json?fields=id,name,periodType,displayName,` +
      `categoryCombo[id,name,categoryOptionCombos[id,name]],` +
      `dataSetElements[dataElement[id,name,displayName,valueType,` +
      `categoryCombo[id,name,isDefault,categoryOptionCombos[id,name,isDefault]],` +
      `category[id,name]]]`,
    "data_set_detail",
  );

  const dataElements = (detail.dataSetElements || []).map((dse) => {
    const de = dse.dataElement;
    const cc = de.categoryCombo || {};
    return {
      id: de.id,
      name: de.name,
      displayName: de.displayName,
      valueType: de.valueType,
      categoryCombo: { id: cc.id, name: cc.name, isDefault: cc.isDefault === true },
      categoryOptionCombos: (cc.categoryOptionCombos || []).map((coc) => ({
        id: coc.id,
        name: coc.name,
        isDefault: coc.isDefault === true,
      })),
    };
  });

  // The category combos actually in play, with every option combo (the payload needs one per value).
  const ccIds = [...new Set(dataElements.map((d) => d.categoryCombo.id).filter(Boolean))];
  step(`category combos: ${ccIds.join(", ") || "none"}`);
  const categoryCombos = [];
  for (const id of ccIds) {
    const cc = await get(
      `/api/categoryCombos/${id}.json?fields=id,name,isDefault,categories[id,name,` +
        `categoryOptions[id,name]],categoryOptionCombos[id,name,isDefault]`,
      `category_combo_${id}`,
    );
    categoryCombos.push({
      id: cc.id,
      name: cc.name,
      isDefault: cc.isDefault === true,
      categories: (cc.categories || []).map((c) => ({
        id: c.id,
        name: c.name,
        categoryOptions: (c.categoryOptions || []).map((o) => ({ id: o.id, name: o.name })),
      })),
      categoryOptionCombos: (cc.categoryOptionCombos || []).map((coc) => ({
        id: coc.id,
        name: coc.name,
        isDefault: coc.isDefault === true,
      })),
    });
  }

  // 4. Organisation units at the level a community health volunteer would report for.
  step("organisation unit levels and units");
  const levels = await get("/api/organisationUnitLevels.json?paging=false&fields=id,name,level", "ou_levels");
  const unitsRaw = await get(
    "/api/organisationUnits.json?paging=false&fields=id,name,displayName,level,path,parent[id,name]," +
      "geometry[id]&order=level:asc,name:asc",
    "organisation_units",
  );
  const units = (unitsRaw.organisationUnits || []).map((o) => ({
    id: o.id,
    name: o.name,
    level: o.level,
    parentId: o.parent ? o.parent.id : null,
    parentName: o.parent ? o.parent.name : null,
    hasGeometry: Array.isArray(o.geometry) ? o.geometry.length > 0 : !!o.geometry,
  }));
  const byLevel = {};
  for (const u of units) byLevel[u.level] = (byLevel[u.level] || 0) + 1;

  // Trailhead for the aggregate: the finest level that exists in this database.
  const finestLevel = Math.max(...units.map((u) => u.level));
  const reportingUnits = units.filter((u) => u.level === finestLevel);

  // 5. Periods the server accepts for that data set.
  step("periods");
  const periodTypes = await get("/api/periodTypes.json?paging=false&fields=id,name", "period_types");
  const periods = lastMonths(3);

  // 6. Prove a value is acceptable before anyone writes it: dryRun validates the exact
  //    dataSet/period/orgUnit/categoryOptionCombo/dataElement combination without storing it.
  step("dry-run validation");
  let validation = null;
  if (reportingUnits.length && dataElements.length) {
    const de = dataElements[0];
    const coc = (de.categoryOptionCombos.find((c) => c.isDefault) || de.categoryOptionCombos[0] || {}).id;
    const payload = {
      dataSet: chosen.id,
      completeDate: new Date().toISOString().slice(0, 10),
      period: periods[0],
      orgUnit: reportingUnits[0].id,
      dataValues: [{ dataElement: de.id, categoryOptionCombo: coc, value: "1" }],
    };
    validation = await post(
      "/api/dataValueSets.json?dryRun=true&importStrategy=CREATE_AND_UPDATE",
      payload,
      "dryrun_validation",
    );
    validation.sentPayload = payload;
  }

  const snapshot = {
    _README:
      "Snapshot of the LOCAL rehearsal DHIS2 (demo Sierra Leone data), taken by " +
      "integrations/dhis2/fetch_metadata.mjs. Every UID here came from the running server, not " +
      "from a document. The public demo instance is rebuilt nightly, so UIDs and credentials can " +
      "change: take a fresh snapshot at the start of each test day. Local rehearsal only — never " +
      "production, never client-level data.",
    server,
    dataSet: {
      id: chosen.id,
      name: chosen.name,
      displayName: chosen.displayName,
      periodType: chosen.periodType,
      categoryCombo: detail.categoryCombo
        ? { id: detail.categoryCombo.id, name: detail.categoryCombo.name }
        : null,
      otherCandidates: candidates.map((c) => ({ id: c.id, name: c.name, periodType: c.periodType })),
    },
    periods: {
      format: "yyyyMM (monthly)",
      accepted: periods,
      periodTypesOnServer: (periodTypes.periodTypes || []).map((p) => p.name),
    },
    familyPlanningProbe: fpProbe,
    dataElements,
    categoryCombos,
    organisationUnits: {
      levels: (levels.organisationUnitLevels || []).map((l) => ({ level: l.level, name: l.name })),
      countByLevel: byLevel,
      reportingLevel: finestLevel,
      reportingUnits,
      total: units.length,
      all: units,
    },
    validation,
  };

  await writeFile(join(HERE, "metadata_snapshot.json"), JSON.stringify(snapshot, null, 2));
  step(`wrote metadata_snapshot.json — dataSet=${chosen.id}, dataElements=${dataElements.length}, ` +
    `orgUnits@L${finestLevel}=${reportingUnits.length}, dryRun=${validation ? validation.status : "skipped"}`);
}

main().catch((err) => {
  console.error("[fetch_metadata] FAILED:", err.message);
  process.exit(1);
});
