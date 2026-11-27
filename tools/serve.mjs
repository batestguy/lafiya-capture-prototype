#!/usr/bin/env node
/*
 * TEST HARNESS, NOT THE PRODUCT. Nothing in the shipped app depends on this
 * file; Stage 2 replaces /api/sessions with the health-system endpoint.
 *
 * Serves app/ as plain static files and stands in for the sync endpoint so the
 * offline capture-and-send path can be tested without a server elsewhere.
 *
 *   node tools/serve.mjs                 serve app/ on http://localhost:8080
 *   node tools/serve.mjs --port 8081     another port
 *   node tools/serve.mjs --fail          POST /api/sessions answers 500 (retry test)
 *   node tools/serve.mjs --html-ok       POST answers 200 with an HTML page (not confirmation)
 *   node tools/serve.mjs --accept-zero   POST answers 200 {"accepted":0} (not confirmation)
 *   node tools/serve.mjs --hang          POST is read and never answered (timeout test)
 *   node tools/serve.mjs --root <dir>    serve a different copy of the app
 *   node tools/serve.mjs --out .test/x.jsonl
 *
 * POST /api/sessions with {"sessions": [ ... ]} appends one line per session to
 * .test/sessions.jsonl and answers 201 {"accepted": N}. Any other body shape is
 * rejected with 400. GET /api/sessions answers 404: it is a sink, not a store.
 * Only the default and --fail modes touch the output file; the other modes
 * record nothing, which is the point of them.
 */
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, appendFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");

function readFlag(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : true;
}

const port = Number(readFlag("--port", 8080));
const host = String(readFlag("--host", "127.0.0.1"));
const failMode = Boolean(readFlag("--fail", false));
const htmlOkMode = Boolean(readFlag("--html-ok", false));
const acceptZeroMode = Boolean(readFlag("--accept-zero", false));
const hangMode = Boolean(readFlag("--hang", false));
const appRoot = String(readFlag("--root", join(projectRoot, "app")));
const outFile = resolve(projectRoot, String(readFlag("--out", join(".test", "sessions.jsonl"))));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function readBody(req, limitBytes = 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        rejectBody(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rejectBody);
  });
}

function handleSync(req, res) {
  readBody(req)
    .then((text) => {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        sendJson(res, 400, { error: "body is not JSON" });
        return;
      }
      const sessions = Array.isArray(parsed && parsed.sessions) ? parsed.sessions : null;
      if (!sessions) {
        sendJson(res, 400, { error: "expected {\"sessions\": [...]}" });
        return;
      }

      if (failMode) {
        console.log(`POST /api/sessions -> 500 (--fail), ${sessions.length} session(s) rejected`);
        sendJson(res, 500, { error: "forced failure (--fail)" });
        return;
      }

      // A 2xx whose body is a web page: what a captive sign-in portal, a proxy
      // or a static host's fallback page answers. Nothing was stored.
      if (htmlOkMode) {
        const page = "<!DOCTYPE html><html><body><h1>OK</h1></body></html>";
        console.log(`POST /api/sessions -> 200 text/html (--html-ok), ${sessions.length} session(s) sent, none stored`);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": Buffer.byteLength(page),
          "Cache-Control": "no-store",
        });
        res.end(page);
        return;
      }

      // A 2xx that confirms nothing: it accepted none of the batch.
      if (acceptZeroMode) {
        console.log(`POST /api/sessions -> 200 {"accepted":0} (--accept-zero), ${sessions.length} session(s) sent`);
        sendJson(res, 200, { accepted: 0 });
        return;
      }

      // A connection that stays open and never answers. The body has been read;
      // the response is simply never written.
      if (hangMode) {
        console.log(`POST /api/sessions -> no answer (--hang), ${sessions.length} session(s) sent`);
        return;
      }

      mkdirSync(dirname(outFile), { recursive: true });
      for (const session of sessions) appendFileSync(outFile, JSON.stringify(session) + "\n");
      console.log(`POST /api/sessions -> 201, accepted ${sessions.length}`);
      sendJson(res, 201, { accepted: sessions.length });
    })
    .catch((error) => {
      sendJson(res, 400, { error: error.message });
    });
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith("/")) pathname += "index.html";

  const filePath = normalize(join(appRoot, pathname));
  if (!filePath.startsWith(appRoot + sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("forbidden");
    return;
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("not found: " + pathname);
    return;
  }

  res.writeHead(200, {
    "Content-Type": MIME[extname(filePath)] || "application/octet-stream",
    "Content-Length": statSync(filePath).size,
    // Not cached by the HTTP cache; the service worker keeps its own copy.
    "Cache-Control": "no-cache",
    "Service-Worker-Allowed": "/",
  });
  createReadStream(filePath).pipe(res);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (url.pathname === "/api/sessions") {
    if (req.method === "POST") {
      handleSync(req, res);
      return;
    }
    sendJson(res, 404, { error: "sync sink accepts POST only" });
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" });
    res.end("method not allowed");
    return;
  }

  serveStatic(req, res);
});

server.listen(port, host, () => {
  const modes = [];
  if (failMode) modes.push("--fail: POST returns 500");
  if (htmlOkMode) modes.push("--html-ok: POST returns an HTML page");
  if (acceptZeroMode) modes.push('--accept-zero: POST returns {"accepted":0}');
  if (hangMode) modes.push("--hang: POST is never answered");
  console.log(
    `Lafiya test harness on http://localhost:${port} serving ${appRoot}` +
      (modes.length ? ` [${modes.join("; ")}]` : "") +
      ` (writing ${outFile})`
  );
});
