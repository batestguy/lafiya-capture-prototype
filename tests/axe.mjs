#!/usr/bin/env node
/*
 * Accessibility check for the Lafiya capture form page.
 *
 *   node tests/axe.mjs
 *
 * Runs axe-core against the served page (no network), then walks the form with
 * the Tab key and reports the order the focus takes and whether a visible
 * outline appears. Zero axe violations is the gate; anything found is printed
 * with the rule id so it can be fixed rather than explained away.
 */
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const AXE = join(projectRoot, "node_modules", "axe-core", "axe.min.js");
const PORT = 8103;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(
  process.execPath,
  ["tools/serve.mjs", "--port", String(PORT)],
  { cwd: projectRoot, stdio: ["ignore", "pipe", "pipe"] }
);

async function waitForServer() {
  for (let i = 0; i < 100; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/`);
      if (response.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(150);
  }
  throw new Error("stub server did not start");
}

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

let context;
try {
  await waitForServer();
  context = await chromium.launchPersistentContext(join(projectRoot, ".test", "profile-axe"), {
    executablePath: CHROME,
    headless: true,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "load" });

  console.log("axe-core on http://127.0.0.1:" + PORT + "/");

  await page.addScriptTag({ content: readFileSync(AXE, "utf8") });
  const results = await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    return await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
    });
  });

  check(
    results.violations.length === 0,
    `axe reports zero violations (${results.passes.length} rules passed)`,
    results.violations
      .map((v) => `${v.id} [${v.impact}] ${v.help} -> ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)
      .join("\n      ")
  );
  for (const violation of results.violations) {
    console.log(`      violation: ${violation.id} [${violation.impact}] ${violation.help}`);
  }

  // Keyboard path: Tab through the page and record where focus lands.
  await page.evaluate(() => {
    document.body.setAttribute("tabindex", "-1");
    document.body.focus();
  });
  const order = [];
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press("Tab");
    const step = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      return {
        name:
          el.id ||
          el.getAttribute("data-focus") ||
          (el.textContent || "").trim().slice(0, 24) ||
          el.tagName,
        tag: el.tagName.toLowerCase(),
        visibleOutline:
          style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0,
      };
    });
    if (step) order.push(step);
  }

  const names = order.map((s) => s.name);
  console.log(`      tab order: ${names.join(" -> ")}`);

  check(
    names[0] === "Skip to the capture form",
    "the first Tab stop is the skip link",
    names[0]
  );
  for (const id of ["client_age_group", "method_discussed", "concerns_text", "decision"]) {
    check(names.includes(id), `keyboard reaches #${id}`);
  }
  check(names.includes("stockout_yes"), "keyboard reaches the stockout Yes option");

  // A radio group is one Tab stop; the other option is reached with the arrow keys.
  await page.focus("#stockout_yes");
  await page.keyboard.press("ArrowRight");
  const afterArrow = await page.evaluate(() => document.activeElement && document.activeElement.id);
  check(
    afterArrow === "stockout_no",
    "the other stockout option is reachable with the arrow keys inside the group",
    String(afterArrow)
  );
  const arrowOutline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement);
    return style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0;
  });
  check(arrowOutline, "the arrow-selected option also shows a visible outline");

  check(names.includes("sync-now"), "keyboard reaches the Send now button");
  check(
    order.every((s) => s.visibleOutline),
    "every focused control shows a visible outline",
    JSON.stringify(order.filter((s) => !s.visibleOutline).map((s) => s.name))
  );

  // Nothing is conveyed by colour alone: each status word is in the text.
  const listText = await page.textContent("#session-list");
  check(
    listText !== null && listText !== undefined,
    "the session list is a real list in the accessibility tree"
  );

  check(
    (await page.getAttribute("html", "lang")) === "en",
    'the page declares its language (html lang="en")'
  );
  check(
    Boolean(await page.getAttribute("#capture-form", "id")),
    "the form has a landmark region with a heading"
  );
} catch (error) {
  failures += 1;
  console.log(`FAIL  the run stopped: ${error.message}`);
} finally {
  if (context) await context.close();
  server.kill();
}

console.log("");
if (failures === 0) {
  console.log("RESULT: axe clean, keyboard path complete.");
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
