#!/usr/bin/env node
/*
 * What the app says, and whether it is big enough to read and press.
 *
 *   node tests/wording.mjs
 *
 * Two questions, both answered by looking at the rendered page rather than at
 * the source:
 *
 *   1. does a volunteer holding a cheap phone read plain words? No "sync", no
 *      "pending", no "failed" anywhere on the screen, the four state phrases the
 *      brief names, and a save confirmation whose number is read back out of
 *      storage (proved by saving three times and watching it count 1, 2, 3);
 *   2. can she read and press it? 17px base text, 48px minimum on every
 *      control, a 48px save button that is full width and in the normal flow,
 *      and no sideways scrolling at 360px wide.
 *
 * No network beyond 127.0.0.1. Stops the two stubs it starts.
 */
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const OUT = join(projectRoot, ".test", "wording.jsonl");
const PORT_OK = 8111;
const PORT_FAIL = 8112;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
}

// Which copy of the app to serve. Default is the shipped one; the break test
// points it at a deliberately reverted copy.
const APP_ROOT = resolve(projectRoot, argValue("--app", "app"));

let failures = 0;
function check(condition, line, detail) {
  if (condition) {
    console.log(`PASS  ${line}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${line}`);
    if (detail) console.log(`      ${String(detail).replace(/\n/g, " / ")}`);
  }
}
function note(line) {
  console.log(`note  ${line}`);
}

async function waitFor(fn, label, timeout = 15000) {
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

function startServer(port, flags = []) {
  const child = spawn(
    process.execPath,
    ["tools/serve.mjs", "--port", String(port), "--out", OUT, "--root", APP_ROOT, ...flags],
    { cwd: projectRoot, stdio: ["ignore", "pipe", "pipe"] }
  );
  child.stdout.on("data", () => {});
  child.stderr.on("data", () => {});
  return child;
}

async function waitForServer(port) {
  await waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      return response.ok;
    } catch {
      return false;
    }
  }, `the stub on ${port}`);
}

async function stopServer(child) {
  if (!child) return;
  child.kill();
  await sleep(300);
}

const THREE = [
  { age: "20-24", method: "oral-pill", concerns: "Asks about the pill with malaria medicine.", decision: "new-user", stockout: "no" },
  { age: "25-29", method: "injectable", concerns: "", decision: "continuing", stockout: "yes" },
  { age: "30-34", method: "implant", concerns: "Mild headache since insertion.", decision: "switched", stockout: "no" },
];

async function capture(page, fields) {
  await page.selectOption("#client_age_group", fields.age);
  await page.selectOption("#method_discussed", fields.method);
  await page.fill("#concerns_text", fields.concerns);
  await page.selectOption("#decision", fields.decision);
  await page.check(fields.stockout === "yes" ? "#stockout_yes" : "#stockout_no");
  await page.click('#capture-form button[type="submit"]');
}

/** Every word on the screen a person can read. */
function visibleText(page) {
  return page.evaluate(() => document.body.innerText);
}

const BANNED = [
  { pattern: /sync/i, what: '"sync"' },
  { pattern: /\bpending\b/i, what: '"pending"' },
  { pattern: /\bfailed\b/i, what: '"failed"' },
];

function bannedIn(text) {
  return BANNED.filter((entry) => entry.pattern.test(text)).map((entry) => entry.what);
}

/* ---------- part 1: size, and the page as it starts ---------- */

async function partOne(page) {
  console.log("\n== 1. size, and the page with nothing on it yet ==");

  const body = await page.evaluate(() => getComputedStyle(document.body).fontSize);
  check(body === "17px", "the base text is 17px", `body font-size was ${body}`);

  check(
    (await page.textContent("#sync-now")).trim() === "Send now",
    'the send button reads "Send now"'
  );

  const heights = await page.evaluate(() => {
    const ids = ["client_age_group", "method_discussed", "concerns_text", "decision", "sync-now"];
    const out = {};
    for (const id of ids) {
      const el = document.getElementById(id);
      out[id] = el ? Math.round(el.getBoundingClientRect().height) : -1;
    }
    const save = document.querySelector('#capture-form button[type="submit"]');
    out.save = save ? Math.round(save.getBoundingClientRect().height) : -1;
    const yes = document.querySelector('label[for="stockout_yes"]');
    out["stockout label"] = yes ? Math.round(yes.getBoundingClientRect().height) : -1;
    return out;
  });
  for (const [name, height] of Object.entries(heights)) {
    check(height >= 48, `#${name} is at least 48px tall`, `${height}px`);
  }

  const save = await page.evaluate(() => {
    const button = document.querySelector('#capture-form button[type="submit"]');
    const form = document.getElementById("capture-form");
    const style = getComputedStyle(button);
    const box = button.getBoundingClientRect();
    const formBox = form.getBoundingClientRect();
    return {
      width: Math.round(box.width),
      formWidth: Math.round(formBox.width),
      position: style.position,
      radius: style.borderTopLeftRadius,
      text: button.textContent.trim(),
    };
  });
  check(
    Math.abs(save.width - save.formWidth) <= 2,
    "the save button spans the full width of the form",
    `button ${save.width}px, form ${save.formWidth}px`
  );
  check(
    save.position === "static",
    "the save button stays in the normal flow (not sticky, not fixed)",
    `position was ${save.position}`
  );
  check(
    save.text === "Save session on this phone",
    'the save button says what it does: "Save session on this phone"',
    save.text
  );

  const start = await visibleText(page);
  check(
    bannedIn(start).length === 0,
    "the first screen carries no machine words",
    `found ${bannedIn(start).join(", ")} in: ${start}`
  );
  check(
    (await page.textContent("#connection-banner")).trim() === "",
    "with a network there is no standing notice taking up space",
    await page.textContent("#connection-banner")
  );
  check(
    !/connection|endpoint|payload/i.test(start),
    "the first screen names no part of the machinery"
  );
}

/* ---------- part 2: offline, three saves, the count ---------- */

async function partTwo(context, page) {
  console.log("\n== 2. no network: what the bar says, and the count after each save ==");

  await context.setOffline(true);
  const expected =
    "No network. Sessions are saved on this phone and sent when signal returns.";
  let banner = "";
  try {
    await waitFor(async () => {
      banner = (await page.textContent("#connection-banner")).trim();
      return banner.includes("No network");
    }, "the offline bar");
  } catch {
    banner = (await page.textContent("#connection-banner")).trim();
  }
  check(banner === expected, "the offline bar says what happens, in one sentence", banner);

  for (let i = 0; i < THREE.length; i += 1) {
    await capture(page, THREE[i]);
    const wanted = `Saved on this phone. ${i + 1} waiting to send.`;
    let message = "";
    try {
      await waitFor(async () => {
        message = (await page.textContent("#form-message")).trim();
        return message.indexOf(wanted) === 0;
      }, `the confirmation to count ${i + 1}`);
    } catch {
      message = (await page.textContent("#form-message")).trim();
    }
    check(
      message.indexOf(wanted) === 0,
      `save ${i + 1} of 3 confirms "${wanted}"`,
      message
    );
  }

  const statuses = await page.$$eval("#session-list .status", (nodes) =>
    nodes.map((node) => ({
      word: node.querySelector(".status-word") ? node.querySelector(".status-word").textContent : "",
      tries: node.querySelector(".status-tries") ? node.querySelector(".status-tries").textContent : "",
      text: node.textContent.trim(),
    }))
  );
  check(statuses.length === 3, "three entries are listed", `${statuses.length} listed`);
  check(
    statuses.every((entry) => entry.word === "On this phone"),
    'every waiting entry reads "On this phone"',
    JSON.stringify(statuses.map((entry) => entry.text))
  );

  const counts = (await page.textContent("#counts")).trim();
  check(counts === "3 sessions: 3 waiting to send.", "the list counts what is waiting", counts);

  // The dot is decoration next to the words: it must exist, and the words must
  // carry the state on their own.
  const dot = await page.evaluate(() => {
    const node = document.querySelector("#session-list .status");
    if (!node) return null;
    const style = getComputedStyle(node, "::before");
    return { width: style.width, background: style.backgroundColor };
  });
  check(
    dot && parseFloat(dot.width) > 0 && dot.background !== "rgba(0, 0, 0, 0)",
    "each state has a coloured dot beside its words",
    JSON.stringify(dot)
  );

  const offlineText = await visibleText(page);
  check(
    bannedIn(offlineText).length === 0,
    "with entries waiting, no machine words appear on the screen",
    `found ${bannedIn(offlineText).join(", ")} in: ${offlineText}`
  );
  check(
    !/\bPENDING\b|\bSYNCED\b/.test(await page.textContent("#session-list")),
    "the state words are not shouted in capitals",
    await page.textContent("#session-list")
  );
}

/* ---------- part 3: the network returns ---------- */

async function partThree(context, page) {
  console.log("\n== 3. the network returns ==");

  await context.setOffline(false);

  let counts = "";
  try {
    await waitFor(async () => {
      counts = (await page.textContent("#counts")).trim();
      return counts === "3 sessions: 3 sent.";
    }, "the three entries to be sent", 20000);
  } catch {
    counts = (await page.textContent("#counts")).trim();
  }
  check(counts === "3 sessions: 3 sent.", "all three are sent and counted as sent", counts);

  const message = (await page.textContent("#sync-message")).trim();
  const sentLine = "Sent 3 sessions.";
  check(
    message === sentLine || message === "Nothing is waiting to send.",
    `the send confirms "${sentLine}" (or, if the browser's own retry got there first, that nothing is left)`,
    message
  );
  if (message !== sentLine) {
    note("the background retry sent them before the page did; the plural form is checked in part 4");
  }

  await waitFor(
    async () => (await page.textContent("#connection-banner")).trim() === "",
    "the bar to clear itself"
  ).catch(() => null);
  check(
    (await page.textContent("#connection-banner")).trim() === "",
    "the bar clears once the send has finished",
    await page.textContent("#connection-banner")
  );

  const statuses = await page.$$eval("#session-list .status-word", (nodes) =>
    nodes.map((node) => node.textContent)
  );
  check(
    statuses.length === 3 && statuses.every((word) => word === "Sent"),
    'every sent entry reads "Sent"',
    JSON.stringify(statuses)
  );

  const after = (await page.textContent("#form-message")).trim();
  check(
    after === "Saved on this phone. Nothing waiting to send.",
    "the line under the form agrees with the list after the send",
    after
  );

  const onlineText = await visibleText(page);
  check(
    bannedIn(onlineText).length === 0,
    "after a send, no machine words appear on the screen",
    `found ${bannedIn(onlineText).join(", ")} in: ${onlineText}`
  );
}

/* ---------- part 4: one save, then sent while online ---------- */

async function partFour(page) {
  console.log("\n== 4. saving with a network: one entry, then the send line ==");

  await capture(page, THREE[2]);
  let message = "";
  try {
    await waitFor(async () => {
      message = (await page.textContent("#sync-message")).trim();
      return message === "Sent 1 session.";
    }, "the single session to be confirmed as sent", 20000);
  } catch {
    message = (await page.textContent("#sync-message")).trim();
  }
  check(message === "Sent 1 session.", 'a send of one confirms "Sent 1 session."', message);

  const counts = (await page.textContent("#counts")).trim();
  check(counts === "4 sessions: 4 sent.", "the count now reads four sent, none waiting", counts);
}

/* ---------- part 5: the second line, when attempts exist ---------- */

async function partFive() {
  console.log("\n== 5. an entry that has been tried: the second line ==");

  const port = PORT_FAIL;
  let server = null;
  let context = null;
  try {
    server = startServer(port, ["--fail"]);
    await waitForServer(port);
    context = await chromium.launchPersistentContext(join(projectRoot, ".test", "profile-wording-fail"), {
      executablePath: CHROME,
      headless: true,
      args: ["--no-first-run", "--no-default-browser-check"],
    });
    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
    await page.evaluate(() => navigator.serviceWorker.ready).catch(() => null);

    await capture(page, THREE[0]);
    let tries = "";
    try {
      await waitFor(async () => {
        tries = await page.evaluate(() => {
          const node = document.querySelector("#session-list .status-tries");
          return node ? node.textContent : "";
        });
        return tries !== "";
      }, "the attempt count to appear", 20000);
    } catch {
      tries = "";
    }
    check(/^tried [1-9]\d* times?$/.test(tries), 'a tried entry carries a second line such as "tried 1 time"', tries);

    const status = await page.evaluate(() => {
      const node = document.querySelector("#session-list .status");
      // innerText: what the screen shows, line break and all.
      return node ? node.innerText.replace(/\s+/g, " ").trim() : "";
    });
    check(
      /^On this phone tried [1-9]\d* times?$/.test(status),
      'the words come first, the tries count second: "On this phone tried 1 time"',
      status
    );

    const text = await visibleText(page);
    check(
      bannedIn(text).length === 0,
      "an entry the server refused still shows no machine words",
      `found ${bannedIn(text).join(", ")} in: ${text}`
    );
  } finally {
    if (context) await context.close();
    await stopServer(server);
  }
}

/* ---------- part 6: 360px wide, the width the brief names ---------- */

async function partSix(page) {
  console.log("\n== 6. a narrow screen ==");

  for (const width of [360, 320]) {
    await page.setViewportSize({ width, height: 640 });
    await sleep(250);
    const measure = await page.evaluate(() => {
      const button = document.querySelector('#capture-form button[type="submit"]');
      const box = button.getBoundingClientRect();
      return {
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        buttonWidth: Math.round(box.width),
        buttonHeight: Math.round(box.height),
        font: getComputedStyle(document.body).fontSize,
      };
    });
    if (width === 360) {
      check(
        measure.scrollWidth <= measure.innerWidth + 1,
        `nothing runs off the side at ${width}px wide`,
        `scrollWidth ${measure.scrollWidth} > viewport ${measure.innerWidth}`
      );
      check(
        measure.buttonHeight >= 48 && measure.buttonWidth >= 200,
        `the save button is still big at ${width}px wide`,
        `${measure.buttonWidth}x${measure.buttonHeight}`
      );
      check(measure.font === "17px", `the text stays at 17px at ${width}px wide`, measure.font);
    } else {
      note(
        `at ${width}px wide: scrollWidth ${measure.scrollWidth} vs viewport ${measure.innerWidth}, ` +
          `button ${measure.buttonWidth}x${measure.buttonHeight}, text ${measure.font}`
      );
    }
  }
  await page.setViewportSize({ width: 420, height: 900 });
}

/* ---------- run ---------- */

let server = null;
let context = null;
try {
  mkdirSync(join(projectRoot, ".test"), { recursive: true });
  rmSync(OUT, { force: true });
  rmSync(join(projectRoot, ".test", "profile-wording"), { recursive: true, force: true });
  rmSync(join(projectRoot, ".test", "profile-wording-fail"), { recursive: true, force: true });

  server = startServer(PORT_OK);
  await waitForServer(PORT_OK);

  context = await chromium.launchPersistentContext(join(projectRoot, ".test", "profile-wording"), {
    executablePath: CHROME,
    headless: true,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${PORT_OK}/`, { waitUntil: "load" });
  await page.evaluate(() => navigator.serviceWorker.ready).catch(() => null);

  console.log("wording and size check on http://127.0.0.1:" + PORT_OK + "/");

  await partOne(page);
  await partTwo(context, page);
  await partThree(context, page);
  await partFour(page);
  await partSix(page);
} catch (error) {
  failures += 1;
  console.log(`FAIL  the run stopped: ${error.message}`);
} finally {
  if (context) await context.close();
  await stopServer(server);
}

await partFive().catch((error) => {
  failures += 1;
  console.log(`FAIL  part 5 could not run: ${error.message}`);
});

console.log("");
if (failures === 0) {
  console.log("RESULT: the screen is readable, the count comes from storage, and no control is undersized.");
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
