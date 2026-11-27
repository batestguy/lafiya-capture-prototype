#!/usr/bin/env node
/*
 * Release guard for the Lafiya capture app's service worker.
 *
 *   node tests/pwa-version.mjs
 *
 * Why this exists: the worker serves the app's own scripts and styles
 * cache-first, and the browser only installs a new worker when sw.js itself
 * changes. A release that edits app.js, db.js, sync.js, styles.css, index.html
 * or an icon therefore reaches NO phone that already has the app, unless the
 * worker's version constant changes too.
 *
 * There is no build step. This check is the guard: it hashes every precached
 * file and compares the result with the hash recorded below, next to the
 * version it belongs to. When it fails, a person bumps APP_VERSION in app/sw.js
 * and pastes in the hash this check printed.
 *
 * Exit code 0 only if the recorded version and hash match the files on disk.
 */
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

const SITE = "http://127.0.0.1:8080/";
const SW = "https://w3c.github.io/ServiceWorker/#cache-name";

/* ---------- the record: bump both when the shell changes ---------- */

// The value of APP_VERSION in app/sw.js that this record describes.
const RECORDED_VERSION = "4";

// sha256 over the precached files, computed by hashShell() below.
const RECORDED_HASH = "1A4294EFBD158D2FF931B3F01DB7183619CB3F4DC73039130EC95E3070485347";

/* ---------- the check ---------- */

let failures = 0;
function check(condition, line, detail) {
  if (condition) {
    console.log(`PASS  ${line}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${line}`);
    if (detail) console.log(`      ${detail}`);
  }
}

const appDir = join(projectRoot, "app");

function readWorker() {
  const path = join(appDir, "sw.js");
  if (!existsSync(path)) throw new Error(`no service worker at ${path}`);
  return readFileSync(path, "utf8");
}

function workerVersion(source) {
  const match = /APP_VERSION\s*=\s*["']([^"']+)["']/.exec(source);
  return match ? match[1] : null;
}

function cacheName(source) {
  const match = /CACHE_NAME\s*=\s*([^;]+);/.exec(source);
  return match ? match[1].trim() : null;
}

function precacheList(source) {
  const block = /(?:var|const|let)\s+PRECACHE\s*=\s*\[([\s\S]*?)\];/.exec(source);
  if (!block) throw new Error("no PRECACHE array in app/sw.js");
  return [...block[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
}

/** Turn a precache entry into a path on disk. "./" is the form page. */
function fileFor(entry) {
  let path = entry.replace(/^\.\//, "");
  if (path === "" || path.endsWith("/")) path += "index.html";
  return join(appDir, path);
}

function hashShell(entries) {
  const hash = createHash("sha256");
  // Sorted, so the order of the array in sw.js does not change the answer.
  for (const entry of [...entries].sort()) {
    const path = fileFor(entry);
    hash.update(entry);
    hash.update("\0");
    if (!existsSync(path)) {
      hash.update("<missing>");
      hash.update("\0");
      continue;
    }
    hash.update(readFileSync(path));
    hash.update("\0");
  }
  return hash.digest("hex").toUpperCase();
}

try {
  const source = readWorker();
  const version = workerVersion(source);
  const entries = precacheList(source);
  const actualHash = hashShell(entries);

  console.log("Lafiya service-worker release check");
  console.log(`worker:  app/sw.js`);
  console.log(`version: ${version}`);
  console.log(`files:   ${entries.length} precached`);
  console.log(`hash:    ${actualHash}`);
  console.log("");

  check(
    version !== null,
    "app/sw.js declares APP_VERSION",
    "no APP_VERSION constant found"
  );
  check(
    cacheName(source) !== null && cacheName(source).includes("APP_VERSION"),
    "the cache name carries the version, so a new version installs a new cache",
    `CACHE_NAME was ${cacheName(source)}`
  );

  // Every precached path must exist: a rename would otherwise leave a phone
  // with a shell that cannot install.
  const missing = entries.filter((entry) => !existsSync(fileFor(entry)));
  check(
    missing.length === 0,
    "every file in PRECACHE exists",
    `missing: ${missing.join(", ")}`
  );

  check(
    version === RECORDED_VERSION,
    `APP_VERSION is the recorded version (${RECORDED_VERSION})`,
    `app/sw.js says "${version}", this check records "${RECORDED_VERSION}"`
  );

  check(
    actualHash === RECORDED_HASH,
    "the precached shell is unchanged since the version was recorded",
    [
      `app/sw.js was not bumped for a change to the shell.`,
      `  recorded hash: ${RECORDED_HASH}`,
      `  actual hash:   ${actualHash}`,
      `Fix: bump APP_VERSION in app/sw.js and set RECORDED_VERSION / RECORDED_HASH here.`,
    ].join("\n      ")
  );

  // The claim the guard rests on, stated so a reader can check it.
  console.log("");
  console.log("note  the app's own scripts and styles are served cache-first (app/sw.js),");
  console.log("note  and the browser only installs a new worker when app/sw.js changes;");
  console.log("note  so a release that touches a precached file must bump APP_VERSION.");
  console.log(`note  worker lifetime, for reference: ${SW}`);
} catch (error) {
  failures += 1;
  console.log(`FAIL  the release check could not run: ${error.message}`);
}

console.log("");
if (failures === 0) {
  console.log("RESULT: the shipped shell matches the recorded version.");
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
