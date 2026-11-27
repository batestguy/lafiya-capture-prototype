#!/usr/bin/env node
/*
 * Offline capture-and-send test for the Lafiya capture app.
 *
 *   node tests/offline.mjs                       run against app/
 *   node tests/offline.mjs --app .test/old-app   run against another copy
 *
 * Drives the Chrome already installed on this machine (headless, no download)
 * against tools/serve.mjs, and states in plain lines what it observed:
 *
 *   A. the page loads with the network off; three sessions captured offline are
 *      stored as "pending", and reach the stub when the network returns;
 *   B. with the stub answering 500 an entry stays pending with a failed attempt,
 *      and "Send now" sends it once the stub recovers;
 *   C. a 2xx whose body is not a confirmation leaves the entry unsent  (T-a);
 *   D. a 2xx that accepted none of the batch leaves both unsent          (T-b);
 *   E. after ten failed attempts "Send now" still sends the entry        (T-c);
 *   F. two presses in the same instant store one session                 (T-d);
 *   G. a half-typed form survives a reload and is never sent as a draft  (T-e);
 *   H. a send that never answers is abandoned and stays unsent           (T-f).
 *
 * Phases C to H are the checks that must fail on a copy of the app taken before
 * the fixes of 27 Nov 2026. `--app` exists so that copy can be pointed at.
 *
 * Exit code 0 only if every line below reads PASS.
 */
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const OUT = join(projectRoot, ".test", "sessions.jsonl");

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
}

// Which copy of the app to serve. Default is the shipped one.
const APP_DIR = argValue("--app", "app");
const APP_ROOT = resolve(projectRoot, APP_DIR);

const TIMEOUT = 20000;
// The app abandons a stalled send after 20s; give it room to finish plus a margin.
const SEND_TIMEOUT_GRACE = 45000;
let failures = 0;

function pass(line) {
  console.log(`PASS  ${line}`);
}
function fail(line, detail) {
  failures += 1;
  console.log(`FAIL  ${line}`);
  if (detail) console.log(`      ${String(detail).split("\n")[0]}`);
}
function note(line) {
  console.log(`note  ${line}`);
}
function check(condition, line, detail) {
  if (condition) pass(line);
  else fail(line, detail);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, label, timeout = TIMEOUT) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${label}${last ? ` (${last.message})` : ""}`);
}

/**
 * Like waitFor, but returns false instead of throwing, so a phase reports the
 * assertion that failed rather than stopping at the wait before it.
 */
async function tryWaitFor(fn, label, timeout = TIMEOUT) {
  try {
    await waitFor(fn, label, timeout);
    return true;
  } catch {
    return false;
  }
}

/* ---------- the stub server ---------- */

function startServer(port, extraArgs = []) {
  const child = spawn(
    process.execPath,
    ["tools/serve.mjs", "--port", String(port), "--root", APP_ROOT, ...extraArgs],
    { cwd: projectRoot, stdio: ["ignore", "pipe", "pipe"] }
  );
  child.stdout.on("data", (d) => process.stdout.write(`      [stub ${port}] ${d}`));
  child.stderr.on("data", (d) => process.stdout.write(`      [stub ${port}!] ${d}`));
  return child;
}

async function waitForServer(port) {
  await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/`);
    return response.ok;
  }, `stub on port ${port}`);
}

async function stopServer(child) {
  if (!child || child.killed) return;
  await new Promise((resolveStop) => {
    child.once("exit", resolveStop);
    child.kill();
    setTimeout(resolveStop, 3000);
  });
}

/* ---------- page helpers ---------- */

function openDatabase(page) {
  return page.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      // No version argument: always the current one, so this works against a
      // copy of the app from any release.
      const request = indexedDB.open("lafiya-sessions");
      request.onsuccess = () => res(request.result);
      request.onerror = () => rej(request.error);
    });
    const stored = await new Promise((res, rej) => {
      if (!db.objectStoreNames.contains("sessions")) {
        res([]);
        return;
      }
      const transaction = db.transaction("sessions", "readonly");
      const request = transaction.objectStore("sessions").getAll();
      request.onsuccess = () => res(request.result);
      request.onerror = () => rej(request.error);
    });
    let draft = null;
    if (db.objectStoreNames.contains("drafts")) {
      draft = await new Promise((res, rej) => {
        const transaction = db.transaction("drafts", "readonly");
        const request = transaction.objectStore("drafts").get("current");
        request.onsuccess = () => res(request.result || null);
        request.onerror = () => rej(request.error);
      });
    }
    return { version: db.version, sessions: stored, draft: draft };
  });
}

async function readSessions(page) {
  return (await openDatabase(page)).sessions;
}

async function readDraft(page) {
  return (await openDatabase(page)).draft;
}

async function stubbedLines() {
  if (!existsSync(OUT)) return [];
  return readFileSync(OUT, "utf8").trim().split("\n").filter(Boolean);
}

async function capture(page, fields) {
  await page.selectOption("#client_age_group", fields.age);
  await page.selectOption("#method_discussed", fields.method);
  await page.fill("#concerns_text", fields.concerns);
  await page.selectOption("#decision", fields.decision);
  await page.check(fields.stockout === "yes" ? "#stockout_yes" : "#stockout_no");
  await page.click('#capture-form button[type="submit"]');
}

const THREE = [
  {
    age: "20-24",
    method: "oral-pill",
    concerns: "Asks whether the pill can be taken with malaria medicine.",
    decision: "new-user",
    stockout: "no",
  },
  {
    age: "25-29",
    method: "injectable",
    concerns: "",
    decision: "continuing",
    stockout: "yes",
  },
  {
    age: "30-34",
    method: "implant",
    concerns: "Mild headache after insertion; asked to return if it continues.",
    decision: "switched",
    stockout: "no",
  },
];

async function openApp(port, profileDir) {
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: CHROME,
    headless: true,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  return { context, page };
}

async function waitForServiceWorker(page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  // clients.claim() in activate means the page is controlled without a reload.
  await waitFor(
    () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    "the page to be controlled by the service worker"
  );
}

/* ---------- phase A: offline capture, then sync ---------- */

async function phaseA() {
  console.log("\n== A. offline capture and send (stub answering 201) ==");
  const port = 8101;
  const profile = join(projectRoot, ".test", "profile-a");
  rmSync(profile, { recursive: true, force: true });

  const server = startServer(port);
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);
    check(true, "service worker registered, active, and controlling the page");

    // 1. loads with the network off
    await context.setOffline(true);
    await page.reload({ waitUntil: "load" });
    const offlineHeading = await page.textContent("h1");
    const offlineOnLine = await page.evaluate(() => navigator.onLine);
    check(
      offlineHeading && offlineHeading.includes("Lafiya"),
      "page loads with the network off",
      `heading was "${offlineHeading}"`
    );
    check(offlineOnLine === false, "the page agrees the network is off (navigator.onLine false)");
    check(
      await page.isVisible("#capture-form"),
      "the form is usable with the network off"
    );

    // 2. a second offline reload is served from cache
    await page.reload({ waitUntil: "load" });
    const cachedHeading = await page.textContent("h1");
    check(
      cachedHeading && cachedHeading.includes("Lafiya"),
      "offline reload is served by the service worker from cache",
      `heading was "${cachedHeading}"`
    );

    // 3. three sessions captured offline
    await page.evaluate(() => {
      window.__onLineEvents = 0;
      window.addEventListener("online", () => {
        window.__onLineEvents += 1;
      });
    });

    for (let i = 0; i < THREE.length; i += 1) {
      await capture(page, THREE[i]);
      await waitFor(
        async () => (await readSessions(page)).length === i + 1,
        `session ${i + 1} to be stored`
      );
    }

    const offlineRows = await readSessions(page);
    const allPending = offlineRows.every((row) => row.sync_status === "pending");
    check(offlineRows.length === 3, "three sessions captured offline are stored", `${offlineRows.length} stored`);
    check(allPending, 'all three are stored as "pending"', JSON.stringify(offlineRows.map((r) => r.sync_status)));
    check(
      offlineRows.every((row) => row.sync_attempts === 0),
      "no send is attempted while the network is off (attempt counts stay 0)"
    );
    check(
      offlineRows.every(
        (row) =>
          row.id &&
          typeof row.client_age_group === "string" &&
          typeof row.method_discussed === "string" &&
          typeof row.concerns_text === "string" &&
          typeof row.decision === "string" &&
          typeof row.stockout_indicator === "boolean" &&
          row.created_at &&
          row.synced_at === null
      ),
      "each stored record carries the five fields plus id/created_at/synced_at/sync_status"
    );
    check(
      (await page.textContent("#counts")).includes("3 sessions"),
      "the on-screen list shows the three captured sessions"
    );

    // 4. network back -> all three reach the stub
    rmSync(OUT, { force: true });
    await context.setOffline(false);

    let syncedByItself = false;
    try {
      await waitFor(async () => {
        const rows = await readSessions(page);
        return rows.every((row) => row.sync_status === "synced");
      }, "the three rows to become synced", 12000);
      syncedByItself = true;
    } catch {
      syncedByItself = false;
    }

    const onlineEvents = await page.evaluate(() => window.__onLineEvents);
    note(`online events seen by the page while the network returned: ${onlineEvents}`);

    if (syncedByItself) {
      pass("with the network restored the app sent the three sessions by itself (online event path)");
    } else {
      fail("with the network restored the app sent the three sessions by itself (online event path)", "nothing became synced within 12s");
      await page.click("#sync-now");
      await waitFor(
        async () => (await readSessions(page)).every((row) => row.sync_status === "synced"),
        "the three rows to become synced by the Send now button"
      );
      pass('the "Send now" button sent the three sessions (fallback path)');
    }

    const syncedRows = await readSessions(page);
    check(
      syncedRows.every((row) => row.sync_status === "synced" && row.synced_at),
      'all three are "synced" and carry a synced_at timestamp'
    );

    const lines = await stubbedLines();
    check(lines.length === 3, "the stub file has exactly three lines", `${lines.length} lines`);

    const parsed = lines.map((line) => JSON.parse(line));
    check(
      parsed.every(
        (row) =>
          row.id &&
          row.client_age_group &&
          row.method_discussed !== undefined &&
          row.concerns_text !== undefined &&
          row.decision &&
          typeof row.stockout_indicator === "boolean"
      ),
      "each arriving record carries the five capture fields"
    );

    const counts = await page.textContent("#counts");
    check(
      counts.includes("3 sessions") && counts.includes("3 sent") && !counts.includes("waiting"),
      'the on-screen list shows all three as sent, none waiting',
      counts
    );
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- phase B: the server says no, then yes ---------- */

async function phaseB() {
  console.log("\n== B. retry path (stub answering 500, then 201) ==");
  const port = 8102;
  const profile = join(projectRoot, ".test", "profile-b");
  rmSync(profile, { recursive: true, force: true });

  let server = startServer(port, ["--fail"]);
  rmSync(OUT, { force: true });
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);

    await capture(page, THREE[0]);
    await waitFor(
      async () => (await readSessions(page)).length === 1,
      "the session to be stored"
    );
    await waitFor(
      async () => {
        const rows = await readSessions(page);
        return rows[0] && rows[0].sync_attempts >= 1;
      },
      "the rejected attempt to be counted"
    );

    const rejected = (await readSessions(page))[0];
    check(
      rejected.sync_status === "pending" && rejected.sync_attempts === 1,
      'a 500 answer leaves the entry "pending" with one failed attempt',
      JSON.stringify({ status: rejected.sync_status, attempts: rejected.sync_attempts })
    );
    check(!rejected.synced_at, "nothing is marked synced_at without a 2xx answer");
    check(
      !existsSync(OUT) || readFileSync(OUT, "utf8").trim() === "",
      "the rejected session does not appear in the stub file"
    );

    // The stub recovers.
    await stopServer(server);
    server = startServer(port);
    await waitForServer(port);

    await page.click("#sync-now");
    await waitFor(
      async () => {
        const rows = await readSessions(page);
        return rows[0] && rows[0].sync_status === "synced";
      },
      'the entry to become "synced" after a successful retry'
    );
    pass('"Send now" after the stub recovers sends the entry and marks it "synced"');

    const lines = await stubbedLines();
    check(lines.length === 1, "the retried session reaches the stub once", `${lines.length} lines`);
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- phase C (T-a): a 2xx that is not confirmation ---------- */

async function phaseC() {
  console.log('\n== C. T-a: a 200 whose body is an HTML page must not count as sent ==');
  const port = 8104;
  const profile = join(projectRoot, ".test", "profile-c");
  rmSync(profile, { recursive: true, force: true });
  rmSync(OUT, { force: true });

  const server = startServer(port, ["--html-ok"]);
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);

    await capture(page, THREE[0]);
    await waitFor(async () => (await readSessions(page)).length === 1, "the session to be stored");
    // Wait for the answer to be *processed* - either as a failed attempt, or, on
    // code that gets this wrong, as a send. Then say which one happened.
    const processed = await tryWaitFor(async () => {
      const rows = await readSessions(page);
      return rows[0] && (rows[0].sync_attempts >= 1 || rows[0].sync_status === "synced");
    }, "the answer to be processed", 15000);
    check(processed, "the answer from the endpoint was processed at all", "the send never finished");
    await sleep(600);

    const row = (await readSessions(page))[0];
    check(
      row.sync_status === "pending",
      'a 200 with an HTML body leaves the entry "pending", not "synced"',
      `status was "${row.sync_status}"`
    );
    check(!row.synced_at, "a 200 with an HTML body does not set synced_at");
    check(
      row.sync_attempts >= 1,
      "a 200 with an HTML body counts as a failed attempt",
      `sync_attempts was ${row.sync_attempts}`
    );

    const message = (await page.textContent("#sync-message")) || "";
    check(
      !/sent/i.test(message),
      "the screen does not say the session was sent",
      `the screen said "${message.trim()}"`
    );
    check(
      !(await page.textContent("#counts")).includes("sent"),
      "the on-screen list does not show the entry as sent",
      await page.textContent("#counts")
    );
    const lines = await stubbedLines();
    check(lines.length === 0, "the stub wrote no record for an unconfirmed send", `${lines.length} line(s)`);
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- phase D (T-b): a 2xx that accepted none of the batch ---------- */

async function phaseD() {
  console.log('\n== D. T-b: a 200 {"accepted":0} for a batch of two must leave both unsent ==');
  const port = 8105;
  const profile = join(projectRoot, ".test", "profile-d");
  rmSync(profile, { recursive: true, force: true });
  rmSync(OUT, { force: true });

  const server = startServer(port, ["--accept-zero"]);
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);

    // Captured offline so both go out in one batch of two.
    await context.setOffline(true);
    await capture(page, THREE[0]);
    await waitFor(async () => (await readSessions(page)).length === 1, "the first session to be stored");
    await capture(page, THREE[1]);
    await waitFor(async () => (await readSessions(page)).length === 2, "the second session to be stored");

    await context.setOffline(false);
    const processed = await tryWaitFor(async () => {
      const rows = await readSessions(page);
      return (
        rows.length === 2 &&
        rows.every((row) => row.sync_attempts >= 1 || row.sync_status === "synced")
      );
    }, "the batch to be processed", 15000);
    check(processed, "the answer for the batch was processed at all", "the send never finished");
    await sleep(600);

    const rows = await readSessions(page);
    check(
      rows.every((row) => row.sync_status === "pending"),
      'a 200 {"accepted":0} leaves both entries "pending"',
      JSON.stringify(rows.map((r) => r.sync_status))
    );
    check(
      rows.every((row) => !row.synced_at),
      "a 200 accepting none of the batch sets no synced_at"
    );
    check(
      rows.length === 2 && rows.every((row) => (row.sync_attempts || 0) >= 1),
      "both entries carry the failed attempt",
      JSON.stringify(rows.map((r) => r.sync_attempts))
    );

    const message = (await page.textContent("#sync-message")) || "";
    check(
      !/sent/i.test(message),
      "the screen does not say the sessions were sent",
      `the screen said "${message.trim()}"`
    );
    const lines = await stubbedLines();
    check(lines.length === 0, "the stub wrote no record for an unconfirmed batch", `${lines.length} line(s)`);
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- phase E (T-c): ten failures, then a healthy receiver ---------- */

async function phaseE() {
  console.log("\n== E. T-c: after ten failed attempts \"Send now\" still sends the entry ==");
  const port = 8106;
  const profile = join(projectRoot, ".test", "profile-e");
  rmSync(profile, { recursive: true, force: true });
  rmSync(OUT, { force: true });

  let server = startServer(port, ["--fail"]);
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);

    await capture(page, THREE[0]);
    await waitFor(async () => (await readSessions(page)).length === 1, "the session to be stored");
    await waitFor(
      async () => {
        const rows = await readSessions(page);
        return rows[0] && rows[0].sync_attempts >= 1;
      },
      "the first failed attempt"
    );

    // Ten consecutive failures against a receiver that refuses every send.
    let attemptsCounted = 1;
    for (let attempt = 2; attempt <= 10; attempt += 1) {
      const now = (await readSessions(page))[0].sync_attempts;
      await page.click("#sync-now");
      try {
        await waitFor(
          async () => {
            const rows = await readSessions(page);
            return rows[0] && rows[0].sync_attempts > now;
          },
          `failed attempt ${attempt} to be counted`,
          8000
        );
      } catch {
        break;
      }
      attemptsCounted = attempt;
      // Let the run clear its in-flight guard before the next press.
      await sleep(300);
    }

    check(
      attemptsCounted === 10,
      "ten consecutive failures are all attempted and counted, with no give-up",
      `only ${attemptsCounted} attempts were counted; the entry stopped being retried`
    );

    const afterTen = (await readSessions(page))[0];
    note(`after ten failed attempts: status "${afterTen.sync_status}", ${afterTen.sync_attempts} attempts`);
    check(
      afterTen.sync_status === "pending",
      'after ten failed attempts the entry is still "pending", never parked',
      `status was "${afterTen.sync_status}"`
    );

    // The receiver recovers. "Send now" must still have something to send.
    await stopServer(server);
    server = startServer(port);
    await waitForServer(port);

    await page.click("#sync-now");
    let sentAfterTen = true;
    try {
      await waitFor(
        async () => {
          const rows = await readSessions(page);
          return rows[0] && rows[0].sync_status === "synced";
        },
        "the entry to be sent after ten failures"
      );
    } catch {
      sentAfterTen = false;
    }

    const finalRow = (await readSessions(page))[0];
    check(
      sentAfterTen && finalRow.sync_status === "synced",
      'after ten failures "Send now" against a healthy receiver still sends the entry',
      `status was "${finalRow.sync_status}"`
    );
    const lines = await stubbedLines();
    check(lines.length === 1, "the entry reaches the healthy stub exactly once", `${lines.length} line(s)`);
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- phase F (T-d): two presses in the same instant ---------- */

async function phaseF() {
  console.log("\n== F. T-d: two presses in quick succession store exactly one session ==");
  const port = 8107;
  const profile = join(projectRoot, ".test", "profile-f");
  rmSync(profile, { recursive: true, force: true });
  rmSync(OUT, { force: true });

  const server = startServer(port);
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);

    // Two taps on the Save button with no pause between them.
    await page.selectOption("#client_age_group", THREE[0].age);
    await page.selectOption("#method_discussed", THREE[0].method);
    await page.fill("#concerns_text", THREE[0].concerns);
    await page.selectOption("#decision", THREE[0].decision);
    await page.check("#stockout_no");
    await page.evaluate(() => {
      const button = document.querySelector('#capture-form button[type="submit"]');
      button.click();
      button.click();
    });

    await waitFor(async () => (await readSessions(page)).length >= 1, "the session to be stored");
    // Long enough for a second, unwanted write to land.
    await sleep(1200);
    let rows = await readSessions(page);
    check(
      rows.length === 1,
      "two taps on Save in the same instant store exactly one session",
      `${rows.length} stored: ${JSON.stringify(rows.map((r) => r.id))}`
    );

    // The Save button is disabled from the first press until the write resolves.
    const disabledWhileSaving = await page.evaluate(() => {
      const button = document.querySelector('#capture-form button[type="submit"]');
      return button.disabled;
    });
    check(
      disabledWhileSaving === false,
      "the Save button is usable again once the write has finished",
      "the button was left disabled"
    );

    // A submit event fired directly, without the button, is also held off.
    await page.selectOption("#client_age_group", THREE[1].age);
    await page.selectOption("#method_discussed", THREE[1].method);
    await page.fill("#concerns_text", THREE[1].concerns);
    await page.selectOption("#decision", THREE[1].decision);
    await page.check("#stockout_yes");
    const before = (await readSessions(page)).length;
    await page.evaluate(() => {
      const form = document.getElementById("capture-form");
      const event = () => new Event("submit", { cancelable: true, bubbles: true });
      form.dispatchEvent(event());
      form.dispatchEvent(event());
    });
    const grew = await tryWaitFor(
      async () => (await readSessions(page)).length > before,
      "the extra session to be stored",
      8000
    );
    check(grew, "the submit event was handled at all", "no session was stored");
    await sleep(1200);
    rows = await readSessions(page);
    check(
      rows.length === before + 1,
      "two submit events in the same instant store exactly one further session",
      `${rows.length} stored in total, ${before} before the pair`
    );
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- phase G (T-e): the draft survives a reload ---------- */

async function phaseG() {
  console.log("\n== G. T-e: text typed but not saved survives a reload, and is never sent ==");
  const port = 8108;
  const profile = join(projectRoot, ".test", "profile-g");
  rmSync(profile, { recursive: true, force: true });
  rmSync(OUT, { force: true });

  const CONCERN = "Asked whether the implant can be removed early if she wants a child.";

  const server = startServer(port);
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);

    await page.fill("#concerns_text", CONCERN);
    const draftKept = await tryWaitFor(async () => {
      const draft = await readDraft(page);
      return Boolean(draft && draft.fields && draft.fields.concerns_text === CONCERN);
    }, "the typed text to be kept as a draft", 10000);
    check(
      draftKept,
      "text typed into the concern field is kept as a draft as she types",
      "no draft record was written"
    );

    // Nothing has been sent: there is no session, only a draft.
    check(
      (await readSessions(page)).length === 0,
      "a draft is not stored as a session"
    );
    check(
      (await stubbedLines()).length === 0,
      "a draft is not sent to the endpoint"
    );

    // The phone reloads before she taps Save.
    await page.reload({ waitUntil: "load" });
    const restored = await tryWaitFor(
      async () => (await page.inputValue("#concerns_text")) === CONCERN,
      "the typed text to be restored after the reload",
      10000
    );
    check(
      restored,
      "text typed into the concern field is still there after a reload",
      `the field came back as "${(await page.inputValue("#concerns_text")).slice(0, 60)}"`
    );

    // Finish the entry and save it.
    await page.selectOption("#client_age_group", THREE[2].age);
    await page.selectOption("#method_discussed", THREE[2].method);
    await page.selectOption("#decision", THREE[2].decision);
    await page.check("#stockout_no");
    await page.click('#capture-form button[type="submit"]');

    await waitFor(async () => (await readSessions(page)).length === 1, "the saved session");
    await waitFor(
      async () => {
        const rows = await readSessions(page);
        return rows[0] && rows[0].sync_status === "synced";
      },
      "the saved session to be sent"
    );
    await sleep(500);

    check(
      (await page.inputValue("#concerns_text")) === "",
      "the concern field is empty after a successful save"
    );
    check(
      (await readDraft(page)) === null,
      "the draft is cleared after a successful save",
      JSON.stringify(await readDraft(page))
    );

    const lines = await stubbedLines();
    check(lines.length === 1, "exactly one record was sent, not one per draft write", `${lines.length} line(s)`);
    const sentRows = lines.map((line) => JSON.parse(line));
    check(
      sentRows.every((row) => row.id !== "current"),
      "the draft record was never sent as a record of its own",
      JSON.stringify(sentRows.map((row) => row.id))
    );
    check(
      sentRows.length === 1 && sentRows[0].concerns_text === CONCERN,
      "the typed text went with the saved session",
      JSON.stringify(sentRows.map((row) => row.concerns_text))
    );
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- phase H (T-f): a send that never answers ---------- */

async function phaseH() {
  console.log("\n== H. T-f: a send that never answers is abandoned and stays unsent ==");
  const port = 8109;
  const profile = join(projectRoot, ".test", "profile-h");
  rmSync(profile, { recursive: true, force: true });
  rmSync(OUT, { force: true });

  const server = startServer(port, ["--hang"]);
  const { context, page } = await openApp(port, profile);

  try {
    await waitForServiceWorker(page);

    const startedAt = Date.now();
    await capture(page, THREE[0]);
    await waitFor(async () => (await readSessions(page)).length === 1, "the session to be stored");

    let abandoned = true;
    try {
      await waitFor(
        async () => {
          const rows = await readSessions(page);
          return rows[0] && rows[0].sync_attempts >= 1;
        },
        "the stalled send to be abandoned",
        SEND_TIMEOUT_GRACE
      );
    } catch {
      abandoned = false;
    }
    const waitedMs = Date.now() - startedAt;
    note(`the stalled send was abandoned after about ${Math.round(waitedMs / 1000)}s`);

    check(abandoned, "a send that never answers is abandoned and counts as a failed attempt");

    const row = (await readSessions(page))[0];
    check(row && row.sync_status === "pending", 'the abandoned entry stays "pending"', row && row.sync_status);
    check(row && !row.synced_at, "an unanswered send sets no synced_at");

    const settled = await tryWaitFor(
      async () => {
        const message = (await page.textContent("#sync-message")) || "";
        return !message.includes("Sending");
      },
      "the screen to stop saying Sending",
      5000
    );
    check(settled, 'the screen stops saying "Sending" instead of freezing', "the screen still said Sending");
    const message = (await page.textContent("#sync-message")) || "";
    check(
      !/sent/i.test(message),
      "the screen does not say the session was sent",
      `the screen said "${message.trim()}"`
    );
    check((await stubbedLines()).length === 0, "nothing was written for an unanswered send");
  } finally {
    await context.close();
    await stopServer(server);
  }
}

/* ---------- run ---------- */

mkdirSync(join(projectRoot, ".test"), { recursive: true });

if (!existsSync(CHROME)) {
  console.log(`FAIL  Chrome not found at ${CHROME}`);
  process.exit(1);
}
if (!existsSync(join(APP_ROOT, "index.html"))) {
  console.log(`FAIL  no app at ${APP_ROOT}`);
  process.exit(1);
}

console.log("Lafiya offline capture-and-send test");
console.log(`chrome: ${CHROME}`);
console.log(`stub:   tools/serve.mjs`);
console.log(`app:    ${APP_ROOT}`);

const PHASES = [
  ["A", phaseA],
  ["B", phaseB],
  ["C", phaseC],
  ["D", phaseD],
  ["E", phaseE],
  ["F", phaseF],
  ["G", phaseG],
  ["H", phaseH],
];

for (const [name, phase] of PHASES) {
  try {
    await phase();
  } catch (error) {
    // One broken phase must not hide what the others found.
    fail(`phase ${name} stopped before it finished`, error.message);
  }
}

console.log("");
if (failures === 0) {
  console.log("RESULT: every line above passed.");
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
