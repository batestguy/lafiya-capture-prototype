#!/usr/bin/env node
/*
 * Contrast check for every text/background pair the app actually puts on screen.
 *
 *   node tests/contrast.mjs
 *
 * Reads the colour variables out of app/styles.css and computes the WCAG 2.x
 * ratio for each pair in use below. Computed, not estimated: the numbers in the
 * report come from this file's output.
 *
 * It also freezes the palette. A colour changed here is a decision, not a
 * tweak, so a change must be made in two places deliberately - if this fails
 * because someone recoloured a state, decide whether that was wanted and update
 * the record either way.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const CSS = readFileSync(join(projectRoot, "app", "styles.css"), "utf8");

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

/* ---------- read the palette out of the stylesheet ---------- */

function palette() {
  const block = /:root\s*\{([\s\S]*?)\}/.exec(CSS);
  if (!block) throw new Error("no :root block in app/styles.css");
  const vars = {};
  for (const match of block[1].matchAll(/(--[a-z-]+)\s*:\s*(#[0-9a-fA-F]{3,8})/g)) {
    vars[match[1]] = match[2].toLowerCase();
  }
  return vars;
}

/* ---------- WCAG 2.x relative luminance and contrast ratio ---------- */

function toRgb(hex) {
  let value = hex.replace("#", "");
  if (value.length === 3) value = value.split("").map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
}

function channel(value) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function luminance(hex) {
  const [r, g, b] = toRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

/* ---------- the pairs, each one something on the screen ---------- */

const PAIRS = [
  ["--ink", "--surface", "body text inside a panel"],
  ["--ink", "--page", "the page heading, on the page background"],
  ["--muted", "--surface", "helper text, the counts line, the form message"],
  ["--muted", "--page", "the footer, and the line that says this is not their product"],
  ["#ffffff", "--primary", "the label on the filled save button"],
  ["--primary-dark", "--surface", 'the label on the "Send now" button'],
  ["--primary", "--surface", "the skip link, before it is focused"],
  ["#ffffff", "--band-start", "the title at the plum, left end of the header band"],
  ["#ffffff", "--band-mid", "the title over the middle of the header band"],
  ["#ffffff", "--band-end", "the title at the teal, right end of the header band"],
  ["--primary-dark", "--page", "the outline button's label and border, hovered"],
  ["--pending-ink", "--pending-bg", 'the offline bar and "On this phone"'],
  ["--synced-ink", "--synced-bg", '"Sent"'],
  ["--failed-ink", "--failed-bg", '"Waiting to send"'],
  ["--failed-ink", "--surface", "a message in red, which sits on the panel"],
];

/* Non-text marks: WCAG 2.2 needs 3:1 for the things that are not words - a
   focus ring, a field border, the line round a panel. */
const NON_TEXT = [
  ["--primary-dark", "--surface", "the focus ring, on a panel"],
  ["--primary-dark", "--page", "the focus ring, on the page background"],
  ["--line", "--surface", "the panel border and the line between entries"],
  ["--line", "--page", "the border of the offline bar, on the page"],
  ["#846a70", "--surface", "a field's border, against the panel"],
  ["#846a70", "--page", "a field's border, against the page"],
];

const AA_NORMAL = 4.5;
const AA_NON_TEXT = 3;

try {
  const vars = palette();

  const EXPECTED = {
    "--ink": "#272727",
    "--muted": "#7b606c",
    "--primary": "#9c0348",
    "--primary-dark": "#360119",
    "--line": "#9a7f86",
    "--surface": "#ffffff",
    "--page": "#fff7f0",
    "--band-start": "#360119",
    "--band-mid": "#9c0348",
    "--band-end": "#115659",
    "--pending-bg": "#fff4d6",
    "--pending-ink": "#5c4400",
    "--synced-bg": "#115659",
    "--synced-ink": "#ffffff",
    "--failed-bg": "#fde8e8",
    "--failed-ink": "#7f1d1d",
  };

  console.log("Lafiya contrast check (app/styles.css)");
  console.log("");
  console.log("text                                              ratio    needs");
  console.log("------------------------------------------------  -----    -----");
  for (const [foreground, background, where] of PAIRS) {
    const fg = vars[foreground] || foreground;
    const bg = vars[background] || background;
    const ratio = contrast(fg, bg);
    const label = `${foreground} on ${background}`.padEnd(48);
    console.log(`${label}  ${ratio.toFixed(2).padStart(5)}    ${AA_NORMAL}`);
    check(
      ratio >= AA_NORMAL,
      `${foreground} on ${background} is at or above ${AA_NORMAL}:1 (${where})`,
      `${ratio.toFixed(2)}:1`
    );
  }

  console.log("");
  console.log("marks that are not text                          ratio    needs");
  console.log("------------------------------------------------  -----    -----");
  for (const [foreground, background, where] of NON_TEXT) {
    const fg = vars[foreground] || foreground;
    const bg = vars[background] || background;
    const ratio = contrast(fg, bg);
    const label = `${foreground} on ${background}`.padEnd(48);
    console.log(`${label}  ${ratio.toFixed(2).padStart(5)}    ${AA_NON_TEXT}`);
    check(
      ratio >= AA_NON_TEXT,
      `${foreground} on ${background} is at or above ${AA_NON_TEXT}:1 (${where})`,
      `${ratio.toFixed(2)}:1`
    );
  }

  console.log("");
  for (const [name, expected] of Object.entries(EXPECTED)) {
    check(
      vars[name] === expected,
      `${name} is still ${expected}`,
      `the stylesheet says ${vars[name] === undefined ? "nothing" : vars[name]}`
    );
  }
} catch (error) {
  failures += 1;
  console.log(`FAIL  the check could not run: ${error.message}`);
}

console.log("");
if (failures === 0) {
  console.log("RESULT: every pair is at or above 4.5:1, and the palette is unchanged.");
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
