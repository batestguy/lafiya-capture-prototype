/*
 * Lafiya capture app - service worker.
 *
 * Install: precache the whole shell, so the form opens with no network at all.
 * Fetch:  network-first with a cache fallback for the form page (a navigation),
 *         cache-first for the static assets.
 * Sync:   handles the "sync-sessions" background-sync tag. Browsers without
 *         Background Sync never get here; the page's own paths cover them.
 *
 * Classic worker on purpose - importScripts keeps the storage and send rules a
 * single definition shared with the page, and needs no module support.
 *
 * RELEASE RULE: a phone keeps the copy it installed. `PRECACHE` is served
 * cache-first, and the browser only runs a new worker when this file changes,
 * so a release that touches any precached file must bump APP_VERSION here.
 * `node tests/pwa-version.mjs` fails when a precached file changed and this
 * constant did not. There is no build step; a person bumps the number.
 */
"use strict";

importScripts("./config.js", "./db.js", "./sync.js");

var APP_VERSION = "4";
var CACHE_NAME = "lafiya-shell-v" + APP_VERSION;

var PRECACHE = [
  "./",
  "./index.html",
  "./styles.css",
  "./config.js",
  "./db.js",
  "./sync.js",
  "./app.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(function (cache) {
        return cache.addAll(PRECACHE);
      })
      .then(function () {
        return self.skipWaiting();
      })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys
            .filter(function (key) {
              return key !== CACHE_NAME;
            })
            .map(function (key) {
              return caches.delete(key);
            })
        );
      })
      .then(function () {
        return self.clients.claim();
      })
  );
});

function networkFirst(request) {
  return fetch(request)
    .then(function (response) {
      if (response && response.ok) {
        // Clone before the page consumes the body.
        var forRequest = response.clone();
        var forShell = response.clone();
        var shellUrl = new URL("./index.html", self.registration.scope).href;
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(request, forRequest).catch(function () {});
          // Keep the cached form page current too: it is what the offline
          // navigation falls back to.
          cache.put(shellUrl, forShell).catch(function () {});
        });
      }
      return response;
    })
    .catch(function () {
      return caches.match(request).then(function (cached) {
        return cached || caches.match("./index.html");
      });
    });
}

function cacheFirst(request) {
  return caches.match(request).then(function (cached) {
    if (cached) return cached;
    return fetch(request).then(function (response) {
      if (response && response.ok) {
        var copy = response.clone();
        caches.open(CACHE_NAME).then(function (cache) {
          cache.put(request, copy);
        });
      }
      return response;
    });
  });
}

self.addEventListener("fetch", function (event) {
  var request = event.request;

  // POSTs to the sync endpoint must reach the network untouched.
  if (request.method !== "GET") return;

  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }

  event.respondWith(cacheFirst(request));
});

/**
 * Tell open pages what happened, whether or not the run succeeded.
 */
function reportToPages(summary, error) {
  return self.clients
    .matchAll({ includeUncontrolled: true, type: "window" })
    .then(function (clients) {
      clients.forEach(function (client) {
        client.postMessage({
          type: "lafiya-synced",
          summary: summary || null,
          error: error ? String(error.message || error) : null,
        });
      });
    });
}

self.addEventListener("sync", function (event) {
  if (event.tag !== "sync-sessions") return;

  event.waitUntil(
    self.LafiyaSync.syncPending().then(function (summary) {
      return reportToPages(summary, null).then(function () {
        // A run that had something to send and accepted nothing is a FAILED
        // background sync. Rejecting is what makes the browser schedule the
        // retry with its own backoff; resolving would tell it the work is done
        // and nothing further would ever try. Nothing is caught here on
        // purpose - the rejection has to reach the browser.
        if (summary.lastStatus !== null && summary.sent === 0) {
          throw new Error(
            "background sync accepted nothing (" +
              summary.failedAttempts +
              " attempt(s) failed, status " +
              summary.lastStatus +
              ", " +
              summary.remaining +
              " still pending)"
          );
        }
        return summary;
      });
    })
  );
});
